import { describe, expect, it } from 'vitest';
import { runwayGeometry, stepAircraft, type StepEnv } from '../src/sim/aircraft';
import { CALDER, runwayById } from '../src/sim/region';
import { makeAircraft } from './helpers';

const env: StepEnv = {
  dt: 0.1,
  fixes: new Map(CALDER.fixes.map((f) => [f.name, f])),
  runways: new Map(CALDER.runways.map((r) => [r.id, r])),
};

function run(ac: ReturnType<typeof makeAircraft>, seconds: number) {
  const events = [];
  for (let i = 0; i < seconds * 10; i++) events.push(...stepAircraft(ac, env));
  return events;
}

describe('flight dynamics', () => {
  it('turns at the standard rate of 3 degrees per second', () => {
    const ac = makeAircraft({ hdg: 90, tgtHdg: 180 });
    run(ac, 10);
    expect(ac.hdg).toBeCloseTo(120, 0);
    run(ac, 30);
    expect(ac.hdg).toBeCloseTo(180, 5);
  });

  it('honours an explicit turn direction the long way round', () => {
    const ac = makeAircraft({ hdg: 90, tgtHdg: 60, turnDir: 'R' });
    run(ac, 5);
    expect(ac.hdg).toBeCloseTo(105, 0);
  });

  it('descends at its type descent rate and levels off at the target', () => {
    const ac = makeAircraft({ alt: 10000, tgtAlt: 6000 });
    run(ac, 60);
    // NB2 descends at 2,000 ft/min.
    expect(ac.alt).toBeGreaterThan(7900);
    expect(ac.alt).toBeLessThan(8100);
    run(ac, 120);
    expect(ac.alt).toBe(6000);
    expect(ac.vs).toBe(0);
  });

  it('slows to 250 kt below 10,000 ft even with no speed assigned', () => {
    const ac = makeAircraft({ alt: 9000, tgtAlt: 9000, ias: 290, assignedSpeed: null });
    run(ac, 60);
    expect(ac.ias).toBeCloseTo(250, 5);
  });

  it('flies direct to a fix and reports reaching it', () => {
    const ac = makeAircraft({ x: 20, y: 0, hdg: 270, tgtHdg: 270, nav: { mode: 'direct', fix: 'OKAPI' } });
    const events = run(ac, 600);
    expect(events).toContainEqual({ kind: 'reachedFix', fix: 'OKAPI' });
  });

  it('captures the localiser, follows the glideslope and lands', () => {
    const rwy = runwayById(CALDER, '27R')!;
    // 14 NM east of the threshold, 2 NM south of the centreline, heading 300 to intercept at 30 degrees.
    const ac = makeAircraft({
      x: rwy.x + 14,
      y: rwy.y - 2,
      alt: 3000,
      tgtAlt: 3000,
      hdg: 300,
      tgtHdg: 300,
      ias: 180,
      assignedSpeed: 180,
      approach: { runway: '27R', established: false, onGlideslope: false },
    });
    const events = run(ac, 900);
    const kinds = events.map((e) => e.kind);
    expect(kinds).toContain('established');
    expect(kinds).toContain('landed');
    expect(ac.status).toBe('landed');
    expect(Math.abs(runwayGeometry(rwy, ac.x, ac.y).cross)).toBeLessThan(0.2);
    expect(ac.ias).toBeLessThan(ac.type.approachIas + 10);
  });

  it('goes around when far too high on short final', () => {
    const rwy = runwayById(CALDER, '27R')!;
    const ac = makeAircraft({
      x: rwy.x + 3,
      y: rwy.y,
      alt: 4000,
      tgtAlt: 4000,
      hdg: 270,
      tgtHdg: 270,
      ias: 150,
      assignedSpeed: null,
      approach: { runway: '27R', established: true, onGlideslope: true },
    });
    const events = run(ac, 120);
    expect(events.map((e) => e.kind)).toContain('goAround');
    expect(ac.approach).toBeNull();
    expect(ac.tgtAlt).toBe(3000);
  });
});
