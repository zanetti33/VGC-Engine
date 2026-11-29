import type { TeamMember } from '../types.js';
import { parseCsvTeam } from './csv.js';
import { parseShowdownTeam } from './showdown.js';

export { parseCsvTeam, parseShowdownTeam };

/** Detects CSV vs Showdown paste and parses accordingly. */
export function parseTeam(text: string): TeamMember[] {
  const first = text.trimStart().split(/\r?\n/, 1)[0] ?? '';
  const looksCsv = /[,;\t]/.test(first) && /(species|pok[eé]mon|name)/i.test(first);
  return looksCsv ? parseCsvTeam(text) : parseShowdownTeam(text);
}
