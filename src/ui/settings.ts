// Player settings, kept in localStorage when it is available.
import type { PhraseStyle } from '../sim/phraseology';
import type { Scenario } from '../sim/traffic';
import type { Assists } from './scope';

export interface Settings {
  scenario: Scenario;
  style: PhraseStyle;
  autoSlow: boolean;
  assists: Assists;
  theme: 'dark' | 'light';
}

const KEY = 'atc.settings.v1';

// Strict by default: the main player is an aviation enthusiast.
export const DEFAULTS: Settings = {
  scenario: 'training',
  style: 'FAA',
  autoSlow: true,
  assists: { rings: true, conflicts: true },
  theme: 'dark',
};

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULTS);
    const s = JSON.parse(raw) as Partial<Settings>;
    const assists = { ...DEFAULTS.assists, ...s.assists };
    delete (assists as Record<string, unknown>).profile; // removed settings
    delete (assists as Record<string, unknown>).vectors;
    return { ...DEFAULTS, ...s, assists };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Storage unavailable: settings last for this session only.
  }
}

const HISTORY_KEY = 'atc.history.v1';

export function saveShift(entry: unknown): void {
  try {
    const list = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]') as unknown[];
    list.unshift(entry);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    // Ignore: history is a convenience.
  }
}
