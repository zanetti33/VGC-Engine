import { Dex } from '@pkmn/dex';
import { SP_MAX_PER_STAT, SP_MAX_TOTAL } from './format.js';
import { getActiveRegulation, onRegulationChange, type MoveOverride } from './regulation/index.js';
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
const dataCache = new Map<string, ReturnType<typeof dex.moves.get>>();

onRegulationChange(() => {
  cache.clear();
  dataCache.clear();
});

type DexMove = ReturnType<typeof dex.moves.get>;

/** Standard Gen 9 move data with the active regulation's changes laid on top. */
function withOverrides(base: DexMove, o: MoveOverride | undefined): DexMove {
  if (!o) return base;
  const m = Object.create(base) as Record<string, unknown>;
  for (const k of ['basePower', 'accuracy', 'pp', 'priority', 'type', 'category', 'target'] as const) if (o[k] !== undefined) m[k] = o[k];
  if (o.flags) m.flags = o.flags;
  if (o.secondary === null) {
    m.secondary = null;
    m.secondaries = null;
  } else if (o.secondary) {
    const sec = {
      chance: o.secondary.chance,
      ...(o.secondary.volatileStatus ? { volatileStatus: o.secondary.volatileStatus } : {}),
      ...(o.secondary.status ? { status: o.secondary.status } : {}),
      ...(o.secondary.boosts ? { boosts: o.secondary.boosts } : {}),
      ...(o.secondary.selfBoosts ? { self: { boosts: o.secondary.selfBoosts } } : {}),
    };
    m.secondary = sec;
    m.secondaries = [sec];
  }
  if (o.selfBoosts) m.self = { ...(base.self ?? {}), boosts: o.selfBoosts };
  return m as unknown as DexMove;
}

/**
 * Cached move data (it is read for every move of every simulated turn), including the active
 * regulation's changes (e.g. Champions: Rock Slide 95% accuracy and 20% flinch).
 */
export function moveData(name: string): DexMove {
  let d = dataCache.get(name);
  if (!d) {
    const base = dex.moves.get(name);
    d = withOverrides(base, getActiveRegulation()?.moveOverrides[base.id]);
    dataCache.set(name, d);
  }
  return d;
}

/** The active regulation's changes to a move, if any (passed on to the damage calc). */
export function moveOverride(name: string): MoveOverride | undefined {
  return getActiveRegulation()?.moveOverrides[dex.moves.get(name).id];
}

export function moveInfo(name: string): MoveInfo {
  const hit = cache.get(name);
  if (hit) return hit;
  const m = moveData(name);
  if (!m.exists) throw new Error(`Unknown move "${name}"`);
  const target = targetKind(m.target);
  const info: MoveInfo = {
    name: m.name,
    category: m.category,
    basePower: m.basePower,
    accuracy: m.accuracy === true ? 1 : m.accuracy / 100,
    priority: m.priority,
    target,
    isProtect: !!m.stallingMove && m.target === 'self' && m.id !== 'endure',
    isFakeOut: m.id === 'fakeout',
    flinchChance: m.secondary?.volatileStatus === 'flinch' ? (m.secondary.chance ?? 100) / 100 : 0,
    isSpread: target === 'all-foes' || target === 'all-others',
  };
  cache.set(name, info);
  return info;
}

/**
 * The species name @smogon/calc knows. Showdown calls the base forme "Aegislash" but the calc
 * only has its stance formes: Blade when attacking (Stance Change switches before the hit),
 * Shield otherwise.
 */
export function calcSpecies(species: string, role: 'attacker' | 'defender' = 'defender'): string {
  if (species === 'Aegislash') return role === 'attacker' ? 'Aegislash-Blade' : 'Aegislash-Shield';
  return species;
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
  if (m.statPoints) {
    const total = Object.values(m.statPoints).reduce((a, b) => a + (b ?? 0), 0);
    if (total > SP_MAX_TOTAL) problems.push(`${who}: Stat Points total ${total} exceeds ${SP_MAX_TOTAL}`);
    for (const [k, v] of Object.entries(m.statPoints))
      if ((v ?? 0) > SP_MAX_PER_STAT) problems.push(`${who}: ${v} Stat Points in ${k} exceeds ${SP_MAX_PER_STAT}`);
  } else if (m.evs) {
    const total = Object.values(m.evs).reduce((a, b) => a + (b ?? 0), 0);
    if (total > 510) problems.push(`${who}: EVs total ${total} exceeds 510`);
  }
  return problems;
}

export function validateTeam(team: TeamMember[]): string[] {
  return team.flatMap(validateMember);
}

/** The Mega forme this set can turn into with its held item, if any. */
export function megaForme(set: { species: string; item?: string }): string | undefined {
  if (!set.item) return undefined;
  const item = dex.items.get(set.item);
  if (!item.exists || !item.megaStone) return undefined;
  const species = dex.species.get(set.species);
  if (!species.exists || species.isMega) return undefined;
  const stone = item.megaStone as unknown;
  if (typeof stone === 'string') {
    // Older @pkmn/dex versions: a single forme name plus `megaEvolves`.
    const evolves = (item as unknown as { megaEvolves?: string }).megaEvolves;
    return evolves === species.baseSpecies || evolves === species.name ? stone : undefined;
  }
  const map = stone as Record<string, string>;
  return map[species.name] ?? map[species.baseSpecies];
}

/**
 * Abilities of the Pokémon Champions Mega formes that @pkmn/dex still gets wrong (it predates
 * them; values from Pokémon Showdown's data/pokedex.ts).
 */
const MEGA_ABILITY_FIXES: Record<string, string> = {
  'Heatran-Mega': 'Water Compaction',
  'Tatsugiri-Curly-Mega': 'Special Order',
  'Tatsugiri-Droopy-Mega': 'Special Order',
  'Tatsugiri-Stretchy-Mega': 'Special Order',
};

/** The ability a Mega forme has. */
export function megaAbility(forme: string): string {
  const species = dex.species.get(forme);
  return MEGA_ABILITY_FIXES[species.name] ?? species.abilities[0];
}
