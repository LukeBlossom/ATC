// Seeded airport layouts: each seed rotates the Calder region and picks the
// landing direction, so runways, approach fixes and entry points change.
import { vec } from './geo';
import { CALDER, type Fix, type Region, type Runway } from './region';
import { Rng } from './rng';

function rotatePoint(x: number, y: number, deg: number): [number, number] {
  // Clockwise rotation, matching headings measured clockwise from north.
  const t = (deg * Math.PI) / 180;
  return [x * Math.cos(t) + y * Math.sin(t), -x * Math.sin(t) + y * Math.cos(t)];
}

function designator(course: number, side: string): string {
  const n = Math.round((((course % 360) + 360) % 360) / 10) || 36;
  return `${String(n).padStart(2, '0')}${side}`;
}

function sideOf(id: string): string {
  const s = id.slice(-1);
  return s === 'L' || s === 'R' || s === 'C' ? s : '';
}

/** A point `along` NM out on the final and `lateral` NM to its right (as the pilot sees it). */
function onFinal(rwy: Runway, along: number, lateral = 0): [number, number] {
  const out = vec(rwy.course + 180, along);
  const side = vec(rwy.course + 90, lateral);
  return [rwy.x + out.x + side.x, rwy.y + out.y + side.y];
}

export interface LayoutChoice {
  rotation: number;
  reversed: boolean;
}

export function layoutChoice(seed: number): LayoutChoice {
  const rng = new Rng(seed ^ 0x5bd1e995);
  return { rotation: rng.int(0, 35) * 10, reversed: rng.chance(0.5) };
}

/**
 * Build the region for a seed. The base map is rotated as a whole, and the
 * landing direction is reversed half the time. Approach fixes are rebuilt from
 * the runways so they always sit on the active finals.
 */
export function regionForSeed(seed: number, base: Region = CALDER): Region {
  const { rotation, reversed } = layoutChoice(seed);
  const rot = (x: number, y: number) => rotatePoint(x, y, rotation);

  const idMap = new Map<string, string>();
  const runways: Runway[] = base.runways.map((r) => {
    const [x, y] = rot(r.x, r.y);
    let course = r.course + rotation;
    let tx = x;
    let ty = y;
    let side = sideOf(r.id);
    if (reversed) {
      // Land from the other end: the threshold moves to the far end and left/right swap.
      const far = vec(course, r.lengthNm);
      tx = x + far.x;
      ty = y + far.y;
      course += 180;
      side = side === 'L' ? 'R' : side === 'R' ? 'L' : side;
    }
    course = ((course % 360) + 360) % 360;
    const id = designator(course, side);
    idMap.set(r.id, id);
    return { ...r, id, x: tx, y: ty, course };
  });

  const fixes: Fix[] = base.fixes.map((f) => {
    const [x, y] = rot(f.x, f.y);
    return { ...f, x, y };
  });
  const setFix = (name: string, p: [number, number]) => {
    const f = fixes.find((q) => q.name === name);
    if (f) [f.x, f.y] = p;
  };
  // Approach fixes for the two parallels at Calder and the single runway at Hollin.
  const calder = runways.filter((r) => r.airport === 'CAL');
  const right = calder.find((r) => r.id.endsWith('R')) ?? calder[0];
  const left = calder.find((r) => r.id.endsWith('L')) ?? calder[0];
  setFix('OKAPI', onFinal(right, 11));
  setFix('ULLER', onFinal(left, 11));
  // Feeders 16.5 NM out, 8.5 NM either side of the parallels' centre.
  const mid: Runway = { ...right, x: (right.x + left.x) / 2, y: (right.y + left.y) / 2 };
  setFix('FERNS', onFinal(mid, 16.5, reversed ? -8.5 : 8.5));
  setFix('GORSE', onFinal(mid, 16.5, reversed ? 8.5 : -8.5));
  const hol = runways.find((r) => r.airport === 'HOL');
  if (hol) setFix('HOLLY', onFinal(hol, 8));

  return {
    ...base,
    runways,
    fixes,
    departureRunway: idMap.get(base.departureRunway) ?? runways[0].id,
    mva: base.mva.map((s) => ({ ...s, polygon: s.polygon.map(([x, y]) => rot(x, y)) })),
    restricted: base.restricted.map((r) => {
      const [x, y] = rot(r.x, r.y);
      return { ...r, x, y };
    }),
  };
}
