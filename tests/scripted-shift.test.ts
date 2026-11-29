import { describe, expect, it } from 'vitest';
import { Simulation, TICKS_PER_SECOND } from '../src/sim/sim';
import { dist } from '../src/sim/geo';
import { CALDER, fixByName } from '../src/sim/region';

// A naive scripted controller: no sequencing, just routes everyone home.
// It proves a whole shift runs end to end and that the routes are flyable.
function autopilot(sim: Simulation, handled: Set<string>) {
  for (const ac of sim.aircraft) {
    if (ac.handedOff || ac.pending.length > 0) continue;
    if (ac.kind === 'arrival') {
      if (!handled.has(ac.callsign)) {
        // Calder arrivals route via a feeder fix east of the field so they meet the 27R final at a sensible angle.
        const feeder = ac.y >= 0 ? 'FERNS' : 'GORSE';
        const ok = ac.destination === 'CAL' ? sim.issue(`${ac.callsign} DCT ${feeder} A60 S230`) : sim.issue(`${ac.callsign} DCT HOLLY A40 ILS 33`);
        if (ok.ok) handled.add(ac.callsign);
      } else if (ac.destination === 'CAL' && !ac.approach && ac.nav.mode === 'heading') {
        sim.issue(`${ac.callsign} DCT OKAPI A40 S210 ILS 27R`);
      } else if (ac.approach?.established) {
        sim.issue(`${ac.callsign} HO`);
      }
    } else {
      if (!handled.has(ac.callsign)) {
        if (sim.issue(`${ac.callsign} DCT ${ac.destination} A110`).ok) handled.add(ac.callsign);
      } else {
        const gate = fixByName(sim.region, ac.destination)!;
        if (dist(ac.x, ac.y, gate.x, gate.y) < 8 && ac.alt >= 9800) sim.issue(`${ac.callsign} HO`);
      }
    }
  }
}

describe('scripted shift', () => {
  it('runs a full training shift with landings and handoffs', () => {
    const sim = new Simulation({ seed: 7, scenario: 'training', style: 'FAA', shiftSeconds: 1800, autoSlow: true, region: CALDER });
    const handled = new Set<string>();
    while (!sim.finished) {
      if (sim.tick % (5 * TICKS_PER_SECOND) === 0) autopilot(sim, handled);
      sim.step();
    }
    const d = sim.debrief();
    expect(d.arrivalsLanded + d.departuresHandedOff).toBeGreaterThanOrEqual(3);
    expect(d.leftAirspace).toBe(0);
    expect(d.goArounds).toBe(0);
  });

  it('runs a full standard shift without errors', () => {
    const sim = new Simulation({ seed: 3, scenario: 'standard', style: 'ICAO', shiftSeconds: 1800, autoSlow: true, region: CALDER });
    const handled = new Set<string>();
    while (!sim.finished) {
      if (sim.tick % (5 * TICKS_PER_SECOND) === 0) autopilot(sim, handled);
      sim.step();
    }
    const d = sim.debrief();
    expect(d.arrivalsLanded).toBeGreaterThan(3);
    expect(d.departuresHandedOff).toBeGreaterThan(2);
  });
});
