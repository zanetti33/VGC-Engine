import { applyStatSystem, type StatSystem } from '../format.js';
import type { TeamMember } from '../types.js';
import { parseCsvTeam } from './csv.js';
import { parseShowdownTeam } from './showdown.js';

export { parseCsvTeam, parseShowdownTeam };

/** Detects CSV vs Showdown paste and parses accordingly, without any stat-system conversion. */
export function parseTeamRaw(text: string): TeamMember[] {
  const first = text.trimStart().split(/\r?\n/, 1)[0] ?? '';
  const looksCsv = /[,;\t]/.test(first) && /(species|pok[eé]mon|name)/i.test(first);
  return looksCsv ? parseCsvTeam(text) : parseShowdownTeam(text);
}

/**
 * Parse a team sheet. Stat Points (Pokémon Champions) are detected automatically when every
 * "EVs" value is at most 32 and they total at most 66; pass `statSystem` to force one.
 */
export function parseTeam(text: string, statSystem: StatSystem | 'auto' = 'auto'): TeamMember[] {
  return applyStatSystem(parseTeamRaw(text), statSystem).team;
}
