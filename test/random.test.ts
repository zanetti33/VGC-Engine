import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyStatSystem } from '../src/format.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { buildBoard } from '../src/battle/setup.js';
import { resolveTurn } from '../src/battle/turn.js';
import type { JointAction } from '../src/battle/actions.js';
import { Game } from '../src/play/game.js';
import { latestRegulation, setActiveRegulation } from '../src/regulation/index.js';

const mine = applyStatSystem(parseTeamRaw(readFileSync('examples/champions-team.txt', 'utf8')));
const opp = applyStatSystem(parseTeamRaw(readFileSync('examples/champions-opp-sheet.txt', 'utf8')), mine.system).team;

function seeded(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

const board = () =>
  buildBoard(mine.team, opp, { me: { active: ['Charizard', 'Grimmsnarl'] }, opp: { active: ['Kingambit', 'Sinistcha'] } }, { statSystem: mine.system })
    .state;

const pass: JointAction = [{ kind: 'pass' }, { kind: 'pass' }];

describe('random mode (a real game)', () => {
  it('rolls accuracy, damage and critical hits', () => {
    const rng = seeded(42);
    const s = board();
    const hurricane: JointAction = [{ kind: 'move', move: 'Hurricane', target: { side: 1, slot: 0 } }, { kind: 'pass' }];
    const results = new Set<number>();
    let misses = 0;
    let crits = 0;
    const N = 400;
    for (let i = 0; i < N; i++) {
      const log: string[] = [];
      const next = resolveTurn(s, [hurricane, pass], { replace: 'none', rng, log });
      const k = next.sides[1].team[0];
      if (k.hp >= k.stats.hp) misses++;
      results.add(Math.round(k.hp));
      if (log.some((l) => l.includes('critical hit'))) crits++;
      for (const side of next.sides) for (const p of side.team) expect([0, 1]).toContain(p.alive);
    }
    // Hurricane is 70% accurate outside rain; crits are 1 in 24.
    expect(misses / N).toBeGreaterThan(0.2);
    expect(misses / N).toBeLessThan(0.4);
    expect(crits).toBeGreaterThan(3);
    expect(results.size).toBeGreaterThan(8);
  });

  it('wakes up within three turns of sleep', () => {
    for (let seed = 1; seed < 30; seed++) {
      const rng = seeded(seed);
      let s = board();
      s.sides[0].team[0].status = 'slp';
      const attack: JointAction = [{ kind: 'move', move: 'Heat Wave' }, { kind: 'pass' }];
      let woke = 0;
      for (let t = 1; t <= 4; t++) {
        const log: string[] = [];
        s = resolveTurn(s, [attack, pass], { replace: 'none', rng, log });
        if (log.some((l) => l.includes('woke up'))) woke = t;
        if (woke) break;
      }
      expect(woke).toBeGreaterThanOrEqual(2);
      expect(woke).toBeLessThanOrEqual(4);
    }
  });

  it('uses the Champions rules: awake by the third attempt, full paralysis 1/8', () => {
    setActiveRegulation(latestRegulation('champions'));
    try {
      const wokeAt = new Set<number>();
      for (let seed = 1; seed < 60; seed++) {
        const rng = seeded(seed);
        let s = board();
        s.sides[0].team[0].status = 'slp';
        const attack: JointAction = [{ kind: 'move', move: 'Heat Wave' }, { kind: 'pass' }];
        for (let t = 1; t <= 3; t++) {
          const log: string[] = [];
          s = resolveTurn(s, [attack, pass], { replace: 'none', rng, log });
          if (log.some((l) => l.includes('woke up'))) {
            wokeAt.add(t);
            break;
          }
        }
      }
      expect([...wokeAt].sort()).toEqual([2, 3]);

      const rng = seeded(9);
      let stuck = 0;
      const N = 800;
      for (let i = 0; i < N; i++) {
        const s = board();
        s.sides[0].team[0].status = 'par';
        const log: string[] = [];
        resolveTurn(s, [[{ kind: 'move', move: 'Heat Wave' }, { kind: 'pass' }], pass], { replace: 'none', rng, log });
        if (log.some((l) => l.includes('fully paralyzed'))) stuck++;
      }
      expect(stuck / N).toBeGreaterThan(0.08);
      expect(stuck / N).toBeLessThan(0.17);
    } finally {
      setActiveRegulation(undefined);
    }
  });

  it('is the default in a game against the engine', () => {
    const g = new Game(readFileSync('examples/champions-team.txt', 'utf8'), readFileSync('examples/champions-opp-sheet.txt', 'utf8'), { depth: 1 }, seeded(5));
    expect(g.settings.random).toBe(true);
    expect(g.regulation?.mechanics).toBe('champions');
    setActiveRegulation(undefined);
  });
});

describe('Moody', () => {
  it('raises one stat by 2 and lowers a different one by 1 at the end of the turn (random mode)', () => {
    const s = board();
    const idx = s.sides[0].active[0]!;
    s.sides[0].team[idx].set = { ...s.sides[0].team[idx].set, ability: 'Moody' };
    const next = resolveTurn(s, [pass, pass], { replace: 'none', rng: seeded(7) });
    const b = Object.values(next.sides[0].team[idx].boosts);
    expect(b.filter((v) => v === 2)).toHaveLength(1);
    expect(b.filter((v) => v === -1)).toHaveLength(1);
  });
});
