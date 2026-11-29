import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildBoard } from '../src/battle/setup.js';
import { activePokemon } from '../src/battle/state.js';
import { exportBoard, Session } from '../src/interactive.js';
import { parseTeam } from '../src/parse/index.js';

const mine = parseTeam(readFileSync('examples/my-team.txt', 'utf8'));
const opp = parseTeam(readFileSync('examples/opp-sheet.txt', 'utf8'));
const settings = { depth: 1, width: 3, switches: false, tera: false, mega: true };

function session() {
  const built = buildBoard(mine, opp, JSON.parse(readFileSync('examples/turn1.json', 'utf8')));
  const lines: string[] = [];
  return { s: new Session(built, 'ev', settings, (l) => lines.push(l)), lines };
}

describe('interactive session', () => {
  it('parses actions with targets, pivots, Tera and switches', () => {
    const { s } = session();
    expect(s.parseAction(0, 1, 'Moonblast Chi-Yu')).toEqual({ kind: 'move', move: 'Moonblast', target: { side: 1, slot: 1 } });
    expect(s.parseAction(0, 0, 'fake out 1')).toEqual({ kind: 'move', move: 'Fake Out', target: { side: 1, slot: 0 } });
    expect(s.parseAction(0, 0, 'Parting Shot Tornadus > Rillaboom')).toMatchObject({ move: 'Parting Shot', switchTo: 2 });
    expect(s.parseAction(0, 1, 'tera Dazzling Gleam')).toEqual({ kind: 'move', move: 'Dazzling Gleam', tera: true });
    expect(s.parseAction(0, 0, 'switch Urshifu')).toEqual({ kind: 'switch', to: 3 });
    expect(s.parseAction(1, 0, '-')).toEqual({ kind: 'pass' });
    expect(() => s.parseAction(0, 1, 'Moonblast')).toThrow(/which target/);
    expect(() => s.parseAction(0, 1, 'Hyper Beam Chi-Yu')).toThrow(/no move/);
  });

  it('applies a turn, takes corrections and handles a knockout', () => {
    const { s } = session();
    s.exec('turn Fake Out Chi-Yu ; Moonblast Chi-Yu / Bleakwind Storm ; Dark Pulse Flutter Mane');
    expect(s.state.turn).toBe(2);
    s.exec('hp opp Chi-Yu 10');
    expect(activePokemon(s.state, 1, 1)!.hp / activePokemon(s.state, 1, 1)!.stats.hp).toBeCloseTo(0.1);
    s.exec('turn Knock Off Tornadus ; Moonblast Chi-Yu / Protect ; Heat Wave');
    expect(s.state.sides[1].active[1]).toBeNull();
    s.exec('send Gholdengo');
    expect(activePokemon(s.state, 1, 1)!.set.species).toBe('Gholdengo');
    s.exec('undo');
    expect(s.state.sides[1].active[1]).toBeNull();
  });

  it('edits status, boosts and field', () => {
    const { s } = session();
    s.exec('status my Incineroar brn');
    s.exec('boost Chi-Yu spa -1 spe +2');
    s.exec('weather rain 3');
    s.exec('tailwind opp 2');
    expect(activePokemon(s.state, 0, 0)!.status).toBe('brn');
    expect(activePokemon(s.state, 1, 1)!.boosts).toMatchObject({ spa: -1, spe: 2 });
    expect(s.state.field).toMatchObject({ weather: 'Rain', weatherTurns: 3 });
    expect(s.state.sides[1].tailwind).toBe(2);
  });

  it('exports a board that rebuilds to the same position', () => {
    const { s } = session();
    s.exec('turn Fake Out Chi-Yu ; Moonblast Chi-Yu / Bleakwind Storm ; Dark Pulse Flutter Mane');
    const rebuilt = buildBoard(mine, opp, JSON.parse(JSON.stringify(exportBoard(s.state)))).state;
    for (const side of [0, 1] as const)
      for (const slot of [0, 1] as const) {
        const a = activePokemon(s.state, side, slot)!;
        const b = activePokemon(rebuilt, side, slot)!;
        expect(b.set.species).toBe(a.set.species);
        expect(Math.abs(b.hp - a.hp)).toBeLessThan(1);
        expect(b.boosts).toEqual(a.boosts);
        expect(b.freshlyIn).toBe(a.freshlyIn);
      }
  });
});
