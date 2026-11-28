// Clickable controls for the selected aircraft: heading, altitude and speed
// steppers that stage a clearance, plus one-click direct-to, ILS and handoff.
// Everything goes through the same typed command as the command line.
import type { Aircraft } from '../sim/aircraft';
import type { Region } from '../sim/region';

type Key = 'hdg' | 'alt' | 'spd';

interface Staged {
  hdg: number | null;
  hdgDir: 'L' | 'R' | null;
  alt: number | null;
  spd: number | null;
}

export interface ControlsHost {
  region: Region;
  selected(): Aircraft | undefined;
  /** Issue a typed command; returns an error message or null. */
  issue(line: string): string | null;
}

const pad3 = (n: number) => String(n).padStart(3, '0');

function wrapHeading(h: number): number {
  const v = ((Math.round(h) % 360) + 360) % 360;
  return v === 0 ? 360 : v;
}

export class Controls {
  private root: HTMLElement;
  private host: ControlsHost;
  private staged: Staged = { hdg: null, hdgDir: null, alt: null, spd: null };
  private shownId: number | null = null;

  constructor(root: HTMLElement, host: ControlsHost) {
    this.root = root;
    this.host = host;
    root.innerHTML = `
      <div class="ctl-head"><b class="ctl-cs"></b><span class="ctl-state quiet"></span></div>
      ${this.row('hdg', 'HDG', [-10, -5], [5, 10], ['◀10', '◀5'], ['5▶', '10▶'])}
      ${this.row('alt', 'ALT', [-1000, -500], [500, 1000], ['−10', '−5'], ['+5', '+10'])}
      ${this.row('spd', 'SPD', [-20, -10], [10, 20], ['−20', '−10'], ['+10', '+20'])}
      <div class="ctl-actions">
        <button class="ctl-send" title="Send the staged heading, altitude and speed (Enter)">Send</button>
        <button class="ctl-reset" title="Discard staged changes">Reset</button>
      </div>
      <div class="ctl-group"><span class="lbl">DCT</span><div class="ctl-fixes"></div></div>
      <div class="ctl-group"><span class="lbl">CLR</span><div class="ctl-clear"></div></div>`;
    root.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the command line
    root.addEventListener('click', (e) => this.onClick(e));
  }

  private row(key: Key, label: string, down: number[], up: number[], downLbl: string[], upLbl: string[]): string {
    const b = (d: number, l: string) => `<button data-k="${key}" data-d="${d}">${l}</button>`;
    return `<div class="ctl-row" data-row="${key}"><span class="lbl">${label}</span>${b(down[0], downLbl[0])}${b(down[1], downLbl[1])}<span class="val" data-val="${key}"></span>${b(up[0], upLbl[0])}${b(up[1], upLbl[1])}</div>`;
  }

  hasStaged(): boolean {
    return this.staged.hdg !== null || this.staged.alt !== null || this.staged.spd !== null;
  }

  private reset(): void {
    this.staged = { hdg: null, hdgDir: null, alt: null, spd: null };
  }

  /** Call on selection change and periodically; rebuilds only when the aircraft changes. */
  refresh(): void {
    const ac = this.host.selected();
    this.root.hidden = !ac || ac.handedOff;
    if (!ac || ac.handedOff) {
      this.shownId = null;
      this.reset();
      return;
    }
    if (ac.id !== this.shownId) {
      this.shownId = ac.id;
      this.reset();
      this.buildButtons(ac);
    }
    this.root.querySelector('.ctl-cs')!.textContent = ac.callsign;
    const nav = ac.nav.mode === 'direct' ? `DCT ${ac.nav.fix}` : ac.nav.mode === 'hold' ? `HOLD ${ac.nav.fix}` : `HDG ${pad3(wrapHeading(ac.tgtHdg))}`;
    this.root.querySelector('.ctl-state')!.textContent = `${ac.type.code} · ${nav}${ac.approach ? ` · ILS ${ac.approach.runway}` : ''}`;
    this.setVal('hdg', pad3(this.staged.hdg ?? wrapHeading(ac.tgtHdg)), this.staged.hdg !== null);
    this.setVal('alt', pad3(Math.round((this.staged.alt ?? ac.tgtAlt) / 100)), this.staged.alt !== null);
    this.setVal('spd', String(this.staged.spd ?? ac.assignedSpeed ?? Math.round(ac.ias)), this.staged.spd !== null);
    (this.root.querySelector('.ctl-send') as HTMLButtonElement).disabled = !this.hasStaged();
    (this.root.querySelector('.ctl-reset') as HTMLButtonElement).disabled = !this.hasStaged();
  }

