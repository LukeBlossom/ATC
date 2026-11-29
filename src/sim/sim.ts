// The simulation world: a fixed-step, seeded, deterministic model of one shift.
//
// Time acceleration never changes outcomes: the sim always advances in
// 0.1 s ticks, and speed-up just runs more ticks per real second. A shift can
// be replayed exactly from its seed and command log.
import { glideslopeAlt, runwayGeometry, stepAircraft, type Aircraft, type StepEnv } from './aircraft';
import { wakeSpacingNm } from './aircraftTypes';
import { formatInstruction, parseCommand, type Instruction } from './commands';
import { dist, pointInPolygon, tasFromIas, vec } from './geo';
import { readbackFor, sayAltitude, type PhraseStyle } from './phraseology';
import { regionForSeed } from './layout';
import { airportByCode, fixByName, runwayById, type Fix, type Region, type Runway } from './region';
import { Rng } from './rng';
import { planTraffic, type Scenario, type SpawnPlan } from './traffic';

export const TICKS_PER_SECOND = 10;
export const DT = 1 / TICKS_PER_SECOND;
export const SWEEP_SECONDS = 4;
export const SPEEDS = [0, 1, 2, 4, 8, 16] as const;
export type Speed = (typeof SPEEDS)[number];

const SEPARATION_NM = 3;
const SEPARATION_FT = 1000;
const LOOKAHEAD_S = 120;
const REPLY_TIMEOUT_S = 60;
const HISTORY_DOTS = 6;

export interface SimConfig {
  seed: number;
  scenario: Scenario;
  style: PhraseStyle;
  shiftSeconds: number;
  /** Drop to 1x on a predicted conflict, a new contact or an unanswered call. */
  autoSlow: boolean;
  region?: Region;
}

export type LogFrom = 'ATC' | 'PILOT' | 'SYSTEM';
export type LogLevel = 'info' | 'warn' | 'alert';

export interface LogEntry {
  tick: number;
  from: LogFrom;
  callsign?: string;
  text: string;
  level: LogLevel;
}

export interface RadarTarget {
  id: number;
  callsign: string;
  typeCode: string;
  wake: string;
  kind: 'arrival' | 'departure';
  destination: string;
  x: number;
  y: number;
  alt: number;
  tgtAlt: number;
  vs: number;
  hdg: number;
  gs: number;
  ias: number;
  /** Assigned speed, or null when the pilot flies their own. */
  assignedSpeed: number | null;
  handedOff: boolean;
  established: boolean;
  awaitingReply: boolean;
  /** Runway the aircraft is cleared to, if any. */
  approachRunway: string | null;
  /** Feet above (+) or below (-) the glidepath, when cleared for an approach. */
  gsDeviation: number | null;
  history: { x: number; y: number }[];
}

export interface RadarSnapshot {
  tick: number;
  targets: RadarTarget[];
}

export interface Debrief {
  scenario: Scenario;
  seed: number;
  minutes: number;
  arrivalsLanded: number;
  departuresHandedOff: number;
  separationLosses: number;
  separationLossSeconds: number;
  wakeViolations: number;
  missedHandoffs: number;
  goArounds: number;
  lowAltitudeAlerts: number;
  restrictedIncursions: number;
  leftAirspace: number;
  readbackErrors: number;
  readbackErrorsCaught: number;
  avgArrivalTrackMiles: number | null;
  avgArrivalMinutes: number | null;
  fuelKg: number;
  commandsIssued: number;
}

export interface RecordedCommand {
  tick: number;
  /** Fully resolved typed form, e.g. "NWD12 L270 A40". */
  line: string;
}

export interface Replay {
  version: 1;
  config: SimConfig;
  commands: RecordedCommand[];
}

interface ReadbackError {
  callsign: string;
  tick: number;
  caught: boolean;
}

export type CommandResult = { ok: true; callsign: string; typed: string } | { ok: false; error: string };

