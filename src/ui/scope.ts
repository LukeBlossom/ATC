// Radar scope renderer: Canvas 2D, redrawn every frame from the latest radar
// sweep so targets move in 4-second steps like a real display.
import { glideslopeAlt, runwayGeometry } from '../sim/aircraft';
import { vec, bearing, normHeading } from '../sim/geo';
import { runwayById, type Region, type Runway } from '../sim/region';
import type { RadarTarget, Simulation } from '../sim/sim';

export interface Assists {
  vectors: boolean;
  rings: boolean;
  conflicts: boolean;
  profile: boolean;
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

  fit(radiusNm: number): void {
    this.camera = { cx: 0, cy: 0, scale: Math.min(this.width, this.height) / (2 * (radiusNm + 3)) };
  }

  toScreen(x: number, y: number): [number, number] {
    const c = this.camera;
    return [this.width / 2 + (x - c.cx) * c.scale, this.height / 2 - (y - c.cy) * c.scale];
  }

  toWorld(px: number, py: number): [number, number] {
    const c = this.camera;
    return [c.cx + (px - this.width / 2) / c.scale, c.cy - (py - this.height / 2) / c.scale];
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

  draw(sim: Simulation, selectedId: number | null, assists: Assists, drag: DragVector | null): void {
    const { ctx, palette: p } = this;
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';

    this.drawMap(sim.region, assists, p);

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
      this.drawTarget(t, color, selected, assists, p);
    }

    if (assists.profile) this.drawProfile(sim, selectedId, p);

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
      ctx.fillText(String(s.minAltFt / 100), lx - 8, ly);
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

  /** Side view of one final approach: glidepath, a ±300 ft band and the arrivals on it. */
  private drawProfile(sim: Simulation, selectedId: number | null, p: Palette): void {
    const sel = sim.radar.targets.find((t) => t.id === selectedId);
    let rwy: Runway | undefined;
    if (sel?.approachRunway) rwy = runwayById(sim.region, sel.approachRunway);
    else if (sel?.kind === 'arrival' && sel.destination === 'HOL') rwy = runwayById(sim.region, '33');
    rwy ??= runwayById(sim.region, '27R');
    if (!rwy) return;

    const { ctx } = this;
    const W = 420;
    const H = 190;
    const x0 = this.width - W - 16;
    const y0 = this.height - H - 16;
    const pad = { l: 40, r: 14, t: 26, b: 24 };
    const maxNm = 20;
    const maxFt = 8000;
    const px = (nm: number) => x0 + pad.l + (nm / maxNm) * (W - pad.l - pad.r);
    const py = (ft: number) => y0 + H - pad.b - (ft / maxFt) * (H - pad.t - pad.b);

    ctx.fillStyle = p.bg;
    ctx.globalAlpha = 0.92;
    ctx.fillRect(x0, y0, W, H);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = p.map;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, W - 1, H - 1);

    ctx.fillStyle = p.ink;
    ctx.font = FONT_BOLD;
    ctx.fillText(`Approach profile, runway ${rwy.id}`, x0 + 10, y0 + 14);
    ctx.font = FONT;

    // Grid: altitude every 2,000 ft, distance every 5 NM.
    ctx.strokeStyle = p.faint;
    ctx.fillStyle = p.quiet;
    for (let ft = 0; ft <= maxFt; ft += 2000) {
      ctx.beginPath();
      ctx.moveTo(px(0), py(ft));
      ctx.lineTo(px(maxNm), py(ft));
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(String(ft / 100).padStart(2, '0'), px(0) - 6, py(ft));
    }
    ctx.textAlign = 'center';
    for (let nm = 0; nm <= maxNm; nm += 5) {
      ctx.fillText(nm === 0 ? 'THR' : `${nm} NM`, px(nm), y0 + H - 10);
    }
    ctx.textAlign = 'start';

    // Glidepath with a ±300 ft tolerance band.
    ctx.fillStyle = p.accent;
    ctx.globalAlpha = 0.12;
    ctx.beginPath();
    ctx.moveTo(px(0), py(glideslopeAlt(rwy, 0) + 300));
    ctx.lineTo(px(maxNm), py(Math.min(maxFt, glideslopeAlt(rwy, maxNm) + 300)));
    ctx.lineTo(px(maxNm), py(glideslopeAlt(rwy, maxNm) - 300));
    ctx.lineTo(px(0), py(Math.max(0, glideslopeAlt(rwy, 0) - 300)));
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px(0), py(glideslopeAlt(rwy, 0)));
    ctx.lineTo(px(maxNm), py(glideslopeAlt(rwy, maxNm)));
    ctx.stroke();
    ctx.lineWidth = 1;

    // Arrivals on or near this final.
    for (const t of sim.radar.targets) {
      if (t.kind !== 'arrival') continue;
      const g = runwayGeometry(rwy, t.x, t.y);
      const onThis = t.approachRunway === rwy.id || t.id === selectedId;
      if (!onThis && !(g.along > 0 && g.along < maxNm && Math.abs(g.cross) < 3)) continue;
      if (g.along < 0 || g.along > maxNm || t.alt > maxFt) continue;
      const dev = t.alt - glideslopeAlt(rwy, g.along);
      const color = t.id === selectedId ? p.accent : Math.abs(dev) > 300 ? (dev > 0 ? p.warn : p.alert) : p.ink;
      const ax = px(g.along);
      const ay = py(t.alt);
      ctx.fillStyle = color;
      ctx.fillRect(ax - 3, ay - 3, 6, 6);
      ctx.fillText(`${t.callsign} ${deviationLabel(dev)}`, ax + 6, ay - 8);
    }
  }

  private drawTarget(t: RadarTarget, color: string, selected: boolean, assists: Assists, p: Palette): void {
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

    // Predicted track, one minute ahead.
    if (assists.vectors || selected) {
      const ahead = vec(t.hdg, t.gs / 60);
      const [px, py] = this.toScreen(t.x + ahead.x, t.y + ahead.y);
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(px, py);
      ctx.stroke();
      ctx.globalAlpha = 1;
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
    ctx.fillText(t.callsign + (t.awaitingReply ? ' *' : ''), bx, by);
    ctx.font = FONT;
    ctx.fillText(`${alt}${arrow}${tgt} ${gs}`, bx, by + 14);
    const base = t.kind === 'arrival' ? `${t.typeCode}/${t.wake} ` : `${t.typeCode}/${t.wake} >${t.destination}`;
    ctx.fillStyle = selected ? color : p.quiet;
    ctx.fillText(base, bx, by + 28);
    if (t.kind === 'arrival') {
      const x3 = bx + ctx.measureText(base).width;
      if (t.approachRunway && t.gsDeviation !== null) {
        const dev = deviationLabel(t.gsDeviation);
        ctx.fillStyle = Math.abs(t.gsDeviation) > 300 ? (t.gsDeviation > 0 ? p.warn : p.alert) : t.established ? p.accent : p.quiet;
        ctx.fillText(`${t.established ? 'LOC' : 'ILS'}${t.approachRunway} ${dev}`, x3, by + 28);
      } else {
        ctx.fillText(t.destination, x3, by + 28);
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
