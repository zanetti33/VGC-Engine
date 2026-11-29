import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Action, JointAction } from '../src/battle/actions.js';
import { jointActions } from '../src/battle/actions.js';
import { buildBoard, type BoardInput } from '../src/battle/setup.js';
import { activePokemon } from '../src/battle/state.js';
import { effectiveSpeed, resolveTurn } from '../src/battle/turn.js';
import { damage } from '../src/calc/damage.js';
import { parseTeam } from '../src/parse/index.js';
import { recommend } from '../src/search/recommend.js';

const mine = parseTeam(readFileSync('examples/my-team.txt', 'utf8'));
const opp = parseTeam(readFileSync('examples/opp-sheet.txt', 'utf8'));

function board(input: Partial<BoardInput> = {}) {
  return buildBoard(mine, opp, {
    me: { active: ['Incineroar', 'Flutter Mane'], bench: ['Rillaboom', 'Urshifu-Rapid-Strike'] },
    opp: { active: ['Tornadus', 'Chi-Yu'], bench: ['Iron Hands', 'Gholdengo'] },
    ...input,
  });
}

const move = (name: string, slot?: 0 | 1, side: 0 | 1 = 1): Action => ({
  kind: 'move',
  move: name,
  target: slot === undefined ? undefined : { side, slot },
});
const pass: Action = { kind: 'pass' };

describe('board setup', () => {
  it('applies Intimidate from the leads on turn 1', () => {
    const { state } = board();
    expect(activePokemon(state, 1, 0)!.boosts.atk).toBe(-1); // Tornadus
  });

  it('reads HP percentages and statuses from the board description', () => {
    const { state } = board({
      me: { active: ['Incineroar', 'Flutter Mane'], pokemon: { 'Flutter Mane': { hp: 50, status: 'par' } } },
    });
    const fm = activePokemon(state, 0, 1)!;
    expect(fm.hp).toBeCloseTo(fm.stats.hp / 2);
    expect(fm.status).toBe('par');
  });
});

describe('damage', () => {
  it('applies the spread modifier only with two targets', () => {
    const { state } = board();
    const fm = activePokemon(state, 0, 1)!;
    const chiyu = activePokemon(state, 1, 1)!;
    const spread = damage(state, 0, fm, chiyu, 'Dazzling Gleam', { multipleTargets: true });
    const single = damage(state, 0, fm, chiyu, 'Dazzling Gleam', { multipleTargets: false });
    expect(spread.mean / single.mean).toBeGreaterThan(0.7);
    expect(spread.mean / single.mean).toBeLessThan(0.8);
  });

  it('counts Booster Energy Speed for Flutter Mane', () => {
    const { state } = board();
    const fm = activePokemon(state, 0, 1)!;
    expect(effectiveSpeed(state, 0, fm)).toBe(Math.floor(fm.stats.spe * 1.5));
  });
});

describe('turn resolution', () => {
  it('Protect blocks damage', () => {
    const { state } = board();
    const after = resolveTurn(state, [
      [pass, move('Moonblast', 1)],
      [pass, move('Protect')],
    ]);
    const chiyu = activePokemon(after, 1, 1)!;
    expect(chiyu.hp).toBe(chiyu.stats.hp);
  });

  it('a KO before the target moves stops its attack', () => {
    const { state } = board({
      opp: { active: ['Tornadus', 'Chi-Yu'], pokemon: { 'Chi-Yu': { hp: 10 } } },
    });
    const after = resolveTurn(state, [
      [pass, move('Moonblast', 1)],
      [pass, move('Overheat', 1, 0)],
    ]);
    const fm = after.sides[0].team[1];
    expect(fm.hp).toBe(fm.stats.hp);
    expect(after.sides[1].team[1].alive).toBe(0);
  });

  it('Fake Out flinches a slower target, but only on the first turn', () => {
    const { state } = board();
    const actions: [JointAction, JointAction] = [
      [move('Fake Out', 1), pass],
      [pass, move('Heat Wave')],
    ];
    const after = resolveTurn(state, actions);
    expect(after.sides[0].team[1].hp).toBe(after.sides[0].team[1].stats.hp);
    const second = resolveTurn(after, actions);
    expect(second.sides[0].team[1].hp).toBeLessThan(second.sides[0].team[1].stats.hp);
  });

  it('Tailwind lasts and doubles Speed on later turns', () => {
    const { state } = board();
    const after = resolveTurn(state, [
      [pass, pass],
      [move('Tailwind'), pass],
    ]);
    expect(after.sides[1].tailwind).toBe(3);
    const torn = activePokemon(after, 1, 0)!;
    expect(effectiveSpeed(after, 1, torn)).toBe(torn.stats.spe * 2);
  });

  it('Trick Room makes slower Pokémon move first', () => {
    const { state } = board({ field: { trickRoom: 3 }, opp: { active: ['Tornadus', 'Chi-Yu'], pokemon: { 'Chi-Yu': { hp: 10 } } } });
    // Incineroar (slow) KOs Chi-Yu before it can Overheat Flutter Mane.
    const after = resolveTurn(state, [
      [move('Flare Blitz', 1), pass],
      [pass, move('Overheat', 1, 0)],
    ]);
    expect(after.sides[0].team[1].hp).toBe(after.sides[0].team[1].stats.hp);
  });

  it('enumerates targets and excludes double Tera', () => {
    const { state } = board();
    const all = jointActions(state, 0, { tera: true, switches: true });
    expect(all.some(([a, b]) => a.kind === 'move' && b.kind === 'move' && a.tera && b.tera)).toBe(false);
    expect(all.some(([a]) => a.kind === 'switch')).toBe(true);
  });
});

describe('recommend', () => {
  it('returns a ranked mixed strategy for the example board', () => {
    const built = board();
    const rec = recommend(built.state, { opponentSpreads: built.opponentSpreads, iterations: 500 });
    expect(rec.plays.length).toBeGreaterThan(0);
    expect(rec.scenarios.reduce((a, s) => a + s.weight, 0)).toBeCloseTo(1);
    const total = rec.plays.reduce((a, p) => a + p.probability, 0);
    expect(total).toBeGreaterThan(0.5);
  });
});
