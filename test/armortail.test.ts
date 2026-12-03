import { describe, expect, it } from 'vitest';
import type { Action, JointAction } from '../src/battle/actions.js';
import { buildBoard } from '../src/battle/setup.js';
import type { BattleState } from '../src/battle/state.js';
import { resolveTurn } from '../src/battle/turn.js';
import { parseTeam } from '../src/parse/index.js';

const MINE = parseTeam(`
Incineroar @ Sitrus Berry
Ability: Intimidate
EVs: 252 HP / 4 Atk / 252 SpD
Careful Nature
- Fake Out
- Flare Blitz
- Parting Shot
- Knock Off

Flutter Mane @ Booster Energy
Ability: Protosynthesis
EVs: 4 HP / 252 SpA / 252 Spe
Timid Nature
- Moonblast
- Dazzling Gleam
- Protect
- Taunt
`);

const THEIRS = (ability: string) =>
  parseTeam(`
Farigiraf @ Sitrus Berry
Ability: ${ability}
EVs: 252 HP / 252 Def / 4 SpD
Bold Nature
- Psychic
- Helping Hand
- Protect
- Trick Room

Chi-Yu @ Choice Specs
Ability: Beads of Ruin
EVs: 4 HP / 252 SpA / 252 Spe
Modest Nature
- Heat Wave
- Dark Pulse
- Overheat
- Snarl
`);

const board = (ability: string): BattleState =>
  buildBoard(MINE, THEIRS(ability), {
    applyLeadAbilities: false,
    me: { active: ['Incineroar', 'Flutter Mane'] },
    opp: { active: ['Farigiraf', 'Chi-Yu'] },
  }).state;

const mv = (move: string, slot: 0 | 1): Action => ({ move, kind: 'move', target: { side: 1, slot } });
const pass: Action = { kind: 'pass' };
const turn = (s: BattleState, mine: JointAction) => resolveTurn(s, [mine, [pass, pass]]);
const full = (s: BattleState, slot: 0 | 1) => s.sides[1].team[slot].hp === s.sides[1].team[slot].stats.hp;

describe('Armor Tail', () => {
  it('blocks opposing priority moves aimed at either Pokémon on its side', () => {
    const s = board('Armor Tail');
    expect(full(turn(s, [mv('Fake Out', 0), pass]), 0)).toBe(true);
    expect(full(turn(s, [mv('Fake Out', 1), pass]), 1)).toBe(true);
  });

  it('does not block normal-priority moves', () => {
    expect(full(turn(board('Armor Tail'), [mv('Flare Blitz', 1), pass]), 1)).toBe(false);
  });

  it('does nothing without the ability', () => {
    expect(full(turn(board('Cud Chew'), [mv('Fake Out', 0), pass]), 0)).toBe(false);
  });
});
