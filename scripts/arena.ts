/**
 * Arena: two engine configurations play each other with real luck, to measure which is stronger.
 *
 *   npm run arena -- --a "depth=2" --b "depth=2,chance=6" --games 40
 *   npm run arena -- --a "depth=1" --b "depth=2" --team1 my.txt --team2 opp.txt
 *
 * --workers defaults to auto: one process per core, as many as fit in memory (~2 GB each).
 *   npm run arena -- --a "depth=2" --b "depth=1" --pool examples/teams --games 112 --workers 4
 *
 * With --pool, games cycle through every pair of different teams in the folder (plus the two
 * Champions examples), each pair played twice with the teams swapped between the agents.
 * --split train | holdout keeps only the training or the held-out teams; --shuffle plays the pairs
 * in a seeded random order (use it when --games is less than the full round robin).
 *   npm run arena -- --a "depth=2,eval=nn" --b "depth=2" --pool examples/teams --split holdout --games 312
 *
 * Games come in pairs with the teams swapped, so a stronger team does not decide the result, and
 * agent A alternates between the two sides. Every game is seeded: the same command gives the same
 * games. Agent options: depth, width, root, chance, eval (v1, v2...), style (mix | best).
 *
 * --referee showdown (default) plays every game on Pokémon Showdown's own simulator (exact
 * mechanics and luck); --referee model uses the engine's simplified turn model (faster, approximate).
 */
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseAgent } from '../src/arena/agents.js';
import { parseWorkers } from '../src/util/parallel.js';
import { completeTeam, playGame, type Agent, type GameResult } from '../src/arena/match.js';
import { applyStatSystem, type StatSystem } from '../src/format.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { playShowdownGame } from '../src/showdown/play.js';
import { latestRegulation, setActiveRegulation } from '../src/regulation/index.js';
import { seededRng } from '../src/battle/random.js';
import { HOLDOUT } from '../src/nn/holdout.js';

const { values } = parseArgs({
  options: {
    a: { type: 'string', default: 'depth=2' },
    b: { type: 'string', default: 'depth=2' },
    team1: { type: 'string', default: 'examples/champions-team.txt' },
    team2: { type: 'string', default: 'examples/champions-opp-sheet.txt' },
    games: { type: 'string', default: '20' },
    seed: { type: 'string', default: '1' },
    workers: { type: 'string', default: 'auto' },
    shard: { type: 'string' },
    'max-turns': { type: 'string', default: '40' },
    verbose: { type: 'boolean', default: false },
    referee: { type: 'string', default: 'showdown' },
    pool: { type: 'string' },
    stats: { type: 'string', default: 'sp' },
    only: { type: 'string' },
    /** With --pool: all teams, only the training teams, or only the held-out ones (src/nn/holdout.ts). */
    split: { type: 'string', default: 'all' },
    /** With --pool: play the team pairs in a seeded random order, so a run shorter than the full
     *  round robin still samples every team instead of only the first ones. */
    shuffle: { type: 'boolean', default: false },
  },
});

interface Record {
  game: number;
  aSide: 0 | 1;
  aTeam: string;
  result: GameResult;
}

function loadPool(): { files: string[]; pairs: [number, number][] } {
  if (!values.pool) return { files: [values.team1!, values.team2!], pairs: [[0, 1]] };
  const files = [
    'examples/champions-team.txt',
    'examples/champions-opp-sheet.txt',
    ...readdirSync(values.pool)
      .filter((f) => f.endsWith('.txt'))
      .sort()
      .map((f) => join(values.pool!, f)),
  ].filter((f) => {
    if (values.split === 'all') return true;
    const held = HOLDOUT.some((h) => f.includes(h));
    if (values.split === 'holdout') return held;
    if (values.split === 'train') return !held;
    throw new Error(`--split must be all, train or holdout, not ${values.split}`);
  });
  const pairs: [number, number][] = [];
  for (let i = 0; i < files.length; i++) for (let j = i + 1; j < files.length; j++) pairs.push([i, j]);
  if (values.shuffle) {
    const rng = seededRng(Number(values.seed) * 7919 + 17);
    for (let k = pairs.length - 1; k > 0; k--) {
      const r = Math.floor(rng() * (k + 1));
      [pairs[k], pairs[r]] = [pairs[r], pairs[k]];
    }
  }
  return { files, pairs };
}

