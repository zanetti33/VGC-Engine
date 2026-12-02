/**
 * Arena: two engine configurations play each other with real luck, to measure which is stronger.
 *
 *   npm run arena -- --a "depth=2" --b "depth=2,chance=6" --games 40
 *   npm run arena -- --a "depth=1" --b "depth=2" --team1 my.txt --team2 opp.txt --workers 4
 *
 * Games come in pairs with the teams swapped, so a stronger team does not decide the result, and
 * agent A alternates between the two sides. Every game is seeded: the same command gives the same
 * games. Agent options: depth, width, root, chance, eval (v1, v2...), style (mix | best).
 *
 * --referee showdown (default) plays every game on Pokémon Showdown's own simulator (exact
 * mechanics and luck); --referee model uses the engine's simplified turn model (faster, approximate).
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseAgent } from '../src/arena/agents.js';
import { completeTeam, playGame, type Agent, type GameResult } from '../src/arena/match.js';
import { applyStatSystem } from '../src/format.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { playShowdownGame } from '../src/showdown/play.js';
import { latestRegulation, setActiveRegulation } from '../src/regulation/index.js';

const { values } = parseArgs({
  options: {
    a: { type: 'string', default: 'depth=2' },
    b: { type: 'string', default: 'depth=2' },
    team1: { type: 'string', default: 'examples/champions-team.txt' },
    team2: { type: 'string', default: 'examples/champions-opp-sheet.txt' },
    games: { type: 'string', default: '20' },
    seed: { type: 'string', default: '1' },
    workers: { type: 'string', default: '1' },
    shard: { type: 'string' },
    'max-turns': { type: 'string', default: '40' },
    verbose: { type: 'boolean', default: false },
    referee: { type: 'string', default: 'showdown' },
  },
});

interface Record {
  game: number;
  aSide: 0 | 1;
  aTeam: 1 | 2;
  result: GameResult;
}

function runShard(shard: number, of: number): Record[] {
  const t1 = applyStatSystem(parseTeamRaw(readFileSync(values.team1!, 'utf8')));
  const system = t1.system;
  const t2 = applyStatSystem(parseTeamRaw(readFileSync(values.team2!, 'utf8')), system);
  setActiveRegulation(system === 'sp' ? latestRegulation('champions') : undefined);
  const teams = { 1: completeTeam(t1.team, system), 2: completeTeam(t2.team, system) };
  const A: Agent = parseAgent(values.a!);
  const B: Agent = parseAgent(values.b!);
  const n = Number(values.games);
  const out: Record[] = [];
  for (let g = shard; g < n; g += of) {
    // Game pairs swap the teams; agent A alternates sides every pair.
    const aTeam = (g % 2 === 0 ? 1 : 2) as 1 | 2;
    const bTeam = (aTeam === 1 ? 2 : 1) as 1 | 2;
    const aSide = (Math.floor(g / 2) % 2) as 0 | 1;
    const sides: [1 | 2, 1 | 2] = aSide === 0 ? [aTeam, bTeam] : [bTeam, aTeam];
    const agents: [Agent, Agent] = aSide === 0 ? [A, B] : [B, A];
    const seed = Number(values.seed) * 100003 + Math.floor(g / 2);
    const play = values.referee === 'model' ? playGame : playShowdownGame;
    const result = play([teams[sides[0]], teams[sides[1]]], agents, system, seed, {
      maxTurns: Number(values['max-turns']),
      teamKeys: [String(sides[0]), String(sides[1])],
      log: values.verbose ? (l) => console.error(`[g${g}] ${l}`) : undefined,
    });
    out.push({ game: g, aSide, aTeam, result });
    console.error(`game ${g}: ${result.winner === undefined ? 'draw' : result.winner === aSide ? 'A wins' : 'B wins'} in ${result.turns} turns (${result.left.join('-')})`);
  }
  return out;
}

function summarise(records: Record[]) {
  let a = 0;
  let draws = 0;
  const byTeam: { [k: number]: { a: number; n: number } } = { 1: { a: 0, n: 0 }, 2: { a: 0, n: 0 } };
  for (const r of records) {
    const score = r.result.winner === undefined ? 0.5 : r.result.winner === r.aSide ? 1 : 0;
    if (r.result.winner === undefined) draws++;
    a += score;
    byTeam[r.aTeam].a += score;
    byTeam[r.aTeam].n++;
  }
  const n = records.length;
  const p = a / n;
  const se = Math.sqrt(Math.max(p * (1 - p), 0.01) / n);
  const elo = (x: number) => (x <= 0 ? -Infinity : x >= 1 ? Infinity : -400 * Math.log10(1 / x - 1));
  const avgTurns = records.reduce((acc, r) => acc + r.result.turns, 0) / n;
  console.log(`A = ${values.a}\nB = ${values.b}\nReferee: ${values.referee}`);
  console.log(`Games: ${n}  (draws ${draws}, average ${avgTurns.toFixed(1)} turns)`);
  console.log(`A scores ${(100 * p).toFixed(1)}% ± ${(196 * se).toFixed(1)} (95%)  →  Elo difference ${elo(p).toFixed(0)}`);
  for (const t of [1, 2]) console.log(`  A with team ${t}: ${byTeam[t].a}/${byTeam[t].n}`);
}

async function main() {
  if (values.shard) {
    const [i, of] = values.shard.split('/').map(Number);
    console.log(JSON.stringify(runShard(i, of)));
    return;
  }
  const workers = Number(values.workers);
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
