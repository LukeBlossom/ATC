// Radar scope renderer: Canvas 2D, redrawn every frame from the latest radar
// sweep so targets move in 4-second steps like a real display.
import { glideslopeAlt } from '../sim/aircraft';
import { vec, bearing, normHeading } from '../sim/geo';
import type { Region } from '../sim/region';
import type { RadarTarget, Simulation } from '../sim/sim';

export interface Assists {
  rings: boolean;
  conflicts: boolean;
}

export interface Camera {
  cx: number;
  cy: number;
  /** Pixels per nautical mile. */
  scale: number;
}

interface Palette {
  bg: string;
  ink: string;
  quiet: string;
  faint: string;
  map: string;
  accent: string;
  warn: string;
  alert: string;
}

export interface DragVector {
  fromId: number;
  toX: number;
  toY: number;
}

/** Width of the altitude bar along the scope's left edge, in px. */
export const ALT_BAR_W = 72;
/** Width of the speed bar along the scope's right edge, in px. */
export const SPD_BAR_W = 72;
const SPD_MIN = 120;
const SPD_MAX = 300;
const SPD_STEP = 10;
/** The speed bar's top row: resume normal speed. */
export const SPEED_RESUME = -1;
const ALT_MIN = 1000;
const ALT_MAX = 16000;
const ALT_STEP = 1000;

const FONT = '12px ui-monospace, "SF Mono", Menlo, monospace';
const FONT_BOLD = '600 12px ui-monospace, "SF Mono", Menlo, monospace';

