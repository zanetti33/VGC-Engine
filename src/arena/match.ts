import type { PolicyPrior } from '../nn/policy.js';
import { activePokemon, isUp, type BattleState, type SideID } from '../battle/state.js';
import { applyReplacements, needsReplacement } from '../battle/replace.js';
import { buildBoard } from '../battle/setup.js';
import { seededRng, settleFaints, type Rng } from '../battle/random.js';
import { effectiveSpeed, resolveTurn } from '../battle/turn.js';
import type { Evaluator } from '../eval/evaluate.js';
import type { JointAction } from '../battle/actions.js';
import { mcts, modelSimulator } from '../search/mcts.js';
import { showdownSimulator } from '../showdown/mcts-sim.js';
import type { ShowdownBattle } from '../showdown/referee.js';
import type { StatSystem } from '../format.js';
import { inferSpreads } from '../infer/spreads.js';
import { recommendPreview, type PreviewRecommendation } from '../search/preview.js';
import { recommend, recommendReplacement, type Recommendation } from '../search/recommend.js';
import { OpponentModel } from '../search/opponent-model.js';
import type { TeamMember } from '../types.js';

/**
 * Bot-versus-bot games with real luck (damage rolls, crits, accuracy, secondary effects), to
 * measure whether a change to the search or the evaluation makes the engine stronger.
 *
 * Both bots see both full team sheets (open team sheets plus the guessed spreads), so a match
 * measures decision making, not information.
 */
export interface Agent {
  name: string;
  depth?: number;
  width?: number;
  rootWidth?: number;
  chance?: number;
  slotWidth?: number;
  /** Learned policy prior for pruning (prior=nn). */
  policy?: PolicyPrior;
  policyKeep?: number;
  evaluator?: Evaluator;
  /** 'matrix' = pruned matrix-game look-ahead (default); 'mcts' = Monte Carlo tree search. */
  search?: 'matrix' | 'mcts';
  /** MCTS: iterations per decision, and the simulator it plays turns on. */
  iterations?: number;
  timeMs?: number;
  sim?: 'model' | 'showdown';
  /** Learn the opponent's habits during the game and lean towards the best answer to them. */
  exploit?: boolean;
  /** 'mix' samples the equilibrium mixed strategy (default), 'best' always plays the top choice. */
  style?: 'mix' | 'best';
}

export interface GameResult {
  /** 0 or 1: the side that won, or undefined for a draw (turn limit). */
  winner?: SideID;
  turns: number;
  /** Pokémon left on each side at the end. */
  left: [number, number];
}

/** Give every Pokémon without stats its most likely spread, so both sides are complete. */
export function completeTeam(team: TeamMember[], system: StatSystem): TeamMember[] {
  return team.map((m) => {
    if (m.evs && Object.keys(m.evs).length > 0) return m;
    const sp = inferSpreads(m, system)[0];
    return { ...m, nature: sp.nature, evs: sp.evs, ivs: sp.ivs };
  });
}

export function sample<T>(items: { probability: number; v: T }[], rng: Rng): T {
  if (items.length === 0) throw new Error('Nothing to choose from');
  const total = items.reduce((a, b) => a + Math.max(0, b.probability), 0);
  if (total <= 0) return items[0].v;
  let r = rng() * total;
  for (const it of items) {
    r -= Math.max(0, it.probability);
    if (r <= 0) return it.v;
  }
  return items[items.length - 1].v;
}

const previewCache = new Map<string, PreviewRecommendation>();

/** Which 4 to bring, leads first: sampled from the preview's lead mix (or its top lead). */
export function bring(team: TeamMember[], foe: TeamMember[], system: StatSystem, agent: Agent, rng: Rng, key: string): string[] {
  let pv = previewCache.get(key);
  if (!pv) {
    pv = recommendPreview(team, foe, { statSystem: system });
    previewCache.set(key, pv);
  }
  const lead = agent.style === 'best' ? pv.leads[0] : sample(pv.leads.map((l) => ({ probability: l.probability, v: l })), rng);
  const order = [...pv.bring, ...[...pv.matchups].sort((a, b) => b.score - a.score).map((m) => team.findIndex((t) => (t.nickname ?? t.species) === m.name))];
  const back = [...new Set(order.filter((i) => i >= 0 && !lead.leads.includes(i)))].slice(0, Math.min(4, team.length) - 2);
  return [...lead.leads, ...back].map((i) => team[i].nickname ?? team[i].species);
}

