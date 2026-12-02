import { afterEach, describe, expect, it } from 'vitest';
import { buildBoard } from '../src/battle/setup.js';
import { activePokemon } from '../src/battle/state.js';
import { resolveTurn } from '../src/battle/turn.js';
import { moveData, moveInfo } from '../src/data.js';
import { parseTeam } from '../src/parse/index.js';
import { buildRegulation } from '../src/regulation/build.js';
import { latestRegulation, loadRegulation, setActiveRegulation } from '../src/regulation/index.js';
import { CHAMPIONS_MECHANICS, SV_MECHANICS } from '../src/regulation/mechanics.js';
import { checkLegality } from '../src/regulation/validate.js';

// Small excerpts in the shape of Pokémon Showdown's data files.
const FORMATS = `export const Formats: import('../sim/dex-formats').FormatList = [
	{
		section: "Champions",
	},
	{
		name: "[Gen 9 Champions] VGC Test",
		mod: 'champions',
		gameType: 'doubles',
		ruleset: ['Flat Rules', 'Open Team Sheets'],
		banlist: ['Choice Specs'],
	},
];
`;
const RULESETS = `export const Rulesets: import('../sim/dex-formats').FormatDataTable = {
	flatrules: {
		effectType: 'ValidatorRule',
		name: 'Flat Rules',
		ruleset: ['Obtainable', 'Species Clause', 'Item Clause = 1', 'Adjust Level = 50'],
		banlist: ['Mythical', 'Restricted Legendary'],
	},
};
`;
const FORMATS_DATA = `export const FormatsData: import('../../../sim/dex-species').ModdedSpeciesFormatsDataTable = {
	incineroar: {
		tier: "OU",
	},
	garchomp: {
		tier: "OU",
	},
	amoonguss: {
		isNonstandard: "Past",
		tier: "Illegal",
	},
	mew: {
		tier: "OU",
	},
};
`;
const LEARNSETS = `export const Learnsets: import('../../../sim/dex-species').ModdedLearnsetDataTable = {
	incineroar: {
		learnset: {
			fakeout: ["9M"],
			flareblitz: ["9M"],
		},
	},
	garchomp: {
		learnset: {
			earthquake: ["9M"],
		},
	},
};
`;
const MOVES = `export const Moves: import('../../../sim/dex-moves').ModdedMoveDataTable = {
	rockslide: {
		inherit: true,
		accuracy: 95,
		secondary: {
			chance: 20,
			volatileStatus: 'flinch',
		},
	},
	firstimpression: {
		inherit: true,
		basePower: 100,
	},
	fakeout: {
		inherit: true,
		onTry(source) {
			return true;
		},
	},
};
`;

const build = () =>
  buildRegulation(
    { formats: FORMATS, formatsData: FORMATS_DATA, learnsets: LEARNSETS, moves: MOVES, rulesets: [RULESETS] },
    { formatName: '[Gen 9 Champions] VGC Test', id: 'test', ref: 'abc', repository: 'smogon/pokemon-showdown', fetchedAt: '2026-01-01', files: [] },
  );

afterEach(() => setActiveRegulation(undefined));

describe('building a regulation from Showdown data', () => {
  const reg = build();

  it('reads the format and expands nested rules', () => {
    expect(reg.mechanics).toBe('champions');
    expect(reg.statSystem).toBe('sp');
    expect(reg.speciesClause).toBe(true);
    expect(reg.itemClause).toBe(true);
    expect(reg.rules).toContain('Species Clause');
  });

  it('keeps only species that are in the game and not banned', () => {
    expect(reg.legalSpecies).toContain('incineroar');
    expect(reg.legalSpecies).toContain('garchomp');
    expect(reg.legalSpecies).not.toContain('amoonguss'); // not in the game
    expect(reg.legalSpecies).not.toContain('mew'); // Mythical, banned by Flat Rules
    expect(reg.legalItems).not.toContain('choicespecs');
    expect(reg.legalItems).toContain('choicescarf');
  });

  it('reads changed move numbers and flags code changes', () => {
    expect(reg.moveOverrides.rockslide).toMatchObject({ accuracy: 95, secondary: { chance: 20, volatileStatus: 'flinch' } });
    expect(reg.moveOverrides.firstimpression).toEqual({ basePower: 100 });
    expect(reg.changedInCode.moves).toEqual(['fakeout']);
    expect(reg.learnsets.incineroar).toEqual(['fakeout', 'flareblitz']);
  });
});