  private setVal(key: Key, text: string, staged: boolean): void {
    const el = this.root.querySelector(`[data-val="${key}"]`) as HTMLElement;
    el.textContent = text;
    el.classList.toggle('staged', staged);
  }

  private buildButtons(ac: Aircraft): void {
    const { region } = this.host;
    const fixes = this.root.querySelector('.ctl-fixes')!;
    // Most useful first: a departure's own gate, else approach fixes, then the rest.
    const preferred = ac.kind === 'departure' ? [ac.destination] : ac.destination === 'HOL' ? ['HOLLY'] : ['FERNS', 'GORSE', 'OKAPI', 'ULLER'];
    const names = [...preferred, ...region.fixes.map((f) => f.name).filter((n) => !preferred.includes(n))];
    fixes.innerHTML = names.map((n, i) => `<button data-cmd="DCT ${n}" class="${i < preferred.length ? 'pref' : ''}">${n}</button>`).join('');
    const clear = this.root.querySelector('.ctl-clear')!;
    const runways = ac.kind === 'arrival' ? region.runways.filter((r) => r.airport === ac.destination) : [];
    clear.innerHTML =
      runways.map((r) => `<button data-cmd="ILS ${r.id}">ILS ${r.id}</button>`).join('') +
      `<button data-cmd="SR" title="Resume normal speed">SR</button>` +
      `<button data-cmd="HO" title="Hand off">HO</button>`;
  }

  private onClick(e: Event): void {
    const btn = (e.target as HTMLElement).closest('button');
    if (!btn || btn.disabled) return;
    const ac = this.host.selected();
    if (!ac) return;
    if (btn.classList.contains('ctl-send')) return void this.send();
    if (btn.classList.contains('ctl-reset')) {
      this.reset();
      return this.refresh();
    }
    const cmd = btn.dataset.cmd;
    if (cmd) {
      this.host.issue(`${ac.callsign} ${cmd}`);
      return this.refresh();
    }
    const key = btn.dataset.k as Key | undefined;
    const d = Number(btn.dataset.d);
    if (!key || !d) return;
    if (key === 'hdg') {
      this.staged.hdg = wrapHeading((this.staged.hdg ?? ac.tgtHdg) + d);
      this.staged.hdgDir = d < 0 ? 'L' : 'R';
    } else if (key === 'alt') {
      this.staged.alt = Math.max(1000, Math.min(25000, (this.staged.alt ?? ac.tgtAlt) + d));
    } else {
      this.staged.spd = Math.max(80, Math.min(350, (this.staged.spd ?? ac.assignedSpeed ?? Math.round(ac.ias / 10) * 10) + d));
    }
    this.refresh();
  }

  /** Send staged changes as one transmission. Returns false when nothing was staged. */
  send(): boolean {
    const ac = this.host.selected();
    if (!ac || !this.hasStaged()) return false;
    const parts: string[] = [];
    const s = this.staged;
    if (s.hdg !== null) parts.push(`${s.hdgDir ?? 'H'}${pad3(s.hdg)}`);
    if (s.alt !== null) parts.push(`A${Math.round(s.alt / 100)}`);
    if (s.spd !== null) parts.push(`S${s.spd}`);
    const err = this.host.issue(`${ac.callsign} ${parts.join(' ')}`);
    if (!err) this.reset();
    this.refresh();
    return true;
  }
}