function used(s: BattleState) {
  return {
    myMegaUsed: s.sides[0].team.some((p) => p.megaEvolved),
    oppMegaUsed: s.sides[1].team.some((p) => p.megaEvolved),
    myTeraUsed: s.sides[0].team.some((p) => p.terastallized),
    oppTeraUsed: s.sides[1].team.some((p) => p.terastallized),
  };
}

export function searchOptions(agent: Agent, s: BattleState, tera: boolean, seed: number) {
  return {
    depth: agent.depth ?? 2,
    width: agent.width,
    rootWidth: agent.rootWidth,
    chance: agent.chance,
    slotWidth: agent.slotWidth,
    policy: agent.policy,
    policyKeep: agent.policyKeep,
    chanceSeed: seed,
    evaluator: agent.evaluator,
    switches: true,
    mega: true,
    tera,
    top: 1000,
    ...used(s),
  };
}

/**
 * An agent's move for one side: its mixed strategy, sampled (or its top choice with style 'best').
 * `showdown` is the real battle, needed by MCTS agents searching on Showdown's simulator.
 */
export interface Decision {
  action: JointAction;
  /** What the agent expected the opponent to play (for its opponent model). */
  expected?: { cols: JointAction[]; col: number[] };
  /** The search's value of the position, from side 0's view (matrix search only). */
  value?: number;
  /** The search's root candidates and equilibrium strategy, from the deciding side's view. */
  strategy?: { rows: JointAction[]; row: number[] };
}

export function decide(
  agent: Agent,
  side: SideID,
  s: BattleState,
  tera: boolean,
  seed: number,
  rng: Rng,
  showdown?: ShowdownBattle,
  model?: OpponentModel,
): Decision {
  let list: { probability: number; action: JointAction }[];
  let expected: Decision['expected'];
  let value: number | undefined;
  let strategy: Decision['strategy'];
  if (agent.search === 'mcts') {
    const o = {
      iterations: agent.iterations ?? (agent.timeMs ? 1e9 : 2000),
      timeMs: agent.timeMs,
      depth: agent.depth ?? 3,
      evaluator: agent.evaluator,
      seed,
      switches: true,
      mega: true,
      tera,
    };
    const r = agent.sim === 'showdown' && showdown ? mcts(showdown, showdownSimulator, o) : mcts(s, modelSimulator, o);
    list = r.plays[side];
  } else {
    const rec = recommend(s, searchOptions(agent, s, tera, seed));
    value = rec.value;
    const g = rec.game;
    // The matrix is from side 0's view: side 1 sees it transposed and negated.
    const view: Recommendation =
      side === 0
        ? rec
        : { ...rec, game: { rows: g.cols, cols: g.rows, row: g.col, col: g.row, matrix: g.cols.map((_, j) => g.rows.map((__, i) => -g.matrix[i][j])) } };
    expected = { cols: view.game.cols, col: view.game.col };
    strategy = { rows: view.game.rows, row: view.game.row };
    list = model && agent.exploit ? model.adjust(view) : view.game.rows.map((a, i) => ({ action: a, probability: view.game.row[i] }));
    if (agent.style === 'best') {
      const order = side === 0 ? rec.plays : rec.opponent;
      if (!(model && agent.exploit)) return { action: order[0].action, expected, value, strategy };
    }
  }
  if (agent.style === 'best') return { action: [...list].sort((a, b) => b.probability - a.probability)[0].action, expected, value, strategy };
  return { action: sample(list.map((p) => ({ probability: p.probability, v: p.action })), rng), expected, value, strategy };
}

const left = (s: BattleState, side: SideID) => s.sides[side].team.filter(isUp).length;

