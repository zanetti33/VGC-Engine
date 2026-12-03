/**
 * Train the policy prior on the groups written by `gen-data.ts --policy`.
 *
 *   npx tsx scripts/train-policy.ts --data "data/nn/policy-*.jsonl" --out data/nn/policy.json
 *
 * Each group is one decision: the board, the candidate joint actions and the search's equilibrium
 * probabilities (0 for candidates the search did not keep). Loss: softmax cross-entropy.
 * Also reports how often the search's top play is in the prior's top-k, against the share expected
 * by chance, since that is what pruning needs.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { seededRng } from '../src/battle/random.js';
import { Mlp } from '../src/nn/mlp.js';
import { POLICY_INPUT } from '../src/nn/policy.js';

const { values } = parseArgs({
  options: {
    data: { type: 'string', default: 'data/nn/policy-*.jsonl' },
    out: { type: 'string', default: 'data/nn/policy.json' },
    hidden: { type: 'string', default: '48' },
    epochs: { type: 'string', default: '20' },
    lr: { type: 'string', default: '0.001' },
    l2: { type: 'string', default: '0.0001' },
    seed: { type: 'string', default: '1' },
  },
});

const dir = dirname(values.data!);
const re = new RegExp('^' + basename(values.data!).replace(/[.]/g, '\\.').replace(/\*/g, '.*') + '$');
const files = readdirSync(dir).filter((f) => re.test(f)).map((f) => join(dir, f));
type Group = { xs: number[][]; t: number[]; g: string };
const groups: Group[] = [];
for (const f of files)
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line) continue;
    const r = JSON.parse(line) as { b: number[]; c: number[][]; t: number[]; g: number };
    const sum = r.t.reduce((a, c) => a + c, 0);
    if (sum <= 0 || r.c.length < 2) continue;
    groups.push({ xs: r.c.map((c) => [...r.b, ...c]), t: r.t.map((x) => x / sum), g: `${f}:${r.g}` });
  }
const rng = seededRng(Number(values.seed));
const games = [...new Set(groups.map((g) => g.g))];
const validGames = new Set(games.filter(() => rng() < 0.15));
const train = groups.filter((g) => !validGames.has(g.g));
const valid = groups.filter((g) => validGames.has(g.g));
console.log(`${groups.length} decisions (${train.length} training / ${valid.length} validation)`);

const net = Mlp.create([POLICY_INPUT, ...values.hidden!.split(',').map(Number), 1], rng);
net.p.linearOut = true;
net.fitNormalisation(train.flatMap((g) => g.xs));
net.trainGroups(train, { epochs: Number(values.epochs), lr: Number(values.lr), l2: Number(values.l2), rng, valid, log: console.log });

for (const k of [3, 5, 8]) {
  let hit = 0;
  let chance = 0;
  for (const g of valid) {
    const best = g.t.indexOf(Math.max(...g.t));
    const z = g.xs.map((x) => net.predict(x));
    const order = z.map((_, i) => i).sort((a, b) => z[b] - z[a]);
    if (order.slice(0, k).includes(best)) hit++;
    chance += Math.min(1, k / g.xs.length);
  }
  console.log(`search's top play in the prior's top ${k}: ${((100 * hit) / valid.length).toFixed(1)}% (chance ${((100 * chance) / valid.length).toFixed(1)}%)`);
}
writeFileSync(values.out!, JSON.stringify(net.toJSON()));
console.log(`saved ${values.out}`);
