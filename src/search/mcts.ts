import { slotActions, type Action, type EnumerateOptions, type JointAction } from '../battle/actions.js';
import { seededRng, settleFaints, type Rng } from '../battle/random.js';
import { applyReplacements, greedyReplacement, needsReplacement } from '../battle/replace.js';
import { cloneState, isUp, type BattleState, type SideID, type SlotID } from '../battle/state.js';
import { effectiveSpeed, resolveTurn } from '../battle/turn.js';
import { evaluate, type Evaluator } from '../eval/evaluate.js';

/**
 * Monte Carlo tree search for simultaneous-move doubles (decoupled UCT, open loop).
 *
 * Every iteration replays the game from the root with fresh luck: each side picks an action for
 * each of its two slots with UCB1 on that slot's own statistics, the turn is played on a
 * simulator, and after `depth` turns (or the end of the game) the board is evaluated and the
 * result is credited to every choice made on the way. The root's visit counts become each side's
 * mixed strategy.
 *
 * The simulator is pluggable: the engine's own turn model (fast, approximate) or Pokémon
 * Showdown's simulator (exact, ~100x slower), see src/showdown/mcts-sim.ts.
 */
export interface Simulator<S> {
  /** An independent copy of the position (with fresh luck when the simulator has its own). */
  copy(s: S, seed: number): S;
  /** The engine's model of the position (to list actions and evaluate). */
  model(s: S): BattleState;
  /** Play one turn (including replacements after knockouts); returns the new position. */
  step(s: S, actions: [JointAction, JointAction], rng: Rng): S;
}

export interface MctsOptions extends Omit<EnumerateOptions, 'megaUsed' | 'teraUsed'> {
  iterations?: number;
  /** Time limit in milliseconds (whichever comes first with iterations). */
  timeMs?: number;
  /** Turns played per iteration before evaluating (default 3). */
  depth?: number;
  /** UCB exploration constant on the [-1, 1] value scale (default 0.7). */
  exploration?: number;
  evaluator?: Evaluator;
  seed?: number;
  megaUsed?: [boolean, boolean];
  teraUsed?: [boolean, boolean];
}

interface SlotStats {
  actions: Action[];
  n: number[];
  w: number[];
}

interface Node {
  n: number;
  slots: [SlotStats, SlotStats][]; // [side][slot]
  children: Map<string, Node>;
}

export interface MctsPlay {
  action: JointAction;
  probability: number;
}

export interface MctsResult {
  /** Each side's mixed strategy over joint actions (most likely first). */
  plays: [MctsPlay[], MctsPlay[]];
  /** Root value, side 0's view, on the [-1, 1] scale. */
  value: number;
  iterations: number;
}

const actionKey = (a: Action) => JSON.stringify(a);
const into = (a: Action) => (a.kind === 'switch' ? a.to : a.kind === 'move' ? a.switchTo : undefined);

function makeNode(s: BattleState, opts: MctsOptions): Node {
  const slots = ([0, 1] as SideID[]).map((side) =>
    ([0, 1] as SlotID[]).map((slot) => {
      const actions = slotActions(s, side, slot, {
        switches: opts.switches,
        mega: opts.mega,
        tera: opts.tera,
        megaUsed: opts.megaUsed?.[side] || s.sides[side].team.some((p) => p.megaEvolved),
        teraUsed: opts.teraUsed?.[side] || s.sides[side].team.some((p) => p.terastallized),
      });
      return { actions, n: new Array(actions.length).fill(0), w: new Array(actions.length).fill(0) };
    }),
  ) as [SlotStats, SlotStats][];
  return { n: 0, slots, children: new Map() };
}

function ucb(st: SlotStats, total: number, c: number, rng: Rng, exclude?: (a: Action) => boolean): number {
  let best = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < st.actions.length; i++) {
    if (exclude?.(st.actions[i])) continue;
    const score = st.n[i] === 0 ? 1e9 + rng() : st.w[i] / st.n[i] + c * Math.sqrt(Math.log(total + 1) / st.n[i]);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best < 0 ? 0 : best;
}

/** Choose both slots of a side, avoiding illegal pairs (same switch-in, two Megas, two Teras). */
function chooseSide(node: Node, side: SideID, c: number, rng: Rng): [number, number] {
  const [s0, s1] = node.slots[side];
  const i = ucb(s0, node.n, c, rng);
  const a = s0.actions[i];
  const clash = (b: Action) =>
    (into(a) !== undefined && into(a) === into(b)) ||
    (a.kind === 'move' && b.kind === 'move' && (!!(a.mega && b.mega) || !!(a.tera && b.tera)));
  const j = ucb(s1, node.n, c, rng, clash);
  return [i, j];
}

