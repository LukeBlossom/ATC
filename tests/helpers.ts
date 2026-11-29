import type { Aircraft } from '../src/sim/aircraft';
import { typeByCode } from '../src/sim/aircraftTypes';

export function makeAircraft(over: Partial<Aircraft> = {}): Aircraft {
  return {
    id: 1,
    callsign: 'TST1',
    telephony: 'Test one',
    type: typeByCode('NB2'),
    kind: 'arrival',
    destination: 'CAL',
    x: 0,
    y: 0,
    alt: 5000,
    hdg: 90,
    ias: 220,
    vs: 0,
    tgtHdg: 90,
    turnDir: null,
    tgtAlt: 5000,
    assignedSpeed: 220,
    nav: { mode: 'heading' },
    approach: null,
    pending: [],
    status: 'active',
    handedOff: false,
    awaitingReply: false,
    lastCallTick: 0,
    spawnTick: 0,
    trackMiles: 0,
    fuelKg: 0,
    ...over,
  };
}
