import { describe, expect, it } from 'vitest';
import type { Action } from '../src/battle/actions.js';
import { buildBoard } from '../src/battle/setup.js';
import type { BattleState } from '../src/battle/state.js';
import { resolveTurn } from '../src/battle/turn.js';
import { parseTeam } from '../src/parse/index.js';

// Status moves that must have no effect because of the target's type, item or ability (or its
// partner's ability).
const MINE = parseTeam(`
Whimsicott @ Focus Sash
Ability: Prankster
EVs: 4 HP / 252 SpA / 252 Spe
Timid Nature
- Thunder Wave
- Spore
- Will-O-Wisp
- Taunt

Amoonguss @ Rocky Helmet
Ability: Regenerator
EVs: 252 HP / 252 Def / 4 SpD
Bold Nature
- Spore
- Thunder Wave
- Toxic
- Protect
`);

const foe = (a: string, b: string) => parseTeam(`${a}\n\n${b}`);
const mon = (species: string, ability: string, item = 'Sitrus Berry', moves = ['Protect', 'Tackle']) =>
  `${species} @ ${item}\nAbility: ${ability}\nEVs: 252 HP\n${moves.map((m) => `- ${m}`).join('\n')}`;

function hit(theirs: string, partner: string, user: 0 | 1, move: string): BattleState {
  const opp = foe(theirs, partner);
  const s = buildBoard(MINE, opp, {
    applyLeadAbilities: false,
    me: { active: ['Whimsicott', 'Amoonguss'] },
    opp: { active: [opp[0].species, opp[1].species] },
  }).state;
  const pass: Action = { kind: 'pass' };
  const a: Action = { kind: 'move', move, target: { side: 1, slot: 0 } };
  return resolveTurn(s, [user === 0 ? [a, pass] : [pass, a], [pass, pass]]);
}
const statusOf = (s: BattleState) => s.sides[1].team[0].status;

describe('status move immunities', () => {
  it('Prankster status moves fail on Dark types, but not without Prankster', () => {
    expect(statusOf(hit(mon('Umbreon', 'Synchronize'), mon('Pelipper', 'Drizzle'), 0, 'Thunder Wave'))).toBeUndefined();
    expect(statusOf(hit(mon('Umbreon', 'Synchronize'), mon('Pelipper', 'Drizzle'), 1, 'Thunder Wave'))).toBe('par');
  });

  it('powder moves fail on Grass types, Overcoat and Safety Goggles', () => {
    expect(statusOf(hit(mon('Venusaur', 'Chlorophyll'), mon('Pelipper', 'Drizzle'), 1, 'Spore'))).toBeUndefined();
    expect(statusOf(hit(mon('Garchomp', 'Rough Skin', 'Safety Goggles'), mon('Pelipper', 'Drizzle'), 1, 'Spore'))).toBeUndefined();
    expect(statusOf(hit(mon('Garchomp', 'Overcoat'), mon('Pelipper', 'Drizzle'), 1, 'Spore'))).toBeUndefined();
    expect(statusOf(hit(mon('Garchomp', 'Rough Skin'), mon('Pelipper', 'Drizzle'), 1, 'Spore'))).toBe('slp');
  });

  it('type immunities to status: Electric and Ground vs Thunder Wave, Steel vs Toxic', () => {
    expect(statusOf(hit(mon('Raichu', 'Static'), mon('Pelipper', 'Drizzle'), 1, 'Thunder Wave'))).toBeUndefined();
    expect(statusOf(hit(mon('Garchomp', 'Rough Skin'), mon('Pelipper', 'Drizzle'), 1, 'Thunder Wave'))).toBeUndefined();
    expect(statusOf(hit(mon('Metagross', 'Clear Body'), mon('Pelipper', 'Drizzle'), 1, 'Toxic'))).toBeUndefined();
  });

  it('absorbing abilities stop status moves of their type', () => {
    expect(statusOf(hit(mon('Rotom-Wash', 'Lightning Rod'), mon('Pelipper', 'Drizzle'), 1, 'Thunder Wave'))).toBeUndefined();
    expect(statusOf(hit(mon('Arcanine', 'Flash Fire'), mon('Pelipper', 'Drizzle'), 0, 'Will-O-Wisp'))).toBeUndefined();
    expect(statusOf(hit(mon('Azumarill', 'Sap Sipper'), mon('Pelipper', 'Drizzle'), 1, 'Spore'))).toBeUndefined();
  });

  it('Sweet Veil protects the partner from sleep', () => {
    expect(statusOf(hit(mon('Garchomp', 'Rough Skin'), mon('Alcremie', 'Sweet Veil'), 1, 'Spore'))).toBeUndefined();
  });

  it('Aroma Veil protects the partner from Taunt', () => {
    const s = hit(mon('Garchomp', 'Rough Skin'), mon('Aromatisse', 'Aroma Veil'), 0, 'Taunt');
    expect(s.sides[1].team[0].taunt).toBe(0);
  });
});
