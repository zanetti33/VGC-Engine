/**
 * Generate training data for the value network: self-play games on Pokémon Showdown's simulator
 * between engine agents on the training teams (hold-out teams excluded). At every move decision
 * the board is encoded from both sides' view and stored with the search's value of the position
 * and, once the game ends, its outcome.
 *
 *   npx tsx scripts/gen-data.ts --games 800 --out data/nn/selfplay.jsonl --policy data/nn/policy.jsonl
 *
 * Without --shard it starts one worker per core (--workers, default auto); worker i writes
 * selfplay-<i>.jsonl (the --out name with -<i> before the extension).
 *
 * Each line: {"x": [...features], "v": search value (tanh-squashed, this view), "z": outcome
 * (+1 win, -1 loss, 0 draw, this view), "g": game id}.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseAgent } from '../src/arena/agents.js';
import { completeTeam } from '../src/arena/match.js';
import { seededRng } from '../src/battle/random.js';
import { applyStatSystem } from '../src/format.js';
import { jointActions, type JointAction } from '../src/battle/actions.js';
import { encode, mirror } from '../src/nn/encode.js';
import { encodeFor, jointFeatures } from '../src/nn/policy.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { latestRegulation, setActiveRegulation } from '../src/regulation/index.js';
import { playShowdownGame } from '../src/showdown/play.js';
import { parseWorkers } from '../src/util/parallel.js';

/**
 * Test teams, never used for training (about a fifth of the pool). The Reg M-D ones share at most
 * 4 of 6 Pokémon with any training team, so near-copies of a build cannot leak into the test set;
 * see examples/teams/SOURCES.md.
 */
export const HOLDOUT = [
  'trap-nava', 'trickroom-yukihiro', 'rain-tricki', 'balance-okaime',
  'md-sunshow8-offense-fardeen003x', 'md-sunshow8-trickroom-heisenberg81', 'md-int58-rain-gus0z',
  'md-int58-sun-iamnito', 'md-grim15-sand-quanxi', 'md-grim15-veil-vinz99',
  'md-amy22-tailwind-lighthouses', 'md-sketch-trickroom-vinnamon', 'md-sketch-offense-rinaldileo',
];

const { values } = parseArgs({
  options: {
    games: { type: 'string', default: '100' },
    shard: { type: 'string' },
    /** Worker processes when no --shard is given: auto = all cores that fit in memory. */
    workers: { type: 'string', default: 'auto' },
    seed: { type: 'string', default: '1000' },
    out: { type: 'string', default: 'data/nn/selfplay.jsonl' },
    agents: { type: 'string', default: 'depth=1;depth=1;depth=2' },
    pool: { type: 'string', default: 'examples/teams' },
    holdout: { type: 'boolean', default: false },
    /** Also write policy training groups (search candidates and equilibrium) to this file. */
    policy: { type: 'string' },
  },
});

const files = [
  'examples/champions-team.txt',
  'examples/champions-opp-sheet.txt',
  ...readdirSync(values.pool!)
    .filter((f) => f.endsWith('.txt'))
    .sort()
    .map((f) => join(values.pool!, f)),
].filter((f) => HOLDOUT.some((h) => f.includes(h)) === values.holdout);

if (!values.shard) {
  const workers = parseWorkers(values.workers);
  const suffixed = (f: string, i: number) => f.replace(/(\.jsonl)?$/, `-${i}.jsonl`);
  const args = process.argv.slice(2).filter((x, i, all) => !['--workers', '--out', '--policy'].includes(x) && !['--workers', '--out', '--policy'].includes(all[i - 1]));
  console.error(`${workers} worker processes`);
  const runs = Array.from({ length: workers }, (_, i) =>
    new Promise<void>((resolve, reject) => {
      const extra = ['--shard', `${i}/${workers}`, '--out', suffixed(values.out!, i)];
      if (values.policy) extra.push('--policy', suffixed(values.policy, i));
      const child = spawn(process.execPath, [...process.execArgv, process.argv[1], ...args, ...extra], { stdio: 'inherit' });
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`worker ${i} failed`))));
    }),
  );
  await Promise.all(runs);
  process.exit(0);
}

setActiveRegulation(latestRegulation('champions'));
const teams = files.map((f) => completeTeam(applyStatSystem(parseTeamRaw(readFileSync(f, 'utf8')), 'sp').team, 'sp'));
const agentPool = values.agents!.split(';').map(parseAgent);
const [shard, of] = values.shard.split('/').map(Number);
const n = Number(values.games);
writeFileSync(values.out!, '');
if (values.policy) writeFileSync(values.policy, '');
const round = (x: Float64Array) => Array.from(x, (v) => Math.round(v * 1e4) / 1e4);

let done = 0;
for (let g = shard; g < n; g += of) {
  const seed = Number(values.seed) + g;
  const rng = seededRng(seed * 7919);
  const i = Math.floor(rng() * teams.length);
  let j = Math.floor(rng() * (teams.length - 1));
  if (j >= i) j++;
  const agents: [typeof agentPool[0], typeof agentPool[0]] = [agentPool[Math.floor(rng() * agentPool.length)], agentPool[Math.floor(rng() * agentPool.length)]];
  const positions: { x: number[]; v: number }[] = [];
  const policyLines: string[] = [];
  try {
    const result = playShowdownGame([teams[i], teams[j]], agents, 'sp', seed, {
      onDecision: (s, vals, decisions) => {
        if (values.policy) {
          for (const side of [0, 1] as const) {
            const st = decisions[side]?.strategy;
            if (!st) continue;
            const key = (j: JointAction) => JSON.stringify(j);
            const target = new Map<string, number>();
            st.rows.forEach((j, r) => target.set(key(j), (target.get(key(j)) ?? 0) + st.row[r]));
            const others = jointActions(s, side, { switches: true, mega: true }).filter((j) => !target.has(key(j)));
            for (let k = others.length - 1; k > 0; k--) {
              const r = Math.floor(rng() * (k + 1));
              [others[k], others[r]] = [others[r], others[k]];
            }
            const cands = [...st.rows, ...others.slice(0, 12)];
            policyLines.push(
              JSON.stringify({
                b: round(encodeFor(s, side)),
                c: cands.map((j) => jointFeatures(s, side, j).map((v) => Math.round(v * 1e4) / 1e4)),
                t: cands.map((j, r) => (r < st.rows.length ? st.row[r] : 0)),
                g,
              }),
            );
          }
        }
        const known = vals.filter((v): v is number => v !== undefined);
        if (!known.length) return;
        const v = Math.tanh(known.reduce((a, b) => a + b, 0) / known.length / 2);
        positions.push({ x: round(encode(s)), v });
        positions.push({ x: round(encode(mirror(s))), v: -v });
      },
    });
    const z0 = result.winner === undefined ? 0 : result.winner === 0 ? 1 : -1;
    const lines = positions.map((p, k) => JSON.stringify({ ...p, z: k % 2 === 0 ? z0 : -z0, g })).join('\n');
    if (lines) appendFileSync(values.out!, lines + '\n');
    if (values.policy && policyLines.length) appendFileSync(values.policy, policyLines.join('\n') + '\n');
    done++;
    if (done % 10 === 0) console.error(`shard ${shard}: ${done} games, game ${g} ${files[i]} vs ${files[j]} turns ${result.turns}`);
  } catch (e) {
    console.error(`game ${g} failed: ${process.env.DEBUG ? (e as Error).stack : (e as Error).message}`);
  }
}
console.error(`shard ${shard}: finished ${done} games`);
