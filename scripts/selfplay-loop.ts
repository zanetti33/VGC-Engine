/**
 * Self-improvement loop (AlphaZero-style, with the engine's matrix search in place of MCTS):
 *
 *   1. self-play on Showdown with the current best value network (and v1 as sparring partner),
 *   2. retrain the value network on the most recent data (and the policy prior),
 *   3. gate: the new network plays the best one in the arena; it is promoted if it scores above
 *      the threshold.
 *
 *   npx tsx scripts/selfplay-loop.ts --iterations 3 --games 800 --gate-games 160 --workers 4
 *
 * Every step is a separate process (gen-data, train-value, train-policy, arena), so the loop can
 * be stopped and resumed: finished iterations are kept in data/nn/loop/. On a desktop CPU with
 * more cores, raise --workers: self-play is the slow part and scales with cores. A GPU would not
 * help these small networks.
 */
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    iterations: { type: 'string', default: '3' },
    games: { type: 'string', default: '800' },
    'gate-games': { type: 'string', default: '160' },
    workers: { type: 'string', default: '4' },
    threshold: { type: 'string', default: '0.53' },
    window: { type: 'string', default: '3' },
    dir: { type: 'string', default: 'data/nn/loop' },
    best: { type: 'string', default: 'data/nn/value.json' },
  },
});

const tsx = (script: string, args: string[]) =>
  execFileSync(process.execPath, ['--import', 'tsx', script, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const dir = values.dir!;
mkdirSync(dir, { recursive: true });
const workers = Number(values.workers);
const best = join(dir, 'best.json');
if (!existsSync(best)) copyFileSync(values.best!, best);
const done = readdirSync(dir).filter((f) => /^value-\d+\.json$/.test(f)).length;

for (let it = done + 1; it <= done + Number(values.iterations); it++) {
  console.log(`== iteration ${it}`);
  const seed = String(200000 + it * 10000);
  const gens = Array.from({ length: workers }, (_, i) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', 'scripts/gen-data.ts', '--games', values.games!, '--seed', seed, '--shard', `${i}/${workers}`,
          '--agents', `depth=2,eval=nn:${best};depth=2`, '--out', join(dir, `selfplay-${it}-${i}.jsonl`), '--policy', join(dir, `policy-${it}-${i}.jsonl`)],
        { stdio: 'inherit' },
      );
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`self-play shard ${i} failed`))));
    }),
  );
  await Promise.all(gens);
  // Train on the last `window` iterations (older data came from weaker play).
  const from = Math.max(1, it - Number(values.window) + 1);
  const pattern = join(dir, `selfplay-*.jsonl`);
  const candidate = join(dir, `value-${it}.json`);
  console.log(tsx('scripts/train-value.ts', ['--data', pattern, '--min-iter', String(from), '--hidden', '32', '--l2', '0.001', '--out', candidate]).split('\n').slice(-3).join('\n'));
  console.log(tsx('scripts/train-policy.ts', ['--data', join(dir, 'policy-*.jsonl'), '--out', join(dir, `policy-${it}.json`)]).split('\n').slice(-5).join('\n'));
  const out = tsx('scripts/arena.ts', ['--a', `depth=2,eval=nn:${candidate}`, '--b', `depth=2,eval=nn:${best}`, '--pool', 'examples/teams', '--games', values['gate-games']!, '--workers', String(workers), '--seed', seed]);
  const m = /A scores ([\d.]+)%/.exec(out);
  const score = m ? Number(m[1]) / 100 : 0;
  console.log(`gate: new network scores ${(100 * score).toFixed(1)}% against the best`);
  if (score > Number(values.threshold)) {
    copyFileSync(candidate, best);
    copyFileSync(join(dir, `policy-${it}.json`), join(dir, 'policy-best.json'));
    console.log('promoted');
  } else console.log('kept the previous best');
}
