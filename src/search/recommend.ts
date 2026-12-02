import { describeAction, jointActions, type EnumerateOptions, type JointAction } from '../battle/actions.js';
import { activePokemon, computeStats, type BattleState, type SideID, cloneState } from '../battle/state.js';
import type { Spread } from '../types.js';
import { applyReplacements, replacementChoices } from '../battle/replace.js';
import { effectiveSpeed } from '../battle/turn.js';
import { cellValue, lookaheadMatrix, nodeValue, type LookaheadOptions, type SearchStats } from './lookahead.js';
import type { Evaluator } from '../eval/evaluate.js';
import { maximin, solveZeroSum } from './nash.js';

export interface RecommendOptions {
  switches?: boolean;
  tera?: boolean;
  myTeraUsed?: boolean;
  oppTeraUsed?: boolean;
  mega?: boolean;
  myMegaUsed?: boolean;
  oppMegaUsed?: boolean;
  /** Candidate spreads for each opponent team member, by team index. */
  opponentSpreads?: Spread[][];
  iterations?: number;
  top?: number;
  /** Turns to look ahead (default 1 = this turn only). */
  depth?: number;
  /** Candidate joint actions per side kept at the root when depth > 1 (default 8). */
  rootWidth?: number;
  /** Candidate joint actions per side at deeper turns (default 5). */
  width?: number;
  /** Search deeper turns for every opponent spread scenario instead of only the most likely one. */
  hedgeDeep?: boolean;
  /** Board evaluation (default: `evaluate` with the default weights). */
  evaluator?: Evaluator;
  /** Chance samples for this turn (see LookaheadOptions.chance). 0 or 1 = expected values only. */
  chance?: number;
  chanceSeed?: number;
  /** Actions kept per slot when pruning below the root (see LookaheadOptions.slotWidth). */
  slotWidth?: number;
  /** Learned policy prior for pruning below the root (see LookaheadOptions.policy). */
  policy?: LookaheadOptions['policy'];
  policyKeep?: number;
}

export interface ScoredPlay {
  action: JointAction;
  text: string[];
  /** Expected board value against the opponent's equilibrium mix. */
  expected: number;
  /** Value against the opponent's best response to this exact play. */
  worstCase: number;
  /** Probability of this play in my equilibrium mixed strategy. */
  probability: number;
}

export interface Recommendation {
  value: number;
  plays: ScoredPlay[];
  safest: ScoredPlay;
  opponent: ScoredPlay[];
  matrixSize: [number, number];
  scenarios: { label: string; weight: number }[];
  depth: number;
  stats: SearchStats;
  /** The final payoff matrix (my candidate plays × theirs) and both equilibrium strategies. */
  game: { rows: JointAction[]; cols: JointAction[]; matrix: number[][]; row: number[]; col: number[] };
}

/** Build one board per opponent spread archetype, so the payoff hedges across hidden EVs. */
export function spreadScenarios(state: BattleState, spreads?: Spread[][]): { state: BattleState; weight: number; label: string }[] {
  if (!spreads || spreads.every((s) => s.length <= 1)) return [{ state, weight: 1, label: 'as given' }];
  const k = Math.max(...spreads.map((s) => s.length));
  const out: { state: BattleState; weight: number; label: string }[] = [];
  for (let i = 0; i < k; i++) {
    const s = cloneState(state);
    let weight = 0;
    let counted = 0;
    const labels = new Set<string>();
    s.sides[1].team.forEach((p, idx) => {
      const options = spreads[idx];
      if (!options || options.length === 0) return;
      const sp = options[Math.min(i, options.length - 1)];
      const frac = p.hp / p.stats.hp;
      p.nature = sp.nature;
      p.evs = sp.evs;
      p.ivs = sp.ivs;
      p.spreadLabel = sp.label;
      p.stats = computeStats(p.set, sp.nature, sp.evs, sp.ivs);
      p.hp = frac * p.stats.hp;
      if (s.sides[1].active.includes(idx)) {
        weight += i < options.length ? sp.weight : 0;
        counted++;
        labels.add(sp.label);
      }
    });
    out.push({ state: s, weight: counted ? weight / counted : 1 / k, label: [...labels].join(' / ') });
  }
  const total = out.reduce((a, b) => a + b.weight, 0) || 1;
  out.forEach((o) => (o.weight /= total));
  return out.filter((o) => o.weight > 0);
}

