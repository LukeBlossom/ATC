import { Simulation, SPEEDS, TICKS_PER_SECOND, type LogEntry, type Speed } from './sim/sim';
import { SCENARIOS, type Scenario } from './sim/traffic';
import { Controls } from './ui/controls';
import { ALT_BAR_W, Scope, SPD_BAR_W, SPEED_RESUME, type DragVector } from './ui/scope';
import { loadSettings, saveSettings, saveShift, type Settings } from './ui/settings';
import { bearing, normHeading } from './sim/geo';

const SHIFT_SECONDS = 30 * 60;
const SHIFT_START_HOUR = 14;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const settings: Settings = loadSettings();
const scope = new Scope($<HTMLCanvasElement>('scope'));
let sim = newSim();
let selectedId: number | null = null;
let drag: DragVector | null = null;
let assistsUsed = new Set<string>();
let renderedLogCount = 0;
let lastPanelUpdate = 0;
let lastSpeed: Speed = sim.speed;
const history: string[] = [];

/** What a clause sets, so a later click of the same kind replaces it. */
function clauseKind(clause: string): string {
  const head = clause.split(' ')[0];
  if (/^([HTLR]\d{1,3}|DCT|HOLD)$/.test(head)) return 'lateral';
  if (/^[ACD]\d{1,3}$/.test(head)) return 'alt';
  if (/^(S\d{2,3}|SR)$/.test(head)) return 'speed';
  if (/^(ILS|I\d{2}[LRC]?)$/.test(head)) return 'approach';
  return head;
}

/**
 * Write a clicked instruction into the command line (nothing is sent until
 * Enter). Clicks for the same aircraft build one transmission; a second click
 * of the same kind replaces the first.
 */
function composeClick(callsign: string, clause: string): void {
  const tokens = cmd.value.trim().toUpperCase().split(/\s+/).filter(Boolean);
  let clauses: string[] = [];
  if (tokens[0] === callsign) {
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if ((tok === 'DCT' || tok === 'HOLD' || tok === 'ILS') && tokens[i + 1]) clauses.push(`${tok} ${tokens[++i]}`);
      else clauses.push(tok);
    }
  }
  const kind = clauseKind(clause);
  clauses = clauses.filter((c) => clauseKind(c) !== kind);
  clauses.push(clause);
  cmd.value = `${callsign} ${clauses.join(' ')}`;
  $('cmd-error').textContent = '';
  historyIdx = -1;
  cmd.focus();
  cmd.setSelectionRange(cmd.value.length, cmd.value.length);
}

/** Click handler: `line` is "CALLSIGN CLAUSE". */
function issueClick(line: string): null {
  const i = line.indexOf(' ');
  composeClick(line.slice(0, i), line.slice(i + 1));
  return null;
}

const controls = new Controls($('controls'), {
  get region() {
    return sim.region;
  },
  selected: () => sim.aircraft.find((a) => a.id === selectedId),
  issue: issueClick,
});
let historyIdx = -1;

function newSim(): Simulation {
  const seed = Math.floor(Math.random() * 2 ** 31);
  return new Simulation({ seed, scenario: settings.scenario, style: settings.style, shiftSeconds: SHIFT_SECONDS, autoSlow: settings.autoSlow });
}

function startShift(): void {
  sim = newSim();
  selectedId = null;
  renderedLogCount = 0;
  $('log').innerHTML = '';
  assistsUsed = new Set();
  noteAssists();
  const cal = sim.region.runways.filter((r) => r.airport === 'CAL').map((r) => r.id);
  document.querySelector('.facility')!.textContent = `${sim.region.facility} · RWY ${cal.join('/')}`;
  scope.fit(sim.region.radiusNm);
  // The training shift opens with the help panel shown.
  setHelp(settings.scenario === 'training');
}

function setHelp(show: boolean): void {
  $('help-panel').hidden = !show;
  $('help-btn').classList.toggle('on', show);
}

function toggleHelp(): void {
  setHelp($('help-panel').hidden);
}

function applyTheme(): void {
  document.documentElement.dataset.theme = settings.theme;
  scope.refreshPalette();
}

function noteAssists(): void {
  for (const [k, v] of Object.entries(settings.assists)) if (v) assistsUsed.add(k);
}

// ------------------------------------------------------------------ speeds

