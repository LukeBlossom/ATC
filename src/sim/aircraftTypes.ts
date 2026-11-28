// Generic aircraft performance classes. Figures are representative, not any
// specific manufacturer's data.
export type WakeClass = 'L' | 'M' | 'H';

export interface AircraftType {
  code: string;
  name: string;
  wake: WakeClass;
  /** Typical IAS in the terminal area above 10,000 ft. */
  cruiseIas: number;
  /** Final approach speed. */
  approachIas: number;
  /** Slowest clean speed a pilot will accept before the final approach. */
  minCleanIas: number;
  climbFpm: number;
  descentFpm: number;
  accelKtPerS: number;
  decelKtPerS: number;
  fuelKgPerHour: number;
}

export const AIRCRAFT_TYPES: readonly AircraftType[] = [
  { code: 'LP1', name: 'Light piston', wake: 'L', cruiseIas: 140, approachIas: 80, minCleanIas: 90, climbFpm: 700, descentFpm: 700, accelKtPerS: 1, decelKtPerS: 1, fuelKgPerHour: 40 },
  { code: 'TP7', name: 'Regional turboprop', wake: 'M', cruiseIas: 230, approachIas: 115, minCleanIas: 160, climbFpm: 1600, descentFpm: 1500, accelKtPerS: 1.5, decelKtPerS: 1.2, fuelKgPerHour: 650 },
  { code: 'BJ5', name: 'Business jet', wake: 'M', cruiseIas: 280, approachIas: 125, minCleanIas: 170, climbFpm: 3000, descentFpm: 2200, accelKtPerS: 2, decelKtPerS: 1.5, fuelKgPerHour: 900 },
  { code: 'RJ9', name: 'Regional jet', wake: 'M', cruiseIas: 280, approachIas: 135, minCleanIas: 190, climbFpm: 2500, descentFpm: 2000, accelKtPerS: 1.8, decelKtPerS: 1.3, fuelKgPerHour: 1500 },
  { code: 'NB2', name: 'Narrow-body twin', wake: 'M', cruiseIas: 280, approachIas: 140, minCleanIas: 210, climbFpm: 2200, descentFpm: 2000, accelKtPerS: 1.6, decelKtPerS: 1.2, fuelKgPerHour: 2500 },
  { code: 'NB4', name: 'Stretched narrow-body', wake: 'M', cruiseIas: 280, approachIas: 145, minCleanIas: 210, climbFpm: 2000, descentFpm: 1900, accelKtPerS: 1.5, decelKtPerS: 1.1, fuelKgPerHour: 2900 },
  { code: 'WB6', name: 'Wide-body twin', wake: 'H', cruiseIas: 290, approachIas: 150, minCleanIas: 220, climbFpm: 1800, descentFpm: 1800, accelKtPerS: 1.2, decelKtPerS: 1.0, fuelKgPerHour: 6500 },
  { code: 'WB8', name: 'Wide-body quad', wake: 'H', cruiseIas: 290, approachIas: 155, minCleanIas: 230, climbFpm: 1500, descentFpm: 1700, accelKtPerS: 1.1, decelKtPerS: 0.9, fuelKgPerHour: 10500 },
];

export function typeByCode(code: string): AircraftType {
  const t = AIRCRAFT_TYPES.find((a) => a.code === code);
  if (!t) throw new Error(`Unknown aircraft type ${code}`);
  return t;
}

/**
 * Approximate wake turbulence spacing on final, in NM, leader -> follower.
 * Pairs not listed fall back to the 3 NM radar minimum.
 */
export function wakeSpacingNm(leader: WakeClass, follower: WakeClass): number {
  if (leader === 'H') return follower === 'H' ? 4 : follower === 'M' ? 5 : 6;
  if (leader === 'M' && follower === 'L') return 5;
  return 3;
}
