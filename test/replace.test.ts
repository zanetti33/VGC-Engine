import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Action } from '../src/battle/actions.js';
import { applyReplacements, emptySlots, needsReplacement, replacementChoices } from '../src/battle/replace.js';
import { buildBoard, type BoardInput } from '../src/battle/setup.js';
import { activePokemon } from '../src/battle/state.js';
import { resolveTurn } from '../src/battle/turn.js';
import { parseTeam } from '../src/parse/index.js';
import { recommendReplacement } from '../src/search/recommend.js';

const mine = parseTeam(readFileSync('examples/my-team.txt', 'utf8'));
const opp = parseTeam(readFileSync('examples/opp-sheet.txt', 'utf8'));
const board = (input: BoardInput) => buildBoard(mine, opp, input);
const pass: Action = { kind: 'pass' };

describe('replacements after a knockout', () => {
  it('leaves the slot empty for the search when asked', () => {
    const { state } = board({
      me: { active: ['Incineroar', 'Flutter Mane'], bench: ['Rillaboom', 'Urshifu-Rapid-Strike'], pokemon: { 'Flutter Mane': { hp: 1 } } },
      opp: { active: ['Tornadus', 'Chi-Yu'], bench: ['Iron Hands', 'Gholdengo'] },
    });
    const ko: Action = { kind: 'move', move: 'Dark Pulse', target: { side: 0, slot: 1 } };
    const open = resolveTurn(state, [[pass, pass], [pass, ko]], { replace: 'none' });
    expect(emptySlots(open, 0)).toEqual([1]);
    expect(needsReplacement(open, 0)).toBe(true);
    expect(needsReplacement(open, 1)).toBe(false);
    expect(replacementChoices(open, 0)).toEqual([[2], [3]]);
    expect(replacementChoices(open, 1)).toEqual([[]]);

    const auto = resolveTurn(state, [[pass, pass], [pass, ko]]);
    expect(activePokemon(auto, 0, 1)).toBeDefined();
  });

  it('offers both slot orders when two Pokémon fainted', () => {
    const { state } = board({
      me: {
        active: ['Incineroar', 'Flutter Mane'],
        bench: ['Rillaboom', 'Urshifu-Rapid-Strike'],
        pokemon: { Incineroar: { fainted: true }, 'Flutter Mane': { fainted: true } },
      },
      opp: { active: ['Tornadus', 'Chi-Yu'], bench: ['Iron Hands', 'Gholdengo'] },
    });
    expect(replacementChoices(state, 0)).toEqual([
      [2, 3],
      [3, 2],
    ]);
  });

  it('runs switch-in abilities of the replacements', () => {
    const { state } = board({
      me: { active: ['Rillaboom', 'Flutter Mane'], bench: ['Incineroar'], pokemon: { Rillaboom: { fainted: true } } },
      opp: { active: ['Tornadus', 'Chi-Yu'], bench: ['Iron Hands', 'Gholdengo'] },
      applyLeadAbilities: false,
    });
    applyReplacements(state, [[2], []]);
    expect(activePokemon(state, 0, 0)!.set.species).toBe('Incineroar');
    expect(activePokemon(state, 1, 0)!.boosts.atk).toBe(-1);
  });

  it('recommends who to send in', () => {
    const b = board(JSON.parse(readFileSync('examples/replacement.json', 'utf8')));
    expect(needsReplacement(b.state)).toBe(true);
    const rep = recommendReplacement(b.state, { opponentSpreads: b.opponentSpreads, width: 3, iterations: 500 });
    expect(rep.mine.map((p) => p.text).sort()).toEqual(['Rillaboom', 'Urshifu-Rapid-Strike']);
    expect(rep.mine.reduce((a, p) => a + p.probability, 0)).toBeCloseTo(1);
  });
});
