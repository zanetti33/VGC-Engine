import { existsSync, readFileSync } from 'node:fs';
import { isUp, type BattleState } from '../battle/state.js';
import type { Evaluator } from '../eval/evaluate.js';
import { encode, INPUT_SIZE } from './encode.js';
import { Mlp, type MlpWeights } from './mlp.js';

export const DEFAULT_VALUE_NET = 'data/nn/value.json';

/**
 * A board evaluator backed by the trained value network. The network predicts the game result in
 * [-1, 1] from side 0's view; it is mapped back to the classic evaluation scale with 2·atanh so the
 * search's numbers (and the tanh(v/2) win chance) keep their meaning. Finished games are exact.
 */
export function valueNetEvaluator(path = DEFAULT_VALUE_NET): Evaluator {
  if (!existsSync(path)) throw new Error(`No value network at ${path}: train one with scripts/train-value.ts`);
  const net = new Mlp(JSON.parse(readFileSync(path, 'utf8')) as MlpWeights);
  if (net.p.sizes[0] !== INPUT_SIZE) throw new Error(`Value network ${path} expects ${net.p.sizes[0]} inputs, the encoder gives ${INPUT_SIZE}`);
  return (s: BattleState) => {
    const left = [0, 1].map((side) => s.sides[side].team.some(isUp));
    if (!left[0] || !left[1]) return left[0] === left[1] ? 0 : left[0] ? 6 : -6;
    const p = Math.max(-0.995, Math.min(0.995, net.predict(encode(s))));
    return 2 * Math.atanh(p);
  };
}