function renderSpeeds(): void {
  const box = $('speeds');
  box.innerHTML = '';
  const pause = document.createElement('button');
  pause.className = 'pause-btn';
  pause.textContent = sim.speed === 0 ? 'Paused' : 'Pause';
  pause.title = 'Pause menu: resume, end shift, quit';
  if (sim.speed === 0) pause.classList.add('on');
  pause.addEventListener('click', openPauseMenu);
  box.appendChild(pause);
  for (const s of SPEEDS) {
    if (s === 0) continue;
    const b = document.createElement('button');
    b.textContent = `${s}x`;
    b.title = `${s}x speed`;
    if (s === sim.speed) b.classList.add('on');
    b.addEventListener('click', () => setSpeed(s));
    box.appendChild(b);
  }
}

let speedBeforePause: Speed = 1;

function openPauseMenu(): void {
  if (sim.speed !== 0) speedBeforePause = sim.speed;
  setSpeed(0);
  const left = Math.max(0, SHIFT_SECONDS - sim.now);
  $('pause-info').textContent = `${SCENARIOS[sim.config.scenario].label} · ${fmtClock(sim.now)} · ${Math.ceil(left / 60)} min left · ${sim.aircraft.length} aircraft on frequency`;
  const dlg = $<HTMLDialogElement>('pause');
  dlg.returnValue = '';
  dlg.showModal();
}

async function quitApp(): Promise<void> {
  if ('__TAURI_INTERNALS__' in window) {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().close();
  } else {
    window.close();
  }
}

function setSpeed(s: Speed): void {
  sim.setSpeed(s);
  lastSpeed = s;
  renderSpeeds();
}

function stepSpeed(dir: 1 | -1): void {
  const i = SPEEDS.indexOf(sim.speed);
  setSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + dir))]);
}

// ------------------------------------------------------------------ panels

function fmtClock(seconds: number): string {
  const t = SHIFT_START_HOUR * 3600 + Math.floor(seconds);
  const h = Math.floor(t / 3600) % 24;
  const m = Math.floor(t / 60) % 60;
  const s = t % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

function fmtStamp(tick: number): string {
  return fmtClock(tick / TICKS_PER_SECOND).slice(3);
}

function selectedCallsign(): string | undefined {
  return sim.aircraft.find((a) => a.id === selectedId)?.callsign;
}

function renderStrips(): void {
  const box = $('strips');
  const alertIds = new Set<number>([...sim.lowAltitude, ...sim.inRestricted]);
  for (const k of sim.activeLosses) k.split('-').forEach((id) => alertIds.add(Number(id)));
  const acs = sim.aircraft.slice().sort((a, b) => Number(b.awaitingReply) - Number(a.awaitingReply) || a.spawnTick - b.spawnTick);
  box.innerHTML = '';
  for (const ac of acs) {
    const row = document.createElement('div');
    row.className = 'strip';
    if (ac.id === selectedId) row.classList.add('sel');
    if (ac.awaitingReply) row.classList.add('calling');
    if (alertIds.has(ac.id)) row.classList.add('alert');
    if (ac.handedOff) row.classList.add('done');
    const onGp = ac.approach?.onGlideslope;
    const alt = `${Math.round(ac.alt / 100)}${onGp ? ' ↓GP' : Math.abs(ac.tgtAlt - ac.alt) > 50 ? (ac.tgtAlt > ac.alt ? ' ↑' : ' ↓') + Math.round(ac.tgtAlt / 100) : ''}`;
    const nav = ac.nav.mode === 'direct' ? `DCT ${ac.nav.fix}` : ac.nav.mode === 'hold' ? `HOLD ${ac.nav.fix}` : `HDG ${String(Math.round(ac.tgtHdg) || 360).padStart(3, '0')}`;
    const app = ac.approach ? (ac.approach.established ? `LOC ${ac.approach.runway}` : `ILS ${ac.approach.runway}`) : '';
    const spd = `${Math.round(ac.ias)} kt${ac.assignedSpeed ? ` (S${ac.assignedSpeed})` : ''}`;
    const state = ac.handedOff ? 'handed off' : ac.awaitingReply ? 'calling' : '';
    row.innerHTML =
      `<span class="dir">${ac.kind === 'arrival' ? '↓' : '↑'}</span>` +
      `<span class="cs">${ac.callsign}</span>` +
      `<span class="alt">${alt}</span>` +
      `<span></span>` +
      `<span class="detail">${ac.type.code}/${ac.type.wake} · ${ac.kind === 'arrival' ? 'to ' + ac.destination : 'via ' + ac.destination} · ${nav}${app ? ' · ' + app : ''}</span>` +
      `<span class="detail right">${spd}${state ? ' · ' + state : ''}</span>`;
    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      select(ac.id);
    });
    box.appendChild(row);
  }
}

