/**
 * Self-play: the engine plays both sides of a game from team preview to the end, using its own
 * recommendations, and prints every turn. Useful to spot odd decisions or mechanics.
 *
 *   npx tsx scripts/selfplay.ts <my-team> <opp-sheet> [depth] [maxTurns]
 */
import { readFileSync } from 'node:fs';
import { applyStatSystem } from '../src/format.js';
import { latestRegulation, setActiveRegulation } from '../src/regulation/index.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { buildBoard } from '../src/battle/setup.js';
import { applyReplacements, needsReplacement } from '../src/battle/replace.js';
import { activePokemon, isUp, type BattleState } from '../src/battle/state.js';
import { effectiveSpeed, resolveTurn } from '../src/battle/turn.js';
import { recommendPreview } from '../src/search/preview.js';
import { recommend, recommendReplacement } from '../src/search/recommend.js';

const [teamFile, oppFile, depthArg, turnsArg] = process.argv.slice(2);
const depth = Number(depthArg ?? 2);
const maxTurns = Number(turnsArg ?? 20);
const mine = applyStatSystem(parseTeamRaw(readFileSync(teamFile, 'utf8')));
const system = mine.system;
const opp = applyStatSystem(parseTeamRaw(readFileSync(oppFile, 'utf8')), system).team;
const reg = system === 'sp' ? latestRegulation('champions') : undefined;
setActiveRegulation(reg);
if (reg) console.log(`Regulation: ${reg.name}`);

const pv = recommendPreview(mine.team, opp, { statSystem: system });
const myBring = pv.bring.map((i) => mine.team[i].species);
// The opponent brings its most likely leads plus its two best one-on-one Pokémon.
const pvOpp = recommendPreview(opp, mine.team, { statSystem: system });
const oppBring = pvOpp.bring.map((i) => opp[i].species);
console.log(`Bring: ${myBring.join(', ')}  vs  ${oppBring.join(', ')}\n`);

const built = buildBoard(
  mine.team,
  opp,
  {
    me: { active: [myBring[0], myBring[1]], bench: myBring.slice(2) },
    opp: { active: [oppBring[0], oppBring[1]], bench: oppBring.slice(2) },
  },
  { statSystem: system },
);
let s: BattleState = built.state;
const name = (side: 0 | 1, i: number) => s.sides[side].team[i].set.species;
const hpLine = (st: BattleState) =>
  [0, 1]
    .map((side) =>
      st.sides[side].team
        .map((p) => `${p.set.species} ${isUp(p) ? Math.round((100 * p.hp) / p.stats.hp) + '%' : 'X'}${p.status ? ' ' + p.status : ''}`)
        .join(', '),
    )
    .join('  ||  ');

for (let turn = 0; turn < maxTurns; turn++) {
  const over = [0, 1].find((side) => !s.sides[side].team.some(isUp));
  if (over !== undefined) {
    console.log(`\n=== ${over === 0 ? 'Opponent' : 'You'} win after ${s.turn - 1} turns ===`);
    break;
  }
  const used = {
    myMegaUsed: s.sides[0].team.some((p) => p.megaEvolved),
    oppMegaUsed: s.sides[1].team.some((p) => p.megaEvolved),
  };
  if (needsReplacement(s)) {
    const rep = recommendReplacement(s, { opponentSpreads: built.opponentSpreads, depth: 1, ...used });
    applyReplacements(s, [rep.mine[0].choice, rep.opponent[0].choice], (side, i) => effectiveSpeed(s, side, s.sides[side].team[i]));
    console.log(`  replacements: you ${rep.mine[0].text} | opp ${rep.opponent[0].text}`);
  }
  const t0 = Date.now();
  const rec = recommend(s, { opponentSpreads: built.opponentSpreads, depth, switches: true, ...used });
  const me = rec.plays[0];
  const them = rec.opponent[0];
  console.log(
    `\nTurn ${s.turn} (${((Date.now() - t0) / 1000).toFixed(1)}s, value ${rec.value.toFixed(2)}): ${activePokemon(s, 0, 0)?.set.species ?? '-'} + ${activePokemon(s, 0, 1)?.set.species ?? '-'} vs ${activePokemon(s, 1, 0)?.set.species ?? '-'} + ${activePokemon(s, 1, 1)?.set.species ?? '-'}` +
      `${s.field.weather ? ' | ' + s.field.weather + ' ' + (s.field.weatherTurns ?? '') : ''}${s.field.terrain ? ' | ' + s.field.terrain : ''}${s.field.trickRoom ? ' | TR ' + s.field.trickRoom : ''}`,
  );
  console.log(`  you: ${me.text.join(' & ')}   (${(me.probability * 100).toFixed(0)}%)`);
  console.log(`  opp: ${them.text.join(' & ')}   (${(them.probability * 100).toFixed(0)}%)`);
  const log: string[] = [];
  const next = resolveTurn(s, [me.action, them.action], { replace: 'none', log });
  for (const l of log) console.log('    ' + l);
  for (const side of next.sides)
    for (const p of side.team) {
      if (p.alive < 0.5 || p.hp <= 0) {
        p.alive = 0;
        p.hp = 0;
      } else p.alive = 1;
    }
  for (const side of next.sides) side.active = side.active.map((i) => (i !== null && isUp(side.team[i]) ? i : null)) as [number | null, number | null];
  s = next;
  console.log('  HP: ' + hpLine(s));
  void name;
}
