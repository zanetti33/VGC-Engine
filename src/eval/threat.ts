import { damage, memoPair } from '../calc/damage.js';
import { moveData, moveInfo } from '../data.js';
import { isUp, type BattlePokemon, type BattleState, type SideID } from '../battle/state.js';
import { evaluate } from './evaluate.js';

/**
 * Threat matrix and damage race: for every pair of Pokémon still standing, how many hits the
 * attacker needs to knock out the defender (real damage calcs with current HP, boosts, weather,
 * items and abilities). From it, how many turns each side needs to knock out the whole other team.
 *
 * This recognises positions that are decided long before the last knockout, such as a side whose
 * remaining attackers cannot hurt a +2 Def Archaludon: one side has no way to finish the game.
 */
const MAX_HITS = 12;
const NO_THREAT = 0.04; // below 4% per hit (after recovery) a Pokémon cannot realistically be knocked out

function bestHit(s: BattleState, side: SideID, a: BattlePokemon, d: BattlePokemon): number {
  return memoPair('race', s, side, a, d, () => bestHitRaw(s, side, a, d));
}

function bestHitRaw(s: BattleState, side: SideID, a: BattlePokemon, d: BattlePokemon): number {
  let best = 0;
  for (const name of a.set.moves) {
    const info = moveInfo(name);
    if (info.category === 'Status' || !info.basePower) continue;
    const data = moveData(name);
    if (data.id === 'fakeout' || data.id === 'firstimpression') continue;
    const r = damage(s, side, a, d, name, { multipleTargets: false });
    let frac = r.mean / d.stats.hp;
    const acc = typeof data.accuracy === 'number' ? data.accuracy / 100 : 1;
    frac *= acc;
    // Two-turn moves without the weather that skips the charge hit every other turn.
    if (data.flags.charge) {
      const w = s.field.weather;
      const instant = (data.id === 'solarbeam' || data.id === 'solarblade') ? w === 'Sun' || w === 'Harsh Sunshine' : data.id === 'electroshot' ? w === 'Rain' || w === 'Heavy Rain' : false;
      if (!instant && a.set.item !== 'Power Herb') frac /= 2;
    }
    if (frac > best) best = frac;
  }
  return best;
}

/** Passive recovery per turn as a fraction of max HP (Leftovers, Grassy Terrain). */
function recovery(s: BattleState, p: BattlePokemon): number {
  let r = 0;
  if (p.set.item === 'Leftovers') r += 1 / 16;
  if (s.field.terrain === 'Grassy') r += 1 / 16;
  return r;
}

export interface Race {
  /** Turns each side needs to knock out the other side's whole team (Infinity = cannot). */
  turns: [number, number];
  /** +1 / -1 when one side cannot finish the game and the other can, else 0. */
  decided: number;
  /** (their turns - my turns) / (sum), from -1 to 1, side 0's view. */
  score: number;
}

function killTurns(s: BattleState, side: SideID): number {
  const foe = (1 - side) as SideID;
  const attackers = s.sides[side].team.filter(isUp);
  const targets = s.sides[foe].team.filter(isUp);
  if (targets.length === 0) return 0;
  if (attackers.length === 0) return Infinity;
  let total = 0;
  for (const d of targets) {
    let fewest = Infinity;
    const heal = recovery(s, d);
    for (const a of attackers) {
      const per = bestHit(s, side, a, d) - heal;
      if (per < NO_THREAT) continue;
      const hits = Math.ceil((d.hp / d.stats.hp - 1e-9) / per);
      fewest = Math.min(fewest, hits);
    }
    if (!Number.isFinite(fewest)) return Infinity;
    total += Math.min(fewest, MAX_HITS);
  }
  // Two attackers on the field share the work.
  return total / Math.min(2, attackers.length);
}

export function damageRace(s: BattleState): Race {
  const mine = killTurns(s, 0);
  const theirs = killTurns(s, 1);
  let decided = 0;
  if (Number.isFinite(mine) && !Number.isFinite(theirs)) decided = 1;
  if (!Number.isFinite(mine) && Number.isFinite(theirs)) decided = -1;
  const score = decided !== 0 ? decided : !Number.isFinite(mine) ? 0 : (theirs - mine) / (theirs + mine || 1);
  return { turns: [mine, theirs], decided, score };
}

/**
 * The standard evaluation plus the damage race: `race` per unit of race score, and most of a win
 * for a position where only one side can still knock out the other's whole team.
 */
export function threatEvaluator(race = 0.6, decidedShare = 0.75, win = 2) {
  return (s: BattleState): number => {
    const base = evaluate(s);
    const mineLeft = s.sides[0].team.some(isUp);
    const theirsLeft = s.sides[1].team.some(isUp);
    if (!mineLeft || !theirsLeft) return base;
    const r = damageRace(s);
    if (r.decided !== 0) return base * (1 - decidedShare) + r.decided * win * decidedShare + race * r.decided;
    return base + race * r.score;
  };
}
