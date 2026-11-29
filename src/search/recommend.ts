import { describeAction, jointActions, type EnumerateOptions, type JointAction } from '../battle/actions.js';
import { computeStats, type BattleState, type SideID, cloneState } from '../battle/state.js';
import { resolveTurn } from '../battle/turn.js';
import { evaluate } from '../eval/evaluate.js';
import type { Spread } from '../types.js';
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
  return [describeAction(state, side, 0, a[0]), describeAction(state, side, 1, a[1])];
}

export function recommend(state: BattleState, opts: RecommendOptions = {}): Recommendation {
  const common: EnumerateOptions = { switches: opts.switches, tera: opts.tera, mega: opts.mega ?? true };
  const mine = jointActions(state, 0, { ...common, teraUsed: opts.myTeraUsed, megaUsed: opts.myMegaUsed });
  const theirs = jointActions(state, 1, { ...common, teraUsed: opts.oppTeraUsed, megaUsed: opts.oppMegaUsed });
  const scenarios = spreadScenarios(state, opts.opponentSpreads);
  const M: number[][] = mine.map(() => new Array(theirs.length).fill(0));
  for (const sc of scenarios) {
    for (let i = 0; i < mine.length; i++)
      for (let j = 0; j < theirs.length; j++) {
        M[i][j] += sc.weight * evaluate(resolveTurn(sc.state, [mine[i], theirs[j]]));
      }
  }
  const sol = solveZeroSum(M, opts.iterations ?? 3000);
  const scored: ScoredPlay[] = mine.map((a, i) => ({
    action: a,
    text: describeJoint(state, 0, a),
    expected: M[i].reduce((acc, v, j) => acc + v * sol.col[j], 0),
    worstCase: Math.min(...M[i]),
    probability: sol.row[i],
  }));
  const opp: ScoredPlay[] = theirs.map((a, j) => ({
    action: a,
    text: describeJoint(state, 1, a),
    expected: M.reduce((acc, r, i) => acc + r[j] * sol.row[i], 0),
    worstCase: Math.max(...M.map((r) => r[j])),
    probability: sol.col[j],
  }));
  const top = opts.top ?? 5;
  const byPreference = (x: ScoredPlay, y: ScoredPlay) => y.probability - x.probability || y.expected - x.expected;
  return {
    value: sol.value,
    plays: [...scored].sort(byPreference).slice(0, top),
    safest: scored[maximin(M).index],
    opponent: [...opp].sort(byPreference).slice(0, top),
    matrixSize: [mine.length, theirs.length],
    scenarios: scenarios.map((s) => ({ label: s.label, weight: s.weight })),
  };
}
