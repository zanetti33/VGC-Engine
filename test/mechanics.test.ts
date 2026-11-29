import { describe, expect, it } from 'vitest';
import type { Action, JointAction } from '../src/battle/actions.js';
import { jointActions, slotActions } from '../src/battle/actions.js';
import { buildBoard, type BoardInput } from '../src/battle/setup.js';
import { activePokemon, type BattleState } from '../src/battle/state.js';
import { accuracy, resolveTurn } from '../src/battle/turn.js';
import { dex, moveInfo } from '../src/data.js';
import { parseTeam } from '../src/parse/index.js';

const MINE = parseTeam(`
Flutter Mane @ Booster Energy
Ability: Protosynthesis
EVs: 4 HP / 252 SpA / 252 Spe
Timid Nature
- Moonblast
- Dazzling Gleam
- Protect
- Taunt

Incineroar @ Sitrus Berry
Ability: Intimidate
EVs: 252 HP / 4 Atk / 252 SpD
Careful Nature
- Fake Out
- Flare Blitz
- Parting Shot
- Knock Off

Rillaboom @ Assault Vest
Ability: Grassy Surge
EVs: 252 HP / 252 Atk / 4 SpD
Adamant Nature
- Wood Hammer
- Grassy Glide
- Fake Out
- U-turn

Landorus-Therian @ Choice Scarf
Ability: Intimidate
EVs: 4 HP / 252 Atk / 252 Spe
Jolly Nature
- Rock Slide
- Stomping Tantrum
- U-turn
- Stone Edge

Archaludon @ Leftovers
Ability: Stamina
EVs: 252 HP / 252 SpA / 4 SpD
Modest Nature
- Electro Shot
- Dragon Pulse
- Protect
- Snarl

Urshifu-Rapid-Strike @ Focus Sash
Ability: Unseen Fist
EVs: 4 HP / 252 Atk / 252 Spe
Jolly Nature
- Surging Strikes
- Close Combat
- Aqua Jet
- Protect
`);

const OPP = parseTeam(`
Amoonguss @ Rocky Helmet
Ability: Regenerator
EVs: 252 HP / 252 Def / 4 SpD
Bold Nature
- Spore
- Rage Powder
- Pollen Puff
- Protect

Chi-Yu @ Choice Specs
Ability: Beads of Ruin
EVs: 4 HP / 252 SpA / 252 Spe
Modest Nature
- Heat Wave
- Dark Pulse
- Overheat
- Snarl

Tornadus @ Covert Cloak
Ability: Prankster
EVs: 252 HP / 4 SpA / 252 Spe
Timid Nature
- Tailwind
- Taunt
- Bleakwind Storm
- Protect

Kingambit @ Black Glasses
Ability: Defiant
EVs: 252 HP / 252 Atk / 4 SpD
Adamant Nature
- Sucker Punch
- Kowtow Cleave
- Iron Head
- Protect

Whimsicott @ Focus Sash
Ability: Prankster
EVs: 4 HP / 252 SpA / 252 Spe
Timid Nature
- Moonblast
- Tailwind
- Encore
- Protect

Indeedee-F @ Psychic Seed
Ability: Psychic Surge
EVs: 252 HP / 252 Def / 4 SpD
Bold Nature
- Follow Me
- Helping Hand
- Psychic
- Protect
`);

function board(me: [string, string], opp: [string, string], extra: Partial<BoardInput> = {}): BattleState {
  return buildBoard(MINE, OPP, {
    applyLeadAbilities: false,
    ...extra,
    me: { active: me, ...extra.me },
    opp: { active: opp, ...extra.opp },
  }).state;
}

