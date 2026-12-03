import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { completeTeam } from '../src/arena/match.js';
import { buildBoard } from '../src/battle/setup.js';
import { applyStatSystem } from '../src/format.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { mcts, modelSimulator } from '../src/search/mcts.js';
import { habitOf, OpponentModel } from '../src/search/opponent-model.js';
import { recommend } from '../src/search/recommend.js';
import { showdownSimulator } from '../src/showdown/mcts-sim.js';
import { playShowdownGame } from '../src/showdown/play.js';
import { ShowdownBattle, toShowdownSet } from '../src/showdown/referee.js';

const mine = completeTeam(applyStatSystem(parseTeamRaw(readFileSync('examples/champions-team.txt', 'utf8'))).team, 'sp');
const opp = completeTeam(applyStatSystem(parseTeamRaw(readFileSync('examples/champions-opp-sheet.txt', 'utf8')), 'sp').team, 'sp');
const byName = (team: typeof mine, names: string[]) => names.map((n) => team.find((m) => m.species === n)!);
const myFour = byName(mine, ['Politoed', 'Archaludon', 'Charizard', 'Venusaur']);
const oppFour = byName(opp, ['Incineroar', 'Garchomp', 'Gengar', 'Sinistcha']);

describe('Showdown referee', () => {
  it('sends Champions Stat Points as Showdown expects them', () => {
    const zard = mine.find((m) => m.species === 'Charizard')!;
    const set = toShowdownSet(zard, 'sp');
    expect(set.evs).toMatchObject({ hp: 32, def: 9, spa: 1, spd: 24 });
    expect(set.level).toBe(50);
  });

  it('keeps the engine model in sync with the real battle', () => {
    const g = ShowdownBattle.create([myFour, oppFour], 'sp', 3);
    expect(g.state.field.weather).toBe('Rain'); // Drizzle on switch-in
    expect(g.request(0)).toBe('move');
    // Politoed's HP and Intimidate drop match Showdown's.
    const toed = g.state.sides[0].team[0];
    expect(toed.hp).toBe(toed.stats.hp);
    expect(g.state.sides[0].team[0].boosts.atk).toBe(-1);
  });

  it('plays a full game to the end', () => {
    const r = playShowdownGame([mine, opp], [{ name: 'a', depth: 1 }, { name: 'b', depth: 1 }], 'sp', 5);
    expect(r.winner === 0 || r.winner === 1).toBe(true);
    expect(r.left[r.winner!]).toBeGreaterThan(0);
    expect(r.left[1 - r.winner!]).toBe(0);
  }, 120000);
});

describe('MCTS', () => {
  it('returns a mixed strategy for both sides on the engine model', () => {
    const s = buildBoard(myFour, oppFour, { me: { active: ['Politoed', 'Archaludon'] }, opp: { active: ['Incineroar', 'Garchomp'] } }, { statSystem: 'sp' }).state;
    const r = mcts(s, modelSimulator, { iterations: 300, depth: 2, switches: true, mega: true });
    for (const side of [0, 1]) {
      expect(r.plays[side].length).toBeGreaterThan(0);
      expect(r.plays[side].reduce((a, p) => a + p.probability, 0)).toBeCloseTo(1);
    }
    expect(r.iterations).toBe(300);
  });

  it('searches on Showdown copies without touching the real battle', () => {
    const g = ShowdownBattle.create([myFour, oppFour], 'sp', 3);
    const before = g.snapshot();
    const r = mcts(g, showdownSimulator, { iterations: 20, depth: 1, switches: true, mega: true });
    expect(r.plays[0].length).toBeGreaterThan(0);
    expect(g.snapshot()).toBe(before);
  }, 60000);
});

describe('opponent model', () => {
  it('plays the equilibrium until it has seen the opponent play', () => {
    const s = buildBoard(myFour, oppFour, { me: { active: ['Politoed', 'Archaludon'] }, opp: { active: ['Incineroar', 'Garchomp'] } }, { statSystem: 'sp' }).state;
    const rec = recommend(s, { depth: 1 });
    const m = new OpponentModel();
    const eq = m.adjust(rec).map((p) => p.probability);
    expect(eq).toEqual(rec.game.row);
    // A player who always attacks: the model notices and leans towards the answer to it.
    const attack = rec.game.cols.find((j) => j.every((a) => habitOf(a) === 'attack'))!;
    for (let i = 0; i < 6; i++) m.observe(attack, { cols: rec.game.cols, col: rec.game.col });
    expect(m.ratios().attack).toBeGreaterThan(1);
    expect(m.ratios().protect).toBeLessThanOrEqual(1);
    const adj = m.adjust(rec);
    expect(adj.reduce((a, p) => a + p.probability, 0)).toBeCloseTo(1);
    expect(adj.map((p) => p.probability)).not.toEqual(rec.game.row);
  });
});

describe('damage race', () => {
  it('sees a side that can no longer hurt the other as a decided game', async () => {
    const { damageRace, threatEvaluator } = await import('../src/eval/threat.js');
    const { parseTeam } = await import('../src/parse/index.js');
    // Only Normal/Fighting physical attackers left against a +2 Def Ghost: nothing can touch it.
    const a = parseTeam('Gengar @ Leftovers\nAbility: Cursed Body\nEVs: 252 HP / 252 Def\n- Shadow Ball\n- Sludge Bomb\n- Protect\n- Icy Wind');
    const o = parseTeam('Ursaring\nAbility: Guts\n- Facade\n- Close Combat\n- Protect\n- Swords Dance');
    const s = buildBoard(a, o, { me: { active: ['Gengar'], pokemon: { Gengar: { boosts: { def: 2 } } } }, opp: { active: ['Ursaring'] } }).state;
    const r = damageRace(s);
    expect(r.turns[1]).toBe(Infinity);
    expect(Number.isFinite(r.turns[0])).toBe(true);
    expect(r.decided).toBe(1);
    expect(threatEvaluator()(s)).toBeGreaterThan(1.4);
  });
});
