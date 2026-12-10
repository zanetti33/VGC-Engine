import { afterEach, describe, expect, it } from 'vitest';
import { slotActions, type Action, type JointAction } from '../src/battle/actions.js';
import { buildBoard } from '../src/battle/setup.js';
import type { BattleState } from '../src/battle/state.js';
import { accuracy, effectiveSpeed, resolveTurn } from '../src/battle/turn.js';
import { damage } from '../src/calc/damage.js';
import { dex } from '../src/data.js';
import { parseTeam } from '../src/parse/index.js';
import { latestRegulation, setActiveRegulation } from '../src/regulation/index.js';

// Abilities of Pokémon legal in Reg M-D that the engine did not model before.
const mon = (species: string, ability: string, item: string, moves: string[], evs = '252 HP / 252 Atk / 252 SpA / 4 Spe') =>
  `${species} @ ${item}\nAbility: ${ability}\nLevel: 50\nEVs: ${evs}\nHardy Nature\n${moves.map((m) => `- ${m}`).join('\n')}`;

const BENCH = mon('Snorlax', 'Thick Fat', 'Leftovers', ['Body Slam', 'Protect']);
const BENCH2 = mon('Garchomp', 'Rough Skin', 'Life Orb', ['Earthquake', 'Protect']);

function board(mine: [string, string], theirs: [string, string], opts: { lead?: boolean } = {}): BattleState {
  const a = parseTeam([...mine, BENCH].join('\n\n'));
  const b = parseTeam([...theirs, BENCH2].join('\n\n'));
  return buildBoard(a, b, {
    applyLeadAbilities: opts.lead ?? false,
    me: { active: [a[0].species, a[1].species] },
    opp: { active: [b[0].species, b[1].species] },
  }).state;
}

const pass: Action = { kind: 'pass' };
const at = (slot: 0 | 1, move: string, side: 0 | 1 = 1, extra: Partial<Action> = {}): Action => ({ kind: 'move', move, target: { side, slot }, ...extra }) as Action;
const go = (s: BattleState, mine: JointAction, theirs: JointAction = [pass, pass], rng?: () => number) =>
  resolveTurn(s, [mine, theirs], { replace: 'none', rng });
const P = (s: BattleState, side: 0 | 1, i: number) => s.sides[side].team[i];
const lost = (before: BattleState, after: BattleState, side: 0 | 1, i: number) => P(before, side, i).hp - P(after, side, i).hp;

afterEach(() => setActiveRegulation(undefined));

