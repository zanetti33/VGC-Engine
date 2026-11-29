#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { buildBoard, type BoardInput } from './battle/setup.js';
import { activePokemon, type BattleState, type SideID, type SlotID } from './battle/state.js';
import { effectiveSpeed, resolveTurn } from './battle/turn.js';
import { damage } from './calc/damage.js';
import { moveInfo, validateTeam } from './data.js';
import { applyStatSystem, type StatSystem } from './format.js';
import { parseTeamRaw } from './parse/index.js';
import { needsReplacement } from './battle/replace.js';
import { recommendPreview } from './search/preview.js';
import { recommend, recommendReplacement, type ScoredPlay } from './search/recommend.js';

const HELP = `vgc-engine: recommend the best play for the current VGC doubles turn

Usage:
  vgc-engine --team <my-team> --opp <open-team-sheet> [--state board.json | --leads A,B --opp-leads C,D]

Options:
  --team, -t        My team: Showdown export (.txt) or spreadsheet (.csv), with EVs/IVs
  --opp, -o         Opponent open team sheet (Showdown format or CSV, no EVs needed)
  --preview         Team preview: which 4 to bring and which 2 to lead (no --state needed)
  --state, -s       Board description JSON (actives, bench, HP %, status, boosts, field)
  --leads           My two Pokémon on the field, comma separated (if no --state)
  --opp-leads       Opponent's two Pokémon on the field (if no --state)
  --switches        Also consider switching
  --tera            Also consider Terastallizing
  --no-mega         Do not consider Mega Evolution (on by default when a Mega Stone is held)
  --stats <system>  auto | ev | sp. "sp" = Pokémon Champions Stat Points (32 per stat, 66 total).
                    auto (default) detects Stat Points from my team sheet.
  --depth <n>       Turns to look ahead (default 1; 2-3 is practical)
  --width <n>       Candidate plays per side at deeper turns (default 5)
  --root-width <n>  Candidate plays per side kept at this turn when depth > 1 (default 8)
  --calcs           Print the damage calcs for every attack on the board
  --top <n>         How many plays to show (default 5)
  --json            Print machine-readable JSON
  --help, -h        Show this help
`;

function name(state: BattleState, side: SideID, slot: SlotID) {
  const p = activePokemon(state, side, slot);
  return p ? p.set.nickname ?? p.set.species : '-';
}

function fmtPlay(p: ScoredPlay) {
  const pct = (p.probability * 100).toFixed(0).padStart(3);
  return `${pct}%  ev ${p.expected >= 0 ? '+' : ''}${p.expected.toFixed(2)}  worst ${p.worstCase.toFixed(2)}  | ${p.text.join('  &  ')}`;
}

function printCalcs(state: BattleState) {
  for (const side of [0, 1] as SideID[]) {
    for (const slot of [0, 1] as SlotID[]) {
      const a = activePokemon(state, side, slot);
      if (!a) continue;
      for (const mv of a.set.moves) {
        const info = moveInfo(mv);
        if (info.category === 'Status') continue;
        for (const ts of [0, 1] as SlotID[]) {
          const d = activePokemon(state, (1 - side) as SideID, ts);
          if (!d) continue;
          const r = damage(state, side, a, d, mv, { multipleTargets: info.isSpread ? true : undefined });
          const lo = ((r.min / d.stats.hp) * 100).toFixed(1);
          const hi = ((r.max / d.stats.hp) * 100).toFixed(1);
          console.log(`  ${a.set.species} ${mv} -> ${d.set.species}${d.spreadLabel ? ` [${d.spreadLabel}]` : ''}: ${lo}-${hi}%`);
        }
      }
    }
  }
}