const mv = (move: string, slot?: 0 | 1, side: 0 | 1 = 1, more: Partial<Extract<Action, { kind: 'move' }>> = {}): Action => ({
  kind: 'move',
  move,
  target: slot === undefined ? undefined : { side, slot },
  ...more,
});
const pass: Action = { kind: 'pass' };
const turn = (s: BattleState, mine: JointAction, theirs: JointAction) => resolveTurn(s, [mine, theirs]);
/** True if the Pokémon that started in this slot (team index = slot for leads) is untouched. */
const full = (s: BattleState, side: 0 | 1, slot: 0 | 1) => {
  const p = s.sides[side].team[slot];
  return p.hp === p.stats.hp;
};

describe('move data', () => {
  it('does not treat Endure as Protect', () => {
    expect(moveInfo('Endure').isProtect).toBe(false);
    expect(moveInfo('Spiky Shield').isProtect).toBe(true);
  });

  it('adjusts Hurricane accuracy for weather', () => {
    const s = board(['Flutter Mane', 'Incineroar'], ['Tornadus', 'Chi-Yu']);
    const [a, b] = [activePokemon(s, 1, 0)!, activePokemon(s, 0, 0)!];
    const hurricane = dex.moves.get('Hurricane');
    expect(accuracy(s, a, b, hurricane)).toBe(0.7);
    expect(accuracy({ ...s, field: { ...s.field, weather: 'Rain' } }, a, b, hurricane)).toBe(1);
    expect(accuracy({ ...s, field: { ...s.field, weather: 'Sun' } }, a, b, hurricane)).toBe(0.5);
  });
});

describe('redirection', () => {
  it('Rage Powder pulls single-target moves, but not from Grass types', () => {
    const s = board(['Flutter Mane', 'Rillaboom'], ['Amoonguss', 'Chi-Yu']);
    const after = turn(s, [mv('Moonblast', 1), pass], [mv('Rage Powder'), pass]);
    expect(full(after, 1, 1)).toBe(true);
    expect(full(after, 1, 0)).toBe(false);
    const grass = turn(s, [pass, mv('Wood Hammer', 1)], [mv('Rage Powder'), pass]);
    expect(full(grass, 1, 1)).toBe(false);
  });

  it('Follow Me does not redirect spread moves', () => {
    const s = board(['Flutter Mane', 'Incineroar'], ['Indeedee-F', 'Chi-Yu']);
    const after = turn(s, [mv('Dazzling Gleam'), pass], [mv('Follow Me'), pass]);
    expect(full(after, 1, 1)).toBe(false);
  });
});

describe('Prankster, Taunt and Psychic Terrain', () => {
  it('Prankster status moves fail against Dark types', () => {
    const s = board(['Flutter Mane', 'Incineroar'], ['Tornadus', 'Chi-Yu']);
    const after = turn(s, [pass, pass], [mv('Taunt', 1, 0), pass]);
    expect(activePokemon(after, 0, 1)!.taunt).toBe(0);
    const onFairy = turn(s, [pass, pass], [mv('Taunt', 0, 0), pass]);
    expect(activePokemon(onFairy, 0, 0)!.taunt).toBeGreaterThan(0);
    // A Taunted Pokémon is not offered status moves.
    expect(slotActions(onFairy, 0, 0).some((a) => a.kind === 'move' && a.move === 'Protect')).toBe(false);
  });

  it('Psychic Terrain blocks priority moves into grounded targets', () => {
    const s = board(['Incineroar', 'Flutter Mane'], ['Kingambit', 'Chi-Yu'], { field: { terrain: 'Psychic' } });
    const after = turn(s, [mv('Fake Out', 0), pass], [pass, pass]);
    expect(full(after, 1, 0)).toBe(true);
  });
});

describe('Sucker Punch', () => {
  it('fails unless the target is attacking', () => {
    const s = board(['Flutter Mane', 'Incineroar'], ['Kingambit', 'Chi-Yu']);
    const vsProtect = turn(s, [mv('Protect'), pass], [mv('Sucker Punch', 0, 0), pass]);
    expect(full(vsProtect, 0, 0)).toBe(true);
    const vsAttack = turn(s, [mv('Moonblast', 1), pass], [mv('Sucker Punch', 0, 0), pass]);
    expect(full(vsAttack, 0, 0)).toBe(false);
  });
});

