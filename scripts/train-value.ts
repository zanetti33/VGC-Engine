/**
 * Train the value network on self-play data from scripts/gen-data.ts.
 *
 *   npx tsx scripts/train-value.ts --data "data/nn/selfplay-*.jsonl" --out data/nn/value.json
 *
 * Target = λ·outcome + (1−λ)·search value. Games (not positions) are split into training and
 * validation, so the validation loss is not flattered by near-identical positions of one game.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { seededRng } from '../src/battle/random.js';
import { INPUT_SIZE } from '../src/nn/encode.js';
import { Mlp } from '../src/nn/mlp.js';

const { values } = parseArgs({
  options: {
    data: { type: 'string', default: 'data/nn/selfplay-*.jsonl' },
    out: { type: 'string', default: 'data/nn/value.json' },
    lambda: { type: 'string', default: '0.5' },
    hidden: { type: 'string', default: '64,32' },
    epochs: { type: 'string', default: '40' },
    lr: { type: 'string', default: '0.001' },
    l2: { type: 'string', default: '0.0001' },
    seed: { type: 'string', default: '1' },
    /** Only files named like selfplay-<iteration>-<shard>.jsonl from this iteration on (selfplay-loop). */
    'min-iter': { type: 'string' },
  },
});

const pattern = values.data!;
const dir = dirname(pattern);
const re = new RegExp('^' + basename(pattern).replace(/[.]/g, '\\.').replace(/\*/g, '.*') + '$');
const minIter = values['min-iter'] ? Number(values['min-iter']) : undefined;
const files = readdirSync(dir)
  .filter((f) => re.test(f))
  .filter((f) => minIter === undefined || Number(/-(\d+)-\d+\.jsonl$/.exec(f)?.[1] ?? 0) >= minIter)
  .map((f) => join(dir, f));
const lambda = Number(values.lambda);
const rows: { x: number[]; y: number; z: number; g: string }[] = [];
for (const f of files) {
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line) continue;
    const r = JSON.parse(line) as { x: number[]; v: number; z: number; g: number };
    if (r.x.length !== INPUT_SIZE) continue;
    rows.push({ x: r.x, y: lambda * r.z + (1 - lambda) * r.v, z: r.z, g: `${f}:${r.g}` });
  }
}
const rng = seededRng(Number(values.seed));
const games = [...new Set(rows.map((r) => r.g))];
const validGames = new Set(games.filter(() => rng() < 0.15));
const train = rows.filter((r) => !validGames.has(r.g));
const valid = rows.filter((r) => validGames.has(r.g));
console.log(`${files.length} files, ${games.length} games, ${train.length} training / ${valid.length} validation positions`);

const sizes = [INPUT_SIZE, ...values.hidden!.split(',').map(Number), 1];
const net = Mlp.create(sizes, rng);
net.fitNormalisation(train.map((r) => r.x));
net.train(
  train.map((r) => r.x),
  train.map((r) => r.y),
  { epochs: Number(values.epochs), lr: Number(values.lr), l2: Number(values.l2), rng, valid: { xs: valid.map((r) => r.x), ys: valid.map((r) => r.y) }, log: console.log },
);
// How well does the sign predict the winner, against the cheap evaluation (feature index of tanh(v1/2))?
const decided = valid.filter((r) => r.z !== 0);
const acc = decided.filter((r) => Math.sign(net.predict(r.x)) === Math.sign(r.z)).length / decided.length;
const baseIdx = INPUT_SIZE - 6;
const baseAcc = decided.filter((r) => Math.sign(r.x[baseIdx] || 1e-9) === Math.sign(r.z)).length / decided.length;
console.log(`validation winner accuracy: net ${(acc * 100).toFixed(1)}%  v1 ${(baseAcc * 100).toFixed(1)}%`);
writeFileSync(values.out!, JSON.stringify(net.toJSON()));
console.log(`saved ${values.out}`);