/** Walk through the top play against the opponent's most likely answer. */
function printExpectation(s: BattleState, mine?: ScoredPlay, theirs?: ScoredPlay) {
  if (!mine || !theirs) return;
  const log: string[] = [];
  const after = resolveTurn(s, [mine.action, theirs.action], { log, replace: 'none' });
  console.log(`\nWhat to expect if they go for: ${theirs.text.join('  &  ')}`);
  for (const line of log) console.log('  ' + line);
  const rows: string[] = [];
  for (const side of [0, 1] as SideID[])
    for (const slot of [0, 1] as SlotID[]) {
      const idx = s.sides[side].active[slot];
      if (idx === null) continue;
      const before = s.sides[side].team[idx];
      const now = after.sides[side].team[idx];
      const hp = (p: typeof now) => Math.round((100 * p.hp) / p.stats.hp);
      const ko = now.alive < 0.995 ? `, ${Math.round((1 - now.alive) * 100)}% fainted` : '';
      rows.push(`${side === 0 ? 'you' : 'opp'} ${before.set.nickname ?? before.set.species} ${hp(before)}% → ${hp(now)}%${ko}`);
    }
  console.log('  End of turn: ' + rows.join(' | '));
}

function main() {
  const { values } = parseArgs({
    allowNegative: true,
    options: {
      team: { type: 'string', short: 't' },
      opp: { type: 'string', short: 'o' },
      state: { type: 'string', short: 's' },
      leads: { type: 'string' },
      'opp-leads': { type: 'string' },
      switches: { type: 'boolean', default: false },
      preview: { type: 'boolean', default: false },
      tera: { type: 'boolean', default: false },
      mega: { type: 'boolean', default: true },
      stats: { type: 'string', default: 'auto' },
      calcs: { type: 'boolean', default: false },
      top: { type: 'string', default: '5' },
      depth: { type: 'string', default: '1' },
      width: { type: 'string', default: '5' },
      'root-width': { type: 'string', default: '8' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values.team || !values.opp) {
    console.log(HELP);
    process.exit(values.help ? 0 : 1);
  }
  if (!['auto', 'ev', 'sp'].includes(values.stats!)) {
    console.error(`--stats must be auto, ev or sp (got "${values.stats}")`);
    process.exit(1);
  }
  // The format's stat system comes from my sheet (the open team sheet has no stats to detect it from).
  const mine = applyStatSystem(parseTeamRaw(readFileSync(values.team, 'utf8')), values.stats as StatSystem | 'auto');
  const system = mine.system;
  const myTeam = mine.team;
  const oppTeam = applyStatSystem(parseTeamRaw(readFileSync(values.opp, 'utf8')), system).team;
  const problems = [...validateTeam(myTeam), ...validateTeam(oppTeam)];
  if (problems.length) {
    console.error('Team sheet problems:\n  ' + problems.join('\n  '));
    process.exit(1);
  }

  if (values.preview) {
    const t0 = Date.now();
    const pv = recommendPreview(myTeam, oppTeam, { statSystem: system, depth: Number(values.depth), mega: values.mega, tera: values.tera });
    if (values.json) {
      console.log(JSON.stringify(pv, null, 2));
      return;
    }
    const pct = (p: number) => `${(p * 100).toFixed(0).padStart(3)}%`;
    console.log(`Team preview (${pv.stats.nodes} positions, ${((Date.now() - t0) / 1000).toFixed(1)}s)\n`);
    console.log(`Bring: ${pv.bringNames.join(', ')}  (lead ${pv.bringNames.slice(0, 2).join(' + ')})\n`);
    console.log('Leads (mixed strategy):');
    for (const l of pv.leads.filter((l, i) => l.probability > 0.005 || i < 3))
      console.log(`  ${pct(l.probability)}  ev ${l.expected >= 0 ? '+' : ''}${l.expected.toFixed(2)}  worst ${l.worstCase.toFixed(2)}  | ${l.names.join(' + ')}`);
    console.log('\nOpponent likely leads:');
    for (const l of pv.opponentLeads.filter((l) => l.probability > 0.005)) console.log(`  ${pct(l.probability)}  | ${l.names.join(' + ')}`);
    console.log('\nOne-on-one matchups vs their team (back-line picks):');
    for (const m of [...pv.matchups].sort((a, b) => b.score - a.score)) console.log(`  ${m.score >= 0 ? '+' : ''}${m.score.toFixed(2)}  ${m.name}`);
    return;
  }

  let board: BoardInput;
  if (values.state) board = JSON.parse(readFileSync(values.state, 'utf8'));
  else {
    const split = (s?: string) => (s ? s.split(',').map((x) => x.trim()) : undefined);
    const me = split(values.leads) ?? myTeam.slice(0, 2).map((m) => m.species);
    const opp = split(values['opp-leads']) ?? oppTeam.slice(0, 2).map((m) => m.species);
    board = { me: { active: me as [string, string] }, opp: { active: opp as [string, string] } };
  }
  const built = buildBoard(myTeam, oppTeam, board, { statSystem: system });
  const searchOpts = {
    switches: values.switches,
    tera: values.tera,
    myTeraUsed: built.myTeraUsed,
    oppTeraUsed: built.oppTeraUsed,
    mega: values.mega,
    myMegaUsed: built.myMegaUsed,
    oppMegaUsed: built.oppMegaUsed,
    opponentSpreads: built.opponentSpreads,
    depth: Number(values.depth),
    width: Number(values.width),
  };

  // A slot is empty (a Pokémon fainted): the decision now is who to send in.
  if (needsReplacement(built.state)) {
    const rep = recommendReplacement(built.state, searchOpts);
    if (values.json) {
      console.log(JSON.stringify(rep, null, 2));
      return;
    }
    const pct = (p: number) => `${(p * 100).toFixed(0).padStart(3)}%`;
    console.log(`Replacement needed. Position value: ${rep.value.toFixed(2)} (searched ${rep.stats.nodes} positions)\n`);
    console.log('Send in:');
    for (const p of rep.mine) console.log(`  ${pct(p.probability)}  ev ${p.expected.toFixed(2)}  worst ${p.worstCase.toFixed(2)}  | ${p.text}`);
    if (rep.opponent.length > 1 || rep.opponent[0]?.choice.length) {
      console.log('\nOpponent likely sends in:');
      for (const p of rep.opponent) console.log(`  ${pct(p.probability)}  | ${p.text}`);
    }
    console.log('\nRun again with the new board to get this turn\'s moves.');
    return;
  }
  const rec = recommend(built.state, { ...searchOpts, top: Number(values.top), rootWidth: Number(values['root-width']) });

  if (values.json) {
    console.log(JSON.stringify(rec, null, 2));
    return;
  }
  const s = built.state;
  console.log(`Stat system: ${system === 'sp' ? 'Stat Points (Champions)' : 'EVs/IVs'}`);
  console.log(`Turn ${s.turn}: ${name(s, 0, 0)} + ${name(s, 0, 1)}  vs  ${name(s, 1, 0)} + ${name(s, 1, 1)}`);
  const speeds = ([0, 1] as SideID[]).flatMap((side) =>
    ([0, 1] as SlotID[]).map((slot) => activePokemon(s, side, slot)).filter((p) => !!p).map((p) => `${p!.set.species} ${effectiveSpeed(s, side, p!)}`),
  );
  console.log(`Speed (opponent = inferred): ${speeds.join(', ')}`);
  console.log(`Opponent spread scenarios: ${rec.scenarios.map((x) => `${x.label} ${(x.weight * 100).toFixed(0)}%`).join(', ')}`);
  console.log(`Searched ${rec.matrixSize[0]} x ${rec.matrixSize[1]} joint actions. Position value: ${rec.value.toFixed(2)}`);
  if (rec.depth > 1) console.log(`Look-ahead: ${rec.depth} turns, ${rec.stats.nodes} nodes, ${rec.stats.resolutions} simulated turns`);
  console.log('');
  console.log('Recommended plays (mixed strategy, % = how often to pick it):');
  rec.plays.filter((p) => p.probability > 0.005 || rec.plays.indexOf(p) < 3).forEach((p) => console.log('  ' + fmtPlay(p)));
  console.log('\nSafest play (best worst case):');
  console.log('  ' + fmtPlay(rec.safest));
  console.log('\nOpponent most likely plays:');
  rec.opponent.filter((p) => p.probability > 0.005).forEach((p) => console.log('  ' + fmtPlay(p)));
  printExpectation(s, rec.plays[0], rec.opponent[0]);
  if (values.calcs) {
    console.log('\nDamage calcs:');
    printCalcs(s);
  }
}

main();
