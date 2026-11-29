import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Action } from '../src/battle/actions.js';
import { jointActions } from '../src/battle/actions.js';
import { buildBoard } from '../src/battle/setup.js';
import { activePokemon } from '../src/battle/state.js';
import { effectiveSpeed, resolveTurn } from '../src/battle/turn.js';
import { megaForme, validateTeam } from '../src/data.js';
import { applyStatSystem, detectStatSystem, spToEv } from '../src/format.js';
import { inferSpreads } from '../src/infer/spreads.js';
import { parseTeam, parseTeamRaw } from '../src/parse/index.js';

const raw = parseTeamRaw(readFileSync('examples/champions-team.txt', 'utf8'));
const mine = applyStatSystem(raw).team;
const opp = applyStatSystem(parseTeamRaw(readFileSync('examples/champions-opp-sheet.txt', 'utf8')), 'sp').team;

describe('Stat Points (Pokémon Champions)', () => {
  it('detects Stat Points from an EVs line that fits 32 per stat / 66 total', () => {
    expect(detectStatSystem(raw)).toBe('sp');
    expect(detectStatSystem(parseTeamRaw('Incineroar\nEVs: 252 HP / 4 Atk\n- Fake Out'))).toBe('ev');
  });

  it('accepts an explicit "SPs:" line', () => {
    const [m] = parseTeam('Incineroar\nSPs: 32 HP / 2 Atk / 32 SpD\n- Fake Out');
    expect(m.statPoints).toEqual({ hp: 32, atk: 2, spd: 32 });
    expect(m.evs).toEqual({ hp: 252, atk: 12, spd: 252 });
  });

  it('reads Stat Point columns from a spreadsheet', () => {
    const [m] = parseTeam('Species,HP SP,SpA SP,Spe SP,Move 1\nCharizard,2,32,32,Heat Wave\n');
    expect(m.statPoints).toEqual({ hp: 2, spa: 32, spe: 32 });
  });

  it('each Stat Point adds exactly +1 to the level 50 stat', () => {
    expect(spToEv(0)).toBe(0);
    expect(spToEv(1)).toBe(4);
    expect(spToEv(32)).toBe(252);
    const zard = (sp: number) =>
      buildBoard(parseTeam(`Charizard\nSPs: ${sp} HP / 1 SpA\n- Protect`), opp, {
        me: { active: ['Charizard'] },
        opp: { active: ['Incineroar', 'Gengar'] },
      }).state.sides[0].team[0].stats.hp;
    // Base 78 HP at level 50 with 31 IVs is 153.
    for (const sp of [0, 1, 2, 17, 32]) expect(zard(sp)).toBe(153 + sp);
  });

  it('validates Stat Point limits', () => {
    expect(validateTeam(mine)).toEqual([]);
    const [bad] = parseTeam('Incineroar\nSPs: 32 HP / 32 Atk / 10 Def\n- Fake Out');
    expect(validateTeam([bad])).toEqual(['Incineroar: Stat Points total 74 exceeds 66']);
  });

  it('guesses hidden opponent spreads in Stat Points, with 31 IVs everywhere', () => {
    const gengar = opp.find((m) => m.species === 'Gengar')!;
    for (const s of inferSpreads(gengar, 'sp')) {
      expect(Object.values(s.ivs).every((v) => v === 31)).toBe(true);
      const sp = Object.values(s.evs).reduce((a, ev) => a + (ev === 0 ? 0 : (ev + 4) / 8), 0);
      expect(sp).toBe(66);
    }
  });
});

describe('Mega Evolution', () => {
  const board = () =>
    buildBoard(
      mine,
      opp,
      { me: { active: ['Charizard', 'Venusaur'] }, opp: { active: ['Incineroar', 'Gengar'] } },
      { statSystem: 'sp' },
    );

  it('knows which stone makes which Mega', () => {
    expect(megaForme({ species: 'Charizard', item: 'Charizardite Y' })).toBe('Charizard-Mega-Y');
    expect(megaForme({ species: 'Venusaur', item: 'Charizardite Y' })).toBeUndefined();
    expect(megaForme({ species: 'Venusaur', item: 'Leftovers' })).toBeUndefined();
  });

  it('offers Mega for one Pokémon per side only', () => {
    const { state } = board();
    const all = jointActions(state, 0, { mega: true });
    expect(all.some(([a]) => a.kind === 'move' && a.mega)).toBe(true);
    expect(all.some(([a, b]) => a.kind === 'move' && b.kind === 'move' && a.mega && b.mega)).toBe(false);
  });

  it('Mega Charizard Y sets sun with Drought and boosts its Fire attacks the same turn', () => {
    const { state } = board();
    const heatWave = (mega: boolean): Action => ({ kind: 'move', move: 'Heat Wave', mega });
    const pass: Action = { kind: 'pass' };
    const plain = resolveTurn(state, [[heatWave(false), pass], [pass, pass]]);
    const mega = resolveTurn(state, [[heatWave(true), pass], [pass, pass]]);
    expect(plain.field.weather).toBeUndefined();
    expect(mega.field.weather).toBe('Sun');
    const zard = mega.sides[0].team[0];
    expect(zard.set.species).toBe('Charizard-Mega-Y');
    expect(zard.set.ability).toBe('Drought');
    expect(zard.hp).toBe(state.sides[0].team[0].hp);
    expect(mega.sides[1].team[1].hp).toBeLessThan(plain.sides[1].team[1].hp);
    // Mega Evolution is once per battle per side.
    expect(jointActions(mega, 0, { mega: true }).some(([a, b]) => (a.kind === 'move' && a.mega) || (b.kind === 'move' && b.mega))).toBe(false);
  });

  it('Mega Venusaur loses Chlorophyll for Thick Fat', () => {
    const sunny = buildBoard(mine, opp, {
      field: { weather: 'Sun' },
      me: { active: ['Venusaur', 'Charizard'], pokemon: { Venusaur: { megaEvolved: true } } },
      opp: { active: ['Incineroar', 'Gengar'] },
      applyLeadAbilities: false,
    });
    const venu = activePokemon(sunny.state, 0, 0)!;
    expect(venu.set.ability).toBe('Thick Fat');
    expect(effectiveSpeed(sunny.state, 0, venu)).toBe(venu.stats.spe);
    expect(sunny.myMegaUsed).toBe(true);
  });
});