describe('items', () => {
  it('Focus Sash keeps a full-HP Pokémon at 1 HP once', () => {
    const s = board(['Flutter Mane', 'Incineroar'], ['Whimsicott', 'Kingambit']);
    const after = turn(s, [pass, mv('Flare Blitz', 0)], [pass, pass]);
    const whim = after.sides[1].team[0];
    expect(whim.alive).toBe(1);
    expect(whim.hp).toBeGreaterThan(0);
    expect(whim.set.item).toBeUndefined();
  });

  it('Sitrus Berry heals at half HP and is used up', () => {
    const s = board(['Incineroar', 'Flutter Mane'], ['Chi-Yu', 'Kingambit'], { me: { active: ['Incineroar', 'Flutter Mane'], pokemon: { Incineroar: { hp: 55 } } } });
    const after = turn(s, [pass, pass], [mv('Dark Pulse', 0, 0), pass]);
    const inc = after.sides[0].team[0];
    expect(inc.set.item).toBeUndefined();
  });

  it('Choice items lock the user into its first move', () => {
    const s = board(['Landorus-Therian', 'Incineroar'], ['Chi-Yu', 'Kingambit']);
    const after = turn(s, [mv('Rock Slide'), pass], [pass, pass]);
    const moves = new Set(slotActions(after, 0, 0).filter((a) => a.kind === 'move').map((a) => (a as { move: string }).move));
    expect([...moves]).toEqual(['Rock Slide']);
  });

  it('Assault Vest holders are not offered status moves', () => {
    const s = board(['Rillaboom', 'Incineroar'], ['Chi-Yu', 'Kingambit']);
    expect(slotActions(s, 0, 0).every((a) => a.kind !== 'move' || moveInfo(a.move).category !== 'Status')).toBe(true);
  });
});

describe('two-turn moves', () => {
  it('Electro Shot charges outside rain and fires next turn, instantly in rain', () => {
    const s = board(['Archaludon', 'Incineroar'], ['Chi-Yu', 'Kingambit']);
    const t1 = turn(s, [mv('Electro Shot', 0), pass], [pass, pass]);
    expect(full(t1, 1, 0)).toBe(true);
    expect(activePokemon(t1, 0, 0)!.boosts.spa).toBe(1);
    expect(slotActions(t1, 0, 0)).toHaveLength(1);
    const t2 = turn(t1, [slotActions(t1, 0, 0)[0], pass], [pass, pass]);
    expect(full(t2, 1, 0)).toBe(false);

    const rain = board(['Archaludon', 'Incineroar'], ['Chi-Yu', 'Kingambit'], { field: { weather: 'Rain' } });
    expect(full(turn(rain, [mv('Electro Shot', 0), pass], [pass, pass]), 1, 0)).toBe(false);
  });
});

describe('turn order', () => {
  it('Tailwind speeds up the ally in the same turn (Gen 8+ dynamic Speed)', () => {
    const s = board(['Urshifu-Rapid-Strike', 'Incineroar'], ['Tornadus', 'Chi-Yu'], {
      opp: { active: ['Tornadus', 'Chi-Yu'], pokemon: { 'Chi-Yu': { hp: 20 } } },
    });
    const noWind = turn(s, [mv('Close Combat', 1), pass], [mv('Protect'), mv('Overheat', 0, 0)]);
    expect(full(noWind, 0, 0)).toBe(true);
    const wind = turn(s, [mv('Close Combat', 1), pass], [mv('Tailwind'), mv('Overheat', 0, 0)]);
    expect(full(wind, 0, 0)).toBe(false);
  });
});

