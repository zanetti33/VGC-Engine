import { Dex } from '@pkmn/dex';
import type { StatsTable, TeamMember } from './types.js';

export const GEN = 9;
export const dex = Dex.forGen(GEN);

export type MoveTargetKind =
  | 'single-foe' // normal / adjacentFoe / any: pick one opposing slot
  | 'single-ally' // adjacentAlly
  | 'single-any' // could target ally or foe (we only offer foes + ally)
  | 'all-foes' // allAdjacentFoes, spread
  | 'all-others' // allAdjacent (Earthquake), spread including ally
  | 'self'
  | 'side' // allySide / foeSide / all field etc.
  | 'random-foe';

export interface MoveInfo {
  name: string;
  category: 'Physical' | 'Special' | 'Status';
  basePower: number;
  accuracy: number; // 0..1, 1 for never-miss
  priority: number;
  target: MoveTargetKind;
  isProtect: boolean;
  isFakeOut: boolean;
  flinchChance: number; // 0..1
  isSpread: boolean;
}

function targetKind(t: string): MoveTargetKind {
  switch (t) {
    case 'normal':
    case 'adjacentFoe':
    case 'any':
      return 'single-foe';
    case 'adjacentAlly':
      return 'single-ally';
    case 'adjacentAllyOrSelf':
      return 'single-ally';
    case 'allAdjacentFoes':
      return 'all-foes';
    case 'allAdjacent':
      return 'all-others';
    case 'randomNormal':
      return 'random-foe';
    case 'self':
      return 'self';
    default:
      return 'side';
  }
}

const cache = new Map<string, MoveInfo>();

export function moveInfo(name: string): MoveInfo {
  const hit = cache.get(name);
  if (hit) return hit;
  const m = dex.moves.get(name);
  if (!m.exists) throw new Error(`Unknown move "${name}"`);
  const target = targetKind(m.target);
  const info: MoveInfo = {
    name: m.name,
    category: m.category,
    basePower: m.basePower,
    accuracy: m.accuracy === true ? 1 : m.accuracy / 100,
    priority: m.priority,
    target,
    isProtect: !!m.stallingMove && m.target === 'self',
    isFakeOut: m.id === 'fakeout',
    flinchChance: m.secondary?.volatileStatus === 'flinch' ? (m.secondary.chance ?? 100) / 100 : 0,
    isSpread: target === 'all-foes' || target === 'all-others',
  };
  cache.set(name, info);
  return info;
}

export function baseStats(species: string): StatsTable {
  const s = dex.species.get(species);
  if (!s.exists) throw new Error(`Unknown species "${species}"`);
  return { ...s.baseStats };
}

/** Returns a list of human-readable problems with a team sheet (empty when valid). */
export function validateMember(m: TeamMember): string[] {
  const problems: string[] = [];
  const who = m.nickname ? `${m.nickname} (${m.species})` : m.species;
  const sp = dex.species.get(m.species);
  if (!sp.exists) problems.push(`${who}: unknown species`);
  if (m.item && !dex.items.get(m.item).exists) problems.push(`${who}: unknown item "${m.item}"`);
  if (m.ability && !dex.abilities.get(m.ability).exists) problems.push(`${who}: unknown ability "${m.ability}"`);
  if (m.nature && !dex.natures.get(m.nature).exists) problems.push(`${who}: unknown nature "${m.nature}"`);
  if (m.teraType && !dex.types.get(m.teraType).exists) problems.push(`${who}: unknown Tera type "${m.teraType}"`);
  if (m.moves.length === 0) problems.push(`${who}: no moves`);
  for (const mv of m.moves) if (!dex.moves.get(mv).exists) problems.push(`${who}: unknown move "${mv}"`);
  if (m.evs) {
    const total = Object.values(m.evs).reduce((a, b) => a + (b ?? 0), 0);
    if (total > 510) problems.push(`${who}: EVs total ${total} exceeds 510`);
  }
  return problems;
}

export function validateTeam(team: TeamMember[]): string[] {
  return team.flatMap(validateMember);
}
