// Seeded traffic generation: who appears, where and when.
import { AIRCRAFT_TYPES, type AircraftType } from './aircraftTypes';
import type { Region } from './region';
import { Rng } from './rng';

export type Scenario = 'training' | 'standard' | 'busy';

export interface ScenarioParams {
  label: string;
  /** Seconds between new aircraft at the start and at the end of the shift. */
  intervalStart: number;
  intervalEnd: number;
  maxAircraft: number;
}

export const SCENARIOS: Record<Scenario, ScenarioParams> = {
  training: { label: 'Training shift', intervalStart: 200, intervalEnd: 160, maxAircraft: 6 },
  standard: { label: 'Standard shift', intervalStart: 150, intervalEnd: 75, maxAircraft: 60 },
  busy: { label: 'Busy shift', intervalStart: 100, intervalEnd: 45, maxAircraft: 90 },
};

export interface SpawnPlan {
  tick: number;
  kind: 'arrival' | 'departure';
  callsign: string;
  telephony: string;
  type: AircraftType;
  /** Entry fix for arrivals, exit gate for departures. */
  fix: string;
  /** Arrival destination airport. */
  destination: string;
  alt: number;
}

const AIRLINES = [
  { code: 'NWD', tel: 'Northwind' },
  { code: 'CDR', tel: 'Calder' },
  { code: 'HBR', tel: 'Harbor' },
  { code: 'BFN', tel: 'Bluefin' },
  { code: 'SKL', tel: 'Skylark' },
  { code: 'OPL', tel: 'Opal' },
] as const;

const PHONETIC: Record<string, string> = {
  A: 'Alfa', B: 'Bravo', C: 'Charlie', D: 'Delta', E: 'Echo', F: 'Foxtrot', G: 'Golf', H: 'Hotel', I: 'India',
  J: 'Juliett', K: 'Kilo', L: 'Lima', M: 'Mike', N: 'November', O: 'Oscar', P: 'Papa', Q: 'Quebec', R: 'Romeo',
  S: 'Sierra', T: 'Tango', U: 'Uniform', V: 'Victor', W: 'Whiskey', X: 'X-ray', Y: 'Yankee', Z: 'Zulu',
};
const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];

function speakChars(s: string): string {
  return s
    .split('')
    .map((c) => (c >= '0' && c <= '9' ? DIGIT_WORDS[Number(c)] : PHONETIC[c] ?? c))
    .join(' ');
}

function makeCallsign(rng: Rng, light: boolean, used: Set<string>): { callsign: string; telephony: string } {
  for (;;) {
    let callsign: string;
    let telephony: string;
    if (light) {
      const letters = 'ABCDEFGHJKLMNPRSTUVWXYZ';
      const tail = `${rng.int(1, 9)}${rng.int(0, 9)}${rng.int(0, 9)}${letters[rng.int(0, letters.length - 1)]}${letters[rng.int(0, letters.length - 1)]}`;
      callsign = `N${tail}`;
      telephony = `November ${speakChars(tail)}`;
    } else {
      const airline = rng.pick(AIRLINES);
      const num = String(rng.int(1, 999));
      callsign = `${airline.code}${num}`;
      telephony = `${airline.tel} ${speakChars(num)}`;
    }
    if (!used.has(callsign)) {
      used.add(callsign);
      return { callsign, telephony };
    }
  }
}

export function planTraffic(region: Region, scenario: Scenario, seed: number, shiftSeconds: number, ticksPerSecond: number): SpawnPlan[] {
  const rng = new Rng(seed ^ 0x9e3779b9);
  const p = SCENARIOS[scenario];
  const used = new Set<string>();
  const plan: SpawnPlan[] = [];
  const lastSpawn = shiftSeconds - 240;
  const jets = AIRCRAFT_TYPES.filter((t) => t.code !== 'LP1');
  const light = AIRCRAFT_TYPES.find((t) => t.code === 'LP1')!;
  let t = 5;
  while (t < lastSpawn && plan.length < p.maxAircraft) {
    const kind: SpawnPlan['kind'] = rng.chance(0.6) ? 'arrival' : 'departure';
    if (kind === 'arrival') {
      const isLight = rng.chance(0.12);
      const type = isLight ? light : rng.pick(jets);
      const entry = rng.pick(region.arrivalEntries);
      const alt = isLight ? 7000 : rng.int(entry.minAlt / 1000, entry.maxAlt / 1000) * 1000;
      plan.push({ tick: Math.round(t * ticksPerSecond), kind, type, fix: entry.fix, destination: isLight ? 'HOL' : 'CAL', alt, ...makeCallsign(rng, isLight, used) });
    } else {
      const type = rng.pick(jets);
      const gate = rng.pick(region.departureGates);
      plan.push({ tick: Math.round(t * ticksPerSecond), kind, type, fix: gate, destination: gate, alt: 1200, ...makeCallsign(rng, false, used) });
    }
    const frac = t / shiftSeconds;
    const interval = p.intervalStart + (p.intervalEnd - p.intervalStart) * frac;
    t += interval * rng.range(0.7, 1.3);
  }
  return plan;
}
