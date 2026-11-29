// Geometry helpers. The world uses nautical miles on a flat plane:
// x grows east, y grows north, origin at the main airport's reference point.
// Headings are degrees clockwise from north (no magnetic variation in the MVP).

export const DEG = Math.PI / 180;

export function normHeading(h: number): number {
  return ((h % 360) + 360) % 360;
}

/** Signed shortest turn from one heading to another, in (-180, 180]. */
export function headingDiff(from: number, to: number): number {
  let d = normHeading(to) - normHeading(from);
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

export function bearing(x1: number, y1: number, x2: number, y2: number): number {
  return normHeading(Math.atan2(x2 - x1, y2 - y1) / DEG);
}

export function dist(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x2 - x1, y2 - y1);
}

export function vec(heading: number, len: number): { x: number; y: number } {
  return { x: Math.sin(heading * DEG) * len, y: Math.cos(heading * DEG) * len };
}

export function pointInPolygon(x: number, y: number, poly: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** True airspeed from indicated: about +2% per 1,000 ft. Good enough below FL200. */
export function tasFromIas(ias: number, altFt: number): number {
  return ias * (1 + (0.02 * altFt) / 1000);
}