function renderLog(): void {
  const box = $('log');
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
  const fresh: LogEntry[] = sim.log.slice(renderedLogCount);
  renderedLogCount = sim.log.length;
  for (const e of fresh) {
    const p = document.createElement('p');
    p.className = `msg ${e.from} ${e.level}`;
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = fmtStamp(e.tick);
    p.append(t, e.text);
    if (e.callsign) p.addEventListener('click', () => {
      const ac = sim.aircraft.find((a) => a.callsign === e.callsign);
      if (ac) select(ac.id);
    });
    box.appendChild(p);
  }
  while (box.childElementCount > 300) box.firstElementChild!.remove();
  if (fresh.length && atBottom) box.scrollTop = box.scrollHeight;
}

function renderHeader(): void {
  $('clock').textContent = fmtClock(sim.now);
  const left = Math.max(0, SHIFT_SECONDS - sim.now);
  $('remaining').textContent = `${Math.ceil(left / 60)} min left`;
  if (sim.speed !== lastSpeed) {
    // The sim dropped to 1x by itself: flash the control so the player notices.
    lastSpeed = sim.speed;
    renderSpeeds();
    const box = $('speeds');
    box.classList.remove('dropped');
    void box.offsetWidth;
    box.classList.add('dropped');
  }
  const cs = selectedCallsign();
  $('cmd-target').textContent = cs ? `Selected: ${cs}. Type instructions, or a callsign first.` : 'No aircraft selected.';
}

function select(id: number | null): void {
  selectedId = id;
  renderStrips();
  controls.refresh();
  $<HTMLInputElement>('cmd').focus();
}

// ------------------------------------------------------------------ debrief

let debriefShown = false;
function showDebrief(): void {
  if (debriefShown) return;
  debriefShown = true;
  const d = sim.debrief();
  saveShift({ at: new Date().toISOString(), debrief: d, replay: sim.toReplay(), assists: [...assistsUsed] });
  const rows: [string, string | number, boolean?][] = [
    ['Shift', `${SCENARIOS[d.scenario].label}, ${d.minutes} min, seed ${d.seed}`],
    ['Arrivals landed', d.arrivalsLanded],
    ['Departures handed off', d.departuresHandedOff],
    ['Losses of separation', `${d.separationLosses} (${d.separationLossSeconds} s)`, d.separationLosses > 0],
    ['Wake spacing below minimum', d.wakeViolations, d.wakeViolations > 0],
    ['Missed handoffs', d.missedHandoffs, d.missedHandoffs > 0],
    ['Go-arounds', d.goArounds, d.goArounds > 0],
    ['Low altitude alerts', d.lowAltitudeAlerts, d.lowAltitudeAlerts > 0],
    ['Restricted area incursions', d.restrictedIncursions, d.restrictedIncursions > 0],
    ['Arrivals that left the airspace', d.leftAirspace, d.leftAirspace > 0],
    ['Wrong readbacks caught', `${d.readbackErrorsCaught} of ${d.readbackErrors}`, d.readbackErrorsCaught < d.readbackErrors],
    ['Average arrival track miles', d.avgArrivalTrackMiles ?? 'n/a'],
    ['Average arrival time in airspace', d.avgArrivalMinutes === null ? 'n/a' : `${d.avgArrivalMinutes} min`],
    ['Fuel burned in your airspace', `${d.fuelKg.toLocaleString()} kg`],
    ['Commands issued', d.commandsIssued],
    ['Assists used', assistsUsed.size ? [...assistsUsed].join(', ') : 'none'],
  ];
  $('debrief-body').innerHTML =
    '<div class="stats">' + rows.map(([k, v, bad]) => `<span>${k}</span><span class="${bad ? 'bad' : ''}">${v}</span>`).join('') + '</div>';
  $<HTMLDialogElement>('debrief').showModal();
}

// ------------------------------------------------------------------ input

const cmd = $<HTMLInputElement>('cmd');

$('cmd-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const line = cmd.value.trim();
  if (!line) return;
  const r = sim.issue(line, selectedCallsign());
  if (r.ok) {
    history.unshift(line);
    historyIdx = -1;
    cmd.value = '';
    $('cmd-error').textContent = '';
    const ac = sim.aircraft.find((a) => a.callsign === r.callsign);
    if (ac) selectedId = ac.id;
    renderStrips();
  } else {
    $('cmd-error').textContent = r.error;
  }
});