function runShard(shard: number, of: number): Record[] {
  const system = values.stats as StatSystem;
  const { files, pairs } = loadPool();
  setActiveRegulation(system === 'sp' ? latestRegulation('champions') : undefined);
  const teams = files.map((f) => completeTeam(applyStatSystem(parseTeamRaw(readFileSync(f, 'utf8')), system).team, system));
  const A: Agent = parseAgent(values.a!);
  const B: Agent = parseAgent(values.b!);
  const n = Number(values.games);
  const out: Record[] = [];
  for (let g = shard; g < n; g += of) {
    if (values.only !== undefined && g !== Number(values.only)) continue;
    // Games come in pairs with the teams swapped between the agents; agent A changes side every
    // time the list of team pairs has been played through.
    const [t1, t2] = pairs[Math.floor(g / 2) % pairs.length];
    const aTeam = g % 2 === 0 ? t1 : t2;
    const bTeam = aTeam === t1 ? t2 : t1;
    const aSide = (Math.floor(g / (2 * pairs.length)) % 2) as 0 | 1;
    const sides: [number, number] = aSide === 0 ? [aTeam, bTeam] : [bTeam, aTeam];
    const agents: [Agent, Agent] = aSide === 0 ? [A, B] : [B, A];
    const seed = Number(values.seed) * 100003 + Math.floor(g / 2);
    const play = values.referee === 'model' ? playGame : playShowdownGame;
    let result: GameResult;
    try {
      result = play([teams[sides[0]], teams[sides[1]]], agents, system, seed, {
        maxTurns: Number(values['max-turns']),
        teamKeys: [files[sides[0]], files[sides[1]]],
        log: values.verbose ? (l) => console.error(`[g${g}] ${l}`) : undefined,
      });
    } catch (e) {
      // A crash in one game must not lose the others: report it and leave the game out.
      console.error(`game ${g} crashed (${basename(files[sides[0]])} vs ${basename(files[sides[1]])}, seed ${seed}):`, e instanceof Error ? e.stack : e);
      continue;
    }
    out.push({ game: g, aSide, aTeam: basename(files[aTeam]), result });
    console.error(`game ${g}: ${basename(files[sides[0]])} vs ${basename(files[sides[1]])}: ${result.winner === undefined ? 'draw' : result.winner === aSide ? 'A wins' : 'B wins'} in ${result.turns} turns (${result.left.join('-')})`);
  }
  return out;
}

function summarise(records: Record[]) {
  let a = 0;
  let draws = 0;
  const byTeam = new Map<string, { a: number; n: number }>();
  for (const r of records) {
    const score = r.result.winner === undefined ? 0.5 : r.result.winner === r.aSide ? 1 : 0;
    if (r.result.winner === undefined) draws++;
    a += score;
    const t = byTeam.get(r.aTeam) ?? { a: 0, n: 0 };
    t.a += score;
    t.n++;
    byTeam.set(r.aTeam, t);
  }
  const n = records.length;
  const p = a / n;
  const se = Math.sqrt(Math.max(p * (1 - p), 0.01) / n);
  const elo = (x: number) => (x <= 0 ? -Infinity : x >= 1 ? Infinity : -400 * Math.log10(1 / x - 1));
  const avgTurns = records.reduce((acc, r) => acc + r.result.turns, 0) / n;
  console.log(`A = ${values.a}\nB = ${values.b}\nReferee: ${values.referee}`);
  console.log(`Games: ${n}  (draws ${draws}, average ${avgTurns.toFixed(1)} turns)`);
  console.log(`A scores ${(100 * p).toFixed(1)}% ± ${(196 * se).toFixed(1)} (95%)  →  Elo difference ${elo(p).toFixed(0)}`);
  for (const [t, v] of [...byTeam].sort()) console.log(`  A with ${t}: ${v.a}/${v.n}`);
}

async function main() {
  if (values.shard) {
    const [i, of] = values.shard.split('/').map(Number);
    console.log(JSON.stringify(runShard(i, of)));
    return;
  }
  const workers = parseWorkers(values.workers);
  console.error(`${workers} worker processes`);
  if (workers <= 1) return summarise(runShard(0, 1));
  const args = process.argv.slice(2).filter((x, i, all) => x !== '--workers' && all[i - 1] !== '--workers');
  const runs = Array.from({ length: workers }, (_, i) =>
    new Promise<Record[]>((resolve, reject) => {
      const child = spawn(process.execPath, [...process.execArgv, process.argv[1], ...args, '--shard', `${i}/${workers}`], {
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      child.on('exit', (code) => (code === 0 ? resolve(JSON.parse(text)) : reject(new Error(`worker ${i} failed`))));
    }),
  );
  summarise((await Promise.all(runs)).flat());
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
