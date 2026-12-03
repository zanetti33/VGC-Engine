import { existsSync, readFileSync } from 'node:fs';
import type { Action, JointAction } from '../battle/actions.js';
import { activePokemon, isUp, type BattleState, type SideID, type SlotID } from '../battle/state.js';
import { damage } from '../calc/damage.js';
import { moveData, moveInfo } from '../data.js';
import { bestHit, encode, INPUT_SIZE, mirror } from './encode.js';
import { Mlp, type MlpWeights } from './mlp.js';

/**
 * Policy prior: scores a side's joint actions so the search can keep the promising ones without
 * playing each out. The network sees the board (from the acting side's view) and a description of
 * each slot's action; trained to imitate the depth-2 search's equilibrium choices.
 */
export const ACTION_SIZE = 16;
export const POLICY_INPUT = INPUT_SIZE + 2 * ACTION_SIZE;
export const DEFAULT_POLICY_NET = 'data/nn/policy.json';

const SPEED_CONTROL = new Set(['tailwind', 'trickroom', 'icywind', 'electroweb', 'thunderwave', 'bulldoze', 'scaryface']);

function slotFeatures(s: BattleState, side: SideID, slot: SlotID, a: Action): number[] {
  const f = new Array(ACTION_SIZE).fill(0);
  const me = activePokemon(s, side, slot);
  if (!me || a.kind === 'pass') {
    f[2] = 1;
    return f;
  }
  const foe = (1 - side) as SideID;
  const foes = ([0, 1] as SlotID[]).map((sl) => activePokemon(s, foe, sl)).filter((q) => !!q && isUp(q));
  f[15] = me.hp / me.stats.hp;
  if (a.kind === 'switch') {
    f[1] = 1;
    const inc = s.sides[side].team[a.to];
    f[12] = inc.hp / inc.stats.hp;
    for (const q of foes) {
      f[13] = Math.max(f[13], bestHit(s, side, inc, q!));
      f[14] = Math.max(f[14], bestHit(s, foe, q!, inc));
    }
    // How threatened the Pokémon leaving is.
    for (const q of foes) f[11] = Math.max(f[11], bestHit(s, foe, q!, me));
    return f;
  }
  f[0] = 1;
  const info = moveInfo(a.move);
  const data = moveData(a.move);
  f[3] = info.isProtect ? 1 : 0;
  f[4] = info.category === 'Status' ? 1 : 0;
  f[5] = info.isSpread ? 1 : 0;
  f[6] = info.priority / 3;
  f[7] = a.mega ? 1 : 0;
  f[8] = a.target && a.target.side === side ? 1 : 0;
  f[9] = SPEED_CONTROL.has(data.id) ? 1 : info.isFakeOut ? 0.5 : 0;
  if (info.category !== 'Status' && info.basePower) {
    const targets = a.target ? [activePokemon(s, a.target.side, a.target.slot)] : info.isSpread ? foes : foes.slice(0, 1);
    let dmg = 0;
    let kos = 0;
    for (const t of targets) {
      if (!t || !isUp(t) || (a.target && a.target.side === side)) continue;
      const r = damage(s, side, me, t, a.move, { multipleTargets: info.isSpread && foes.length > 1 });
      const frac = (r.mean / t.stats.hp) * info.accuracy;
      dmg += Math.min(1, frac);
      if (r.mean >= t.hp) kos++;
    }
    f[10] = dmg;
    f[11] = kos;
  }
  for (const q of foes) f[12] = Math.max(f[12], bestHit(s, foe, q!, me));
  f[13] = a.switchTo !== undefined ? 1 : 0;
  return f;
}

export function jointFeatures(s: BattleState, side: SideID, j: JointAction): number[] {
  return [...slotFeatures(s, side, 0, j[0]), ...slotFeatures(s, side, 1, j[1])];
}

/** The board from `side`'s point of view. */
export function encodeFor(s: BattleState, side: SideID): Float64Array {
  return side === 0 ? encode(s) : encode(mirror(s));
}

export type PolicyPrior = (s: BattleState, side: SideID, actions: JointAction[]) => number[];

/** Logits for each joint action (higher = more likely to be the search's choice). */
export function policyPrior(path = DEFAULT_POLICY_NET): PolicyPrior {
  if (!existsSync(path)) throw new Error(`No policy network at ${path}: train one with scripts/train-policy.ts`);
  const net = new Mlp(JSON.parse(readFileSync(path, 'utf8')) as MlpWeights);
  return (s, side, actions) => {
    const board = Array.from(encodeFor(s, side));
    return actions.map((j) => net.predict([...board, ...jointFeatures(s, side, j)]));
  };
}
