import { cloneState, type BattleState, type SideID, type SlotID } from '../battle/state.js';
import { switchOut } from '../battle/turn.js';
import type { Spread } from '../types.js';
import { nodeValue, type LookaheadOptions, type SearchStats } from './lookahead.js';
import { spreadScenarios } from './recommend.js';

export interface PivotOption {
  /** Bench index (team index) to bring in. */
  to: number;
  name: string;
  /** Board value after the switch, searched `depth` turns ahead (from side 0's point of view). */
  value: number;
}

/**
 * Who to bring in with a pivot move (Parting Shot, U-turn, Volt Switch...) at the moment it takes
 * effect, mid-turn. Each bench Pokémon is switched in on the current board and the position is
 * searched like any other (Nash over both sides' joint actions for the next turn(s)). What is left of
 * the current turn is not simulated. Best option first for `side`.
 */
export function recommendPivot(
  state: BattleState,
  side: SideID,
  slot: SlotID,
  bench: number[],
  opts: Omit<LookaheadOptions, 'depth'> & { depth?: number; opponentSpreads?: Spread[][] } = {},
): PivotOption[] {
  const look: LookaheadOptions = { width: 4, iterations: 250, ...opts, depth: Math.max(1, opts.depth ?? 1) };
  const stats: SearchStats = { nodes: 0, resolutions: 0 };
  const scenarios = spreadScenarios(state, opts.opponentSpreads);
  const out = bench.map((to) => {
    let value = 0;
    for (const sc of scenarios) {
      const next = cloneState(sc.state);
      switchOut(next, side, slot, to);
      value += sc.weight * nodeValue(next, look.depth, look, stats);
    }
    const p = state.sides[side].team[to];
    return { to, name: p.set.nickname ?? p.set.species, value };
  });
  // Values are from side 0's point of view: side 1 prefers lower ones.
  return out.sort((a, b) => (side === 0 ? b.value - a.value : a.value - b.value));
}
