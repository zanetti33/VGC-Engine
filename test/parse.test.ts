import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCsvTeam, parseShowdownTeam, parseTeam } from '../src/parse/index.js';
import { validateTeam } from '../src/data.js';

describe('Showdown parser', () => {
  it('parses a full set with nickname, gender, EVs and IVs', () => {
    const [m] = parseShowdownTeam(`Fluffy (Flutter Mane) (F) @ Booster Energy
Ability: Protosynthesis
Level: 50
Tera Type: Fairy
EVs: 4 HP / 252 SpA / 252 Spe
Timid Nature
IVs: 0 Atk
- Moonblast
- Protect`);
    expect(m).toMatchObject({
      nickname: 'Fluffy',
      species: 'Flutter Mane',
      gender: 'F',
      item: 'Booster Energy',
      ability: 'Protosynthesis',
      level: 50,
      teraType: 'Fairy',
      nature: 'Timid',
      evs: { hp: 4, spa: 252, spe: 252 },
      ivs: { atk: 0 },
      moves: ['Moonblast', 'Protect'],
    });
  });

  it('parses the example team and open team sheet without problems', () => {
    const mine = parseTeam(readFileSync('examples/my-team.txt', 'utf8'));
    const opp = parseTeam(readFileSync('examples/opp-sheet.txt', 'utf8'));
    expect(mine).toHaveLength(6);
    expect(opp).toHaveLength(6);
    expect(opp[0].evs).toBeUndefined();
    expect(validateTeam([...mine, ...opp])).toEqual([]);
  });

  it('reports typos', () => {
    const team = parseShowdownTeam('Incineroar @ Sitrus Bery\n- Fake Outt');
    expect(validateTeam(team)).toEqual(['Incineroar: unknown item "Sitrus Bery"', 'Incineroar: unknown move "Fake Outt"']);
  });
});

describe('CSV parser', () => {
  it('parses per-stat EV/IV columns and move columns', () => {
    const team = parseTeam(readFileSync('examples/my-team.csv', 'utf8'));
    expect(team).toHaveLength(3);
    expect(team[1]).toMatchObject({
      species: 'Flutter Mane',
      nature: 'Timid',
      teraType: 'Fairy',
      evs: { hp: 4, spa: 252, spe: 252 },
      ivs: { atk: 0 },
      moves: ['Moonblast', 'Shadow Ball', 'Dazzling Gleam', 'Protect'],
    });
    expect(team[2].ivs).toEqual({ atk: 0, spe: 0 });
  });

  it('handles quoted fields, semicolons and inline EVs', () => {
    const team = parseCsvTeam('Pokemon;Item;EVs;Moves\n"Rillaboom";"Assault Vest";"252 HP / 252 Atk";"Fake Out / Grassy Glide"\n');
    expect(team[0]).toMatchObject({
      species: 'Rillaboom',
      item: 'Assault Vest',
      evs: { hp: 252, atk: 252 },
      moves: ['Fake Out', 'Grassy Glide'],
    });
  });
});
