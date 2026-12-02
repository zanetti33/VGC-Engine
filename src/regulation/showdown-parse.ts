/**
 * Text parsers for Pokémon Showdown data files (data/mods/<mod>/*.ts and config/formats.ts).
 *
 * The files are TypeScript, but they are never executed here: downloaded code is untrusted, so we
 * read the plain data fields line by line. Showdown's formatting is very regular (tab indentation,
 * one field per line), which this relies on. Entries whose behaviour is changed in code (functions,
 * nested objects) are reported by name so the engine can flag what it does not model.
 */

export type Simple = string | number | boolean | null | string[];

export interface Entry {
  id: string;
  /** Plain fields: numbers, strings, booleans, null, single-line string arrays. */
  fields: Record<string, Simple>;
  /** Keys whose value is code or a nested object (onHit, condition, secondary...). */
  codeKeys: string[];
  body: string[];
}

function parseValue(raw: string): Simple | undefined {
  const v = raw.trim().replace(/,$/, '');
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null') return null;
  const str = v.match(/^"((?:[^"\\]|\\.)*)"$/) ?? v.match(/^'((?:[^'\\]|\\.)*)'$/);
  if (str) return str[1].replace(/\\(.)/g, '$1');
  if (/^\[.*\]$/.test(v)) return stringsIn(v);
  return undefined;
}

/** Every quoted string in a piece of text, unescaped. */
export function stringsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    out.push((m[1] ?? m[2] ?? m[3]).replace(/\\(.)/g, '$1'));
  }
  return out;
}

/** Top-level `id: { ... }` entries of an exported table. */
export function parseTable(src: string): Map<string, Entry> {
  const lines = src.split(/\r?\n/);
  const out = new Map<string, Entry>();
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(/^\t(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_]+)): \{\s*$/);
    if (!head) {
      const inline = lines[i].match(/^\t([A-Za-z0-9_]+): \{(.*)\},\s*$/);
      if (inline) out.set(inline[1], { id: inline[1], fields: {}, codeKeys: [], body: [inline[2]] });
      continue;
    }
    const id = head[1] ?? head[2] ?? head[3];
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length && !/^\t\},?\s*$/.test(lines[j])) body.push(lines[j++]);
    i = j;
    const fields: Record<string, Simple> = {};
    const codeKeys: string[] = [];
    for (const line of body) {
      const kv = line.match(/^\t\t([A-Za-z0-9_]+): (.*)$/);
      if (kv) {
        const value = parseValue(kv[2]);
        if (value !== undefined) fields[kv[1]] = value;
        else if (!codeKeys.includes(kv[1])) codeKeys.push(kv[1]);
        continue;
      }
      const method = line.match(/^\t\t(?:async )?([A-Za-z0-9_]+)\s*\(/);
      if (method && !codeKeys.includes(method[1])) codeKeys.push(method[1]);
    }
    out.set(id, { id, fields, codeKeys, body });
  }
  return out;
}

/** Learnsets: species id → move ids. */
export function parseLearnsets(src: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [id, e] of parseTable(src)) {
    const moves: string[] = [];
    for (const line of e.body) {
      const m = line.match(/^\t\t\t([a-z0-9]+): \[/);
      if (m) moves.push(m[1]);
    }
    if (moves.length) out[id] = moves.sort();
  }
  return out;
}

export interface FormatDef {
  name: string;
  mod?: string;
  gameType?: string;
  ruleset: string[];
  banlist: string[];
  unbanlist: string[];
  restricted: string[];
}

/** The format objects of config/formats.ts (`{ name: "...", ruleset: [...], banlist: [...] }`). */
export function parseFormats(src: string): FormatDef[] {
  const lines = src.split(/\r?\n/);
  const out: FormatDef[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\t\{\s*$/.test(lines[i])) continue;
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length && !/^\t\},?\s*$/.test(lines[j])) body.push(lines[j++]);
    i = j;
    const text = body.join('\n');
    const name = text.match(/^\t\tname: (["'`])(.*?)\1,/m)?.[2];
    if (!name) continue;
    const list = (key: string) => {
      const m = text.match(new RegExp(`^\\t\\t${key}: \\[([\\s\\S]*?)\\],?$`, 'm'));
      return m ? stringsIn(m[1]) : [];
    };
    const scalar = (key: string) => text.match(new RegExp(`^\\t\\t${key}: (["'\`])(.*?)\\1,`, 'm'))?.[2];
    out.push({
      name,
      mod: scalar('mod'),
      gameType: scalar('gameType'),
      ruleset: list('ruleset'),
      banlist: list('banlist'),
      unbanlist: list('unbanlist'),
      restricted: list('restricted'),
    });
  }
  return out;
}

export const toID = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The text of a nested `key: { ... }` block inside an entry body (2-tab indentation), or undefined. */
export function nestedBlock(body: string[], key: string): string | undefined | null {
  for (let i = 0; i < body.length; i++) {
    const line = body[i];
    if (new RegExp(`^\\t\\t${key}: undefined`).test(line) || new RegExp(`^\\t\\t${key}: null`).test(line)) return null;
    const single = line.match(new RegExp(`^\\t\\t${key}: \\{(.*)\\},?$`));
    if (single) return single[1];
    if (new RegExp(`^\\t\\t${key}: \\{\\s*$`).test(line)) {
      const out: string[] = [];
      for (let j = i + 1; j < body.length && !/^\t\t\},?\s*$/.test(body[j]); j++) out.push(body[j]);
      return out.join('\n');
    }
  }
  return undefined;
}

/** `{ a: 1, b: -2 }`-style numeric fields of a block. */
export function numbersIn(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of text.matchAll(/([A-Za-z0-9_]+): (-?\d+(?:\.\d+)?)/g)) out[m[1]] = Number(m[2]);
  return out;
}
