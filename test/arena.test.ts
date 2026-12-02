import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { completeTeam, playGame } from '../src/arena/match.js';
import { seededRng } from '../src/battle/random.js';
import { buildBoard } from '../src/battle/setup.js';
import { cloneState, type BattleState } from '../src/battle/state.js';
import { features, FEATURES, linearEvaluator } from '../src/eval/features.js';
import { applyStatSystem } from '../src/format.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { recommend } from '../src/search/recommend.js';

const mine = completeTeam(applyStatSystem(parseTeamRaw(readFileSync('examples/champions-team.txt', 'utf8'))).team, 'sp');
const opp = completeTeam(applyStatSystem(parseTeamRaw(readFileSync('examples/champions-opp-sheet.txt', 'utf8')), 'sp').team, 'sp');
const board = () =>
  buildBoard(mine, opp, { me: { active: ['Politoed', 'Archaludon'], bench: ['Charizard', 'Venusaur'] }, opp: { active: ['Incineroar', 'Garchomp'], bench: ['Gengar', 'Sinistcha'] } }, { statSystem: 'sp' }).state;

const mirror = (s: BattleState): BattleState => {
  const c = cloneState(s);
  return { ...c, sides: [c.sides[1], c.sides[0]] };
};

describe('arena', () => {
  it('seeded games replay exactly', () => {
    const a = seededRng(5);
    const b = seededRng(5);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    const g = () => playGame([mine, opp], [{ name: 'a', depth: 1 }, { name: 'b', depth: 1 }], 'sp', 11, { maxTurns: 30 });
    const first = g();
    expect(first).toEqual(g());
    expect(first.winner === undefined || first.left[1 - first.winner] === 0 || first.turns === 30).toBe(true);
  }, 60000);
});

describe('chance nodes', () => {
  it('averages turns played with real luck', () => {
    const s = board();
    const ev = recommend(s, { depth: 1 });
    const sampled = recommend(s, { depth: 1, chance: 4 });
    expect(sampled.stats.resolutions).toBeGreaterThan(3 * ev.stats.resolutions);
    expect(Number.isFinite(sampled.value)).toBe(true);
    // Same seed, same answer.
    expect(recommend(s, { depth: 1, chance: 4 }).value).toBe(sampled.value);
  });
});

describe('tuned evaluation features', () => {
  it('are differences: swapping the sides negates them', () => {
    const s = board();
    s.sides[0].tailwind = 3;
    s.sides[1].team[0].hp /= 2;
    const f = features(s);
    const g = features(mirror(s));
    for (const k of FEATURES) expect(g[k]).toBeCloseTo(-f[k]);
    expect(f.tailwind).toBe(3);
    expect(f.hp).toBeGreaterThan(0);
  });

  it('scores a won board above any other', () => {
    const s = board();
    for (const p of s.sides[1].team) {
      p.hp = 0;
      p.alive = 0;
    }
    expect(linearEvaluator({ hp: 1 })(s)).toBe(6);
  });
});