cmd.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp' && history.length) {
    historyIdx = Math.min(history.length - 1, historyIdx + 1);
    cmd.value = history[historyIdx];
    e.preventDefault();
    return;
  }
  if (e.key === 'ArrowDown') {
    historyIdx = Math.max(-1, historyIdx - 1);
    cmd.value = historyIdx >= 0 ? history[historyIdx] : '';
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape' && !$('help-panel').hidden && cmd.value === '') {
    setHelp(false);
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape') {
    // Esc clears the line, then the selection, then opens the pause menu.
    if (cmd.value === '' && selectedId === null) {
      // Open after this key event, or the same Esc would close the dialog straight away.
      e.preventDefault();
      setTimeout(openPauseMenu, 0);
    }
    cmd.value = '';
    $('cmd-error').textContent = '';
    select(null);
    return;
  }
  if (cmd.value !== '') return;
  if (e.key === ' ') {
    setSpeed(sim.speed === 0 ? 1 : 0);
    e.preventDefault();
  } else if (e.key === '+' || e.key === '=') {
    stepSpeed(1);
    e.preventDefault();
  } else if (e.key === '-') {
    stepSpeed(-1);
    e.preventDefault();
  } else if (e.key === '?') {
    toggleHelp();
    e.preventDefault();
  } else if (e.key === 'Tab') {
    const ids = sim.aircraft.map((a) => a.id);
    if (ids.length) select(ids[(ids.indexOf(selectedId ?? -1) + 1) % ids.length]);
    e.preventDefault();
  }
});

const canvas = scope.canvas;
let pointer: { x: number; y: number; mode: 'pan' | 'vector'; moved: boolean } | null = null;

let hoverAlt: number | null = null;
let hoverSpd: number | null = null;

canvas.addEventListener('mousemove', (e) => {
  hoverAlt = scope.hitAltBar(e.offsetX, e.offsetY);
  hoverSpd = scope.hitSpdBar(e.offsetX, e.offsetY);
  const onDot =
    scope.hitCompass(sim.region, e.offsetX, e.offsetY) !== null ||
    scope.hitFix(sim.region, e.offsetX, e.offsetY) !== null ||
    scope.hitRunway(sim.region, e.offsetX, e.offsetY) !== null;
  canvas.style.cursor = hoverAlt !== null || hoverSpd !== null || (onDot && selectedId !== null) ? 'pointer' : 'crosshair';
});

canvas.addEventListener('mousedown', (e) => {
  // Altitude bar: select a plane, then click a level.
  const alt = scope.hitAltBar(e.offsetX, e.offsetY);
  if (e.offsetX <= ALT_BAR_W) {
    const cs = selectedCallsign();
    if (alt !== null && cs) issueClick(`${cs} A${alt / 100}`);
    else if (alt !== null) $('cmd-error').textContent = 'Select an aircraft first, then click an altitude.';
    pointer = null;
    return;
  }
  // Speed bar: select a plane, then click a speed (or SR at the top).
  if (e.offsetX >= canvas.getBoundingClientRect().width - SPD_BAR_W) {
    const spd = scope.hitSpdBar(e.offsetX, e.offsetY);
    const cs = selectedCallsign();
    if (spd !== null && cs) issueClick(spd === SPEED_RESUME ? `${cs} SR` : `${cs} S${spd}`);
    else if (spd !== null) $('cmd-error').textContent = 'Select an aircraft first, then click a speed.';
    pointer = null;
    return;
  }
  const t = scope.hit(sim, e.offsetX, e.offsetY);
  // Waypoint: select a plane, then click a fix to fly direct to it.
  const fix = t ? null : scope.hitFix(sim.region, e.offsetX, e.offsetY);
  if (fix && selectedCallsign()) {
    issueClick(`${selectedCallsign()} DCT ${fix}`);
    pointer = null;
    return;
  }
  // Runway: select an arrival, then click its runway or final to clear the ILS.
  const rwy = t ? null : scope.hitRunway(sim.region, e.offsetX, e.offsetY);
  if (rwy && selectedCallsign()) {
    issueClick(`${selectedCallsign()} ILS ${rwy}`);
    pointer = null;
    return;
  }
  // Compass ring: select a plane, then click a dot to fly that heading.
  const hdg = t ? null : scope.hitCompass(sim.region, e.offsetX, e.offsetY);
  if (hdg !== null) {
    const cs = selectedCallsign();
    if (cs) issueClick(`${cs} H${String(hdg).padStart(3, '0')}`);
    else $('cmd-error').textContent = 'Select an aircraft first, then click a heading dot.';
    pointer = null;
    return;
  }
  if (t) {
    select(t.id);
    pointer = { x: e.offsetX, y: e.offsetY, mode: 'vector', moved: false };
  } else {
    pointer = { x: e.offsetX, y: e.offsetY, mode: 'pan', moved: false };
  }
});

