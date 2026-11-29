// The fictional Calder region. All names, positions and frequencies are invented.

export interface Fix {
  name: string;
  x: number;
  y: number;
}

export interface Runway {
  /** Runway designator, e.g. "27R". */
  id: string;
  airport: string;
  /** Landing threshold position. */
  x: number;
  y: number;
  /** Final approach course (the direction aircraft land towards). */
  course: number;
  lengthNm: number;
  elevationFt: number;
  /** Glideslope angle in degrees. */
  glideslopeDeg: number;
}

export interface Airport {
  code: string;
  name: string;
  spokenName: string;
  towerFreq: string;
}

export interface ArrivalEntry {
  fix: string;
  minAlt: number;
  maxAlt: number;
}

export interface MvaSector {
  name: string;
  minAltFt: number;
  polygon: ReadonlyArray<readonly [number, number]>;
}

export interface RestrictedArea {
  name: string;
  x: number;
  y: number;
  radiusNm: number;
  ceilingFt: number;
}

export interface Region {
  name: string;
  facility: string;
  radiusNm: number;
  /** Transition altitude used by ICAO-style phraseology. */
  icaoTransitionAltFt: number;
  airports: readonly Airport[];
  runways: readonly Runway[];
  fixes: readonly Fix[];
  arrivalEntries: readonly ArrivalEntry[];
  departureGates: readonly string[];
  /** Runway used for departures and the default for arrivals. */
  departureRunway: string;
  /** Departures must reach this altitude before handoff at their gate. */
  gateMinAltFt: number;
  mva: readonly MvaSector[];
  restricted: readonly RestrictedArea[];
}

export const CALDER: Region = {
  name: 'Calder',
  facility: 'Calder Approach',
  radiusNm: 45,
  icaoTransitionAltFt: 6000,
  airports: [
    { code: 'CAL', name: 'Calder International', spokenName: 'Calder', towerFreq: '118.7' },
    { code: 'HOL', name: 'Hollin Field', spokenName: 'Hollin', towerFreq: '120.35' },
  ],
  runways: [
    { id: '27L', airport: 'CAL', x: 1.6, y: -0.5, course: 270, lengthNm: 1.9, elevationFt: 40, glideslopeDeg: 3 },
    { id: '27R', airport: 'CAL', x: 1.6, y: 0.5, course: 270, lengthNm: 2.1, elevationFt: 40, glideslopeDeg: 3 },
    { id: '33', airport: 'HOL', x: -13.2, y: 9.0, course: 330, lengthNm: 0.9, elevationFt: 310, glideslopeDeg: 3 },
  ],
  fixes: [
    // Arrival entry fixes near the boundary.
    { name: 'RAVEN', x: 32, y: 28 },
    { name: 'TALON', x: 34, y: -26 },
    { name: 'MOSSY', x: -26, y: 34 },
    { name: 'DRIFT', x: -31, y: -27 },
    // Departure gates.
    { name: 'KESTR', x: 4, y: 42 },
    { name: 'BRINE', x: 42, y: 6 },
    { name: 'CORAL', x: 2, y: -42 },
    { name: 'WESTA', x: -42, y: 2 },
    // Approach fixes on the 27 finals and around the field.
    { name: 'OKAPI', x: 12.6, y: 0.5 },
    { name: 'ULLER', x: 12.6, y: -0.5 },
    { name: 'FERNS', x: 18, y: 9 },
    { name: 'GORSE', x: 18, y: -9 },
    { name: 'HOLLY', x: -9.2, y: 2.1 },
  ],
  arrivalEntries: [
    { fix: 'RAVEN', minAlt: 11000, maxAlt: 14000 },
    { fix: 'TALON', minAlt: 11000, maxAlt: 14000 },
    { fix: 'MOSSY', minAlt: 12000, maxAlt: 15000 },
    { fix: 'DRIFT', minAlt: 12000, maxAlt: 15000 },
  ],
  departureGates: ['KESTR', 'BRINE', 'CORAL', 'WESTA'],
  departureRunway: '27L',
  gateMinAltFt: 10000,
  mva: [
    { name: 'Calder Hills', minAltFt: 5000, polygon: [[-34, 22], [-24, 22], [-20, 36], [-30, 40]] },
    { name: 'Hollin Ridge', minAltFt: 3500, polygon: [[-27, 0], [-19.5, 0], [-19.5, 18], [-27, 18]] },
    { name: 'Coast', minAltFt: 2000, polygon: [[-6, -20], [45, -20], [45, 20], [-6, 20]] },
  ],
  restricted: [{ name: 'R-401', x: 16, y: -20, radiusNm: 5, ceilingFt: 8000 }],
};

export function fixByName(region: Region, name: string): Fix | undefined {
  return region.fixes.find((f) => f.name === name.toUpperCase());
}

export function runwayById(region: Region, id: string): Runway | undefined {
  return region.runways.find((r) => r.id === id.toUpperCase());
}

export function airportByCode(region: Region, code: string): Airport {
  const a = region.airports.find((p) => p.code === code);
  if (!a) throw new Error(`Unknown airport ${code}`);
  return a;
}
