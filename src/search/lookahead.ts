import { jointActions, slotActions, type Action, type EnumerateOptions, type JointAction } from '../battle/actions.js';
import { applyReplacements, needsReplacement, replacementChoices } from '../battle/replace.js';
import { cloneState, isUp, type BattleState, type SideID } from '../battle/state.js';
import { effectiveSpeed, resolveTurn } from '../battle/turn.js';
import { evaluate, evaluate as baseEvaluate, type Evaluator } from '../eval/evaluate.js';
import { seededRng, settleFaints } from '../battle/random.js';
import { solveZeroSum } from './nash.js';

/**
 * Multi-turn look-ahead for the simultaneous-move doubles game.
 *
 * Each node is a matrix game: my joint actions × the opponent's joint actions. A cell's payoff is the
 * value of the board after that turn, which is either the static evaluation (last turn of the
 * horizon) or the equilibrium value of the next node. Both sides are pruned to a few candidate joint
 * actions per node so the tree stays small:
 *
 *   cost ≈ (rootWidth²) × (width²)^(depth-2) × (pruning + width²) turn resolutions
 */
export interface LookaheadOptions extends EnumerateOptions {
  /** Turns to look ahead (1 = this turn only). */
  depth: number;
  /** Candidate joint actions per side below the root. */
  width?: number;
  /** Regret-matching iterations for inner nodes. */
  iterations?: number;
  myTeraUsed?: boolean;
  oppTeraUsed?: boolean;
  myMegaUsed?: boolean;
  oppMegaUsed?: boolean;
  /** Board evaluation used at the leaves (default: `evaluate`). */
  evaluator?: Evaluator;
  /** Evaluation used to rank candidates when pruning (default: `evaluate`, which is cheap). */
  pruneEvaluator?: Evaluator;
  /**
   * Chance nodes: resolve the first turn this many times with real luck (damage rolls, crits,
   * accuracy, secondary effects, speed ties) and average the results, instead of one turn where
   * every Pokémon is "62% fainted". 0 or 1 = expected-value turns only.
   */
  chance?: number;
  /** Seed of the chance samples (the same draws are used for every pair of plays). */
  chanceSeed?: number;
  /**
   * Actions kept per slot before joint actions are scored when pruning below the root
   * (default 0 = score every joint action; 4 is ~2x faster at 3 turns but measured no stronger).
   */
  slotWidth?: number;
  /**
   * Learned policy prior (see src/nn/policy.ts). Below the root it narrows each side's joint
   * actions to the `policyKeep` most likely before the usual scoring picks `width` of them
   * (policyKeep <= width: the prior alone decides).
   */
  policy?: (s: BattleState, side: SideID, actions: JointAction[]) => number[];
  policyKeep?: number;
}

export interface SearchStats {
  nodes: number;
  resolutions: number;
}

function sideOptions(opts: LookaheadOptions, side: SideID): EnumerateOptions {
  return {
    switches: opts.switches,
    tera: opts.tera,
    mega: opts.mega,
    teraUsed: side === 0 ? opts.myTeraUsed : opts.oppTeraUsed,
    megaUsed: side === 0 ? opts.myMegaUsed : opts.oppMegaUsed,
  };
}

const evalOf = (opts: LookaheadOptions): Evaluator => opts.evaluator ?? evaluate;

function isTerminal(s: BattleState): boolean {
  return [0, 1].some((side) => !s.sides[side].team.some(isUp));
}

const PASS: Action = { kind: 'pass' };

/** Board after one turn where `side` plays `mine` and the other side plays `theirs` (greedy replacements). */
function play(s: BattleState, side: SideID, mine: JointAction, theirs: JointAction, stats: SearchStats): BattleState {
  stats.resolutions++;
  return resolveTurn(s, side === 0 ? [mine, theirs] : [theirs, mine]);
}

/** Board after one turn, with empty slots left for `settle` to fill. */
function playOpen(s: BattleState, mine: JointAction, theirs: JointAction, stats: SearchStats): BattleState {
  stats.resolutions++;
  return resolveTurn(s, [mine, theirs], { replace: 'none' });
}

/**
 * Value of a board at the end of a turn with `remaining` turns still to search. If Pokémon fainted,
 * both players first pick their replacements: a small simultaneous game of its own.
 */
export function settle(s: BattleState, remaining: number, opts: LookaheadOptions, stats: SearchStats): number {
  const evaluate = evalOf(opts);
  if (!needsReplacement(s)) return remaining <= 0 ? evaluate(s) : nodeValue(s, remaining, opts, stats);
  const mine = replacementChoices(s, 0);
  const theirs = replacementChoices(s, 1);
  const speed = (side: SideID, idx: number) => effectiveSpeed(s, side, s.sides[side].team[idx]);
  const M = mine.map((a) =>
    theirs.map((b) => {
      const next = cloneState(s);
      applyReplacements(next, [a, b], speed);
      return remaining <= 0 ? evaluate(next) : nodeValue(next, remaining, opts, stats);
    }),
  );
  if (mine.length === 1 && theirs.length === 1) return M[0][0];
  return solveZeroSum(M, 300).value;
}

/**
 * Greedy joint action for a side: each slot picks the action that does the most for its side
 * against a passive opponent. Used as the "probe" opponent when pruning.
 */