describe('switch-in abilities', () => {
  it('Grassy Seed is used up in Grassy Terrain: +1 Def, and Unburden doubles Speed', () => {
    const s = board(
      [mon('Sneasler', 'Unburden', 'Grassy Seed', ['Close Combat']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Incineroar', 'Blaze', 'Sitrus Berry', ['Flare Blitz']), mon('Amoonguss', 'Regenerator', 'Sitrus Berry', ['Spore'])],
      { lead: true },
    );
    const sneasler = P(s, 0, 0);
    expect(s.field.terrain).toBe('Grassy');
    expect(sneasler.set.item).toBeUndefined();
    expect(sneasler.boosts.def).toBe(1);
    expect(effectiveSpeed(s, 0, sneasler)).toBe(sneasler.stats.spe * 2);
  });

  it('Mega Heatran gets Water Compaction and Mega Tatsugiri gets Special Order (+1 SpA)', () => {
    const s = board(
      [mon('Heatran', 'Flash Fire', 'Heatranite', ['Heat Wave']), mon('Tatsugiri-Droopy', 'Commander', 'Tatsugirinite', ['Draco Meteor'])],
      [mon('Pelipper', 'Drizzle', 'Damp Rock', ['Hydro Pump']), mon('Amoonguss', 'Regenerator', 'Sitrus Berry', ['Spore'])],
    );
    const a = go(s, [{ kind: 'move', move: 'Heat Wave', mega: true }, pass], [at(0, 'Hydro Pump', 0), pass]);
    expect(P(a, 0, 0).set.ability).toBe('Water Compaction');
    expect(P(a, 0, 0).boosts.def).toBe(2);
    const b = go(s, [pass, { ...at(1, 'Draco Meteor'), mega: true } as Action]);
    expect(P(b, 0, 1).set.ability).toBe('Special Order');
    expect(P(b, 0, 1).boosts.spa).toBe(1 - 2); // +1 Special Order, then -2 from Draco Meteor
  });

  it('Hospitality heals the partner and Costar copies its boosts', () => {
    const s = board(
      [mon('Sinistcha', 'Hospitality', 'Sitrus Berry', ['Matcha Gotcha']), mon('Flamigo', 'Costar', 'Focus Sash', ['Close Combat'])],
      [mon('Incineroar', 'Blaze', 'Sitrus Berry', ['Flare Blitz']), mon('Pelipper', 'Drizzle', 'Damp Rock', ['Hurricane'])],
    );
    // Snorlax (bench) is in slot 1 with +2 Atk and half HP; Sinistcha switches into slot 0.
    s.sides[0].active = [1, 2];
    const lax = P(s, 0, 2);
    lax.hp = lax.stats.hp / 2;
    lax.boosts = { atk: 2 };
    const a = go(s, [{ kind: 'switch', to: 0 }, pass]);
    expect(P(a, 0, 2).hp).toBeCloseTo(lax.stats.hp / 2 + lax.stats.hp / 4 + lax.stats.hp / 16, 0); // + Leftovers
    // Flamigo comes back in next to the +2 Snorlax and copies the boost.
    const b = go(a, [{ kind: 'switch', to: 1 }, pass]);
    expect(P(b, 0, 1).boosts.atk).toBe(2);
  });

  it('Trace copies a foe ability; Download raises the stat matching the weaker defence', () => {
    const s = board(
      [mon('Flamigo', 'Costar', 'Focus Sash', ['Close Combat']), mon('Incineroar', 'Blaze', 'Sitrus Berry', ['Flare Blitz'])],
      [mon('Porygon-Z', 'Download', 'Choice Specs', ['Hyper Beam']), mon('Gardevoir', 'Trace', 'Choice Scarf', ['Moonblast'])],
      { lead: true },
    );
    expect(['Costar', 'Blaze']).toContain(P(s, 1, 1).set.ability);
    // Flamigo 74 Def / 69 SpD + Incineroar 90 / 90: SpD is lower, so +1 SpA.
    expect(P(s, 1, 0).boosts).toMatchObject({ spa: 1 });
  });
});

describe('abilities that react to hits', () => {
  it('Spicy Spray burns the attacker; Weak Armor; Justified; Gooey', () => {
    const s = board(
      [mon('Scovillain', 'Chlorophyll', 'Scovillainite', ['Protect']), mon('Goodra', 'Gooey', 'Assault Vest', ['Draco Meteor'])],
      [mon('Kingambit', 'Defiant', 'Black Glasses', ['Iron Head', 'Sucker Punch']), mon('Skarmory', 'Weak Armor', 'Rocky Helmet', ['Brave Bird'])],
    );
    const a = go(s, [{ kind: 'move', move: 'Protect', mega: true }, at(1, 'Draco Meteor')], [at(1, 'Iron Head', 0), pass]);
    expect(P(a, 0, 1).boosts.spa).toBe(-2);
    // Kingambit hit Goodra with contact: -1 Speed from Gooey.
    expect(P(a, 1, 0).boosts.spe).toBe(-1);
    // Mega Scovillain is hit: the attacker is burned.
    const b = go(s, [{ kind: 'move', move: 'Protect', mega: true }, pass], [pass, pass]);
    expect(P(b, 0, 0).set.ability).toBe('Spicy Spray');
    const c = go(b, [pass, pass], [at(0, 'Iron Head', 0), pass]);
    expect(P(c, 1, 0).status).toBe('brn');
    // Weak Armor: physical hit on Skarmory.
    const d = board(
      [mon('Sneasler', 'Poison Touch', 'Focus Sash', ['Close Combat', 'Throat Chop']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Lucario', 'Justified', 'Life Orb', ['Aura Sphere']), mon('Skarmory', 'Weak Armor', 'Rocky Helmet', ['Brave Bird'])],
    );
    const e = go(d, [at(0, 'Throat Chop'), at(1, 'Wood Hammer')]);
    expect(P(e, 1, 0).boosts.atk).toBe(1);
    expect(P(e, 1, 1).boosts).toMatchObject({ def: -1, spe: 2 });
  });

  it('Moxie after a knockout; Disguise takes the first hit', () => {
    const s = board(
      [mon('Gyarados', 'Moxie', 'Life Orb', ['Waterfall']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Mimikyu', 'Disguise', 'Focus Sash', ['Play Rough']), mon('Ninetales', 'Drought', 'Sitrus Berry', ['Heat Wave'])],
    );
    P(s, 1, 1).hp = 1;
    const a = go(s, [at(0, 'Waterfall'), pass]);
    expect(P(a, 1, 0).disguiseBroken).toBe(true);
    expect(lost(s, a, 1, 0)).toBe(Math.floor(P(s, 1, 0).stats.hp / 8));
    const b = go(s, [at(1, 'Waterfall'), pass], [pass, pass], () => 0.5);
    expect(P(b, 1, 1).alive).toBe(0);
    expect(P(b, 0, 0).boosts.atk).toBe(1);
  });

  it('Emergency Exit switches out when HP falls below half', () => {
    const s = board(
      [mon('Golisopod', 'Emergency Exit', 'Sitrus Berry', ['First Impression']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Kingambit', 'Supreme Overlord', 'Black Glasses', ['Iron Head']), mon('Pelipper', 'Drizzle', 'Damp Rock', ['Hurricane'])],
    );
    P(s, 0, 0).hp = P(s, 0, 0).stats.hp * 0.55;
    const a = go(s, [pass, pass], [at(0, 'Iron Head', 0), pass], () => 0.5);
    expect(a.sides[0].active[0]).toBe(2);
  });

  it('Liquid Ooze hurts the drainer; Telepathy ignores the partner’s spread move', () => {
    const s = board(
      [mon('Excadrill', 'Mold Breaker', 'Life Orb', ['Earthquake']), mon('Oranguru', 'Telepathy', 'Sitrus Berry', ['Trick Room'])],
      [mon('Swalot', 'Liquid Ooze', 'Sitrus Berry', ['Protect']), mon('Venusaur', 'Chlorophyll', 'Sitrus Berry', ['Giga Drain'])],
    );
    const a = go(s, [{ kind: 'move', move: 'Earthquake' }, pass]);
    expect(lost(s, a, 0, 1)).toBe(0);
    expect(lost(s, a, 1, 0)).toBeGreaterThan(0);
    const c = board(
      [mon('Venusaur', 'Chlorophyll', 'Big Root', ['Giga Drain']), mon('Oranguru', 'Telepathy', 'Sitrus Berry', ['Trick Room'])],
      [mon('Swalot', 'Liquid Ooze', 'Sitrus Berry', ['Protect']), mon('Pelipper', 'Drizzle', 'Damp Rock', ['Hurricane'])],
    );
    P(c, 0, 0).hp = P(c, 0, 0).stats.hp / 2;
    expect(P(go(c, [at(0, 'Giga Drain'), pass]), 0, 0).hp).toBeLessThan(P(c, 0, 0).hp);
    expect(P(go(c, [at(1, 'Giga Drain'), pass]), 0, 0).hp).toBeGreaterThan(P(c, 0, 0).hp);
  });
});

describe('field, speed and accuracy', () => {
  it('Speed Boost at the end of the turn; Snow Cloak in snow', () => {
    const s = board(
      [mon('Blaziken', 'Speed Boost', 'Life Orb', ['Protect']), mon('Froslass', 'Snow Cloak', 'Focus Sash', ['Blizzard'])],
      [mon('Kingambit', 'Defiant', 'Black Glasses', ['Iron Head']), mon('Pelipper', 'Drizzle', 'Damp Rock', ['Hurricane'])],
    );
    expect(go(s, [pass, pass]).sides[0].team[0].boosts.spe).toBe(1);
    s.field.weather = 'Snow';
    expect(accuracy(s, P(s, 1, 0), P(s, 0, 1), dex.moves.get('Iron Head'))).toBeCloseTo(0.8);
  });

  it('Shadow Tag stops opposing switches (not Ghosts), pivot moves still work', () => {
    const s = board(
      [mon('Gengar', 'Shadow Tag', 'Life Orb', ['Shadow Ball']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Incineroar', 'Intimidate', 'Sitrus Berry', ['Flare Blitz', 'U-turn']), mon('Dragapult', 'Clear Body', 'Choice Specs', ['Shadow Ball'])],
    );
    expect(slotActions(s, 1, 0, { switches: true }).some((a) => a.kind === 'switch')).toBe(false);
    expect(slotActions(s, 1, 0, { switches: true }).some((a) => a.kind === 'move' && a.switchTo !== undefined)).toBe(true);
    expect(slotActions(s, 1, 1, { switches: true }).some((a) => a.kind === 'switch')).toBe(true);
  });

  it('Piercing Drill goes through Protect for a quarter of the damage', () => {
    const s = board(
      [mon('Excadrill', 'Mold Breaker', 'Excadrite', ['Iron Head']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Incineroar', 'Intimidate', 'Sitrus Berry', ['Protect']), mon('Pelipper', 'Drizzle', 'Damp Rock', ['Hurricane'])],
    );
    const a = go(s, [{ ...at(0, 'Iron Head'), mega: true } as Action, pass], [{ kind: 'move', move: 'Protect' }, pass]);
    expect(P(a, 0, 0).set.ability).toBe('Piercing Drill');
    const full = go(s, [{ ...at(0, 'Iron Head'), mega: true } as Action, pass]);
    expect(lost(s, a, 1, 0)).toBeGreaterThan(0);
    expect(lost(s, a, 1, 0)).toBeLessThan(lost(s, full, 1, 0) * 0.3);
  });

  it('Fairy Aura and Friend Guard reach the partner; Supreme Overlord counts fainted teammates', () => {
    const s = board(
      [mon('Floette-Eternal', 'Flower Veil', 'Floettite', ['Moonblast']), mon('Sylveon', 'Pixilate', 'Choice Specs', ['Moonblast'])],
      [mon('Kingambit', 'Supreme Overlord', 'Black Glasses', ['Kowtow Cleave']), mon('Maushold', 'Friend Guard', 'Focus Sash', ['Follow Me'])],
    );
    const plain = damage(s, 0, P(s, 0, 1), P(s, 1, 0), 'Moonblast').mean;
    P(s, 0, 0).set = { ...P(s, 0, 0).set, species: 'Floette-Mega', ability: 'Fairy Aura' };
    expect(damage(s, 0, P(s, 0, 1), P(s, 1, 0), 'Moonblast').mean).toBeGreaterThan(plain * 1.2);
    // Friend Guard: Kingambit takes 25% less with Maushold next to it.
    const guarded = damage(s, 0, P(s, 0, 1), P(s, 1, 0), 'Moonblast').mean;
    s.sides[1].active = [0, null];
    expect(damage(s, 0, P(s, 0, 1), P(s, 1, 0), 'Moonblast').mean).toBeGreaterThan(guarded * 1.25);
    s.sides[1].active = [0, 1];
    const before = damage(s, 1, P(s, 1, 0), P(s, 0, 1), 'Kowtow Cleave').mean;
    P(s, 1, 2).hp = 0;
    P(s, 1, 2).alive = 0;
    expect(damage(s, 1, P(s, 1, 0), P(s, 0, 1), 'Kowtow Cleave').mean).toBeGreaterThan(before * 1.05);
  });

  it('Zero to Hero: Palafin comes back as Palafin-Hero', () => {
    const s = board(
      [mon('Palafin', 'Zero to Hero', 'Mystic Water', ['Jet Punch', 'Flip Turn']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Incineroar', 'Intimidate', 'Sitrus Berry', ['Protect']), mon('Pelipper', 'Drizzle', 'Damp Rock', ['Hurricane'])],
    );
    const a = go(s, [{ kind: 'switch', to: 2 }, pass]);
    expect(P(a, 0, 0).set.species).toBe('Palafin-Hero');
    expect(P(a, 0, 0).stats.atk).toBeGreaterThan(P(s, 0, 0).stats.atk);
  });

  it('Unseen Fist goes through Protect at full power in SV and a quarter in Champions', () => {
    const s = board(
      [mon('Golurk', 'Iron Fist', 'Golurkite', ['Drain Punch']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Kingambit', 'Defiant', 'Black Glasses', ['Protect']), mon('Pelipper', 'Drizzle', 'Damp Rock', ['Hurricane'])],
    );
    const play = () => go(s, [{ ...at(0, 'Drain Punch'), mega: true } as Action, pass], [{ kind: 'move', move: 'Protect' }, pass]);
    const sv = lost(s, play(), 1, 0);
    setActiveRegulation(latestRegulation('champions'));
    const champ = lost(s, play(), 1, 0);
    expect(champ).toBeGreaterThan(0);
    expect(champ).toBeLessThan(sv * 0.3);
  });
});
