import type { JointAction } from '../battle/actions.js';
import type { SideID } from '../battle/state.js';
import type { Simulator } from '../search/mcts.js';
import { ShowdownBattle } from './referee.js';

const snapshots = new WeakMap<ShowdownBattle, string>();

/**
 * Pokémon Showdown's simulator as an MCTS simulator: exact mechanics and luck. Each copy is
 * restored from a snapshot with a new random seed. Knocked-out Pokémon are replaced with the
 * healthiest one on the bench during the search.
 */
export const showdownSimulator: Simulator<ShowdownBattle> = {
  copy: (s, seed) => {
    let snap = snapshots.get(s);
    if (!snap) {
      snap = s.snapshot();
      snapshots.set(s, snap);
    }
    return ShowdownBattle.restore(snap, s.state, seed);
  },
  model: (s) => s.state,
  step: (s, actions: [JointAction, JointAction]) => {
    for (const side of [0, 1] as SideID[]) if (s.request(side) === 'move') s.chooseMoves(side, actions[side]);
    s.afterStep();
    for (let guard = 0; guard < 4 && !s.ended && (s.request(0) === 'switch' || s.request(1) === 'switch'); guard++) {
      for (const side of [0, 1] as SideID[]) if (s.request(side) === 'switch') s.chooseSwitches(side, () => []);
      s.afterStep();
    }
    return s;
  },
};