describe('Champions Reg M-D data', () => {
  const md = loadRegulation('champions-reg-m-d');

  it('is the newest Champions regulation', () => {
    expect(latestRegulation('champions')?.id).toBe('champions-reg-m-d');
    expect(md.legalItems).toEqual(expect.arrayContaining(['choicespecs', 'assaultvest', 'heatranite', 'weaknesspolicy']));
    expect(md.legalSpecies).toEqual(expect.arrayContaining(['heatran', 'dondozo', 'tatsugiri']));
  });

  it('applies the game\'s move changes when active', () => {
    expect(moveData('Rock Slide').secondary?.chance).toBe(30);
    setActiveRegulation(md);
    expect(moveData('Rock Slide').accuracy).toBe(95);
    expect(moveData('Rock Slide').secondary?.chance).toBe(20);
    expect(moveData('Make It Rain').self?.boosts).toEqual({ spa: -2 });
    expect(moveInfo('First Impression').basePower).toBe(100);
    setActiveRegulation(undefined);
    expect(moveData('Rock Slide').accuracy).toBe(90);
  });

  it('flags illegal species, moves and duplicate items', () => {
    const team = parseTeam(`Incineroar @ Sitrus Berry
Ability: Intimidate
- Knock Off
- Fake Out

Amoonguss @ Sitrus Berry
Ability: Regenerator
- Spore`);
    const problems = checkLegality(team, md);
    expect(problems.some((p) => /Incineroar cannot learn Knock Off/.test(p))).toBe(true);
    expect(problems.some((p) => /Amoonguss is not allowed/.test(p))).toBe(true);
    expect(problems.some((p) => /Item Clause/.test(p))).toBe(true);
  });
});

describe('Champions status rules', () => {
  it('uses 1/8 full paralysis and sleep of at most 3 turns', () => {
    expect(CHAMPIONS_MECHANICS.fullParalysis).toBe(1 / 8);
    expect(SV_MECHANICS.fullParalysis).toBe(1 / 4);
    expect([1, 2, 3].map((k) => CHAMPIONS_MECHANICS.awakeChance(k))).toEqual([0, 1 / 3, 1]);
  });

  it('a paralysed Pokémon moves 7/8 of the time under Champions', () => {
    const run = () => {
      const mine = parseTeam('Garchomp\nAbility: Rough Skin\n- Earthquake\n\nIncineroar\nAbility: Intimidate\n- Fake Out');
      const opp = parseTeam('Kingambit\nAbility: Defiant\n- Protect\n\nGengar\nAbility: Cursed Body\n- Protect');
      const s = buildBoard(mine, opp, {
        me: { active: ['Garchomp', 'Incineroar'], pokemon: { Garchomp: { status: 'par' } } },
        opp: { active: ['Kingambit', 'Gengar'] },
      }).state;
      const after = resolveTurn(s, [
        [{ kind: 'move', move: 'Earthquake' }, { kind: 'pass' }],
        [{ kind: 'pass' }, { kind: 'pass' }],
      ] as never);
      return 1 - activePokemon(after, 1, 0)!.hp / activePokemon(s, 1, 0)!.hp;
    };
    const sv = run();
    setActiveRegulation(loadRegulation('champions-reg-m-d'));
    const champ = run();
    expect(champ / sv).toBeCloseTo((7 / 8) / (3 / 4), 1);
  });
});
