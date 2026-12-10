import { calculate, Field, Move, Pokemon, Side } from '@smogon/calc';
import { calcSpecies, GEN, moveOverride } from '../data.js';
import { onRegulationChange } from '../regulation/index.js';
import { ruinFlags } from '../battle/abilities.js';
import { isUp, type BattlePokemon, type BattleState, type SideID } from '../battle/state.js';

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

export function toCalcPokemon(p: BattlePokemon, role: 'attacker' | 'defender' = 'defender', extra: { alliesFainted?: number; abilityOn?: boolean } = {}): Pokemon {
  return new Pokemon(GEN, calcSpecies(p.set.species, role), {
    ...extra,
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

/** Active abilities on a side, other than `p`'s own (Friend Guard, Steely Spirit, Plus/Minus). */
function allyAbilities(state: BattleState, side: SideID, p: BattlePokemon): string[] {
  const sd = state.sides[side];
  return sd.active
    .map((i) => (i === null ? undefined : sd.team[i]))
    .filter((q): q is BattlePokemon => !!q && q !== p && isUp(q))
    .map((q) => q.set.ability ?? '');
}

/** Field and ally effects of abilities that the damage calc takes as flags. */
function abilityFlags(state: BattleState, atkSide: SideID, a: BattlePokemon, d: BattlePokemon) {
  const atkAllies = allyAbilities(state, atkSide, a);
  const defAllies = allyAbilities(state, (1 - atkSide) as SideID, d);
  const everyone = [...atkAllies, ...defAllies, a.set.ability, d.set.ability];
  return {
    fairyAura: everyone.includes('Fairy Aura'),
    darkAura: everyone.includes('Dark Aura'),
    auraBreak: everyone.includes('Aura Break'),
    friendGuard: defAllies.includes('Friend Guard'),
    steelySpirit: atkAllies.includes('Steely Spirit'),
    plusMinus: (a.set.ability === 'Plus' || a.set.ability === 'Minus') && atkAllies.some((x) => x === 'Plus' || x === 'Minus'),
    // Supreme Overlord: +10% per fainted teammate, up to 5.
    alliesFainted: a.set.ability === 'Supreme Overlord' ? Math.min(5, state.sides[atkSide].team.filter((q) => q !== a && !isUp(q)).length) : 0,
  };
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
    a.set.item,
    a.spreadLabel,
    Math.round(a.hp),
    a.status,
    boostKey(a.boosts),
    a.terastallized,
    d.id,
    d.set.species,
    d.set.ability,
    d.set.item,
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
    Object.values(abilityFlags(state, atkSide, a, d)).join(),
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
  const ab = abilityFlags(state, atkSide, attacker, defender);
  const field = new Field({
    gameType: ctx.multipleTargets === false ? 'Singles' : 'Doubles',
    weather: state.field.weather,
    terrain: state.field.terrain,
    ...ruin,
    isFairyAura: ab.fairyAura,
    isDarkAura: ab.darkAura,
    isAuraBreak: ab.auraBreak,
    attackerSide: calcSide(state, atkSide, { isHelpingHand: !!ctx.helpingHand, isSteelySpirit: ab.steelySpirit }),
    defenderSide: calcSide(state, defSide, { isFriendGuard: ab.friendGuard }),
  });
  const o = moveOverride(moveName);
  const overrides = o
    ? Object.fromEntries(
        Object.entries({ basePower: o.basePower, type: o.type, category: o.category, flags: o.flags }).filter(([, v]) => v !== undefined),
      )
    : undefined;
  const move = new Move(GEN, moveName, { isCrit: ctx.crit, ...(overrides && Object.keys(overrides).length ? { overrides: overrides as never } : {}) });
  const result = calculate(
    GEN,
    toCalcPokemon(attacker, 'attacker', { alliesFainted: ab.alliesFainted, abilityOn: ab.plusMinus || undefined }),
    toCalcPokemon(defender),
    move,
    field,
  );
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

/**
 * A short key for "how hard can `a` hit `d` right now" summaries (best hit, threat matrix):
 * one key instead of a damage-cache key per move, which is what makes these summaries cheap
 * enough to compute at every leaf of the search. Covers what moves the numbers: boosts, status,
 * items, Mega/Tera, full HP (Multiscale, Sash), weather, terrain, screens and the active Pokémon
 * (Ruin abilities, Friend Guard...).
 */
export function pairKey(state: BattleState, atkSide: SideID, a: BattlePokemon, d: BattlePokemon): string {
  const s = state.sides;
  const ds = s[1 - atkSide];
  return [
    a.id,
    a.set.species,
    a.set.item,
    a.status,
    Math.round((10 * a.hp) / a.stats.hp), // Eruption / Water Spout
    boostKey(a.boosts),
    a.terastallized,
    a.megaEvolved,
    d.id,
    d.set.species,
    d.set.item,
    Math.round(d.hp) === d.stats.hp,
    boostKey(d.boosts),
    d.terastallized,
    d.megaEvolved,
    state.field.weather,
    state.field.terrain,
    ds.reflect > 0,
    ds.lightScreen > 0,
    ds.auroraVeil > 0,
    s[0].active.join(),
    s[1].active.join(),
    s[atkSide].team.filter((p) => !isUp(p)).length, // Supreme Overlord
  ].join('|');
}

/** Memoised per-pair summary, cleared with the damage cache. */
export function memoPair(name: string, state: BattleState, atkSide: SideID, a: BattlePokemon, d: BattlePokemon, f: () => number): number {
  let m = pairMemo.get(name);
  if (!m) pairMemo.set(name, (m = new Map()));
  const k = pairKey(state, atkSide, a, d);
  const v = m.get(k);
  if (v !== undefined) return v;
  if (m.size > 200_000) m.clear();
  const r = f();
  m.set(k, r);
  return r;
}
const pairMemo = new Map<string, Map<string, number>>();
onRegulationChange(() => pairMemo.clear());
