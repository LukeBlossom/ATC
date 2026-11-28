// Aircraft state and flight dynamics. Pure functions over plain data so the
// simulation stays deterministic and easy to test.
import type { AircraftType } from './aircraftTypes';
import type { Instruction } from './commands';
import { bearing, dist, headingDiff, normHeading, tasFromIas, vec } from './geo';
import type { Fix, Runway } from './region';

export const STANDARD_TURN_DEG_PER_S = 3;
/** Speed limit below 10,000 ft. */
export const LOW_ALT_SPEED_LIMIT = 250;
/** Distance from threshold at which pilots slow to final approach speed. */
const FINAL_SLOWDOWN_NM = 5;

export type NavMode =
  | { mode: 'heading' }
  | { mode: 'direct'; fix: string }
  | { mode: 'hold'; fix: string; phase: 'toFix' | 'outbound' | 'inbound'; inboundCourse: number; legTimer: number };

export interface ApproachState {
  runway: string;
  established: boolean;
  onGlideslope: boolean;
}

export interface PendingInstruction {
  executeTick: number;
  ins: Instruction;
  /** What the pilot actually does: differs from `ins` after a readback error. */
  executed: Instruction;
}

export type AircraftStatus = 'active' | 'landed' | 'exited';

export interface Aircraft {
  id: number;
  callsign: string;
  /** Spoken callsign, e.g. "Northwind one two". */
  telephony: string;
  type: AircraftType;
  kind: 'arrival' | 'departure';
  /** Destination airport code (arrivals) or exit gate fix (departures). */
  destination: string;
  x: number;
  y: number;
  alt: number;
  hdg: number;
  ias: number;
  /** Current vertical speed, ft/min. */
  vs: number;
  tgtHdg: number;
  turnDir: 'L' | 'R' | null;
  tgtAlt: number;
  /** Assigned speed, or null for the pilot's own choice. */
  assignedSpeed: number | null;
  nav: NavMode;
  approach: ApproachState | null;
  pending: PendingInstruction[];
  status: AircraftStatus;
  handedOff: boolean;
  /** Has called and not yet been answered by any instruction. */
  awaitingReply: boolean;
  lastCallTick: number;
  spawnTick: number;
  trackMiles: number;
  fuelKg: number;
}

export function groundSpeed(ac: Aircraft): number {
  return tasFromIas(ac.ias, ac.alt);
}

/** Speed the pilot is flying towards right now, after limits. */
export function targetSpeed(ac: Aircraft, finalDistNm: number | null): number {
  let s = ac.assignedSpeed ?? ac.type.cruiseIas;
  if (ac.kind === 'departure' && ac.assignedSpeed === null && ac.alt < 3000) s = Math.min(s, 220);
  if (ac.alt < 10000) s = Math.min(s, LOW_ALT_SPEED_LIMIT);
  if (finalDistNm !== null && finalDistNm < FINAL_SLOWDOWN_NM) return ac.type.approachIas;
  // Pilots will not fly slower than clean minimum until established on final.
  const floor = ac.approach?.established ? ac.type.approachIas + 20 : ac.type.minCleanIas;
  return Math.max(s, floor);
}

export interface RunwayGeometry {
  /** Distance from threshold along the extended centreline, positive on the approach side. */
  along: number;
  /** Signed distance from the extended centreline, positive to the right of the course. */
  cross: number;
}

export function runwayGeometry(rwy: Runway, x: number, y: number): RunwayGeometry {
  const back = vec(rwy.course + 180, 1); // unit vector from threshold out along the approach
  const dx = x - rwy.x;
  const dy = y - rwy.y;
  const along = dx * back.x + dy * back.y;
  // Right of course when flying the course: rotate course vector 90° clockwise.
  const right = vec(rwy.course + 90, 1);
  const cross = dx * right.x + dy * right.y;
  return { along, cross };
}

export function glideslopeAlt(rwy: Runway, alongNm: number): number {
  return rwy.elevationFt + Math.tan((rwy.glideslopeDeg * Math.PI) / 180) * alongNm * 6076;
}

export interface StepEnv {
  dt: number;
  fixes: ReadonlyMap<string, Fix>;
  runways: ReadonlyMap<string, Runway>;
}

export type StepEvent =
  | { kind: 'established'; runway: string }
  | { kind: 'landed'; runway: string }
  | { kind: 'goAround'; runway: string; reason: string }
  | { kind: 'reachedFix'; fix: string };