function describeJoint(state: BattleState, side: SideID, a: JointAction): string[] {
  // Leave out empty slots (only one Pokémon left on the field).
  const out = ([0, 1] as const).filter((slot) => activePokemon(state, side, slot)).map((slot) => describeAction(state, side, slot, a[slot]));
  return out.length ? out : ['(nothing)'];
}

export function recommend(state: BattleState, opts: RecommendOptions = {}): Recommendation {
  const common: EnumerateOptions = { switches: opts.switches, tera: opts.tera, mega: opts.mega ?? true };
  const mine = jointActions(state, 0, { ...common, teraUsed: opts.myTeraUsed, megaUsed: opts.myMegaUsed });
  const theirs = jointActions(state, 1, { ...common, teraUsed: opts.oppTeraUsed, megaUsed: opts.oppMegaUsed });
  const scenarios = spreadScenarios(state, opts.opponentSpreads);
  const stats: SearchStats = { nodes: 1, resolutions: 0 };
  // With look-ahead the one-turn matrix only picks the root candidates, so it stays expected-value.
  const depth1Chance = Math.max(1, opts.depth ?? 1) > 1 ? 0 : opts.chance;
  const M: number[][] = mine.map(() => new Array(theirs.length).fill(0));
  for (const sc of scenarios) {
    for (let i = 0; i < mine.length; i++)
      for (let j = 0; j < theirs.length; j++) {
        M[i][j] += sc.weight * cellValue(sc.state, mine[i], theirs[j], 0, { depth: 1, evaluator: opts.evaluator, chance: depth1Chance, chanceSeed: opts.chanceSeed }, stats);
      }
  }
  let sol = solveZeroSum(M, opts.iterations ?? 3000);
  let rows = mine;
  let cols = theirs;
  let matrix = M;
  const depth = Math.max(1, opts.depth ?? 1);

  if (depth > 1) {
    // Keep the most promising root actions from the one-turn game, then look further ahead.
    const k = opts.rootWidth ?? 8;
    const rowIdx = pickCandidates(
      k,
      M.map((r, i) => ({ p: sol.row[i], ev: r.reduce((a, v, j) => a + v * sol.col[j], 0), worst: Math.min(...r) })),
    );
    const colIdx = pickCandidates(
      k,
      theirs.map((_, j) => ({
        p: sol.col[j],
        ev: -M.reduce((a, r, i) => a + r[j] * sol.row[i], 0),
        worst: -Math.max(...M.map((r) => r[j])),
      })),
    );
    rows = rowIdx.map((i) => mine[i]);
    cols = colIdx.map((j) => theirs[j]);
    const look = {
      depth,
      width: opts.width ?? 5,
      iterations: 250,
      switches: opts.switches,
      tera: opts.tera,
      mega: opts.mega ?? true,
      myTeraUsed: opts.myTeraUsed,
      oppTeraUsed: opts.oppTeraUsed,
      myMegaUsed: opts.myMegaUsed,
      oppMegaUsed: opts.oppMegaUsed,
      evaluator: opts.evaluator,
      chance: opts.chance,
      chanceSeed: opts.chanceSeed,
      slotWidth: opts.slotWidth,
      policy: opts.policy,
      policyKeep: opts.policyKeep,
    };
    matrix = rows.map(() => new Array(cols.length).fill(0));
    // Deeper turns are searched on the most likely spread scenario only (unless hedgeDeep is set):
    // the one-turn matrix above already hedges across spreads, and this makes the look-ahead ~3x faster.
    const deep = opts.hedgeDeep ? scenarios : [{ ...scenarios.reduce((a, b) => (b.weight > a.weight ? b : a)), weight: 1 }];
    for (const sc of deep) {
      const part = lookaheadMatrix(sc.state, rows, cols, look, stats);
      part.forEach((r, i) => r.forEach((v, j) => (matrix[i][j] += sc.weight * v)));
    }
    sol = solveZeroSum(matrix, opts.iterations ?? 3000);
  }

  const scored: ScoredPlay[] = rows.map((a, i) => ({
    action: a,
    text: describeJoint(state, 0, a),
    expected: matrix[i].reduce((acc, v, j) => acc + v * sol.col[j], 0),
    worstCase: Math.min(...matrix[i]),
    probability: sol.row[i],
  }));
  const opp: ScoredPlay[] = cols.map((a, j) => ({
    action: a,
    text: describeJoint(state, 1, a),
    expected: matrix.reduce((acc, r, i) => acc + r[j] * sol.row[i], 0),
    worstCase: Math.max(...matrix.map((r) => r[j])),
    probability: sol.col[j],
  }));
  const top = opts.top ?? 5;
  // Best expected value against the opponent's mix first (ties broken by the worst case), so equally
  // good plays are listed in a useful order rather than by how the solver happened to split them.
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const byPreference = (x: ScoredPlay, y: ScoredPlay) =>
    r2(y.expected) - r2(x.expected) || y.worstCase - x.worstCase || y.probability - x.probability;
  return {
    value: sol.value,
    plays: [...scored].sort(byPreference).slice(0, top),
    safest: scored[maximin(matrix).index],
    // Opponent values are from my point of view: lower is better for them.
    opponent: [...opp].sort((x, y) => y.probability - x.probability || x.expected - y.expected).slice(0, top),
    matrixSize: [mine.length, theirs.length],
    scenarios: scenarios.map((s) => ({ label: s.label, weight: s.weight })),
    depth,
    stats,
    game: { rows, cols, matrix, row: sol.row, col: sol.col },
  };
}

