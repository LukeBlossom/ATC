import { describe, expect, it } from 'vitest';
import { formatInstruction, parseCommand } from '../src/sim/commands';

const CALLSIGNS = ['NWD12', 'CDR405', 'HBR7', 'N123AB'];

describe('parseCommand', () => {
  it('parses a multi-instruction command', () => {
    const r = parseCommand('nwd12 l270 a40 s210', CALLSIGNS);
    expect(r).toEqual({
      ok: true,
      cmd: {
        callsign: 'NWD12',
        instructions: [
          { t: 'heading', hdg: 270, dir: 'L' },
          { t: 'altitude', alt: 4000 },
          { t: 'speed', kt: 210 },
        ],
      },
    });
  });

  it('resolves a unique partial callsign by prefix or flight number', () => {
    const a = parseCommand('CDR H090', CALLSIGNS);
    const b = parseCommand('405 H090', CALLSIGNS);
    expect(a.ok && a.cmd.callsign).toBe('CDR405');
    expect(b.ok && b.cmd.callsign).toBe('CDR405');
  });

  it('uses the selected aircraft when the line starts with an instruction', () => {
    const r = parseCommand('ILS 27R HO', CALLSIGNS, 'HBR7');
    expect(r.ok && r.cmd).toEqual({ callsign: 'HBR7', instructions: [{ t: 'approach', runway: '27R' }, { t: 'handoff' }] });
  });

  it('parses direct, hold, short ILS and speed resume', () => {
    const r = parseCommand('NWD12 DCT okapi HOLD FERNS I27L SR', CALLSIGNS);
    expect(r.ok && r.cmd.instructions).toEqual([
      { t: 'direct', fix: 'OKAPI' },
      { t: 'hold', fix: 'FERNS' },
      { t: 'approach', runway: '27L' },
      { t: 'speedResume' },
    ]);
  });

  it('rejects bad input with a reason', () => {
    expect(parseCommand('NWD12 H400', CALLSIGNS)).toMatchObject({ ok: false });
    expect(parseCommand('XYZ9 H100', CALLSIGNS)).toMatchObject({ ok: false, error: 'No aircraft "XYZ9"' });
    expect(parseCommand('H100', CALLSIGNS)).toMatchObject({ ok: false, error: 'No aircraft selected' });
    expect(parseCommand('NWD12 FLY', CALLSIGNS)).toMatchObject({ ok: false });
  });

  it('round-trips through the typed form', () => {
    const r = parseCommand('NWD12 R005 A110 DCT KESTR', CALLSIGNS);
    expect(r.ok && r.cmd.instructions.map(formatInstruction).join(' ')).toBe('R005 A110 DCT KESTR');
  });
});