export class Scope {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  camera: Camera = { cx: 0, cy: 0, scale: 8 };
  private palette!: Palette;
  private width = 0;
  private height = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.refreshPalette();
  }

  refreshPalette(): void {
    const s = getComputedStyle(document.documentElement);
    const v = (n: string) => s.getPropertyValue(n).trim();
    this.palette = { bg: v('--bg'), ink: v('--ink'), quiet: v('--quiet'), faint: v('--faint'), map: v('--map'), accent: v('--accent'), warn: v('--warn'), alert: v('--alert') };
  }

  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.width = r.width;
    this.height = r.height;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** Centre of the radar area, right of the altitude bar. */
  private get midX(): number {
    return ALT_BAR_W + (this.width - ALT_BAR_W - SPD_BAR_W) / 2;
  }

  fit(radiusNm: number): void {
    // Leave room for the compass ring and its labels.
    this.camera = { cx: 0, cy: 0, scale: Math.min(this.width - ALT_BAR_W - SPD_BAR_W, this.height) / (2 * (radiusNm + 6)) };
  }

  toScreen(x: number, y: number): [number, number] {
    const c = this.camera;
    return [this.midX + (x - c.cx) * c.scale, this.height / 2 - (y - c.cy) * c.scale];
  }

  toWorld(px: number, py: number): [number, number] {
    const c = this.camera;
    return [c.cx + (px - this.midX) / c.scale, c.cy - (py - this.height / 2) / c.scale];
  }

  // ---------------------------------------------------------------- compass ring

  private compassRadiusNm(region: Region): number {
    return region.radiusNm + 2;
  }

  /** Screen position of the compass dot for a heading. */
  private compassDot(region: Region, hdg: number): [number, number] {
    const p = vec(hdg, this.compassRadiusNm(region));
    return this.toScreen(p.x, p.y);
  }

  /** Heading of the compass dot under a screen point, or null. */
  hitCompass(region: Region, px: number, py: number): number | null {
    for (let h = 10; h <= 360; h += 10) {
      const [dx, dy] = this.compassDot(region, h);
      if (Math.hypot(dx - px, dy - py) <= 10) return h;
    }
    return null;
  }

  private drawCompass(region: Region, armed: boolean, p: Palette): void {
    const { ctx } = this;
    for (let h = 10; h <= 360; h += 10) {
      const [x, y] = this.compassDot(region, h);
      const major = h % 30 === 0;
      ctx.fillStyle = armed ? p.accent : p.ink;
      ctx.globalAlpha = major ? 0.95 : 0.7;
      ctx.beginPath();
      ctx.arc(x, y, major ? 3.5 : 2.5, 0, Math.PI * 2);
      ctx.fill();
      if (major) {
        const lp = vec(h, this.compassRadiusNm(region) + 14 / this.camera.scale);
        const [lx, ly] = this.toScreen(lp.x, lp.y);
        ctx.fillStyle = p.quiet;
        ctx.globalAlpha = 1;
        ctx.textAlign = 'center';
        ctx.fillText(String(h).padStart(3, '0'), lx, ly);
        ctx.textAlign = 'start';
      }
    }
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------- waypoints and runways

  /** Name of the fix under a screen point, or null. */
  hitFix(region: Region, px: number, py: number): string | null {
    let best: string | null = null;
    let bestD = 12;
    for (const f of region.fixes) {
      const [sx, sy] = this.toScreen(f.x, f.y);
      // The label sits to the right of the symbol; count it as part of the target.
      const d = px > sx && px < sx + 7 + f.name.length * 7.5 && Math.abs(py - sy) < 9 ? 0 : Math.hypot(sx - px, sy - py);
      if (d < bestD) {
        bestD = d;
        best = f.name;
      }
    }
    return best;
  }

  /** Text with a background-coloured outline, so map lines and labels underneath don't bleed through. */
  private haloText(text: string, x: number, y: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = this.palette.bg;
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
    ctx.restore();
    ctx.fillText(text, x, y);
  }

  /** Runway whose strip or first 3 NM of final is under a screen point, or null. */
  hitRunway(region: Region, px: number, py: number): string | null {
    let best: string | null = null;
    let bestD = 8;
    for (const r of region.runways) {
      const out = vec(r.course + 180, 3);
      const end = vec(r.course, r.lengthNm);
      const [ax, ay] = this.toScreen(r.x + out.x, r.y + out.y);
      const [bx, by] = this.toScreen(r.x + end.x, r.y + end.y);
      const d = segmentDistance(px, py, ax, ay, bx, by);
      if (d < bestD) {
        bestD = d;
        best = r.id;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- side bars

  /** Vertical position of a value on a side bar. */
  private barY(v: number, min: number, max: number): number {
    const top = 40;
    const bottom = this.height - 28;
    return bottom - ((v - min) / (max - min)) * (bottom - top);
  }

  private nearest(levels: number[], y: (v: number) => number, py: number): number | null {
    let best: number | null = null;
    let bestD = Infinity;
    for (const v of levels) {
      const d = Math.abs(y(v) - py);
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return bestD <= 16 ? best : null;
  }

  private altLevels(): number[] {
    const out: number[] = [];
    for (let a = ALT_MIN; a <= ALT_MAX; a += ALT_STEP) out.push(a);
    return out;
  }

  private spdLevels(): number[] {
    const out: number[] = [];
    for (let v = SPD_MIN; v <= SPD_MAX; v += SPD_STEP) out.push(v);
    return out;
  }

  /** Altitude on the left bar under a screen point, snapped to 1,000 ft, or null. */
  hitAltBar(px: number, py: number): number | null {
    if (px > ALT_BAR_W) return null;
    return this.nearest(this.altLevels(), (v) => this.barY(v, ALT_MIN, ALT_MAX), py);
  }

  /** Speed on the right bar under a screen point (10 kt steps), SPEED_RESUME for the top row, or null. */
  hitSpdBar(px: number, py: number): number | null {
    if (px < this.width - SPD_BAR_W) return null;
    if (Math.abs(py - 18) <= 12) return SPEED_RESUME;
    return this.nearest(this.spdLevels(), (v) => this.barY(v, SPD_MIN, SPD_MAX), py);
  }

  private drawBar(opts: {
    side: 'left' | 'right';
    title: string;
    levels: number[];
    y: (v: number) => number;
    label: (v: number) => string;
    current: number | null;
    target: number | null;
    hover: number | null;
    clampMin: number;
    clampMax: number;
  }, p: Palette): void {
    const { ctx } = this;
    const w = opts.side === 'left' ? ALT_BAR_W : SPD_BAR_W;
    const x0 = opts.side === 'left' ? 0 : this.width - w;
    const inner = opts.side === 'left' ? x0 + w : x0; // edge facing the radar
    const dir = opts.side === 'left' ? -1 : 1; // from the inner edge into the bar
    ctx.fillStyle = p.bg;
    ctx.fillRect(x0, 0, w, this.height);
    ctx.strokeStyle = p.map;
    ctx.beginPath();
    ctx.moveTo(inner + (opts.side === 'left' ? -0.5 : 0.5), 0);
    ctx.lineTo(inner + (opts.side === 'left' ? -0.5 : 0.5), this.height);
    ctx.stroke();
    const textX = opts.side === 'left' ? x0 + 14 : x0 + 22;
    ctx.fillStyle = p.quiet;
    if (opts.side === 'right') {
      // Top row: a box to resume normal speed; the title goes at the foot.
      const hov = opts.hover === SPEED_RESUME;
      ctx.strokeStyle = hov ? p.accent : p.map;
      ctx.strokeRect(x0 + 14, 8, w - 26, 20);
      ctx.fillStyle = hov ? p.accent : p.ink;
      ctx.textAlign = 'center';
      ctx.fillText('SR', x0 + 14 + (w - 26) / 2, 18);
      ctx.fillStyle = p.quiet;
      ctx.fillText(opts.title, x0 + w / 2, this.height - 10);
      ctx.textAlign = 'start';
    } else {
      ctx.fillText(opts.title, textX - 2, 18);
    }
    const armed = opts.current !== null;
    for (const v of opts.levels) {
      const y = opts.y(v);
      const isTarget = opts.target !== null && Math.abs(opts.target - v) < (opts.side === 'left' ? 50 : 5);
      const hovered = opts.hover === v;
      if (isTarget || hovered) {
        ctx.fillStyle = p.accent;
        ctx.globalAlpha = isTarget ? 0.22 : 0.1;
        ctx.fillRect(x0 + 4, y - 9, w - 10, 18);
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = p.map;
      ctx.beginPath();
      ctx.moveTo(inner + dir * 4, y);
      ctx.lineTo(inner + dir * 14, y);
      ctx.stroke();
      ctx.fillStyle = isTarget ? p.accent : armed ? p.ink : p.quiet;
      ctx.font = isTarget ? FONT_BOLD : FONT;
      ctx.fillText(opts.label(v), textX, y);
      ctx.font = FONT;
    }
    if (opts.current !== null) {
      const y = opts.y(Math.max(opts.clampMin, Math.min(opts.clampMax, opts.current)));
      ctx.fillStyle = p.ink;
      ctx.beginPath();
      ctx.moveTo(inner + dir * 2, y);
      ctx.lineTo(inner + dir * 12, y - 6);
      ctx.lineTo(inner + dir * 12, y + 6);
      ctx.closePath();
      ctx.fill();
    }
  }

  zoomAt(px: number, py: number, factor: number): void {
    const [wx, wy] = this.toWorld(px, py);
    this.camera.scale = Math.max(2, Math.min(80, this.camera.scale * factor));
    const [nx, ny] = this.toWorld(px, py);
    this.camera.cx += wx - nx;
    this.camera.cy += wy - ny;
  }

  pan(dxPx: number, dyPx: number): void {
    this.camera.cx -= dxPx / this.camera.scale;
    this.camera.cy += dyPx / this.camera.scale;
  }

  /** Target under a screen point, within 14 px. */
  hit(sim: Simulation, px: number, py: number): RadarTarget | undefined {
    let best: RadarTarget | undefined;
    let bestD = 14;
    for (const t of sim.radar.targets) {
      const [sx, sy] = this.toScreen(t.x, t.y);
      const d = Math.hypot(sx - px, sy - py);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    return best;
  }

  draw(sim: Simulation, selectedId: number | null, assists: Assists, drag: DragVector | null, hoverAlt: number | null = null, hoverSpd: number | null = null): void {
    const { ctx, palette: p } = this;
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';

    this.drawMap(sim.region, assists, p);
    this.drawCompass(sim.region, selectedId !== null, p);

    const conflictIds = new Set<number>();
    const lossIds = new Set<number>();
    for (const k of assists.conflicts ? sim.predictedConflicts : []) k.split('-').forEach((id) => conflictIds.add(Number(id)));
    for (const k of sim.activeLosses) k.split('-').forEach((id) => lossIds.add(Number(id)));
    const alertIds = new Set<number>([...sim.lowAltitude, ...sim.inRestricted]);

    for (const t of sim.radar.targets) {
      const selected = t.id === selectedId;
      let color = t.handedOff ? p.quiet : p.ink;
      if (selected) color = p.accent;
      if (conflictIds.has(t.id)) color = p.warn;
      if (lossIds.has(t.id) || alertIds.has(t.id)) color = p.alert;
      this.drawTarget(t, color, selected, p);
    }

    if (drag) {
      const t = sim.radar.targets.find((x) => x.id === drag.fromId);
      if (t) {
        const [sx, sy] = this.toScreen(t.x, t.y);
        const [wx, wy] = this.toWorld(drag.toX, drag.toY);
        const hdg = Math.round(normHeading(bearing(t.x, t.y, wx, wy)) / 5) * 5 || 360;
        ctx.strokeStyle = p.accent;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(drag.toX, drag.toY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = p.accent;
        ctx.fillText(`H${String(hdg).padStart(3, '0')}`, drag.toX + 10, drag.toY - 10);
      }
    }
    const sel = sim.radar.targets.find((t) => t.id === selectedId);
    this.drawBar({
      side: 'left',
      title: 'ALT',
      levels: this.altLevels(),
      y: (v) => this.barY(v, ALT_MIN, ALT_MAX),
      label: (v) => String(v / 100).padStart(3, '0'),
      current: sel ? sel.alt : null,
      target: sel ? sel.tgtAlt : null,
      hover: hoverAlt,
      clampMin: ALT_MIN - 500,
      clampMax: ALT_MAX + 500,
    }, p);
    this.drawBar({
      side: 'right',
      title: 'SPD',
      levels: this.spdLevels(),
      y: (v) => this.barY(v, SPD_MIN, SPD_MAX),
      label: (v) => String(v),
      current: sel ? sel.ias : null,
      target: sel?.assignedSpeed ?? null,
      hover: hoverSpd,
      clampMin: SPD_MIN - 5,
      clampMax: SPD_MAX + 5,
    }, p);
  }

  private drawMap(region: Region, assists: Assists, p: Palette): void {
    const { ctx } = this;
    const [ox, oy] = this.toScreen(0, 0);

    // Airspace boundary.
    ctx.strokeStyle = p.map;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 5]);
    ctx.beginPath();
    ctx.arc(ox, oy, region.radiusNm * this.camera.scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    if (assists.rings) {
      ctx.strokeStyle = p.map;
      for (let r = 10; r < region.radiusNm; r += 10) {
        ctx.beginPath();
        ctx.arc(ox, oy, r * this.camera.scale, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Minimum vectoring altitude sectors.
    for (const s of region.mva) {
      ctx.strokeStyle = p.map;
      ctx.beginPath();
      s.polygon.forEach(([x, y], i) => {
        const [sx, sy] = this.toScreen(x, y);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.closePath();
      ctx.stroke();
      const cx = s.polygon.reduce((a, q) => a + q[0], 0) / s.polygon.length;
      const cy = s.polygon.reduce((a, q) => a + q[1], 0) / s.polygon.length;
      const [lx, ly] = this.toScreen(cx, cy);
      ctx.fillStyle = p.quiet;
      ctx.globalAlpha = 0.6;
      // Boxed, so MVA figures don't read like the glidepath heights on the finals.
      const mvaText = String(s.minAltFt / 100);
      const w = ctx.measureText(mvaText).width;
      ctx.fillText(mvaText, lx - w / 2, ly);
      ctx.strokeStyle = p.quiet;
      ctx.strokeRect(lx - w / 2 - 4, ly - 8, w + 8, 16);
      ctx.globalAlpha = 1;
    }

    // Restricted areas.
    for (const r of region.restricted) {
      const [sx, sy] = this.toScreen(r.x, r.y);
      ctx.strokeStyle = p.quiet;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.arc(sx, sy, r.radiusNm * this.camera.scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = p.quiet;
      ctx.fillText(`${r.name} ${r.ceilingFt / 100}`, sx - 18, sy);
    }

    // Runways and extended centrelines.
    for (const rwy of region.runways) {
      const far = vec(rwy.course, rwy.lengthNm);
      const [ax, ay] = this.toScreen(rwy.x, rwy.y);
      const [bx, by] = this.toScreen(rwy.x + far.x, rwy.y + far.y);
      ctx.strokeStyle = p.ink;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.lineWidth = 1;
      const out = vec(rwy.course + 180, 15);
      const [ex, ey] = this.toScreen(rwy.x + out.x, rwy.y + out.y);
      ctx.strokeStyle = p.map;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      // Ticks every 5 NM.
      for (let d = 5; d <= 15; d += 5) {
        const pt = vec(rwy.course + 180, d);
        const side = vec(rwy.course + 90, 0.5);
        const [t1x, t1y] = this.toScreen(rwy.x + pt.x + side.x, rwy.y + pt.y + side.y);
        const [t2x, t2y] = this.toScreen(rwy.x + pt.x - side.x, rwy.y + pt.y - side.y);
        ctx.beginPath();
        ctx.moveTo(t1x, t1y);
        ctx.lineTo(t2x, t2y);
        ctx.stroke();
        // Glidepath altitude at this distance, in hundreds of feet, on the outer side of the final.
        // Parallels share the same heights, so only the left one is labelled.
        if (rwy.id.endsWith('R') && region.runways.some((o) => o.airport === rwy.airport && o.id === rwy.id.replace(/R$/, 'L'))) continue;
        const outer = vec(rwy.course + (rwy.id.endsWith('L') ? 90 : -90), 1.4);
        const [gx, gy] = this.toScreen(rwy.x + pt.x + outer.x, rwy.y + pt.y + outer.y);
        ctx.fillStyle = p.quiet;
        ctx.textAlign = 'center';
        ctx.fillText(String(Math.round(glideslopeAlt(rwy, d) / 100)), gx, gy);
        ctx.textAlign = 'start';
      }
      ctx.fillStyle = p.quiet;
      const lbl = vec(rwy.course + 180, 1.2);
      const [lx, ly] = this.toScreen(rwy.x + lbl.x, rwy.y + lbl.y + (rwy.id.endsWith('L') ? -0.6 : 0.6));
      ctx.fillText(rwy.id, lx, ly);
    }

    // Fixes.
    for (const f of region.fixes) {
      const [sx, sy] = this.toScreen(f.x, f.y);
      ctx.strokeStyle = p.ink;
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      ctx.moveTo(sx, sy - 4);
      ctx.lineTo(sx + 4, sy + 3);
      ctx.lineTo(sx - 4, sy + 3);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = p.ink;
      ctx.fillText(f.name, sx + 7, sy + 1);
      ctx.globalAlpha = 1;
    }
  }

  private drawTarget(t: RadarTarget, color: string, selected: boolean, p: Palette): void {
    const { ctx } = this;
    const [sx, sy] = this.toScreen(t.x, t.y);

    // History trail.
    t.history.forEach((h, i) => {
      const [hx, hy] = this.toScreen(h.x, h.y);
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.5 - i * 0.07;
      ctx.fillRect(hx - 1, hy - 1, 2, 2);
    });
    ctx.globalAlpha = 1;

    // Speed and direction line: where the aircraft will be in one minute.
    {
      const ahead = vec(t.hdg, t.gs / 60);
      const [px, py] = this.toScreen(t.x + ahead.x, t.y + ahead.y);
      ctx.strokeStyle = color;
      ctx.lineWidth = selected ? 2 : 1.5;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(px, py);
      ctx.stroke();
      ctx.lineWidth = 1;
    }

    // Target symbol.
    ctx.fillStyle = color;
    if (t.kind === 'arrival') ctx.fillRect(sx - 3, sy - 3, 6, 6);
    else {
      ctx.beginPath();
      ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (selected) {
      ctx.strokeStyle = p.accent;
      ctx.strokeRect(sx - 7, sy - 7, 14, 14);
    }

    // Leader line and data block.
    const bx = sx + 18;
    const by = sy - 26;
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.moveTo(sx + 4, sy - 4);
    ctx.lineTo(bx - 2, by + 8);
    ctx.stroke();
    ctx.globalAlpha = 1;

    const alt = String(Math.round(t.alt / 100)).padStart(3, '0');
    const arrow = t.vs > 100 ? '↑' : t.vs < -100 ? '↓' : ' ';
    // Once on the glidepath the assigned altitude no longer applies, so it is not shown.
    const onGp = t.established && t.gsDeviation !== null && Math.abs(t.gsDeviation) <= 300;
    const tgt = !onGp && Math.abs(t.tgtAlt - t.alt) > 50 ? String(Math.round(t.tgtAlt / 100)).padStart(3, '0') : '';
    const gs = String(Math.round(t.gs / 10)).padStart(2, '0');
    ctx.fillStyle = color;
    ctx.font = FONT_BOLD;
    this.haloText(t.callsign + (t.awaitingReply ? ' *' : ''), bx, by);
    ctx.font = FONT;
    this.haloText(`${alt}${arrow}${tgt} ${gs}`, bx, by + 14);
    const base = t.kind === 'arrival' ? `${t.typeCode}/${t.wake} ` : `${t.typeCode}/${t.wake} >${t.destination}`;
    ctx.fillStyle = selected ? color : p.quiet;
    this.haloText(base, bx, by + 28);
    if (t.kind === 'arrival') {
      const x3 = bx + ctx.measureText(base).width;
      if (t.approachRunway && t.gsDeviation !== null) {
        const dev = deviationLabel(t.gsDeviation);
        ctx.fillStyle = Math.abs(t.gsDeviation) > 300 ? (t.gsDeviation > 0 ? p.warn : p.alert) : t.established ? p.accent : p.quiet;
        this.haloText(`${t.established ? 'LOC' : 'ILS'}${t.approachRunway} ${dev}`, x3, by + 28);
      } else {
        this.haloText(t.destination, x3, by + 28);
      }
    }
  }
}

/** Glidepath deviation in hundreds of feet: "GP" when within 100 ft, else "+7" / "-3". */
export function deviationLabel(ft: number): string {
  const h = Math.round(ft / 100);
  if (h === 0) return 'GP';
  return h > 0 ? `+${h}` : `−${-h}`;
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
