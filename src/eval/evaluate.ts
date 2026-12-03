import { effectiveSpeed } from '../battle/turn.js';
import { activePokemon, isUp, type BattleState, type SideID, type SlotID } from '../battle/state.js';

/** Board value from side 0's point of view. */
export type Evaluator = (s: BattleState) => number;

export interface EvalWeights {
  alive: number;
  hp: number;
  tailwindTurn: number;
  trickRoomTurn: number;
  boostStage: number;
  status: number;
  /** Value of still having Tera available (one-turn search would otherwise always spend it). */
  teraAvailable: number;
  /** Bonus for having Pokémon left when the other side has none. */
  win: number;
  /** Still holding a useful item (Sitrus Berry, Focus Sash, Covert Cloak...): Knock Off and Sash pops matter. */
  item: number;
}

export const DEFAULT_WEIGHTS: EvalWeights = {
  alive: 0.5,
  hp: 0.5,
  tailwindTurn: 0.06,
  trickRoomTurn: 0.06,
  boostStage: 0.04,
  status: 0.1,
  teraAvailable: 0.12,
  win: 2,
  item: 0.03,
};

function sideScore(s: BattleState, side: SideID, w: EvalWeights): number {
  const sd = s.sides[side];
  let score = 0;
  for (const p of sd.team) {
    score += p.alive * (w.alive + w.hp * (p.hp / p.stats.hp));
    if (p.status && p.alive > 0) score -= w.status * p.alive;
    if (p.set.item && p.alive > 0) score += w.item * p.alive;
  }
  for (const slot of [0, 1] as SlotID[]) {
    const p = activePokemon(s, side, slot);
    if (!p) continue;
    const offensive = (p.boosts.atk ?? 0) + (p.boosts.spa ?? 0) + (p.boosts.spe ?? 0) + 0.5 * ((p.boosts.def ?? 0) + (p.boosts.spd ?? 0));
    score += w.boostStage * offensive * p.alive;
  }
  score += w.tailwindTurn * sd.tailwind;
  if (!sd.team.some((p) => p.terastallized)) score += w.teraAvailable;
  return score;
}

function averageActiveSpeed(s: BattleState, side: SideID): number {
  const speeds = ([0, 1] as SlotID[])
    .map((slot) => activePokemon(s, side, slot))
    .filter((p) => !!p)
    .map((p) => effectiveSpeed(s, side, p!));
  return speeds.length ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0;
}

/** Board value from side 0's point of view (positive = good for me). */
export function evaluate(s: BattleState, w: EvalWeights = DEFAULT_WEIGHTS): number {
  let v = sideScore(s, 0, w) - sideScore(s, 1, w);
  const remaining = (side: SideID) => s.sides[side].team.reduce((a, p) => a + (isUp(p) ? p.alive : 0), 0);
  const mine = remaining(0);
  const theirs = remaining(1);
  if (theirs === 0 && mine > 0) v += w.win;
  if (mine === 0 && theirs > 0) v -= w.win;
  if (s.field.trickRoom > 0) {
    // Trick Room helps whichever side is slower.
    const sign = Math.sign(averageActiveSpeed(s, 1) - averageActiveSpeed(s, 0));
    v += sign * w.trickRoomTurn * s.field.trickRoom;
  }
  return v;
}
