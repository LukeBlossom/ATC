// The command model shared by the typed command line and mouse input.
//
// Typed grammar (case-insensitive, tokens separated by spaces):
//   <callsign> <instruction> [<instruction> ...]
//   H270 / T270   fly heading 270, shortest turn
//   L270 / R090   turn left / right heading
//   A40 C110 D60  altitude in hundreds of feet (4,000 / 11,000 / 6,000)
//   S210          speed 210 kt;  SR  resume normal speed
//   DCT OKAPI     proceed direct to a fix
//   HOLD FERNS    hold at a fix, right turns, one-minute legs
//   ILS 27R       cleared ILS approach (also I27R)
//   HO            hand off (to tower for arrivals, to centre for departures)

export type Instruction =
  | { t: 'heading'; hdg: number; dir?: 'L' | 'R' }
  | { t: 'altitude'; alt: number }
  | { t: 'speed'; kt: number }
  | { t: 'speedResume' }
  | { t: 'direct'; fix: string }
  | { t: 'hold'; fix: string }
  | { t: 'approach'; runway: string }
  | { t: 'handoff' };

export interface ParsedCommand {
  callsign: string;
  instructions: Instruction[];
}

export type ParseResult = { ok: true; cmd: ParsedCommand } | { ok: false; error: string };

function parseHeading(digits: string): number | null {
  if (!/^\d{1,3}$/.test(digits)) return null;
  const h = Number(digits);
  if (h < 1 || h > 360) return null;
  return h;
}

/**
 * Parse instructions. `callsigns` is the list of active callsigns, used to
 * resolve a unique partial callsign. `defaultCallsign` is used when the line
 * starts with an instruction (the selected aircraft).
 */
export function parseCommand(line: string, callsigns: readonly string[], defaultCallsign?: string): ParseResult {
  const tokens = line.trim().toUpperCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { ok: false, error: 'Empty command' };

  let callsign: string | undefined;
  const first = tokens[0];
  const exact = callsigns.find((c) => c === first);
  const partial = callsigns.filter((c) => c.startsWith(first) || c.endsWith(first));
  if (exact) {
    callsign = exact;
    tokens.shift();
  } else if (!looksLikeInstruction(first)) {
    if (partial.length === 1) {
      callsign = partial[0];
      tokens.shift();
    } else if (partial.length > 1) {
      return { ok: false, error: `"${first}" matches ${partial.join(', ')}` };
    } else {
      return { ok: false, error: `No aircraft "${first}"` };
    }
  } else {
    callsign = defaultCallsign;
  }
  if (!callsign) return { ok: false, error: 'No aircraft selected' };

  const instructions: Instruction[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    let m: RegExpMatchArray | null;
    if ((m = tok.match(/^[HT](\d{1,3})$/))) {
      const hdg = parseHeading(m[1]);
      if (hdg === null) return { ok: false, error: `Bad heading "${tok}"` };
      instructions.push({ t: 'heading', hdg });
    } else if ((m = tok.match(/^([LR])(\d{1,3})$/))) {
      const hdg = parseHeading(m[2]);
      if (hdg === null) return { ok: false, error: `Bad heading "${tok}"` };
      instructions.push({ t: 'heading', hdg, dir: m[1] as 'L' | 'R' });
    } else if ((m = tok.match(/^[ACD](\d{1,3})$/))) {
      const alt = Number(m[1]) * 100;
      if (alt < 1000 || alt > 25000) return { ok: false, error: `Altitude out of range "${tok}"` };
      instructions.push({ t: 'altitude', alt });
    } else if (tok === 'SR') {
      instructions.push({ t: 'speedResume' });
    } else if ((m = tok.match(/^S(\d{2,3})$/))) {
      const kt = Number(m[1]);
      if (kt < 70 || kt > 350) return { ok: false, error: `Speed out of range "${tok}"` };
      instructions.push({ t: 'speed', kt });
    } else if (tok === 'DCT' || tok === 'HOLD') {
      const fix = tokens[++i];
      if (!fix) return { ok: false, error: `${tok} needs a fix name` };
      instructions.push(tok === 'DCT' ? { t: 'direct', fix } : { t: 'hold', fix });
    } else if (tok === 'ILS') {
      const rwy = tokens[++i];
      if (!rwy) return { ok: false, error: 'ILS needs a runway' };
      instructions.push({ t: 'approach', runway: rwy });
    } else if ((m = tok.match(/^I(\d{2}[LRC]?)$/))) {
      instructions.push({ t: 'approach', runway: m[1] });
    } else if (tok === 'HO') {
      instructions.push({ t: 'handoff' });
    } else {
      return { ok: false, error: `Unknown instruction "${tok}"` };
    }
  }
  if (instructions.length === 0) return { ok: false, error: 'No instruction given' };
  return { ok: true, cmd: { callsign, instructions } };
}

function looksLikeInstruction(tok: string): boolean {
  return /^([HTLR]\d{1,3}|[ACD]\d{1,3}|S\d{2,3}|SR|DCT|HOLD|ILS|I\d{2}[LRC]?|HO)$/.test(tok);
}

/** The typed form of an instruction, shown when it was issued with the mouse. */
export function formatInstruction(ins: Instruction): string {
  switch (ins.t) {
    case 'heading':
      return `${ins.dir ?? 'H'}${String(ins.hdg).padStart(3, '0')}`;
    case 'altitude':
      return `A${Math.round(ins.alt / 100)}`;
    case 'speed':
      return `S${ins.kt}`;
    case 'speedResume':
      return 'SR';
    case 'direct':
      return `DCT ${ins.fix}`;
    case 'hold':
      return `HOLD ${ins.fix}`;
    case 'approach':
      return `ILS ${ins.runway}`;
    case 'handoff':
      return 'HO';
  }
}
