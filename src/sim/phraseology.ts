// Spoken forms for radio text. Two styles: US (FAA) and ICAO.
import type { Instruction } from './commands';

export type PhraseStyle = 'FAA' | 'ICAO';

const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];

export function spellDigits(s: string | number): string {
  return String(s)
    .split('')
    .map((c) => {
      if (c >= '0' && c <= '9') return DIGITS[Number(c)];
      if (c === '.') return 'point';
      if (c === 'L') return 'left';
      if (c === 'R') return 'right';
      if (c === 'C') return 'center';
      return c;
    })
    .join(' ');
}

export function sayHeading(h: number): string {
  const v = Math.round(h) % 360 || 360;
  return spellDigits(String(v).padStart(3, '0'));
}

export function sayAltitude(alt: number, style: PhraseStyle, icaoTransitionAlt: number): string {
  if (style === 'ICAO' && alt > icaoTransitionAlt) {
    return `flight level ${spellDigits(String(Math.round(alt / 100)).padStart(3, '0'))}`;
  }
  const thousands = Math.floor(alt / 1000);
  const hundreds = Math.round((alt % 1000) / 100);
  const parts: string[] = [];
  if (thousands > 0) parts.push(`${thousands >= 10 ? spellDigits(thousands) : DIGITS[thousands]} thousand`);
  if (hundreds > 0) parts.push(`${DIGITS[hundreds]} hundred`);
  const words = parts.join(' ') || 'zero';
  return style === 'ICAO' ? `altitude ${words}` : words;
}

export interface PhraseContext {
  style: PhraseStyle;
  icaoTransitionAlt: number;
  currentAlt: number;
  towerName: string;
  towerFreq: string;
}

/** How a pilot reads back one instruction. */
export function readbackFor(ins: Instruction, ctx: PhraseContext): string {
  const { style } = ctx;
  switch (ins.t) {
    case 'heading': {
      const turn = ins.dir === 'L' ? 'left ' : ins.dir === 'R' ? 'right ' : '';
      return style === 'FAA' ? `${turn ? 'turn ' + turn : 'fly '}heading ${sayHeading(ins.hdg)}` : `${turn ? 'turn ' + turn : ''}heading ${sayHeading(ins.hdg)}`;
    }
    case 'altitude': {
      const verb = ins.alt > ctx.currentAlt ? 'climb' : ins.alt < ctx.currentAlt ? 'descend' : 'maintain';
      const alt = sayAltitude(ins.alt, style, ctx.icaoTransitionAlt);
      if (verb === 'maintain') return `maintain ${alt}`;
      return style === 'FAA' ? `${verb} and maintain ${alt}` : `${verb} ${alt.startsWith('flight') ? alt : 'to ' + alt}`;
    }
    case 'speed':
      return style === 'FAA' ? `maintain ${spellDigits(ins.kt)} knots` : `speed ${spellDigits(ins.kt)} knots`;
    case 'speedResume':
      return style === 'FAA' ? 'resume normal speed' : 'no speed restrictions';
    case 'direct':
      return `direct ${ins.fix.toLowerCase()}`;
    case 'hold':
      return `hold at ${ins.fix.toLowerCase()}, right turns, one minute legs`;
    case 'approach':
      return style === 'FAA' ? `cleared ILS runway ${spellDigits(ins.runway)} approach` : `cleared ILS approach runway ${spellDigits(ins.runway)}`;
    case 'handoff':
      return `contact ${ctx.towerName} ${spellDigits(ctx.towerFreq)}`;
  }
}