export function mcts<S>(root: S, sim: Simulator<S>, opts: MctsOptions = {}): MctsResult {
  const rng = seededRng(opts.seed ?? 1);
  const evaluator = opts.evaluator ?? evaluate;
  const depth = opts.depth ?? 3;
  const c = opts.exploration ?? 0.7;
  const maxIter = opts.iterations ?? 2000;
  const deadline = opts.timeMs ? Date.now() + opts.timeMs : Infinity;
  const rootNode = makeNode(sim.model(root), opts);
  let it = 0;
  for (; it < maxIter && (it % 16 !== 0 || Date.now() < deadline); it++) {
    let s = sim.copy(root, (opts.seed ?? 1) * 1000003 + it);
    let node = rootNode;
    const path: { node: Node; picks: [[number, number], [number, number]] }[] = [];
    for (let d = 0; d < depth; d++) {
      const m = sim.model(s);
      if (!m.sides[0].team.some(isUp) || !m.sides[1].team.some(isUp)) break;
      const picks: [[number, number], [number, number]] = [chooseSide(node, 0, c, rng), chooseSide(node, 1, c, rng)];
      path.push({ node, picks });
      const joint = ([0, 1] as SideID[]).map((side) => [node.slots[side][0].actions[picks[side][0]], node.slots[side][1].actions[picks[side][1]]] as JointAction);
      s = sim.step(s, [joint[0], joint[1]], rng);
      const key = picks.flat().join(',');
      let child = node.children.get(key);
      if (!child) {
        // Open loop: the child's actions come from the first position reached through it.
        child = makeNode(sim.model(s), opts);
        node.children.set(key, child);
      }
      node = child;
    }
    const v = Math.tanh(evaluator(sim.model(s)) / 2);
    for (const { node: nd, picks } of path) {
      nd.n++;
      for (const side of [0, 1] as SideID[]) {
        const r = side === 0 ? v : -v;
        for (const slot of [0, 1] as SlotID[]) {
          const st = nd.slots[side][slot];
          st.n[picks[side][slot]]++;
          st.w[picks[side][slot]] += r;
        }
      }
    }
  }
  const plays = ([0, 1] as SideID[]).map((side) => jointPolicy(rootNode, side)) as [MctsPlay[], MctsPlay[]];
  const s0 = rootNode.slots[0][0];
  const value = s0.n.reduce((a, n, i) => a + s0.w[i], 0) / Math.max(1, s0.n.reduce((a, n) => a + n, 0));
  return { plays, value, iterations: it };
}

/** Joint mixed strategy from each slot's visit counts (top few per slot, illegal pairs removed). */
function jointPolicy(node: Node, side: SideID): MctsPlay[] {
  const [s0, s1] = node.slots[side];
  const top = (st: SlotStats) =>
    st.actions
      .map((a, i) => ({ a, p: st.n[i] }))
      .sort((x, y) => y.p - x.p)
      .slice(0, 5)
      .filter((x, i) => i === 0 || x.p > 0);
  const out: MctsPlay[] = [];
  for (const x of top(s0))
    for (const y of top(s1)) {
      const a = x.a;
      const b = y.a;
      if (into(a) !== undefined && into(a) === into(b)) continue;
      if (a.kind === 'move' && b.kind === 'move' && ((a.mega && b.mega) || (a.tera && b.tera))) continue;
      out.push({ action: [a, b], probability: x.p * y.p });
    }
  const total = out.reduce((acc, p) => acc + p.probability, 0) || 1;
  out.forEach((p) => (p.probability /= total));
  // Drop very rare combinations (exploration noise), then renormalise.
  const kept = out.filter((p) => p.probability >= 0.02);
  const list = kept.length ? kept : out;
  const t2 = list.reduce((acc, p) => acc + p.probability, 0) || 1;
  return list.map((p) => ({ ...p, probability: p.probability / t2 })).sort((x, y) => y.probability - x.probability);
}

/** The engine's own turn model as an MCTS simulator (luck sampled with the iteration's generator). */
export const modelSimulator: Simulator<BattleState> = {
  copy: (s) => cloneState(s),
  model: (s) => s,
  step: (s, actions, rng) => {
    const pivot = (st: BattleState, side: SideID, _slot: SlotID, bench: number[]) => {
      const t = st.sides[side].team;
      return [...bench].sort((a, b) => t[b].hp / t[b].stats.hp - t[a].hp / t[a].stats.hp)[0];
    };
    const next = resolveTurn(s, actions, { replace: 'none', rng, choosePivot: pivot });
    settleFaints(next);
    if (needsReplacement(next)) {
      applyReplacements(next, [greedyReplacement(next, 0), greedyReplacement(next, 1)], (side, i) =>
        effectiveSpeed(next, side, next.sides[side].team[i]),
      );
    }
    return next;
  },
};
