import { activePokemon, type BattleState, type SideID, type SlotID } from './battle/state.js';
import { effectiveSpeed, resolveTurn } from './battle/turn.js';
import { damage } from './calc/damage.js';
import { moveInfo } from './data.js';
import type { StatSystem } from './format.js';
import type { PreviewRecommendation } from './search/preview.js';
import type { Recommendation, ReplacementRecommendation, ScoredPlay } from './search/recommend.js';

/** Text output shared by the CLI and the interactive mode. */

const pct = (p: number) => `${(p * 100).toFixed(0).padStart(3)}%`;
const signed = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;

export function name(state: BattleState, side: SideID, slot: SlotID) {
  const p = activePokemon(state, side, slot);
  return p ? p.set.nickname ?? p.set.species : '-';
}

export function fmtPlay(p: ScoredPlay) {
  const pct = (p.probability * 100).toFixed(0).padStart(3);
  return `${pct}%  ev ${p.expected >= 0 ? '+' : ''}${p.expected.toFixed(2)}  worst ${p.worstCase.toFixed(2)}  | ${p.text.join('  &  ')}`;
}

export function printCalcs(state: BattleState) {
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
export function printExpectation(s: BattleState, mine?: ScoredPlay, theirs?: ScoredPlay) {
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


export function printRecommendation(s: BattleState, rec: Recommendation, system: StatSystem, calcs = false) {
  console.log(`Stat system: ${system === 'sp' ? 'Stat Points (Champions)' : 'EVs/IVs'}`);
  console.log(`Turn ${s.turn}: ${name(s, 0, 0)} + ${name(s, 0, 1)}  vs  ${name(s, 1, 0)} + ${name(s, 1, 1)}`);
  const speeds = ([0, 1] as SideID[]).flatMap((side) =>
    ([0, 1] as SlotID[])
      .map((slot) => activePokemon(s, side, slot))
      .filter((p) => !!p)
      .map((p) => `${p!.set.species} ${effectiveSpeed(s, side, p!)}`),
  );
  console.log(`Speed (opponent = inferred): ${speeds.join(', ')}`);
  console.log(`Opponent spread scenarios: ${rec.scenarios.map((x) => `${x.label} ${(x.weight * 100).toFixed(0)}%`).join(', ')}`);
  console.log(`Searched ${rec.matrixSize[0]} x ${rec.matrixSize[1]} joint actions. Position value: ${rec.value.toFixed(2)}`);
  if (rec.depth > 1) console.log(`Look-ahead: ${rec.depth} turns, ${rec.stats.nodes} nodes, ${rec.stats.resolutions} simulated turns`);
  console.log('');
  console.log('Recommended plays (mixed strategy, % = how often to pick it):');
  rec.plays.filter((p, i) => p.probability > 0.005 || i < 3).forEach((p) => console.log('  ' + fmtPlay(p)));
  console.log('\nSafest play (best worst case):');
  console.log('  ' + fmtPlay(rec.safest));
  console.log('\nOpponent most likely plays:');
  rec.opponent.filter((p) => p.probability > 0.005).forEach((p) => console.log('  ' + fmtPlay(p)));
  printExpectation(s, rec.plays[0], rec.opponent[0]);
  if (calcs) {
    console.log('\nDamage calcs:');
    printCalcs(s);
  }
}

export function printReplacement(rep: ReplacementRecommendation) {
  console.log(`Replacement needed. Position value: ${rep.value.toFixed(2)} (searched ${rep.stats.nodes} positions)\n`);
  console.log('Send in:');
  for (const p of rep.mine) console.log(`  ${pct(p.probability)}  ev ${signed(p.expected)}  worst ${p.worstCase.toFixed(2)}  | ${p.text}`);
  if (rep.opponent.length > 1 || rep.opponent[0]?.choice.length) {
    console.log('\nOpponent likely sends in:');
    for (const p of rep.opponent) console.log(`  ${pct(p.probability)}  | ${p.text}`);
  }
}

export function printPreview(pv: PreviewRecommendation, seconds: number) {
  console.log(`Team preview (${pv.stats.nodes} positions, ${seconds.toFixed(1)}s)\n`);
  console.log(`Bring: ${pv.bringNames.join(', ')}  (lead ${pv.bringNames.slice(0, 2).join(' + ')})\n`);
  console.log('Leads (mixed strategy):');
  for (const l of pv.leads.filter((l, i) => l.probability > 0.005 || i < 3))
    console.log(`  ${pct(l.probability)}  ev ${signed(l.expected)}  worst ${l.worstCase.toFixed(2)}  | ${l.names.join(' + ')}`);
  console.log('\nOpponent likely leads:');
  for (const l of pv.opponentLeads.filter((l) => l.probability > 0.005)) console.log(`  ${pct(l.probability)}  | ${l.names.join(' + ')}`);
  console.log('\nOne-on-one matchups vs their team (back-line picks):');
  for (const m of [...pv.matchups].sort((a, b) => b.score - a.score)) console.log(`  ${signed(m.score)}  ${m.name}`);
}
