// The selected aircraft's action row: one-click ILS clearances and handoff.
// Headings, altitudes, speeds and direct-to are given on the scope itself.
import type { Aircraft } from '../sim/aircraft';
import type { Region } from '../sim/region';

export interface ControlsHost {
  region: Region;
  selected(): Aircraft | undefined;
  /** Issue a typed command; returns an error message or null. */
  issue(line: string): string | null;
}

export class Controls {
  private root: HTMLElement;
  private host: ControlsHost;
  private shownId: number | null = null;

  constructor(root: HTMLElement, host: ControlsHost) {
    this.root = root;
    this.host = host;
    root.innerHTML = `<b class="ctl-cs"></b><span class="ctl-state quiet"></span><span class="ctl-buttons"></span>`;
    root.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the command line
    root.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button');
      const ac = this.host.selected();
      if (btn?.dataset.cmd && ac) this.host.issue(`${ac.callsign} ${btn.dataset.cmd}`);
      this.refresh();
    });
  }

  refresh(): void {
    const ac = this.host.selected();
    this.root.hidden = !ac || ac.handedOff;
    if (!ac || ac.handedOff) {
      this.shownId = null;
      return;
    }
    if (ac.id !== this.shownId) {
      this.shownId = ac.id;
      const runways = ac.kind === 'arrival' ? this.host.region.runways.filter((r) => r.airport === ac.destination) : [];
      this.root.querySelector('.ctl-buttons')!.innerHTML =
        runways.map((r) => `<button data-cmd="ILS ${r.id}" title="Cleared ILS approach">ILS ${r.id}</button>`).join('') +
        `<button data-cmd="HO" title="Hand off">HO</button>`;
    }
    this.root.querySelector('.ctl-cs')!.textContent = ac.callsign;
    const nav = ac.nav.mode === 'direct' ? `DCT ${ac.nav.fix}` : ac.nav.mode === 'hold' ? `HOLD ${ac.nav.fix}` : `HDG ${String(Math.round(ac.tgtHdg) || 360).padStart(3, '0')}`;
    this.root.querySelector('.ctl-state')!.textContent = `${nav}${ac.approach ? ` · ILS ${ac.approach.runway}` : ''}`;
  }
}