/** Advance one aircraft by env.dt seconds. Returns notable events. */
export function stepAircraft(ac: Aircraft, env: StepEnv): StepEvent[] {
  const events: StepEvent[] = [];
  const { dt } = env;
  const rwy = ac.approach ? env.runways.get(ac.approach.runway) : undefined;
  let geo: RunwayGeometry | null = rwy ? runwayGeometry(rwy, ac.x, ac.y) : null;

  // --- Approach capture -------------------------------------------------
  if (ac.approach && rwy && geo && !ac.approach.established) {
    const intercept = Math.abs(headingDiff(ac.hdg, rwy.course));
    if (geo.along > 1.5 && geo.along < 30 && Math.abs(geo.cross) < 0.6 && intercept < 70) {
      ac.approach.established = true;
      ac.nav = { mode: 'heading' };
      events.push({ kind: 'established', runway: rwy.id });
    }
  }

  // --- Lateral navigation -----------------------------------------------
  if (ac.approach?.established && rwy && geo) {
    // Localiser tracking: steer back to the centreline, at most 30° off course.
    const correction = Math.max(-30, Math.min(30, geo.cross * 60));
    ac.tgtHdg = normHeading(rwy.course - correction);
    ac.turnDir = null;
  } else if (ac.nav.mode === 'direct') {
    const fix = env.fixes.get(ac.nav.fix);
    if (fix) {
      ac.tgtHdg = bearing(ac.x, ac.y, fix.x, fix.y);
      ac.turnDir = null;
      if (dist(ac.x, ac.y, fix.x, fix.y) < 0.8) {
        events.push({ kind: 'reachedFix', fix: fix.name });
        ac.nav = { mode: 'heading' };
        ac.tgtHdg = ac.hdg;
      }
    }
  } else if (ac.nav.mode === 'hold') {
    const h = ac.nav;
    const fix = env.fixes.get(h.fix);
    if (fix) {
      if (h.phase === 'toFix' || h.phase === 'inbound') {
        ac.tgtHdg = bearing(ac.x, ac.y, fix.x, fix.y);
        ac.turnDir = null;
        if (dist(ac.x, ac.y, fix.x, fix.y) < 0.8) {
          if (h.phase === 'toFix') h.inboundCourse = ac.hdg;
          h.phase = 'outbound';
          h.legTimer = 60;
          ac.tgtHdg = normHeading(h.inboundCourse + 180);
          ac.turnDir = 'R';
        }
      } else {
        // Outbound: the leg timer starts once the turn is complete.
        if (Math.abs(headingDiff(ac.hdg, ac.tgtHdg)) < 2) h.legTimer -= dt;
        if (h.legTimer <= 0) {
          h.phase = 'inbound';
          ac.turnDir = 'R';
          ac.tgtHdg = bearing(ac.x, ac.y, fix.x, fix.y);
        }
      }
    }
  }

  // --- Turn ---------------------------------------------------------------
  const diff = headingDiff(ac.hdg, ac.tgtHdg);
  if (Math.abs(diff) > 0.01) {
    let dir: number;
    if (ac.turnDir === 'L') dir = -1;
    else if (ac.turnDir === 'R') dir = 1;
    else dir = Math.sign(diff);
    const remaining = dir === Math.sign(diff) ? Math.abs(diff) : 360 - Math.abs(diff);
    const step = Math.min(remaining, STANDARD_TURN_DEG_PER_S * dt);
    ac.hdg = normHeading(ac.hdg + dir * step);
    if (step >= remaining) {
      ac.hdg = normHeading(ac.tgtHdg);
      if (ac.nav.mode !== 'hold') ac.turnDir = null;
    }
  }

  // --- Vertical -----------------------------------------------------------
  let tgtAlt = ac.tgtAlt;
  if (ac.approach?.established && rwy && geo) {
    const gs = glideslopeAlt(rwy, Math.max(0, geo.along));
    if (!ac.approach.onGlideslope && ac.alt >= gs - 50) ac.approach.onGlideslope = true;
    if (ac.approach.onGlideslope) tgtAlt = gs;
  }
  const altErr = tgtAlt - ac.alt;
  if (Math.abs(altErr) > 1) {
    const climbFactor = Math.max(0.35, 1 - ac.alt / 40000);
    const maxRate = altErr > 0 ? ac.type.climbFpm * climbFactor : ac.type.descentFpm;
    // Ease off over the last few hundred feet to level smoothly.
    const rate = Math.min(maxRate, Math.abs(altErr) * 6 + 100);
    ac.vs = Math.sign(altErr) * rate;
    const dAlt = (ac.vs * dt) / 60;
    ac.alt = Math.abs(dAlt) >= Math.abs(altErr) ? tgtAlt : ac.alt + dAlt;
  } else {
    ac.alt = tgtAlt;
    ac.vs = 0;
  }

  // --- Speed --------------------------------------------------------------
  const sTarget = targetSpeed(ac, ac.approach?.established && geo ? geo.along : null);
  const sErr = sTarget - ac.ias;
  if (Math.abs(sErr) > 0.01) {
    const rate = sErr > 0 ? ac.type.accelKtPerS : ac.type.decelKtPerS;
    ac.ias += Math.sign(sErr) * Math.min(Math.abs(sErr), rate * dt);
  }

  // --- Move ---------------------------------------------------------------
  const gs = groundSpeed(ac);
  const d = (gs * dt) / 3600;
  const v = vec(ac.hdg, d);
  ac.x += v.x;
  ac.y += v.y;
  ac.trackMiles += d;
  ac.fuelKg += (ac.type.fuelKgPerHour * dt) / 3600;

  // --- Approach outcome ---------------------------------------------------
  if (ac.approach?.established && rwy) {
    geo = runwayGeometry(rwy, ac.x, ac.y);
    const gsAlt = glideslopeAlt(rwy, Math.max(0, geo.along));
    if (geo.along < 2 && ac.alt > gsAlt + 400) {
      events.push({ kind: 'goAround', runway: rwy.id, reason: 'too high' });
      goAround(ac, rwy);
    } else if (geo.along < 2 && ac.ias > ac.type.approachIas + 30) {
      events.push({ kind: 'goAround', runway: rwy.id, reason: 'too fast' });
      goAround(ac, rwy);
    } else if (geo.along <= 0.05) {
      ac.status = 'landed';
      events.push({ kind: 'landed', runway: rwy.id });
    }
  }
  return events;
}

export function goAround(ac: Aircraft, rwy: Runway): void {
  ac.approach = null;
  ac.nav = { mode: 'heading' };
  ac.tgtHdg = rwy.course;
  ac.turnDir = null;
  ac.tgtAlt = Math.max(3000, Math.ceil((rwy.elevationFt + 2500) / 1000) * 1000);
  ac.assignedSpeed = null;
  ac.handedOff = false;
}
