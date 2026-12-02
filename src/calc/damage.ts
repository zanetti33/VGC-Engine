import { calculate, Field, Move, Pokemon, Side } from '@smogon/calc';
import { GEN, moveOverride } from '../data.js';
import { onRegulationChange } from '../regulation/index.js';
import { ruinFlags } from '../battle/abilities.js';
import type { BattlePokemon, BattleState, SideID } from '../battle/state.js';

export interface DamageResult {
  /** All 16 damage rolls (sum of hits for multi-hit moves). */
  rolls: number[];
  min: number;
  max: number;
  mean: number;
  description: string;
}

export interface CalcContext {
  helpingHand?: boolean;
  /** Spread moves only get the 0.75x modifier when they actually hit more than one target. */
  multipleTargets?: boolean;
  crit?: boolean;
}

export function toCalcPokemon(p: BattlePokemon): Pokemon {
  return new Pokemon(GEN, p.set.species, {
    level: p.set.level,
    item: p.set.item,
    ability: p.set.ability,
    nature: p.nature,
    evs: p.evs,
    ivs: p.ivs,
    boosts: p.boosts,
    status: p.status ?? '',
    curHP: Math.max(1, Math.round(p.hp)),
    teraType: p.terastallized ? (p.set.teraType as never) : undefined,
    moves: p.set.moves,
    boostedStat: p.set.ability === 'Protosynthesis' || p.set.ability === 'Quark Drive' ? 'auto' : undefined,
  });
}

function calcSide(state: BattleState, side: SideID, extra: Partial<Side> = {}): Side {
  const s = state.sides[side];
  return new Side({
    isTailwind: s.tailwind > 0,
    isReflect: s.reflect > 0,
    isLightScreen: s.lightScreen > 0,
    isAuroraVeil: s.auroraVeil > 0,
    ...extra,
  });
}

const cache = new Map<string, DamageResult>();

function boostKey(b: Partial<Record<string, number>>): string {
  return `${b.atk ?? 0},${b.def ?? 0},${b.spa ?? 0},${b.spd ?? 0},${b.spe ?? 0}`;
}

function cacheKey(state: BattleState, atkSide: SideID, a: BattlePokemon, d: BattlePokemon, move: string, ctx: CalcContext) {
  const s = state.sides;
  return [
    a.id,
    a.set.species,
    a.set.ability,
    a.spreadLabel,
    Math.round(a.hp),
    a.status,
    boostKey(a.boosts),
    a.terastallized,
    d.id,
    d.set.species,
    d.set.ability,
    d.spreadLabel,
    Math.round(d.hp) === d.stats.hp, // Multiscale-style abilities care about full HP
    d.status,
    boostKey(d.boosts),
    d.terastallized,
    move,
    ctx.helpingHand,
    ctx.multipleTargets,
    ctx.crit,
    state.field.weather,
    state.field.terrain,
    Object.values(ruinFlags(state)).join(),
    s[atkSide].tailwind > 0,
    s[1 - atkSide].reflect > 0,
    s[1 - atkSide].lightScreen > 0,
    s[1 - atkSide].auroraVeil > 0,
  ].join('|');
}

onRegulationChange(() => cache.clear());

export function clearDamageCache() {
  cache.clear();
}

export function damage(
  state: BattleState,
  atkSide: SideID,
  attacker: BattlePokemon,
  defender: BattlePokemon,
  moveName: string,
  ctx: CalcContext = {},
): DamageResult {
  const key = cacheKey(state, atkSide, attacker, defender, moveName, ctx);
  const hit = cache.get(key);
  if (hit) return hit;

  const defSide = (1 - atkSide) as SideID;
  const ruin = ruinFlags(state);
  const field = new Field({
    gameType: ctx.multipleTargets === false ? 'Singles' : 'Doubles',
    weather: state.field.weather,
    terrain: state.field.terrain,
    ...ruin,
    attackerSide: calcSide(state, atkSide, { isHelpingHand: !!ctx.helpingHand }),
    defenderSide: calcSide(state, defSide),
  });
  const o = moveOverride(moveName);
  const overrides = o
    ? Object.fromEntries(
        Object.entries({ basePower: o.basePower, type: o.type, category: o.category, flags: o.flags }).filter(([, v]) => v !== undefined),
      )
    : undefined;
  const move = new Move(GEN, moveName, { isCrit: ctx.crit, ...(overrides && Object.keys(overrides).length ? { overrides: overrides as never } : {}) });
  const result = calculate(GEN, toCalcPokemon(attacker), toCalcPokemon(defender), move, field);
  const raw = result.damage;
  let rolls: number[];
  if (typeof raw === 'number') rolls = Array(16).fill(raw);
  else if (Array.isArray(raw[0])) {
    // Multi-hit with per-hit rolls (e.g. Parental Bond): sum hits roll by roll.
    const hits = raw as number[][];
    rolls = hits[0].map((_, i) => hits.reduce((acc, h) => acc + h[i], 0));
  } else rolls = raw as number[];
  let description = '';
  try {
    description = result.desc();
  } catch {
    description = `${attacker.set.species} ${moveName} vs. ${defender.set.species}: ${rolls[0]}-${rolls[rolls.length - 1]}`;
  }
  const out: DamageResult = {
    rolls,
    min: Math.min(...rolls),
    max: Math.max(...rolls),
    mean: rolls.reduce((a, b) => a + b, 0) / rolls.length,
    description,
  };
  // Long searches (and long arena runs) would otherwise grow the cache without limit.
  if (cache.size >= 250_000) cache.clear();
  cache.set(key, out);
  return out;
}

/** Probability that a single hit from these rolls deals at least `hp` damage. */
export function koChance(rolls: number[], hp: number): number {
  if (hp <= 0) return 1;
  return rolls.filter((r) => r >= hp).length / rolls.length;
}
