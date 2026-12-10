/**
 * Self-improvement loop (AlphaZero-style, with the engine's matrix search in place of MCTS):
 *
 *   1. self-play on Showdown with the current best value network (and v1 as sparring partner),
 *   2. retrain the value network on the most recent data (and the policy prior),
 *   3. gate: the new network plays the best one in the arena; it is promoted if it scores above
 *      the threshold.
 *
 *   npx tsx scripts/selfplay-loop.ts --iterations 3 --games 800 --gate-games 160
 *
 * Hardware: self-play and the arena run one worker process per core (--workers auto, capped by
 * memory at ~2 GB each), which is where the time goes. Training runs on the GPU with PyTorch
 * when it is installed (training/train_torch.py, CUDA if available), otherwise in TypeScript on
 * the CPU (--trainer ts | torch | auto).
 *
 * Every step is a separate process, so the loop can be stopped and resumed: finished iterations
 * are kept in data/nn/loop/.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseWorkers } from '../src/util/parallel.js';

const { values } = parseArgs({
  options: {
    iterations: { type: 'string', default: '3' },
    games: { type: 'string', default: '800' },
    'gate-games': { type: 'string', default: '160' },
    workers: { type: 'string', default: 'auto' },
    threshold: { type: 'string', default: '0.53' },
    window: { type: 'string', default: '3' },
    dir: { type: 'string', default: 'data/nn/loop' },
    best: { type: 'string', default: 'data/nn/value.json' },
    trainer: { type: 'string', default: 'auto' },
    hidden: { type: 'string', default: '32' },
    python: { type: 'string' },
  },
});

const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const tsx = (script: string, args: string[]) => run(process.execPath, ['--import', 'tsx', script, ...args]);
const last = (s: string, n: number) => s.trim().split('\n').slice(-n).join('\n');

/** A Python with PyTorch, if there is one. */
function findPython(): string | undefined {
  for (const p of values.python ? [values.python] : ['python3', 'python']) {
    const r = spawnSync(p, ['-c', 'import torch; print(torch.cuda.is_available())'], { encoding: 'utf8' });
    if (r.status === 0) {
      console.log(`trainer: PyTorch via ${p}, CUDA ${r.stdout.trim() === 'True' ? 'available' : 'not available (CPU)'}`);
      return p;
    }
  }
  return undefined;
}

const dir = values.dir!;
mkdirSync(dir, { recursive: true });
const workers = parseWorkers(values.workers);
console.log(`${workers} worker processes`);
const python = values.trainer === 'ts' ? undefined : findPython();
if (values.trainer === 'torch' && !python) throw new Error('--trainer torch: no Python with PyTorch found (pip install torch)');
if (!python) console.log('trainer: TypeScript on the CPU');
const best = join(dir, 'best.json');
if (!existsSync(best)) copyFileSync(values.best!, best);
const done = readdirSync(dir).filter((f) => /^value-\d+\.json$/.test(f)).length;

for (let it = done + 1; it <= done + Number(values.iterations); it++) {
  console.log(`== iteration ${it}`);
  const seed = String(200000 + it * 10000);
  const t0 = Date.now();
  tsx('scripts/gen-data.ts', [
    '--games', values.games!, '--seed', seed, '--workers', String(workers),
    '--agents', `depth=2,eval=nn:${best};depth=2`,
    '--out', join(dir, `selfplay-${it}.jsonl`), '--policy', join(dir, `policy-${it}.jsonl`),
  ]);
  console.log(`self-play: ${((Date.now() - t0) / 60000).toFixed(1)} min`);
  // Train on the last `window` iterations (older data came from weaker play).
  const from = String(Math.max(1, it - Number(values.window) + 1));
  const candidate = join(dir, `value-${it}.json`);
  const policy = join(dir, `policy-${it}.json`);
  const valueData = join(dir, 'selfplay-*-*.jsonl');
  const policyData = join(dir, 'policy-*-*.jsonl');
  if (python) {
    console.log(last(run(python, ['training/train_torch.py', 'value', '--data', valueData, '--min-iter', from, '--hidden', values.hidden!, '--out', candidate]), 2));
    console.log(last(run(python, ['training/train_torch.py', 'policy', '--data', policyData, '--min-iter', from, '--out', policy]), 4));
  } else {
    console.log(last(tsx('scripts/train-value.ts', ['--data', valueData, '--min-iter', from, '--hidden', values.hidden!, '--l2', '0.001', '--out', candidate]), 2));
    console.log(last(tsx('scripts/train-policy.ts', ['--data', policyData, '--out', policy]), 4));
  }
  const out = tsx('scripts/arena.ts', [
    '--a', `depth=2,eval=nn:${candidate}`, '--b', `depth=2,eval=nn:${best}`,
    '--pool', 'examples/teams', '--split', 'train', '--shuffle', '--games', values['gate-games']!, '--workers', String(workers), '--seed', seed,
  ]);
  const m = /A scores ([\d.]+)%/.exec(out);
  const score = m ? Number(m[1]) / 100 : 0;
  console.log(`gate: new network scores ${(100 * score).toFixed(1)}% against the best`);
  if (score > Number(values.threshold)) {
    copyFileSync(candidate, best);
    copyFileSync(policy, join(dir, 'policy-best.json'));
    console.log('promoted');
  } else console.log('kept the previous best');
}
