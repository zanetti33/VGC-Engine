import { type StatID, type StatsTable, type TeamMember } from '../types.js';

/** Minimal RFC 4180 CSV reader (quoted fields, escaped quotes, , or ; or tab separators). */
export function readCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === sep) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim().length > 0));
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const STAT_ALIASES: Record<string, StatID> = {
  hp: 'hp',
  atk: 'atk',
  attack: 'atk',
  def: 'def',
  defense: 'def',
  spa: 'spa',
  spatk: 'spa',
  specialattack: 'spa',
  spd: 'spd',
  spdef: 'spd',
  specialdefense: 'spd',
  spe: 'spe',
  speed: 'spe',
};

/** Recognise headers such as "HP EV", "ev_spa", "SpA EVs", "Speed IV". */
function statColumn(header: string): { kind: 'evs' | 'ivs' | 'statPoints'; stat: StatID } | undefined {
  const h = norm(header);
  const kindOf = (k: string) => (k.startsWith('ev') ? 'evs' : k.startsWith('iv') ? 'ivs' : 'statPoints');
  // Try "EV HP" style first, then "HP EV" style; "SpA EV" must not be read as "SP" + "aev".
  const prefix = h.match(/^(evs?|ivs?|sps?)(.+)$/);
  if (prefix && STAT_ALIASES[prefix[2]]) return { kind: kindOf(prefix[1]), stat: STAT_ALIASES[prefix[2]] };
  const suffix = h.match(/^(.+?)(evs?|ivs?|sps?)$/);
  if (suffix && STAT_ALIASES[suffix[1]]) return { kind: kindOf(suffix[2]), stat: STAT_ALIASES[suffix[1]] };
  return undefined;
}

function parseInlineStats(text: string): Partial<StatsTable> {
  const out: Partial<StatsTable> = {};
  for (const part of text.split('/')) {
    const m = part.trim().match(/^(\d+)\s*(\w+)$/);
    if (!m) continue;
    const stat = STAT_ALIASES[norm(m[2])];
    if (stat) out[stat] = Number(m[1]);
  }
  return out;
}

/**
 * Parse a team spreadsheet exported as CSV. One row per Pokémon.
 * Recognised columns (case and punctuation insensitive): Species/Pokemon, Nickname, Item, Ability,
 * Nature, Tera Type, Level, Move 1..4 (or a single "Moves" column separated by "/"),
 * per-stat EV/IV columns ("HP EV", "Atk IV", ...) or a single "EVs"/"IVs" column in Showdown style.
 */
export function parseCsvTeam(text: string): TeamMember[] {
  const rows = readCsv(text);
  if (rows.length < 2) throw new Error('CSV needs a header row and at least one Pokémon');
  const headers = rows[0].map((h) => h.trim());
  const members: TeamMember[] = [];
  for (const row of rows.slice(1)) {
    const m: TeamMember = { species: '', level: 50, moves: [] };
    headers.forEach((header, i) => {
      const value = (row[i] ?? '').trim();
      if (!value) return;
      const h = norm(header);
      if (h === 'species' || h === 'pokemon' || h === 'name') m.species = value;
      else if (h === 'nickname') m.nickname = value;
      else if (h === 'item' || h === 'helditem') m.item = value;
      else if (h === 'ability') m.ability = value;
      else if (h === 'nature') m.nature = value.replace(/ nature$/i, '');
      else if (h === 'tera' || h === 'teratype') m.teraType = value;
      else if (h === 'level' || h === 'lvl') m.level = Number(value);
      else if (/^move\d$/.test(h)) m.moves.push(value);
      else if (h === 'moves') m.moves.push(...value.split('/').map((s) => s.trim()).filter(Boolean));
      else if (h === 'evs') m.evs = { ...m.evs, ...parseInlineStats(value) };
      else if (h === 'ivs') m.ivs = { ...m.ivs, ...parseInlineStats(value) };
      else if (h === 'sps' || h === 'statpoints') m.statPoints = { ...m.statPoints, ...parseInlineStats(value) };
      else {
        const col = statColumn(header);
        if (col) {
          m[col.kind] = { ...m[col.kind], [col.stat]: Number(value) };
        }
      }
    });
    if (!m.species) continue;
    members.push(m);
  }
  return members;
}
