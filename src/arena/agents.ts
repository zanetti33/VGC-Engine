import { valueNetEvaluator } from '../nn/value.js';
import { policyPrior } from '../nn/policy.js';
import { evaluate, type Evaluator } from '../eval/evaluate.js';
import { FEATURES, linearEvaluator } from '../eval/features.js';
import { threatEvaluator } from '../eval/threat.js';
import { BASE_WEIGHTS, evaluateTuned } from '../eval/tuned.js';
import type { Agent } from './match.js';

/** Evaluations an arena agent can use, by name. */
export const EVALUATORS: Record<string, Evaluator> = {
  v1: (s) => evaluate(s),
  v2: evaluateTuned,
  lin: linearEvaluator(BASE_WEIGHTS, 2),
  threat: threatEvaluator(0.6),
  threat3: threatEvaluator(0.3),
  threat12: threatEvaluator(1.2),
};

/**
 * Parse an agent description such as "depth=2,chance=6,eval=v1,style=best".
 * Keys: depth, width, root (root width), chance, slot, eval, style, name, w.<feature>,
 * search (matrix | mcts), iter, ms, sim (model | showdown).
 */
export function parseAgent(spec: string): Agent {
  const agent: Agent = { name: spec || 'default' };
  const overrides: Record<string, number> = {};
  for (const part of spec.split(',').filter(Boolean)) {
    const [k, v] = part.split('=').map((x) => x.trim());
    if (k === 'depth') agent.depth = Number(v);
    else if (k === 'width') agent.width = Number(v);
    else if (k === 'root') agent.rootWidth = Number(v);
    else if (k === 'chance') agent.chance = Number(v);
    else if (k === 'slot') agent.slotWidth = Number(v);
    else if (k === 'prior') agent.policy = policyPrior(v === 'nn' ? undefined : v.replace(/^nn:/, ''));
    else if (k === 'pkeep') agent.policyKeep = Number(v);
    else if (k === 'exploit') agent.exploit = v !== '0' && v !== 'false';
    else if (k === 'search') agent.search = v === 'mcts' ? 'mcts' : 'matrix';
    else if (k === 'iter') agent.iterations = Number(v);
    else if (k === 'ms') agent.timeMs = Number(v);
    else if (k === 'sim') agent.sim = v === 'showdown' ? 'showdown' : 'model';
    else if (k === 'style') agent.style = v === 'best' ? 'best' : 'mix';
    else if (k === 'name') agent.name = v;
    else if (k.startsWith('w.')) {
      // Linear evaluation: the current weights with some changed, e.g. "w.speed=0.03,w.alive=0.7".
      overrides[k.slice(2)] = Number(v);
    } else if (k === 'eval' && (v === 'nn' || v.startsWith('nn:'))) {
      // The trained value network, "nn" (data/nn/value.json) or "nn:<path>".
      agent.evaluator = valueNetEvaluator(v === 'nn' ? undefined : v.slice(3));
    } else if (k === 'eval') {
      if (!EVALUATORS[v]) throw new Error(`Unknown evaluation "${v}". Known: ${Object.keys(EVALUATORS).join(', ')}`);
      agent.evaluator = EVALUATORS[v];
    } else throw new Error(`Unknown agent option "${k}"`);
  }
  if (Object.keys(overrides).length) {
    for (const k of Object.keys(overrides)) if (!(FEATURES as readonly string[]).includes(k) && k !== 'win') throw new Error(`Unknown feature "${k}"`);
    const { win, ...rest } = overrides;
    agent.evaluator = linearEvaluator({ ...BASE_WEIGHTS, ...rest }, win ?? 2);
  }
  return agent;
}