function greedyJoint(s: BattleState, side: SideID, opts: LookaheadOptions, stats: SearchStats): JointAction {
  // Pruning only ranks candidates: the cheap standard evaluation is enough there.
  const evaluate = opts.pruneEvaluator ?? baseEvaluate;
  const sign = side === 0 ? 1 : -1;
  const best: Action[] = [];
  for (const slot of [0, 1] as const) {
    let top: Action = PASS;
    let topValue = -Infinity;
    for (const a of slotActions(s, side, slot, sideOptions(opts, side))) {
      const joint: JointAction = slot === 0 ? [a, PASS] : [PASS, a];
      const v = sign * evaluate(play(s, side, joint, [PASS, PASS], stats));
      if (v > topValue) {
        topValue = v;
        top = a;
      }
    }
    best.push(top);
  }
  return best as JointAction;
}

/**
 * Keep the `k` most promising joint actions for a side: scored against the opponent's greedy play
 * and against a passive opponent, so both attacking and protecting options survive.
 */
export function pruneJointActions(
  s: BattleState,
  side: SideID,
  k: number,
  opts: LookaheadOptions,
  stats: SearchStats,
  opponentProbe?: JointAction,
  ownGreedy?: JointAction,
): JointAction[] {
  let all = jointActions(s, side, sideOptions(opts, side));
  if (all.length <= k) return all;
  if (opts.policy) {
    const keep = opts.policyKeep ?? 2 * k;
    const z = opts.policy(s, side, all);
    const order = all.map((_, i) => i).sort((a, b) => z[b] - z[a]);
    all = order.slice(0, Math.max(k, keep)).map((i) => all[i]);
    if (keep <= k || all.length <= k) return all.slice(0, k);
  }
  const foe = (1 - side) as SideID;
  const probe = opponentProbe ?? greedyJoint(s, foe, opts, stats);
  const evaluate = opts.pruneEvaluator ?? baseEvaluate;
  const sign = side === 0 ? 1 : -1;
  // First narrow each slot on its own (with the partner on its greedy action), so the joint
  // actions scored below are only combinations of each slot's best few: ~5x fewer turn
  // resolutions than scoring every joint action, which is what makes 3 turns of look-ahead usable.
  const perSlot = opts.slotWidth ?? 0;
  if (perSlot > 0 && all.length > perSlot * perSlot) {
    const own = ownGreedy ?? greedyJoint(s, side, opts, stats);
    const key = (a: Action) => JSON.stringify(a);
    const keep = ([0, 1] as const).map((slot) => {
      const seen = new Map<string, number>();
      for (const j of all) {
        const a = j[slot];
        const kk = key(a);
        if (seen.has(kk)) continue;
        const joint: JointAction = slot === 0 ? [a, own[1]] : [own[0], a];
        seen.set(kk, sign * evaluate(play(s, side, joint, probe, stats)));
      }
      return new Set([...seen.entries()].sort((x, y) => y[1] - x[1]).slice(0, perSlot).map(([kk]) => kk));
    });
    const narrowed = all.filter((j) => keep[0].has(key(j[0])) && keep[1].has(key(j[1])));
    if (narrowed.length >= k) all = narrowed;
    if (all.length <= k) return all;
  }
  const scored = all.map((a) => {
    const vsGreedy = sign * evaluate(play(s, side, a, probe, stats));
    const vsPassive = sign * evaluate(play(s, side, a, [PASS, PASS], stats));
    return { a, score: 0.7 * vsGreedy + 0.3 * vsPassive, vsGreedy };
  });
  scored.sort((x, y) => y.score - x.score);
  const keep = scored.slice(0, Math.max(1, k - 1)).map((x) => x.a);
  // Always keep the best answer to the greedy probe too (often a Protect / switch line).
  const safest = [...scored].sort((x, y) => y.vsGreedy - x.vsGreedy).find((x) => !keep.includes(x.a));
  if (safest && keep.length < k) keep.push(safest.a);
  return keep;
}

/** Equilibrium value (side 0's view) of a board with `depth` turns left. */
export function nodeValue(s: BattleState, depth: number, opts: LookaheadOptions, stats: SearchStats): number {
  stats.nodes++;
  if (depth <= 0 || isTerminal(s)) return evalOf(opts)(s);
  const width = opts.width ?? 5;
  const g0 = greedyJoint(s, 0, opts, stats);
  const g1 = greedyJoint(s, 1, opts, stats);
  const mine = pruneJointActions(s, 0, width, opts, stats, g1, g0);
  const theirs = pruneJointActions(s, 1, width, opts, stats, g0, g1);
  const M = mine.map((a) => theirs.map((b) => settle(playOpen(s, a, b, stats), depth - 1, opts, stats)));
  return solveZeroSum(M, opts.iterations ?? 250).value;
}

/**
 * Payoff matrix for the given root candidates, looking `depth` turns ahead
 * (the root turn included).
 */
export function lookaheadMatrix(
  s: BattleState,
  mine: JointAction[],
  theirs: JointAction[],
  opts: LookaheadOptions,
  stats: SearchStats,
): number[][] {
  return mine.map((a) => theirs.map((b) => cellValue(s, a, b, opts.depth - 1, opts, stats)));
}

/**
 * Value of one cell of the root matrix: this turn's result (sampled with real luck when
 * `opts.chance` > 1) followed by `remaining` more turns of expected-value search.
 */
export function cellValue(
  s: BattleState,
  mine: JointAction,
  theirs: JointAction,
  remaining: number,
  opts: LookaheadOptions,
  stats: SearchStats,
): number {
  const k = opts.chance ?? 0;
  if (k <= 1) return settle(playOpen(s, mine, theirs, stats), remaining, opts, stats);
  const seed = opts.chanceSeed ?? 1;
  let total = 0;
  for (let i = 0; i < k; i++) {
    stats.resolutions++;
    const next = resolveTurn(s, [mine, theirs], { replace: 'none', rng: seededRng(seed * 7919 + i * 104729) });
    settleFaints(next);
    total += settle(next, remaining, opts, stats);
  }
  return total / k;
}