window.addEventListener('mousemove', (e) => {
  if (!pointer) return;
  const r = canvas.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  if (Math.hypot(x - pointer.x, y - pointer.y) > 8) pointer.moved = true;
  if (pointer.mode === 'pan') {
    scope.pan(x - pointer.x, y - pointer.y);
    pointer.x = x;
    pointer.y = y;
  } else if (pointer.moved && selectedId !== null) {
    drag = { fromId: selectedId, toX: x, toY: y };
  }
});

window.addEventListener('mouseup', () => {
  if (pointer?.mode === 'pan' && !pointer.moved) select(null);
  if (drag) {
    const t = sim.radar.targets.find((x) => x.id === drag!.fromId);
    if (t) {
      const [wx, wy] = scope.toWorld(drag.toX, drag.toY);
      const hdg = Math.round(normHeading(bearing(t.x, t.y, wx, wy)) / 5) * 5 || 360;
      composeClick(t.callsign, `H${String(hdg).padStart(3, '0')}`);
    }
  }
  drag = null;
  pointer = null;
  cmd.focus();
});

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  scope.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015));
}, { passive: false });

window.addEventListener('resize', () => scope.resize());

// ------------------------------------------------------------------ dialogs

function initSettingsDialog(): void {
  const dlg = $<HTMLDialogElement>('settings');
  const scen = $<HTMLSelectElement>('set-scenario');
  scen.innerHTML = (Object.keys(SCENARIOS) as Scenario[]).map((k) => `<option value="${k}">${SCENARIOS[k].label}</option>`).join('');
  const style = $<HTMLSelectElement>('set-style');
  const autoslow = $<HTMLInputElement>('set-autoslow');
  const rings = $<HTMLInputElement>('set-rings');
  const conflicts = $<HTMLInputElement>('set-conflicts');
  const theme = $<HTMLSelectElement>('set-theme');

  $('settings-btn').addEventListener('click', () => {
    scen.value = settings.scenario;
    style.value = settings.style;
    autoslow.checked = settings.autoSlow;
    rings.checked = settings.assists.rings;
    conflicts.checked = settings.assists.conflicts;
    theme.value = settings.theme;
    dlg.showModal();
  });
  const sync = () => {
    settings.scenario = scen.value as Scenario;
    settings.style = style.value as Settings['style'];
    settings.autoSlow = autoslow.checked;
    sim.config.autoSlow = autoslow.checked;
    settings.assists = { rings: rings.checked, conflicts: conflicts.checked };
    settings.theme = theme.value as Settings['theme'];
    noteAssists();
    applyTheme();
    saveSettings(settings);
  };
  dlg.addEventListener('change', sync);
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'new') startShift();
    cmd.focus();
  });
  const pauseDlg = $<HTMLDialogElement>('pause');
  pauseDlg.addEventListener('close', () => {
    switch (pauseDlg.returnValue) {
      case 'end':
        sim.endShift();
        break;
      case 'new':
        startShift();
        renderSpeeds();
        break;
      case 'quit':
        void quitApp();
        break;
      default:
        // Resume, or Esc.
        setSpeed(speedBeforePause);
    }
    cmd.focus();
  });
  $('help-btn').addEventListener('click', () => {
    toggleHelp();
    cmd.focus();
  });
  $('help-close').addEventListener('click', () => {
    setHelp(false);
    cmd.focus();
  });
  $<HTMLDialogElement>('debrief').addEventListener('close', () => {
    debriefShown = false;
    startShift();
    cmd.focus();
  });
}

// ------------------------------------------------------------------ loop

let last = performance.now();
function frame(now: number): void {
  const dt = (now - last) / 1000;
  last = now;
  sim.advance(dt);
  scope.draw(sim, selectedId, settings.assists, drag, hoverAlt, hoverSpd);
  if (now - lastPanelUpdate > 250) {
    lastPanelUpdate = now;
    renderHeader();
    renderStrips();
    controls.refresh();
  }
  renderLog();
  if (sim.finished) showDebrief();
  requestAnimationFrame(frame);
}

// Expose the running sim for debugging in development builds only.
if (import.meta.env.DEV) Object.assign(window, { atc: { get sim() { return sim; }, select, scope, hitCompass: (x: number, y: number) => scope.hitCompass(sim.region, x, y) } });

applyTheme();
scope.resize();
scope.fit(sim.region.radiusNm);
initSettingsDialog();
startShift();
renderSpeeds();
requestAnimationFrame(frame);
