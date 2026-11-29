import { describe, expect, it } from 'vitest';
import { runwayGeometry } from '../src/sim/aircraft';
import { dist } from '../src/sim/geo';
import { layoutChoice, regionForSeed } from '../src/sim/layout';
import { CALDER, fixByName } from '../src/sim/region';
import { Simulation, TICKS_PER_SECOND } from '../src/sim/sim';

describe('seeded layouts', () => {
  it('gives different seeds different runway layouts', () => {
    const ids = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) ids.add(regionForSeed(seed).runways.map((r) => r.id).join(','));
    expect(ids.size).toBeGreaterThan(10);
  });

  it('is the same for the same seed', () => {
    expect(regionForSeed(1234)).toEqual(regionForSeed(1234));
  });

  it('names runways after their landing course with parallels on the correct side', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = regionForSeed(seed);
      for (const rwy of r.runways) {
        const n = Number(rwy.id.slice(0, 2));
        expect(Math.abs(((n * 10 - rwy.course + 540) % 360) - 180)).toBeLessThanOrEqual(5);
      }
      const [a, b] = r.runways.filter((x) => x.airport === 'CAL');
      const left = a.id.endsWith('L') ? a : b;
      const right = a.id.endsWith('R') ? a : b;
      // Seen from the approach, the right runway lies to the right of the left one.
      expect(runwayGeometry(left, right.x, right.y).cross).toBeGreaterThan(0.5);
    }
  });

  it('keeps approach fixes on the active finals', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = regionForSeed(seed);
      const right = r.runways.find((x) => x.airport === 'CAL' && x.id.endsWith('R'))!;
      const okapi = fixByName(r, 'OKAPI')!;
      const g = runwayGeometry(right, okapi.x, okapi.y);
      expect(g.along).toBeCloseTo(11, 5);
      expect(Math.abs(g.cross)).toBeLessThan(1e-6);
      // Rotation keeps distances: the entry fixes stay inside the airspace.
      for (const e of r.arrivalEntries) {
        const f = fixByName(r, e.fix)!;
        expect(Math.hypot(f.x, f.y)).toBeLessThan(r.radiusNm);
      }
      expect(dist(okapi.x, okapi.y, 0, 0)).toBeLessThan(15);
    }
  });

  it('reverses the landing direction for some seeds', () => {
    const choices = Array.from({ length: 30 }, (_, i) => layoutChoice(i + 1));
    expect(choices.some((c) => c.reversed)).toBe(true);
    expect(choices.some((c) => !c.reversed)).toBe(true);
  });

  it('flies an arrival to a landing on a seeded layout', () => {
    const sim = new Simulation({ seed: 77, scenario: 'training', style: 'FAA', shiftSeconds: 1800, autoSlow: true });
    expect(sim.region).not.toBe(CALDER);
    const right = sim.region.runways.find((x) => x.airport === 'CAL' && x.id.endsWith('R'))!;
    let landed = false;
    let cleared = false;
    while (!sim.finished && !landed) {
      const ac = sim.aircraft.find((a) => a.kind === 'arrival' && a.destination === 'CAL');
      if (ac && !cleared && sim.tick % (5 * TICKS_PER_SECOND) === 0 && ac.pending.length === 0) {
        cleared = sim.issue(`${ac.callsign} DCT OKAPI A40 S210 ILS ${right.id}`).ok;
      }
      if (ac?.approach?.established && !ac.handedOff && ac.pending.length === 0) sim.issue(`${ac.callsign} HO`);
      sim.step();
      landed = sim.debrief().arrivalsLanded > 0;
    }
    expect(landed).toBe(true);
  });
});

describe('approach altitudes', () => {
  it('keeps every glidepath clear of the minimum vectoring altitude from the 8 NM intercept outwards', async () => {
    const { glideslopeAlt } = await import('../src/sim/aircraft');
    const { pointInPolygon, vec } = await import('../src/sim/geo');
    for (let seed = 1; seed <= 60; seed++) {
      const region = regionForSeed(seed);
      for (const rwy of region.runways) {
        for (let d = 8; d <= 15; d += 0.5) {
          const p = vec(rwy.course + 180, d);
          const x = rwy.x + p.x;
          const y = rwy.y + p.y;
          const mva = Math.max(0, ...region.mva.filter((s) => pointInPolygon(x, y, s.polygon)).map((s) => s.minAltFt));
          expect(glideslopeAlt(rwy, d), `seed ${seed} ${rwy.id} at ${d} NM`).toBeGreaterThanOrEqual(mva);
        }
      }
    }
  });

  it('puts each published glidepath height at about 318 ft per NM above the threshold', async () => {
    const { glideslopeAlt } = await import('../src/sim/aircraft');
    for (const rwy of CALDER.runways) {
      expect(Math.round((glideslopeAlt(rwy, 10) - rwy.elevationFt) / 10)).toBe(318);
    }
  });
});
