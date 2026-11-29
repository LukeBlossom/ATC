import { describe, expect, it } from 'vitest';
import { Simulation, TICKS_PER_SECOND, type SimConfig } from '../src/sim/sim';
import { CALDER } from '../src/sim/region';
import { makeAircraft } from './helpers';

const base: SimConfig = { seed: 42, scenario: 'standard', style: 'FAA', shiftSeconds: 1800, autoSlow: true, region: CALDER };

function runSeconds(sim: Simulation, s: number) {
  for (let i = 0; i < s * TICKS_PER_SECOND; i++) sim.step();
}

describe('Simulation', () => {
  it('spawns traffic that calls in on frequency', () => {
    const sim = new Simulation(base);
    runSeconds(sim, 10);
    expect(sim.aircraft.length).toBeGreaterThan(0);
    expect(sim.log.some((l) => l.from === 'PILOT')).toBe(true);
  });

  it('executes a command after a pilot delay of 2 to 6 seconds and reads it back', () => {
    const sim = new Simulation(base);
    runSeconds(sim, 10);
    const ac = sim.aircraft[0];
    const r = sim.issue(`${ac.callsign} H180 S230`);
    expect(r.ok).toBe(true);
    runSeconds(sim, 1.5);
    expect(ac.tgtHdg).not.toBe(180);
    runSeconds(sim, 5);
    expect(ac.tgtHdg).toBe(180);
    expect(ac.assignedSpeed).toBe(230);
    const last = sim.log.filter((l) => l.from === 'PILOT').at(-1)!;
    expect(last.text).toContain('heading one eight zero');
    expect(last.text).toContain(ac.telephony);
  });

  it('uses ICAO phraseology when selected', () => {
    const sim = new Simulation({ ...base, style: 'ICAO' });
    runSeconds(sim, 10);
    const ac = sim.aircraft[0];
    sim.issue(`${ac.callsign} A80`);
    const atc = sim.log.filter((l) => l.from === 'ATC').at(-1)!;
    expect(atc.text).toMatch(/flight level zero eight zero/);
  });

  it('refuses an approach to the wrong airport and an early handoff', () => {
    const sim = new Simulation(base);
    runSeconds(sim, 400);
    const arr = sim.aircraft.find((a) => a.kind === 'arrival' && a.destination === 'CAL')!;
    expect(sim.issue(`${arr.callsign} ILS 33`)).toMatchObject({ ok: false });
    expect(sim.issue(`${arr.callsign} HO`)).toMatchObject({ ok: false });
  });

  it('detects a loss of separation and predicts it first', () => {
    const sim = new Simulation({ ...base, scenario: 'training', seed: 1 });
    sim.aircraft = [
      makeAircraft({ id: 100, callsign: 'AAA1', x: -8, y: 0, hdg: 90, tgtHdg: 90, alt: 6000, tgtAlt: 6000 }),
      makeAircraft({ id: 101, callsign: 'BBB2', x: 8, y: 0, hdg: 270, tgtHdg: 270, alt: 6000, tgtAlt: 6000 }),
    ];
    runSeconds(sim, 2);
    expect(sim.predictedConflicts.size).toBe(1);
    runSeconds(sim, 120);
    expect(sim.debrief().separationLosses).toBe(1);
  });

  it('drops from 16x to 1x when a new aircraft calls in', () => {
    const sim = new Simulation(base);
    sim.setSpeed(16);
    for (let i = 0; i < 10; i++) sim.advance(0.1);
    expect(sim.aircraft.length).toBeGreaterThan(0);
    expect(sim.speed).toBe(1);
  });

  it('keeps 16x when auto-slow is off', () => {
    const sim = new Simulation({ ...base, autoSlow: false });
    sim.setSpeed(16);
    for (let i = 0; i < 10; i++) sim.advance(0.1);
    expect(sim.aircraft.length).toBeGreaterThan(0);
    expect(sim.speed).toBe(16);
  });

  it('produces the same state at any time-acceleration setting', () => {
    const slow = new Simulation({ ...base, autoSlow: false });
    const fast = new Simulation({ ...base, autoSlow: false });
    fast.setSpeed(16);
    for (let i = 0; i < 40; i++) fast.advance(0.1);
    expect(fast.tick).toBeGreaterThan(600);
    while (slow.tick < fast.tick) slow.advance(0.1);
    while (slow.tick > fast.tick) fast.step();
    expect(fast.tick).toBe(slow.tick);
    expect(JSON.stringify(fast.aircraft)).toBe(JSON.stringify(slow.aircraft));
  });

  it('replays a shift exactly from its seed and command log', () => {
    const sim = new Simulation(base);
    runSeconds(sim, 20);
    const first = sim.aircraft[0];
    sim.issue(`${first.callsign} L200 A60`);
    runSeconds(sim, 300);
    for (const ac of sim.aircraft.slice(0, 3)) sim.issue(`${ac.callsign} S220`);
    runSeconds(sim, 200);
    const replay = JSON.parse(JSON.stringify(sim.toReplay()));
    const again = Simulation.fromReplay(replay, sim.tick);
    expect(again.tick).toBe(sim.tick);
    expect(JSON.stringify(again.aircraft)).toBe(JSON.stringify(sim.aircraft));
    expect(again.debrief()).toEqual(sim.debrief());
  });

  it('finishes the shift and produces a debrief', () => {
    const sim = new Simulation({ ...base, shiftSeconds: 600 });
    runSeconds(sim, 610);
    expect(sim.finished).toBe(true);
    const d = sim.debrief();
    expect(d.minutes).toBe(10);
    expect(d.fuelKg).toBeGreaterThan(0);
  });
});

describe('approach cues', () => {
  it('reports glidepath deviation for an aircraft cleared for the ILS', () => {
    const sim = new Simulation({ ...base, scenario: 'training' });
    // 10 NM final for 27R is about 3,200 ft on a 3 degree path; this one is 800 ft high.
    sim.aircraft = [
      makeAircraft({ id: 50, callsign: 'GSX1', x: 11.6, y: 0.5, hdg: 270, tgtHdg: 270, alt: 4000, tgtAlt: 4000, approach: { runway: '27R', established: false, onGlideslope: false } }),
    ];
    runSeconds(sim, 4);
    const t = sim.radar.targets.find((x) => x.callsign === 'GSX1')!;
    expect(t.approachRunway).toBe('27R');
    expect(t.gsDeviation).toBeGreaterThan(600);
    expect(t.gsDeviation).toBeLessThan(900);
  });
});

describe('ending a shift early', () => {
  it('stops the sim and still produces a debrief', () => {
    const sim = new Simulation(base);
    runSeconds(sim, 90);
    sim.endShift();
    const tick = sim.tick;
    runSeconds(sim, 5);
    expect(sim.finished).toBe(true);
    expect(sim.tick).toBe(tick);
    expect(sim.debrief().minutes).toBe(2);
  });
});

describe('pilot response order', () => {
  it('carries out successive calls in the order they were given', () => {
    const sim = new Simulation(base);
    runSeconds(sim, 10);
    const ac = sim.aircraft[0];
    sim.issue(`${ac.callsign} S220`);
    sim.issue(`${ac.callsign} SR`);
    sim.issue(`${ac.callsign} S250`);
    const ticks = ac.pending.map((p) => p.executeTick);
    expect(ticks).toEqual([...ticks].sort((a, b) => a - b));
    expect(new Set(ticks).size).toBe(3);
    runSeconds(sim, 20);
    expect(ac.assignedSpeed).toBe(250);
  });
});