/**
 * Play one game: `agents[0]` with `teams[0]` on side 0 against `agents[1]` with `teams[1]`.
 * Teams must be complete (see completeTeam). `seed` fixes every random draw.
 */
export function playGame(
  teams: [TeamMember[], TeamMember[]],
  agents: [Agent, Agent],
  system: StatSystem,
  seed: number,
  opts: { maxTurns?: number; log?: (line: string) => void; teamKeys?: [string, string]; onPosition?: (s: BattleState) => void } = {},
): GameResult {
  const rng = seededRng(seed);
  const tera = system === 'ev';
  const keys = opts.teamKeys ?? ['a', 'b'];
  const b0 = bring(teams[0], teams[1], system, agents[0], rng, `${keys[0]}>${keys[1]}`);
  const b1 = bring(teams[1], teams[0], system, agents[1], rng, `${keys[1]}>${keys[0]}`);
  opts.log?.(`Bring: ${b0.join(', ')}  vs  ${b1.join(', ')}`);
  let s = buildBoard(
    teams[0],
    teams[1],
    { me: { active: [b0[0], b0[1]], bench: b0.slice(2) }, opp: { active: [b1[0], b1[1]], bench: b1.slice(2) } },
    { statSystem: system },
  ).state;
  const maxTurns = opts.maxTurns ?? 40;
  const models = [new OpponentModel(), new OpponentModel()];
  const pivot = (st: BattleState, side: SideID, _slot: unknown, bench: number[]) => {
    const t = st.sides[side].team;
    return [...bench].sort((a, c) => t[c].hp / t[c].stats.hp - t[a].hp / t[a].stats.hp)[0];
  };

  for (let turn = 0; turn < maxTurns; turn++) {
    const done = ([0, 1] as SideID[]).find((side) => left(s, side) === 0);
    if (done !== undefined) return { winner: (1 - done) as SideID, turns: s.turn - 1, left: [left(s, 0), left(s, 1)] };

    if (needsReplacement(s)) {
      const pick = (side: SideID) => {
        const agent = agents[side];
        if (!needsReplacement(s, side)) return [];
        const r = recommendReplacement(s, { ...searchOptions(agent, s, tera, seed + turn), depth: 1 });
        const list = side === 0 ? r.mine : r.opponent;
        return agent.style === 'best' ? list[0].choice : sample(list.map((x) => ({ probability: x.probability, v: x.choice })), rng);
      };
      const choices: [number[], number[]] = [pick(0), pick(1)];
      applyReplacements(s, choices, (side, i) => effectiveSpeed(s, side, s.sides[side].team[i]));
    }

    opts.onPosition?.(s);
    const decisions = ([0, 1] as SideID[]).map((side) => decide(agents[side], side, s, tera, seed * 31 + turn, rng, undefined, models[side]));
    const actions = [decisions[0].action, decisions[1].action] as const;
    models[0].observe(actions[1], decisions[0].expected);
    models[1].observe(actions[0], decisions[1].expected);
    const log: string[] = [];
    const next = resolveTurn(s, [actions[0], actions[1]], { replace: 'none', rng, choosePivot: pivot, log: opts.log ? log : undefined });
    settleFaints(next);
    if (opts.log) {
      const who = (side: SideID) => [0, 1].map((slot) => activePokemon(s, side, slot as 0 | 1)?.set.species ?? '-').join(' + ');
      opts.log(`Turn ${s.turn}: ${who(0)} vs ${who(1)}`);
      for (const l of log) opts.log('  ' + l);
    }
    s = next;
  }
  const l: [number, number] = [left(s, 0), left(s, 1)];
  const hp = (side: SideID) => s.sides[side].team.reduce((a, p) => a + (isUp(p) ? p.hp / p.stats.hp : 0), 0);
  // Turn limit: the side with more Pokémon (then more HP) left wins; equal = draw.
  const winner = l[0] !== l[1] ? (l[0] > l[1] ? 0 : 1) : Math.abs(hp(0) - hp(1)) > 0.05 ? (hp(0) > hp(1) ? 0 : 1) : undefined;
  return { winner, turns: maxTurns, left: l };
}
