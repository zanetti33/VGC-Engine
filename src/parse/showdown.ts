import type { StatID, StatsTable, TeamMember } from '../types.js';

const STAT_NAMES: Record<string, StatID> = {
  hp: 'hp',
  atk: 'atk',
  def: 'def',
  spa: 'spa',
  spd: 'spd',
  spe: 'spe',
};

function parseStatLine(text: string): Partial<StatsTable> {
  const out: Partial<StatsTable> = {};
  for (const part of text.split('/')) {
    const m = part.trim().match(/^(\d+)\s+(\w+)$/);
    if (!m) throw new Error(`Cannot parse stat entry "${part.trim()}"`);
    const stat = STAT_NAMES[m[2].toLowerCase()];
    if (!stat) throw new Error(`Unknown stat "${m[2]}"`);
    out[stat] = Number(m[1]);
  }
  return out;
}

function parseHeader(line: string): Pick<TeamMember, 'species' | 'nickname' | 'item' | 'gender'> {
  let rest = line;
  let item: string | undefined;
  const at = rest.lastIndexOf(' @ ');
  if (at >= 0) {
    item = rest.slice(at + 3).trim();
    rest = rest.slice(0, at);
  }
  rest = rest.trim();
  let gender: TeamMember['gender'];
  const g = rest.match(/\s\((M|F)\)$/);
  if (g) {
    gender = g[1] as 'M' | 'F';
    rest = rest.slice(0, g.index).trim();
  }
  let species = rest;
  let nickname: string | undefined;
  const nick = rest.match(/^(.*)\s\(([^()]+)\)$/);
  if (nick) {
    nickname = nick[1].trim();
    species = nick[2].trim();
  }
  return { species, nickname, item, gender };
}

/** Parse one Showdown-format set. */
export function parseSet(block: string): TeamMember {
  const lines = block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) throw new Error('Empty set');
  const member: TeamMember = { ...parseHeader(lines[0]), level: 50, moves: [] };
  for (const line of lines.slice(1)) {
    if (line.startsWith('-')) {
      member.moves.push(line.replace(/^-\s*/, '').trim());
    } else if (/^Ability:/i.test(line)) {
      member.ability = line.split(':')[1].trim();
    } else if (/^Level:/i.test(line)) {
      member.level = Number(line.split(':')[1].trim());
    } else if (/^Tera Type:/i.test(line)) {
      member.teraType = line.split(':')[1].trim();
    } else if (/^EVs:/i.test(line)) {
      member.evs = parseStatLine(line.slice(line.indexOf(':') + 1));
    } else if (/^(SPs|Stat Points):/i.test(line)) {
      member.statPoints = parseStatLine(line.slice(line.indexOf(':') + 1));
    } else if (/^IVs:/i.test(line)) {
      member.ivs = parseStatLine(line.slice(line.indexOf(':') + 1));
    } else if (/ Nature$/i.test(line)) {
      member.nature = line.replace(/ Nature$/i, '').trim();
    }
    // Shiny, Happiness, Hidden Power etc. are ignored on purpose.
  }
  return member;
}

/** Parse a full Showdown export (sets separated by blank lines). */
export function parseShowdownTeam(text: string): TeamMember[] {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0 && !b.startsWith('==='))
    .map(parseSet);
}