describe('switching', () => {
  it('Parting Shot lowers stats, then brings in the chosen Pokémon (with its switch-in ability)', () => {
    const s = board(['Incineroar', 'Flutter Mane'], ['Kingambit', 'Chi-Yu'], {
      me: { active: ['Incineroar', 'Flutter Mane'], bench: ['Rillaboom', 'Urshifu-Rapid-Strike'] },
    });
    const ps = slotActions(s, 0, 0).find((a) => a.kind === 'move' && a.move === 'Parting Shot' && a.target?.slot === 1 && a.switchTo === 2)!;
    const after = turn(s, [ps, pass], [pass, pass]);
    expect(activePokemon(after, 0, 0)!.set.species).toBe('Rillaboom');
    expect(after.field.terrain).toBe('Grassy');
    expect(activePokemon(after, 1, 1)!.boosts.spa).toBe(-1);
  });

  it('Regenerator heals a third on switching out', () => {
    const s = board(['Flutter Mane', 'Incineroar'], ['Amoonguss', 'Chi-Yu'], {
      opp: { active: ['Amoonguss', 'Chi-Yu'], bench: ['Kingambit'], pokemon: { Amoonguss: { hp: 40 } } },
    });
    const after = turn(s, [pass, pass], [{ kind: 'switch', to: 2 }, pass]);
    const goose = after.sides[1].team[0];
    expect(goose.hp / goose.stats.hp).toBeCloseTo(0.4 + 1 / 3, 2);
  });

  it('Defiant triggers on Intimidate-style drops from foes', () => {
    const s = board(['Incineroar', 'Flutter Mane'], ['Kingambit', 'Chi-Yu']);
    const after = turn(s, [mv('Parting Shot', 0, 1, { switchTo: undefined }), pass], [pass, pass]);
    expect(activePokemon(after, 1, 0)!.boosts.atk).toBe(1);
  });
});

describe('status and field timers', () => {
  it('sleep wears off after at most three turns', () => {
    const s = board(['Flutter Mane', 'Incineroar'], ['Amoonguss', 'Chi-Yu']);
    let st = turn(s, [pass, pass], [mv('Spore', 0, 0), pass]);
    expect(activePokemon(st, 0, 0)!.status).toBe('slp');
    for (let i = 0; i < 4; i++) st = turn(st, [mv('Protect'), pass], [pass, pass]);
    expect(activePokemon(st, 0, 0)!.status).toBeUndefined();
  });

  it('weather from an ability lasts five turns', () => {
    const s = board(['Flutter Mane', 'Incineroar'], ['Amoonguss', 'Chi-Yu']);
    let st = turn(s, [pass, pass], [pass, pass]);
    st = { ...st, field: { ...st.field, weather: 'Rain', weatherTurns: 5 } };
    for (let i = 0; i < 4; i++) st = turn(st, [pass, pass], [pass, pass]);
    expect(st.field.weather).toBe('Rain');
    st = turn(st, [pass, pass], [pass, pass]);
    expect(st.field.weather).toBeUndefined();
  });

  it('never offers Fake Out after the first turn', () => {
    const s = board(['Incineroar', 'Flutter Mane'], ['Kingambit', 'Chi-Yu']);
    const after = turn(s, [pass, pass], [pass, pass]);
    expect(jointActions(after, 0).some(([a]) => a.kind === 'move' && a.move === 'Fake Out')).toBe(false);
  });
});

describe('sleep counter', () => {
  it('does not reset when the sleeping Pokémon switches out and back in (Gen 6+)', () => {
    const s = board(['Flutter Mane', 'Incineroar'], ['Amoonguss', 'Chi-Yu'], {
      me: { active: ['Flutter Mane', 'Incineroar'], bench: ['Rillaboom'] },
    });
    let st = turn(s, [pass, pass], [mv('Spore', 0, 0), pass]);
    st = turn(st, [mv('Protect'), pass], [pass, pass]); // first attempt asleep
    const fm = () => st.sides[0].team[0];
    expect(fm().sleepTurns).toBe(1);
    st = turn(st, [{ kind: 'switch', to: 2 }, pass], [pass, pass]);
    st = turn(st, [{ kind: 'switch', to: 0 }, pass], [pass, pass]);
    expect(fm().status).toBe('slp');
    expect(fm().sleepTurns).toBe(1);
  });
});