/** Union of the best candidates by equilibrium probability, expected value and worst case. */
function pickCandidates(k: number, scores: { p: number; ev: number; worst: number }[]): number[] {
  const idx = scores.map((_, i) => i);
  const lists = [
    [...idx].sort((a, b) => scores[b].p - scores[a].p || scores[b].ev - scores[a].ev),
    [...idx].sort((a, b) => scores[b].ev - scores[a].ev),
    [...idx].sort((a, b) => scores[b].worst - scores[a].worst),
  ];
  const out: number[] = [];
  for (let r = 0; out.length < Math.min(k, idx.length); r++)
    for (const l of lists) if (r < l.length && !out.includes(l[r]) && out.length < k) out.push(l[r]);
  return out;
}

export interface ReplacementPlay {
  choice: number[];
  text: string;
  expected: number;
  worstCase: number;
  probability: number;
}

export interface ReplacementRecommendation {
  value: number;
  mine: ReplacementPlay[];
  opponent: ReplacementPlay[];
  stats: SearchStats;
}

/**
 * Who to send in when a slot is empty at the start of a turn (after a knockout). Each pair of
 * replacement choices is scored by searching the following turn(s).
 */
export function recommendReplacement(state: BattleState, opts: RecommendOptions = {}): ReplacementRecommendation {
  const mine = replacementChoices(state, 0);
  const theirs = replacementChoices(state, 1);
  const scenarios = spreadScenarios(state, opts.opponentSpreads);
  const stats: SearchStats = { nodes: 0, resolutions: 0 };
  const look = {
    depth: Math.max(1, opts.depth ?? 1),
    width: opts.width ?? 5,
    iterations: 400,
    switches: opts.switches,
    tera: opts.tera,
    mega: opts.mega ?? true,
    myTeraUsed: opts.myTeraUsed,
    oppTeraUsed: opts.oppTeraUsed,
    myMegaUsed: opts.myMegaUsed,
    oppMegaUsed: opts.oppMegaUsed,
    evaluator: opts.evaluator,
    slotWidth: opts.slotWidth,
  };
  const M: number[][] = mine.map(() => new Array(theirs.length).fill(0));
  for (const sc of scenarios) {
    const speed = (side: SideID, idx: number) => effectiveSpeed(sc.state, side, sc.state.sides[side].team[idx]);
    mine.forEach((a, i) =>
      theirs.forEach((b, j) => {
        const next = cloneState(sc.state);
        applyReplacements(next, [a, b], speed);
        M[i][j] += sc.weight * nodeValue(next, look.depth, look, stats);
      }),
    );
  }
  const sol = solveZeroSum(M, opts.iterations ?? 3000);
  const name = (side: SideID, c: number[]) =>
    c.length === 0 ? '(no choice)' : c.map((i) => state.sides[side].team[i].set.nickname ?? state.sides[side].team[i].set.species).join(' + ');
  const byP = (x: ReplacementPlay, y: ReplacementPlay) => y.probability - x.probability || y.expected - x.expected;
  return {
    value: sol.value,
    mine: mine
      .map((c, i) => ({
        choice: c,
        text: name(0, c),
        expected: M[i].reduce((acc, v, j) => acc + v * sol.col[j], 0),
        worstCase: Math.min(...M[i]),
        probability: sol.row[i],
      }))
      .sort(byP),
    opponent: theirs
      .map((c, j) => ({
        choice: c,
        text: name(1, c),
        expected: M.reduce((acc, r, i) => acc + r[j] * sol.row[i], 0),
        worstCase: Math.max(...M.map((r) => r[j])),
        probability: sol.col[j],
      }))
      .sort(byP),
    stats,
  };
}
