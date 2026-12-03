import { dex, megaForme, moveData } from '../data.js';
import { activePokemon, isUp, typesOf, type BattlePokemon, type BattleState, type SideID, type SlotID } from '../battle/state.js';
import { effectiveSpeed } from '../battle/turn.js';

/**
 * Board features for the evaluation, each as "side 0 minus side 1". The tuned evaluation is a
 * weighted sum of these, with weights fitted on self-play games (scripts/tune-eval.ts).
 */
export const FEATURES = [
  'alive', // Pokémon not fainted (bench included)
  'hp', // total HP fraction
  'activeHp', // HP fraction of the two on the field
  'sleep', // asleep or frozen
  'status', // burned, poisoned or paralysed
  'offBoosts', // Atk / SpA / Spe stages on the field
  'defBoosts', // Def / SpD stages on the field
  'tailwind', // turns left
  'screens', // Reflect / Light Screen / Aurora Veil turns left
  'speed', // share of field match-ups where my Pokémon moves first (Trick Room aware)
  'pressure', // how hard my field Pokémon hit theirs (type match-up of the best attack)
  'items', // useful items still held
  'mega', // a Mega Evolution still available
] as const;

export type FeatureName = (typeof FEATURES)[number];
export type FeatureVector = Record<FeatureName, number>;

const actives = (s: BattleState, side: SideID) =>
  ([0, 1] as SlotID[]).map((slot) => activePokemon(s, side, slot)).filter((p): p is BattlePokemon => !!p && isUp(p));

const pressureCache = new Map<string, number>();

/** Best attack of `a` against `d`: type effectiveness (as a multiplier) with STAB, 0 if immune. */
function hitScore(a: BattlePokemon, d: BattlePokemon): number {
  const aTypes = typesOf(a);
  const dTypes = typesOf(d);
  const key = `${a.set.species}|${aTypes.join('/')}|${a.set.moves.join('/')}>${dTypes.join('/')}`;
  let v = pressureCache.get(key);
  if (v === undefined) {
    v = 0;
    for (const name of a.set.moves) {
      const m = moveData(name);
      if (!m.exists || m.category === 'Status' || !m.basePower) continue;
      if (!dex.getImmunity(m.type, dTypes)) continue;
      const eff = 2 ** dex.getEffectiveness(m.type, dTypes);
      const stab = aTypes.includes(m.type) ? 1.5 : 1;
      v = Math.max(v, eff * stab);
    }
    pressureCache.set(key, v);
  }
  return v;
}

function sideFeatures(s: BattleState, side: SideID): Omit<FeatureVector, 'speed'> {
  const sd = s.sides[side];
  const foe = (1 - side) as SideID;
  const up = sd.team.filter(isUp);
  const field = actives(s, side);
  const foes = actives(s, foe);
  const boost = (p: BattlePokemon, k: 'atk' | 'spa' | 'spe' | 'def' | 'spd') => p.boosts[k] ?? 0;
  let pressure = 0;
  for (const a of field) for (const d of foes) pressure += Math.log2(1 + hitScore(a, d)) * a.alive;
  const megaUsed = sd.team.some((p) => p.megaEvolved);
  return {
    alive: up.reduce((acc, p) => acc + p.alive, 0),
    hp: up.reduce((acc, p) => acc + p.alive * (p.hp / p.stats.hp), 0),
    activeHp: field.reduce((acc, p) => acc + p.alive * (p.hp / p.stats.hp), 0),
    sleep: up.filter((p) => p.status === 'slp' || p.status === 'frz').reduce((acc, p) => acc + p.alive, 0),
    status: up.filter((p) => p.status && p.status !== 'slp' && p.status !== 'frz').reduce((acc, p) => acc + p.alive, 0),
    offBoosts: field.reduce((acc, p) => acc + p.alive * (boost(p, 'atk') + boost(p, 'spa') + boost(p, 'spe')), 0),
    defBoosts: field.reduce((acc, p) => acc + p.alive * (boost(p, 'def') + boost(p, 'spd')), 0),
    tailwind: sd.tailwind,
    screens: sd.reflect + sd.lightScreen + sd.auroraVeil,
    pressure,
    items: up.filter((p) => p.set.item).reduce((acc, p) => acc + p.alive, 0),
    mega: !megaUsed && up.some((p) => !p.megaEvolved && megaForme(p.set)) ? 1 : 0,
  };
}

/** Feature differences (side 0 minus side 1). */
export function features(s: BattleState): FeatureVector {
  const a = sideFeatures(s, 0);
  const b = sideFeatures(s, 1);
  const out = {} as FeatureVector;
  for (const k of FEATURES) if (k !== 'speed') out[k] = a[k] - b[k];
  // Speed: over every pair of field Pokémon, +1 when mine moves first, -1 when theirs does.
  const mine = actives(s, 0);
  const theirs = actives(s, 1);
  let speed = 0;
  const tr = s.field.trickRoom > 0;
  for (const p of mine)
    for (const q of theirs) {
      const d = effectiveSpeed(s, 0, p) - effectiveSpeed(s, 1, q);
      if (d !== 0) speed += (tr ? -Math.sign(d) : Math.sign(d)) * p.alive * q.alive;
    }
  out.speed = speed;
  return out;
}

/** Linear evaluation over the features, plus a fixed bonus for a won or lost game. */
export function linearEvaluator(weights: Partial<FeatureVector>, win = 6) {
  return (s: BattleState): number => {
    const mine = s.sides[0].team.some(isUp);
    const theirs = s.sides[1].team.some(isUp);
    if (!theirs && mine) return win;
    if (!mine && theirs) return -win;
    const f = features(s);
    let v = 0;
    for (const k of FEATURES) v += (weights[k] ?? 0) * f[k];
    return v;
  };
}
