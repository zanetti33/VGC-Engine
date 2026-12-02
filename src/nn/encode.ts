import { damage, memoPair } from '../calc/damage.js';
import { megaForme, moveData, moveInfo } from '../data.js';
import { activePokemon, cloneState, isUp, type BattlePokemon, type BattleState, type SideID, type SlotID } from '../battle/state.js';
import { effectiveSpeed } from '../battle/turn.js';
import { evaluate } from '../eval/evaluate.js';
import { damageRace } from '../eval/threat.js';

/**
 * Board encoding for the value network: a fixed-length vector of numbers, always from side 0's
 * point of view (use `mirror` to encode for side 1). Besides the plain board (HP, status, boosts,
 * field) it includes what the engine can compute exactly and a network would struggle to learn:
 * the best damage each Pokémon on the field deals to each opponent (real damage calcs), who moves
 * first, the damage race and the hand-set evaluation.
 */
const STATUSES = ['slp', 'par', 'brn', 'psn', 'frz'] as const;
const WEATHERS = ['Sun', 'Rain', 'Sand', 'Snow'] as const;
const TERRAINS = ['Electric', 'Grassy', 'Psychic', 'Misty'] as const;
const SLOT_SIZE = 23;
const SIDE_SIZE = 2 * SLOT_SIZE + 4 + 5;
export const INPUT_SIZE = 2 * SIDE_SIZE + 10 + 6;

/** The same board with the two sides swapped. */
export function mirror(s: BattleState): BattleState {
  const c = cloneState(s);
  return { ...c, sides: [c.sides[1], c.sides[0]] };
}

/** Best expected damage (fraction of the target's max HP, capped at 1.5) of one hit from a to d. */
export function bestHit(s: BattleState, side: SideID, a: BattlePokemon, d: BattlePokemon): number {
  return memoPair('encode', s, side, a, d, () => bestHitRaw(s, side, a, d));
}

function bestHitRaw(s: BattleState, side: SideID, a: BattlePokemon, d: BattlePokemon): number {
  let best = 0;
  for (const name of a.set.moves) {
    const info = moveInfo(name);
    if (info.category === 'Status' || !info.basePower) continue;
    const data = moveData(name);
    const r = damage(s, side, a, d, name, { multipleTargets: false });
    const acc = typeof data.accuracy === 'number' ? data.accuracy / 100 : 1;
    best = Math.max(best, (r.mean / d.stats.hp) * acc);
  }
  return Math.min(1.5, best);
}

function encodeSide(s: BattleState, side: SideID, out: number[]) {
  const foe = (1 - side) as SideID;
  const sd = s.sides[side];
  const tr = s.field.trickRoom > 0;
  const megaUsed = sd.team.some((p) => p.megaEvolved);
  for (const slot of [0, 1] as SlotID[]) {
    const p = activePokemon(s, side, slot);
    if (!p || !isUp(p)) {
      for (let i = 0; i < SLOT_SIZE; i++) out.push(0);
      continue;
    }
    out.push(1, p.hp / p.stats.hp, p.alive);
    for (const st of STATUSES) out.push(p.status === st || (st === 'psn' && p.status === 'tox') ? 1 : 0);
    for (const k of ['atk', 'def', 'spa', 'spd', 'spe'] as const) out.push((p.boosts[k] ?? 0) / 6);
    out.push(p.megaEvolved ? 1 : 0, !megaUsed && !p.megaEvolved && megaForme(p.set) ? 1 : 0, p.freshlyIn ? 1 : 0, p.set.item ? 1 : 0);
    for (const fs of [0, 1] as SlotID[]) {
      const q = activePokemon(s, foe, fs);
      if (!q || !isUp(q)) {
        out.push(0, 0, 0);
        continue;
      }
      const d = effectiveSpeed(s, side, p) - effectiveSpeed(s, foe, q);
      out.push(d === 0 ? 0 : (tr ? -1 : 1) * Math.sign(d), bestHit(s, side, p, q), bestHit(s, foe, q, p));
    }
  }
  const onField = new Set(sd.active);
  const bench = sd.team.filter((p, i) => !onField.has(i) && isUp(p));
  const foes = ([0, 1] as SlotID[]).map((sl) => activePokemon(s, foe, sl)).filter((q): q is BattlePokemon => !!q && isUp(q));
  let benchOut = 0;
  let benchIn = 0;
  for (const b of bench)
    for (const q of foes) {
      benchOut = Math.max(benchOut, bestHit(s, side, b, q));
      benchIn = Math.max(benchIn, bestHit(s, foe, q, b));
    }
  out.push(bench.length / 4, bench.reduce((a, p) => a + p.hp / p.stats.hp, 0) / 4, benchOut, benchIn);
  out.push(sd.tailwind / 4, sd.reflect / 5, sd.lightScreen / 5, sd.auroraVeil / 5, !megaUsed && sd.team.some((p) => isUp(p) && megaForme(p.set)) ? 1 : 0);
}

/** Encode a board from side 0's point of view. */
export function encode(s: BattleState): Float64Array {
  const out: number[] = [];
  encodeSide(s, 0, out);
  encodeSide(s, 1, out);
  for (const w of WEATHERS) out.push(s.field.weather === w || (w === 'Sun' && s.field.weather === 'Harsh Sunshine') || (w === 'Rain' && s.field.weather === 'Heavy Rain') ? 1 : 0);
  out.push(s.field.weather ? (s.field.weatherTurns ?? 8) / 8 : 0);
  for (const t of TERRAINS) out.push(s.field.terrain === t ? 1 : 0);
  out.push(s.field.trickRoom / 5);
  const race = damageRace(s);
  const cap = (x: number) => (Number.isFinite(x) ? Math.min(x, 12) : 12) / 12;
  const left = (side: SideID) => s.sides[side].team.filter(isUp).length;
  const hp = (side: SideID) => s.sides[side].team.reduce((a, p) => a + (isUp(p) ? p.hp / p.stats.hp : 0), 0);
  out.push(Math.tanh(evaluate(s) / 2), race.score, cap(race.turns[0]), cap(race.turns[1]), (left(0) - left(1)) / 4, (hp(0) - hp(1)) / 4);
  if (out.length !== INPUT_SIZE) throw new Error(`encode: ${out.length} values, expected ${INPUT_SIZE}`);
  return Float64Array.from(out);
}