function pairKey(a: Aircraft, b: Aircraft): string {
  return a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`;
}

export class Simulation {
  readonly config: SimConfig;
  readonly region: Region;
  tick = 0;
  speed: Speed = 1;
  finished = false;
  aircraft: Aircraft[] = [];
  log: LogEntry[] = [];
  radar: RadarSnapshot = { tick: 0, targets: [] };
  /** Pair keys currently predicted to lose separation within two minutes. */
  predictedConflicts = new Set<string>();
  /** Pair keys currently below separation minima. */
  activeLosses = new Set<string>();
  lowAltitude = new Set<number>();
  inRestricted = new Set<number>();
  commands: RecordedCommand[] = [];

  private rng: Rng;
  private plan: SpawnPlan[];
  private nextId = 1;
  private budget = 0;
  private interrupted = false;
  private history = new Map<number, { x: number; y: number }[]>();
  private wakeActive = new Set<string>();
  private readbackErrors: ReadbackError[] = [];
  private env: StepEnv;
  private stats = {
    landed: 0,
    departed: 0,
    losses: 0,
    lossTicks: 0,
    wake: 0,
    missedHandoffs: 0,
    goArounds: 0,
    lowAlt: 0,
    restricted: 0,
    leftAirspace: 0,
    arrivalTrackMiles: 0,
    arrivalTicks: 0,
    fuelKg: 0,
  };

  constructor(config: SimConfig) {
    this.config = config;
    this.region = config.region ?? regionForSeed(config.seed);
    this.rng = new Rng(config.seed);
    this.plan = planTraffic(this.region, config.scenario, config.seed, config.shiftSeconds, TICKS_PER_SECOND);
    this.env = {
      dt: DT,
      fixes: new Map<string, Fix>(this.region.fixes.map((f) => [f.name, f])),
      runways: new Map<string, Runway>(this.region.runways.map((r) => [r.id, r])),
    };
  }

  get now(): number {
    return this.tick * DT;
  }

  get callsigns(): string[] {
    return this.aircraft.filter((a) => a.status === 'active').map((a) => a.callsign);
  }

  /** End the shift early, e.g. from the pause menu. */
  endShift(): void {
    if (this.finished) return;
    this.finished = true;
    this.push('SYSTEM', 'Shift ended early.', 'info');
  }

  setSpeed(s: Speed): void {
    this.speed = s;
    this.budget = 0;
  }

  /** Advance by a span of real time, honouring the speed setting and auto-slow. */
  advance(realSeconds: number): void {
    if (this.speed === 0 || this.finished) return;
    this.budget += Math.min(realSeconds, 0.25) * this.speed;
    while (this.budget >= DT && !this.finished) {
      this.step();
      this.budget -= DT;
      if (this.interrupted) {
        this.interrupted = false;
        if (this.config.autoSlow && this.speed > 1) {
          this.speed = 1;
          this.budget = Math.min(this.budget, DT);
        }
      }
    }
  }

  /** Run exactly one tick. */
  step(): void {
    if (this.finished) return;
    this.spawnDue();

    for (const ac of this.aircraft) {
      if (ac.status !== 'active') continue;
      this.applyPending(ac);
      const events = stepAircraft(ac, this.env);
      for (const ev of events) this.onAircraftEvent(ac, ev);
      this.checkBoundary(ac);
      this.checkUnanswered(ac);
    }

    this.tick++;
    if (this.tick % TICKS_PER_SECOND === 0) {
      this.checkSeparation();
      this.checkTerrainAndAirspace();
    }
    if (this.tick % (2 * TICKS_PER_SECOND) === 0) this.predictConflicts();
    if (this.tick % (SWEEP_SECONDS * TICKS_PER_SECOND) === 0) this.sweep();

    // Drop finished aircraft from the active list after their final state is recorded.
    this.aircraft = this.aircraft.filter((a) => a.status === 'active');

    if (this.now >= this.config.shiftSeconds) {
      this.finished = true;
      this.push('SYSTEM', 'Shift complete.', 'info');
    }
  }

  // ---------------------------------------------------------------- commands

  /**
   * Issue a typed command at the current tick. `selected` is used when the
   * line starts with an instruction rather than a callsign.
   */
  issue(line: string, selected?: string): CommandResult {
    const parsed = parseCommand(line, this.callsigns, selected);
    if (!parsed.ok) return parsed;
    const ac = this.aircraft.find((a) => a.callsign === parsed.cmd.callsign && a.status === 'active');
    if (!ac) return { ok: false, error: `No aircraft ${parsed.cmd.callsign}` };
    if (ac.handedOff) return { ok: false, error: `${ac.callsign} is already handed off` };

    for (const ins of parsed.cmd.instructions) {
      const err = this.validate(ac, ins);
      if (err) return { ok: false, error: err };
    }

    const typed = `${ac.callsign} ${parsed.cmd.instructions.map(formatInstruction).join(' ')}`;
    this.commands.push({ tick: this.tick, line: typed });

    const ctx = this.phraseCtx(ac);
    const spoken = parsed.cmd.instructions.map((i) => readbackFor(i, ctx)).join(', ');
    this.push('ATC', `${ac.telephony}, ${spoken}`, 'info', ac.callsign);
    ac.awaitingReply = false;

    // Controller re-issuing an altitude after a wrong readback counts as catching it.
    if (parsed.cmd.instructions.some((i) => i.t === 'altitude')) {
      for (const e of this.readbackErrors) {
        if (e.callsign === ac.callsign && !e.caught && this.tick - e.tick <= 45 * TICKS_PER_SECOND) e.caught = true;
      }
    }

    const delayTicks = Math.round(this.rng.range(2, 6) * TICKS_PER_SECOND);
    // Pilots answer calls in the order they were made: never act on a later call before an earlier one.
    const lastPending = ac.pending.reduce((m, p) => Math.max(m, p.executeTick), 0);
    const executeTick = Math.max(this.tick + delayTicks, lastPending + 5);
    for (const ins of parsed.cmd.instructions) {
      let executed: Instruction = ins;
      if (ins.t === 'altitude' && this.rng.chance(0.04)) {
        const wrong = ins.alt + (this.rng.chance(0.5) ? 1000 : -1000);
        if (wrong >= 2000) executed = { t: 'altitude', alt: wrong };
      }
      ac.pending.push({ executeTick, ins, executed });
    }
    return { ok: true, callsign: ac.callsign, typed };
  }

  private validate(ac: Aircraft, ins: Instruction): string | null {
    switch (ins.t) {
      case 'direct':
      case 'hold':
        return fixByName(this.region, ins.fix) ? null : `Unknown fix ${ins.fix}`;
      case 'approach': {
        const rwy = runwayById(this.region, ins.runway);
        if (!rwy) return `Unknown runway ${ins.runway}`;
        if (ac.kind !== 'arrival') return `${ac.callsign} is a departure`;
        if (rwy.airport !== ac.destination) {
          return `${ac.callsign} is landing ${airportByCode(this.region, ac.destination).name}`;
        }
        return null;
      }
      case 'handoff':
        if (ac.kind === 'arrival') {
          return ac.approach?.established ? null : 'Tower only accepts aircraft established on the localiser';
        } else {
          const gate = fixByName(this.region, ac.destination)!;
          const near = dist(ac.x, ac.y, gate.x, gate.y) <= 8;
          if (!near) return `Centre accepts ${ac.callsign} within 8 NM of ${gate.name}`;
          if (ac.alt < this.region.gateMinAltFt - 200) return `Centre needs ${ac.callsign} at or above ${this.region.gateMinAltFt} ft`;
          return null;
        }
      default:
        return null;
    }
  }

  private applyPending(ac: Aircraft): void {
    if (ac.pending.length === 0) return;
    const due = ac.pending.filter((p) => p.executeTick <= this.tick);
    if (due.length === 0) return;
    ac.pending = ac.pending.filter((p) => p.executeTick > this.tick);
    const ctx = this.phraseCtx(ac);
    const parts: string[] = [];
    for (const p of due) {
      this.applyInstruction(ac, p.executed);
      parts.push(readbackFor(p.executed, ctx));
      if (p.executed !== p.ins) this.readbackErrors.push({ callsign: ac.callsign, tick: this.tick, caught: false });
    }
    this.push('PILOT', `${parts.join(', ')}, ${ac.telephony}`, 'info', ac.callsign);
  }

  private applyInstruction(ac: Aircraft, ins: Instruction): void {
    switch (ins.t) {
      case 'heading':
        if (ac.approach?.established) ac.approach = null;
        ac.nav = { mode: 'heading' };
        ac.tgtHdg = ins.hdg % 360;
        ac.turnDir = ins.dir ?? null;
        break;
      case 'altitude':
        if (ac.approach?.established) ac.approach = null;
        ac.tgtAlt = ins.alt;
        break;
      case 'speed':
        ac.assignedSpeed = ins.kt;
        break;
      case 'speedResume':
        ac.assignedSpeed = null;
        break;
      case 'direct':
        if (ac.approach?.established) ac.approach = null;
        ac.nav = { mode: 'direct', fix: ins.fix };
        break;
      case 'hold':
        if (ac.approach?.established) ac.approach = null;
        ac.nav = { mode: 'hold', fix: ins.fix, phase: 'toFix', inboundCourse: ac.hdg, legTimer: 0 };
        break;
      case 'approach':
        ac.approach = { runway: ins.runway, established: false, onGlideslope: false };
        break;
      case 'handoff':
        ac.handedOff = true;
        if (ac.kind === 'departure') this.stats.departed++;
        break;
    }
  }

  private phraseCtx(ac: Aircraft) {
    const isArrival = ac.kind === 'arrival';
    const airport = isArrival ? airportByCode(this.region, ac.destination) : null;
    return {
      style: this.config.style,
      icaoTransitionAlt: this.region.icaoTransitionAltFt,
      currentAlt: ac.alt,
      towerName: airport ? `${airport.spokenName} tower` : `${this.region.name} centre`,
      towerFreq: airport ? airport.towerFreq : '132.45',
    };
  }

  // ---------------------------------------------------------------- traffic

  private spawnDue(): void {
    while (this.plan.length > 0 && this.plan[0].tick <= this.tick) {
      const p = this.plan[0];
      if (this.spawnBlocked(p)) {
        // Hold the aircraft at the boundary for 30 s rather than spawn into a conflict.
        p.tick += 30 * TICKS_PER_SECOND;
        this.plan.sort((a, b) => a.tick - b.tick);
        continue;
      }
      this.plan.shift();
      this.spawn(p);
    }
  }

  private spawnPosition(p: SpawnPlan): { x: number; y: number; hdg: number } {
    if (p.kind === 'arrival') {
      const fix = fixByName(this.region, p.fix)!;
      const hdg = Math.atan2(-fix.x, -fix.y) / (Math.PI / 180);
      return { x: fix.x, y: fix.y, hdg: (hdg + 360) % 360 };
    }
    const rwy = runwayById(this.region, this.region.departureRunway)!;
    const end = vec(rwy.course, rwy.lengthNm + 0.6);
    return { x: rwy.x + end.x, y: rwy.y + end.y, hdg: rwy.course };
  }

  private spawnBlocked(p: SpawnPlan): boolean {
    const pos = this.spawnPosition(p);
    return this.aircraft.some((a) => a.status === 'active' && dist(a.x, a.y, pos.x, pos.y) < 6 && Math.abs(a.alt - p.alt) < 1500);
  }

  private spawn(p: SpawnPlan): void {
    const pos = this.spawnPosition(p);
    const ias = p.kind === 'arrival' ? p.type.cruiseIas : Math.min(170, p.type.minCleanIas);
    const ac: Aircraft = {
      id: this.nextId++,
      callsign: p.callsign,
      telephony: p.telephony,
      type: p.type,
      kind: p.kind,
      destination: p.destination,
      x: pos.x,
      y: pos.y,
      alt: p.alt,
      hdg: pos.hdg,
      ias: p.alt < 10000 ? Math.min(ias, 250) : ias,
      vs: 0,
      tgtHdg: pos.hdg,
      turnDir: null,
      tgtAlt: p.kind === 'arrival' ? p.alt : 5000,
      assignedSpeed: null,
      nav: { mode: 'heading' },
      approach: null,
      pending: [],
      status: 'active',
      handedOff: false,
      awaitingReply: true,
      lastCallTick: this.tick,
      spawnTick: this.tick,
      trackMiles: 0,
      fuelKg: 0,
    };
    this.aircraft.push(ac);
    this.history.set(ac.id, []);
    this.initialCall(ac, false);
  }

  private initialCall(ac: Aircraft, repeat: boolean): void {
    const facility = this.region.facility;
    const alt = sayAltitude(ac.alt < 1000 ? 1000 : Math.round(ac.alt / 100) * 100, this.config.style, this.region.icaoTransitionAltFt);
    let text: string;
    if (ac.kind === 'arrival') {
      const dest = airportByCode(this.region, ac.destination);
      text = `${facility}, ${ac.telephony}, ${alt}, inbound ${dest.spokenName}`;
    } else {
      text = `${facility}, ${ac.telephony}, passing ${alt} for ${sayAltitude(ac.tgtAlt, this.config.style, this.region.icaoTransitionAltFt)}`;
    }
    if (repeat) text = `${facility}, ${ac.telephony}, how do you read?`;
    this.push('PILOT', text, repeat ? 'warn' : 'info', ac.callsign);
    ac.lastCallTick = this.tick;
    this.interrupt();
  }

  private checkUnanswered(ac: Aircraft): void {
    if (ac.awaitingReply && this.tick - ac.lastCallTick >= REPLY_TIMEOUT_S * TICKS_PER_SECOND) this.initialCall(ac, true);
  }

  private checkBoundary(ac: Aircraft): void {
    if (Math.hypot(ac.x, ac.y) <= this.region.radiusNm) return;
    ac.status = 'exited';
    if (ac.kind === 'departure') {
      if (!ac.handedOff) {
        this.stats.missedHandoffs++;
        this.push('SYSTEM', `${ac.callsign} left the airspace without a handoff`, 'warn', ac.callsign);
      }
    } else {
      this.stats.leftAirspace++;
      this.push('SYSTEM', `${ac.callsign} left the airspace before landing`, 'alert', ac.callsign);
    }
    this.finishAircraft(ac);
  }

  private onAircraftEvent(ac: Aircraft, ev: ReturnType<typeof stepAircraft>[number]): void {
    switch (ev.kind) {
      case 'established':
        this.push('SYSTEM', `${ac.callsign} established on the ${ev.runway} localiser`, 'info', ac.callsign);
        break;
      case 'landed':
        this.stats.landed++;
        this.stats.arrivalTrackMiles += ac.trackMiles;
        this.stats.arrivalTicks += this.tick - ac.spawnTick;
        if (!ac.handedOff) {
          this.stats.missedHandoffs++;
          this.push('SYSTEM', `${ac.callsign} landed ${ev.runway} without a handoff to tower`, 'warn', ac.callsign);
        }
        this.finishAircraft(ac);
        break;
      case 'goAround': {
        this.stats.goArounds++;
        ac.awaitingReply = true;
        ac.lastCallTick = this.tick;
        this.push('PILOT', `${this.region.facility}, ${ac.telephony}, going around, ${ev.reason}`, 'alert', ac.callsign);
        this.interrupt();
        break;
      }
      case 'reachedFix':
        break;
    }
  }

  private finishAircraft(ac: Aircraft): void {
    this.stats.fuelKg += ac.fuelKg;
    this.history.delete(ac.id);
  }

  // ---------------------------------------------------------------- safety

  private active(): Aircraft[] {
    return this.aircraft.filter((a) => a.status === 'active');
  }

  private checkSeparation(): void {
    const acs = this.active();
    const losses = new Set<string>();
    const wake = new Set<string>();
    for (let i = 0; i < acs.length; i++) {
      for (let j = i + 1; j < acs.length; j++) {
        const a = acs[i];
        const b = acs[j];
        const key = pairKey(a, b);
        const lateral = dist(a.x, a.y, b.x, b.y);
        const vertical = Math.abs(a.alt - b.alt);
        const aEst = a.approach?.established;
        const bEst = b.approach?.established;
        if (aEst && bEst && a.approach!.runway !== b.approach!.runway) continue; // simplified parallel ops
        if (aEst && bEst) {
          // Same final: in-trail wake spacing applies.
          const rwy = runwayById(this.region, a.approach!.runway)!;
          const ga = runwayGeometry(rwy, a.x, a.y).along;
          const gb = runwayGeometry(rwy, b.x, b.y).along;
          const [leader, follower] = ga < gb ? [a, b] : [b, a];
          const need = wakeSpacingNm(leader.type.wake, follower.type.wake);
          if (need > SEPARATION_NM && lateral < need && lateral >= SEPARATION_NM) wake.add(key);
        }
        if (lateral < SEPARATION_NM && vertical < SEPARATION_FT) losses.add(key);
      }
    }
    for (const key of losses) {
      if (!this.activeLosses.has(key)) {
        this.stats.losses++;
        this.push('SYSTEM', `Loss of separation: ${this.pairNames(key)}`, 'alert');
        this.interrupt();
      }
    }
    for (const key of wake) {
      if (!this.wakeActive.has(key)) {
        this.stats.wake++;
        this.push('SYSTEM', `Wake spacing below minimum: ${this.pairNames(key)}`, 'warn');
        this.interrupt();
      }
    }
    this.stats.lossTicks += losses.size * TICKS_PER_SECOND;
    this.activeLosses = losses;
    this.wakeActive = wake;
  }

  private pairNames(key: string): string {
    const [x, y] = key.split('-').map(Number);
    const n = (id: number) => this.aircraft.find((a) => a.id === id)?.callsign ?? `#${id}`;
    return `${n(x)} and ${n(y)}`;
  }

  private predictConflicts(): void {
    const acs = this.active();
    const predicted = new Set<string>();
    const proj = (a: Aircraft, t: number) => {
      const gs = tasFromIas(a.ias, a.alt);
      const v = vec(a.hdg, (gs * t) / 3600);
      const dAlt = (a.vs * t) / 60;
      const alt = a.vs > 0 ? Math.min(a.tgtAlt, a.alt + dAlt) : a.vs < 0 ? Math.max(a.tgtAlt, a.alt + dAlt) : a.alt;
      return { x: a.x + v.x, y: a.y + v.y, alt };
    };
    for (let i = 0; i < acs.length; i++) {
      for (let j = i + 1; j < acs.length; j++) {
        const a = acs[i];
        const b = acs[j];
        const key = pairKey(a, b);
        if (this.activeLosses.has(key)) continue;
        if (a.approach?.established && b.approach?.established) continue;
        for (let t = 5; t <= LOOKAHEAD_S; t += 5) {
          const pa = proj(a, t);
          const pb = proj(b, t);
          if (dist(pa.x, pa.y, pb.x, pb.y) < SEPARATION_NM && Math.abs(pa.alt - pb.alt) < SEPARATION_FT) {
            predicted.add(key);
            if (!this.predictedConflicts.has(key)) {
              this.push('SYSTEM', `Conflict alert: ${a.callsign} and ${b.callsign} in about ${t} s`, 'alert');
              this.interrupt();
            }
            break;
          }
        }
      }
    }
    this.predictedConflicts = predicted;
  }

  private checkTerrainAndAirspace(): void {
    const low = new Set<number>();
    const restricted = new Set<number>();
    for (const ac of this.active()) {
      if (!ac.approach?.established && !(ac.kind === 'departure' && ac.alt < 3000 && Math.hypot(ac.x, ac.y) < 6)) {
        for (const s of this.region.mva) {
          if (ac.alt < s.minAltFt - 100 && pointInPolygon(ac.x, ac.y, s.polygon)) {
            low.add(ac.id);
            break;
          }
        }
      }
      for (const r of this.region.restricted) {
        if (ac.alt < r.ceilingFt && dist(ac.x, ac.y, r.x, r.y) < r.radiusNm) restricted.add(ac.id);
      }
    }
    for (const id of low) {
      if (!this.lowAltitude.has(id)) {
        this.stats.lowAlt++;
        const ac = this.aircraft.find((a) => a.id === id)!;
        this.push('SYSTEM', `Low altitude alert: ${ac.callsign} below the minimum vectoring altitude`, 'alert', ac.callsign);
        this.interrupt();
      }
    }
    for (const id of restricted) {
      if (!this.inRestricted.has(id)) {
        this.stats.restricted++;
        const ac = this.aircraft.find((a) => a.id === id)!;
        this.push('SYSTEM', `${ac.callsign} entered restricted area`, 'alert', ac.callsign);
        this.interrupt();
      }
    }
    this.lowAltitude = low;
    this.inRestricted = restricted;
  }

  // ---------------------------------------------------------------- radar

  private sweep(): void {
    const targets: RadarTarget[] = [];
    for (const ac of this.active()) {
      const hist = this.history.get(ac.id) ?? [];
      targets.push({
        id: ac.id,
        callsign: ac.callsign,
        typeCode: ac.type.code,
        wake: ac.type.wake,
        kind: ac.kind,
        destination: ac.destination,
        x: ac.x,
        y: ac.y,
        alt: ac.alt,
        tgtAlt: ac.tgtAlt,
        vs: ac.vs,
        hdg: ac.hdg,
        gs: tasFromIas(ac.ias, ac.alt),
        ias: ac.ias,
        assignedSpeed: ac.assignedSpeed,
        handedOff: ac.handedOff,
        established: !!ac.approach?.established,
        awaitingReply: ac.awaitingReply,
        approachRunway: ac.approach?.runway ?? null,
        gsDeviation: this.glidepathDeviation(ac),
        history: hist.slice(),
      });
      hist.unshift({ x: ac.x, y: ac.y });
      if (hist.length > HISTORY_DOTS) hist.length = HISTORY_DOTS;
      this.history.set(ac.id, hist);
    }
    this.radar = { tick: this.tick, targets };
  }

  private glidepathDeviation(ac: Aircraft): number | null {
    if (!ac.approach) return null;
    const rwy = runwayById(this.region, ac.approach.runway);
    if (!rwy) return null;
    const along = runwayGeometry(rwy, ac.x, ac.y).along;
    if (along < 0) return null;
    return Math.round(ac.alt - glideslopeAlt(rwy, along));
  }

  // ---------------------------------------------------------------- output

  private interrupt(): void {
    this.interrupted = true;
  }

  private push(from: LogFrom, text: string, level: LogLevel, callsign?: string): void {
    this.log.push({ tick: this.tick, from, text, level, callsign });
  }

  debrief(): Debrief {
    const s = this.stats;
    const fuelInFlight = this.active().reduce((sum, a) => sum + a.fuelKg, 0);
    return {
      scenario: this.config.scenario,
      seed: this.config.seed,
      minutes: Math.round(this.now / 60),
      arrivalsLanded: s.landed,
      departuresHandedOff: s.departed,
      separationLosses: s.losses,
      separationLossSeconds: Math.round(s.lossTicks / TICKS_PER_SECOND),
      wakeViolations: s.wake,
      missedHandoffs: s.missedHandoffs,
      goArounds: s.goArounds,
      lowAltitudeAlerts: s.lowAlt,
      restrictedIncursions: s.restricted,
      leftAirspace: s.leftAirspace,
      readbackErrors: this.readbackErrors.length,
      readbackErrorsCaught: this.readbackErrors.filter((e) => e.caught).length,
      avgArrivalTrackMiles: s.landed ? Math.round((s.arrivalTrackMiles / s.landed) * 10) / 10 : null,
      avgArrivalMinutes: s.landed ? Math.round((s.arrivalTicks / s.landed / TICKS_PER_SECOND / 60) * 10) / 10 : null,
      fuelKg: Math.round(s.fuelKg + fuelInFlight),
      commandsIssued: this.commands.length,
    };
  }

  toReplay(): Replay {
    return { version: 1, config: { ...this.config, region: this.region }, commands: this.commands.slice() };
  }

  /** Rebuild a shift from its replay, up to `untilTick` (default: the end). */
  static fromReplay(replay: Replay, untilTick = Infinity): Simulation {
    const sim = new Simulation({ ...replay.config });
    let i = 0;
    while (!sim.finished && sim.tick < untilTick) {
      while (i < replay.commands.length && replay.commands[i].tick === sim.tick) {
        sim.issue(replay.commands[i].line);
        i++;
      }
      sim.step();
    }
    return sim;
  }
}
