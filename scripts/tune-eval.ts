/**
 * Fit the evaluation weights on self-play games: play games with real luck, record the board
 * features at the start of every turn, and fit a logistic regression of "side 0 won" on them.
 * The fitted weights are on the log-odds scale (a board worth +1 is won ~73% of the time).
 *
 *   npx tsx scripts/tune-eval.ts --games 200 --workers 4 --agent "depth=1" > weights.json
 *
 * Team pairs: the Champions examples and the Scarlet/Violet examples (both orientations).
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseAgent } from '../src/arena/agents.js';
import { completeTeam, playGame } from '../src/arena/match.js';
import { evaluate } from '../src/eval/evaluate.js';
import { FEATURES, features } from '../src/eval/features.js';
import { applyStatSystem } from '../src/format.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { latestRegulation, setActiveRegulation } from '../src/regulation/index.js';

const { values } = parseArgs({
  options: {
    games: { type: 'string', default: '100' },
    workers: { type: 'string', default: '1' },
    agent: { type: 'string', default: 'depth=1' },
    seed: { type: 'string', default: '7' },
    shard: { type: 'string' },
    data: { type: 'string' },
    save: { type: 'string' },
  },
});

const PAIRS = [
  ['examples/champions-team.txt', 'examples/champions-opp-sheet.txt'],
  ['examples/my-team.txt', 'examples/opp-sheet.txt'],
];

interface Sample {
  x: number[];
  v1: number;
  y: number;
  game: number;
}

function runShard(shard: number, of: number): Sample[] {
  const agent = parseAgent(values.agent!);
  const out: Sample[] = [];
  for (let g = shard; g < Number(values.games); g += of) {
    const [f1, f2] = PAIRS[g % PAIRS.length];
    const t1 = applyStatSystem(parseTeamRaw(readFileSync(f1, 'utf8')));
    const system = t1.system;
    const t2 = applyStatSystem(parseTeamRaw(readFileSync(f2, 'utf8')), system);
    setActiveRegulation(system === 'sp' ? latestRegulation('champions') : undefined);
    const swap = Math.floor(g / PAIRS.length) % 2 === 1;
    const teams = [completeTeam(t1.team, system), completeTeam(t2.team, system)];
    const positions: { x: number[]; v1: number }[] = [];
    const r = playGame(swap ? [teams[1], teams[0]] : [teams[0], teams[1]], [agent, agent], system, Number(values.seed) * 7907 + g, {
      teamKeys: swap ? [`${f2}`, `${f1}`] : [`${f1}`, `${f2}`],
      onPosition: (s) => {
        const f = features(s);
        positions.push({ x: FEATURES.map((k) => f[k]), v1: evaluate(s) });
      },
    });
    if (r.winner === undefined) continue;
    for (const p of positions) out.push({ ...p, y: r.winner === 0 ? 1 : 0, game: g });
    console.error(`game ${g}: side ${r.winner} wins, ${positions.length} positions`);
  }
  return out;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** L2-regularised logistic regression by gradient descent (no intercept: the features are differences). */
function fit(xs: number[][], ys: number[], l2 = 0.01, iters = 4000, lr = 0.05): number[] {
  const d = xs[0].length;
  const w = new Array(d).fill(0);
  for (let it = 0; it < iters; it++) {
    const g = new Array(d).fill(0);
    for (let i = 0; i < xs.length; i++) {
      const p = sigmoid(xs[i].reduce((a, v, k) => a + v * w[k], 0));
      for (let k = 0; k < d; k++) g[k] += (p - ys[i]) * xs[i][k];
    }
    for (let k = 0; k < d; k++) w[k] -= lr * (g[k] / xs.length + l2 * w[k]);
  }
  return w;
}

function logLoss(ps: number[], ys: number[]) {
  return -ps.reduce((a, p, i) => a + (ys[i] ? Math.log(Math.max(p, 1e-9)) : Math.log(Math.max(1 - p, 1e-9))), 0) / ps.length;
}

function report(samples: Sample[]) {
  // Hold out every 5th game to check the fit generalises.
  const train = samples.filter((s) => s.game % 5 !== 0);
  const test = samples.filter((s) => s.game % 5 === 0);
  const w = fit(train.map((s) => s.x), train.map((s) => s.y));
  // The current evaluation, rescaled to log-odds with a one-weight fit, for comparison.
  const [scale] = fit(train.map((s) => [s.v1]), train.map((s) => s.y));
  const acc = (ps: number[], ys: number[]) => ps.filter((p, i) => (p > 0.5 ? 1 : 0) === ys[i]).length / ps.length;
  const pNew = test.map((s) => sigmoid(s.x.reduce((a, v, k) => a + v * w[k], 0)));
  const pOld = test.map((s) => sigmoid(scale * s.v1));
  const ys = test.map((s) => s.y);
  console.error(`positions: ${train.length} train, ${test.length} test`);
  console.error(`held-out log-loss: tuned ${logLoss(pNew, ys).toFixed(3)} vs current ${logLoss(pOld, ys).toFixed(3)}`);
  console.error(`held-out accuracy: tuned ${(100 * acc(pNew, ys)).toFixed(1)}% vs current ${(100 * acc(pOld, ys)).toFixed(1)}%`);
  const all = fit(samples.map((s) => s.x), samples.map((s) => s.y));
  console.log(JSON.stringify(Object.fromEntries(FEATURES.map((k, i) => [k, Math.round(all[i] * 1000) / 1000])), null, 2));
}

async function main() {
  if (values.data) return report(JSON.parse(readFileSync(values.data, 'utf8')));
  if (values.shard) {
    const [i, of] = values.shard.split('/').map(Number);
    console.log(JSON.stringify(runShard(i, of)));
    return;
  }
  const workers = Number(values.workers);
  if (workers <= 1) return report(runShard(0, 1));
  const args = process.argv.slice(2).filter((x, i, all) => x !== '--workers' && all[i - 1] !== '--workers');
  const parts = await Promise.all(
    Array.from({ length: workers }, (_, i) =>
      new Promise<Sample[]>((resolve, reject) => {
        const child = spawn(process.execPath, [...process.execArgv, process.argv[1], ...args, '--shard', `${i}/${workers}`], { stdio: ['ignore', 'pipe', 'inherit'] });
        let text = '';
        child.stdout.on('data', (d) => (text += d));
        child.on('exit', (code) => (code === 0 ? resolve(JSON.parse(text)) : reject(new Error(`worker ${i} failed`))));
      }),
    ),
  );
  if (values.save) writeFileSync(values.save, JSON.stringify(parts.flat()));
  report(parts.flat());
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
