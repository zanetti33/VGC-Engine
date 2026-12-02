#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { buildBoard, type BoardInput } from './battle/setup.js';
import { validateTeam } from './data.js';
import { latestRegulation, loadRegulation, setActiveRegulation, type Regulation } from './regulation/index.js';
import { checkLegality } from './regulation/validate.js';
import { applyStatSystem, type StatSystem } from './format.js';
import { parseTeamRaw } from './parse/index.js';
import { needsReplacement } from './battle/replace.js';
import { recommendPreview } from './search/preview.js';
import { printPreview, printRecommendation, printReplacement } from './report.js';
import { recommend, recommendReplacement } from './search/recommend.js';
import { startInteractive } from './interactive.js';

const HELP = `vgc-engine: recommend the best play for the current VGC doubles turn

Usage:
  vgc-engine --team <my-team> --opp <open-team-sheet> [--state board.json | --leads A,B --opp-leads C,D]

Options:
  --team, -t        My team: Showdown export (.txt) or spreadsheet (.csv), with EVs/IVs
  --opp, -o         Opponent open team sheet (Showdown format or CSV, no EVs needed)
  --play            Interactive turn-by-turn mode (start from --state or --leads)
  --preview         Team preview: which 4 to bring and which 2 to lead (no --state needed)
  --state, -s       Board description JSON (actives, bench, HP %, status, boosts, field)
  --leads           My two Pokémon on the field, comma separated (if no --state)
  --opp-leads       Opponent's two Pokémon on the field (if no --state)
  --switches        Also consider switching
  --tera            Also consider Terastallizing
  --no-mega         Do not consider Mega Evolution (on by default when a Mega Stone is held)
  --stats <system>  auto | ev | sp. "sp" = Pokémon Champions Stat Points (32 per stat, 66 total).
                    auto (default) detects Stat Points from my team sheet.
  --reg <id>        Regulation to play under: auto (default) | none | an id in data/regulations
                    (e.g. champions-reg-m-d) | a .json path. auto = the newest Champions
                    regulation when the team uses Stat Points. Applies the game's move changes,
                    status rules and a legality check (warnings only).
  --depth <n>       Turns to look ahead (default 1; 2-3 is practical)
  --width <n>       Candidate plays per side at deeper turns (default 5)
  --root-width <n>  Candidate plays per side kept at this turn when depth > 1 (default 8)
  --hedge-deep      Search deeper turns for every guessed opponent spread (slower)
  --calcs           Print the damage calcs for every attack on the board
  --top <n>         How many plays to show (default 5)
  --json            Print machine-readable JSON
  --help, -h        Show this help
`;

function pickRegulation(arg: string, system: StatSystem): Regulation | undefined {
  if (arg === 'none') return undefined;
  if (arg === 'auto') return system === 'sp' ? latestRegulation('champions') : undefined;
  try {
    return loadRegulation(arg);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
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
      play: { type: 'boolean', default: false },
      tera: { type: 'boolean', default: false },
      mega: { type: 'boolean', default: true },
      stats: { type: 'string', default: 'auto' },
      reg: { type: 'string', default: 'auto' },
      calcs: { type: 'boolean', default: false },
      top: { type: 'string', default: '5' },
      depth: { type: 'string', default: '1' },
      width: { type: 'string', default: '5' },
      'root-width': { type: 'string', default: '8' },
      json: { type: 'boolean', default: false },
      'hedge-deep': { type: 'boolean', default: false },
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
  const reg = pickRegulation(values.reg!, system);
  setActiveRegulation(reg);
  if (reg) {
    const legality = [...checkLegality(myTeam, reg, 'my team'), ...checkLegality(oppTeam, reg, 'opponent')];
    if (!values.json) {
      console.error(`Regulation: ${reg.name} (data from Showdown ${reg.source.ref.slice(0, 12)}, ${reg.source.fetchedAt.slice(0, 10)})`);
      if (legality.length) console.error('Legality warnings:\n  ' + legality.join('\n  '));
    }
  }

  if (values.preview) {
    const t0 = Date.now();
    const pv = recommendPreview(myTeam, oppTeam, { statSystem: system, depth: Number(values.depth), mega: values.mega, tera: values.tera });
    if (values.json) {
      console.log(JSON.stringify(pv, null, 2));
      return;
    }
    printPreview(pv, (Date.now() - t0) / 1000);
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
    hedgeDeep: values['hedge-deep'],
  };

  if (values.play) {
    startInteractive(built, system, {
      depth: Number(values.depth),
      width: Number(values.width),
      switches: values.switches,
      tera: values.tera,
      mega: values.mega,
    });
    return;
  }

  // A slot is empty (a Pokémon fainted): the decision now is who to send in.
  if (needsReplacement(built.state)) {
    const rep = recommendReplacement(built.state, searchOpts);
    if (values.json) {
      console.log(JSON.stringify(rep, null, 2));
      return;
    }
    printReplacement(rep);
    console.log('\nRun again with the new board to get this turn\'s moves.');
    return;
  }
  const rec = recommend(built.state, { ...searchOpts, top: Number(values.top), rootWidth: Number(values['root-width']) });

  if (values.json) {
    console.log(JSON.stringify(rec, null, 2));
    return;
  }
  printRecommendation(built.state, rec, system, values.calcs);
}

main();
