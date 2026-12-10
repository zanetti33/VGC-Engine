import { describe, expect, it } from 'vitest';
import { slotActions, type Action, type JointAction } from '../src/battle/actions.js';
import { buildBoard } from '../src/battle/setup.js';
import { displayName, type BattleState } from '../src/battle/state.js';
import { resolveTurn } from '../src/battle/turn.js';
import { parseTeam } from '../src/parse/index.js';

// Disable / Cursed Body, Toxic Spikes / Toxic Debris, Imposter and Illusion.
const mon = (species: string, ability: string, item: string, moves: string[]) =>
  `${species} @ ${item}\nAbility: ${ability}\nLevel: 50\nEVs: 252 HP / 252 Atk / 4 Spe\nHardy Nature\n${moves.map((m) => `- ${m}`).join('\n')}`;

function board(mine: string[], theirs: string[]): BattleState {
  const a = parseTeam(mine.join('\n\n'));
  const b = parseTeam(theirs.join('\n\n'));
  return buildBoard(a, b, {
    applyLeadAbilities: true,
    me: { active: [a[0].species, a[1].species], bench: a.slice(2).map((m) => m.species) },
    opp: { active: [b[0].species, b[1].species], bench: b.slice(2).map((m) => m.species) },
  }).state;
}

const pass: Action = { kind: 'pass' };
const at = (slot: 0 | 1, move: string, side: 0 | 1 = 1): Action => ({ kind: 'move', move, target: { side, slot } });
const self = (move: string): Action => ({ kind: 'move', move });
const go = (s: BattleState, mine: JointAction, theirs: JointAction = [pass, pass], rng?: () => number) =>
  resolveTurn(s, [mine, theirs], { replace: 'none', rng });
const P = (s: BattleState, side: 0 | 1, i: number) => s.sides[side].team[i];

const SNORLAX = mon('Snorlax', 'Thick Fat', 'Leftovers', ['Body Slam', 'Protect']);
const PELIPPER = mon('Pelipper', 'Drizzle', 'Damp Rock', ['Hurricane', 'Protect']);

describe('Disable and Cursed Body', () => {
  it('Disable stops the last move the target used, for four turns', () => {
    let s = board(
      [mon('Gengar', 'Cursed Body', 'Life Orb', ['Disable', 'Shadow Ball']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Incineroar', 'Blaze', 'Sitrus Berry', ['Flare Blitz', 'Knock Off']), PELIPPER],
    );
    s = go(s, [pass, pass], [at(1, 'Flare Blitz', 0), pass]);
    expect(P(s, 1, 0).lastMove).toBe('Flare Blitz');
    s = go(s, [at(0, 'Disable'), pass]);
    expect(P(s, 1, 0).disabled?.move).toBe('Flare Blitz');
    expect(slotActions(s, 1, 0).some((a) => a.kind === 'move' && a.move === 'Flare Blitz')).toBe(false);
    // A queued Flare Blitz fails: Rillaboom takes nothing (Grassy Terrain only heals it).
    const hp = P(s, 0, 1).hp;
    const t = go(s, [pass, pass], [at(1, 'Flare Blitz', 0), pass]);
    expect(P(t, 0, 1).hp).toBeGreaterThanOrEqual(hp);
    for (let i = 0; i < 3; i++) s = go(s, [pass, pass]);
    expect(P(s, 1, 0).disabled).toBeUndefined();
  });

  it('Cursed Body disables the move that hit (30%, real games only)', () => {
    const s = board(
      [mon('Dragapult', 'Cursed Body', 'Focus Sash', ['Protect']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Kingambit', 'Defiant', 'Black Glasses', ['Kowtow Cleave', 'Iron Head']), PELIPPER],
    );
    const hitBy = (r: number) => go(s, [pass, pass], [at(0, 'Kowtow Cleave', 0), pass], () => r);
    expect(P(hitBy(0.1), 1, 0).disabled?.move).toBe('Kowtow Cleave');
    expect(P(hitBy(0.9), 1, 0).disabled).toBeUndefined();
    expect(P(go(s, [pass, pass], [at(0, 'Kowtow Cleave', 0), pass]), 1, 0).disabled).toBeUndefined();
  });
});

describe('Toxic Spikes and Toxic Debris', () => {
  it('poison grounded Pokémon switching in; two layers badly poison; Poison types absorb them', () => {
    let s = board(
      [mon('Glimmora', 'Toxic Debris', 'Focus Sash', ['Toxic Spikes', 'Power Gem']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Incineroar', 'Blaze', 'Sitrus Berry', ['Flare Blitz']), PELIPPER, SNORLAX, mon('Sneasler', 'Unburden', 'White Herb', ['Dire Claw'])],
    );
    s = go(s, [self('Toxic Spikes'), pass]);
    expect(s.sides[1].toxicSpikes).toBe(1);
    const lax = s.sides[1].team.findIndex((p) => p.set.species === 'Snorlax');
    const a = go(s, [pass, pass], [{ kind: 'switch', to: lax }, pass]);
    expect(P(a, 1, lax).status).toBe('psn');
    // Pelipper flies over them.
    s = go(s, [self('Toxic Spikes'), pass]);
    expect(s.sides[1].toxicSpikes).toBe(2);
    expect(P(go(s, [pass, pass], [{ kind: 'switch', to: lax }, pass]), 1, lax).status).toBe('tox');
    const sneasler = s.sides[1].team.findIndex((p) => p.set.species === 'Sneasler');
    const b = go(s, [pass, pass], [{ kind: 'switch', to: sneasler }, pass]);
    expect(P(b, 1, sneasler).status).toBeUndefined();
    expect(b.sides[1].toxicSpikes).toBe(0);
  });

  it('Toxic Debris lays Toxic Spikes under the attacker when hit by a physical move', () => {
    const s = board(
      [mon('Glimmora', 'Toxic Debris', 'Focus Sash', ['Power Gem']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Incineroar', 'Blaze', 'Sitrus Berry', ['Flare Blitz', 'Snarl']), PELIPPER],
    );
    expect(go(s, [pass, pass], [at(0, 'Flare Blitz', 0), pass]).sides[1].toxicSpikes).toBe(1);
    expect(go(s, [pass, pass], [self('Snarl'), pass]).sides[1].toxicSpikes ?? 0).toBe(0);
  });
});

describe('Imposter and Illusion', () => {
  it('Imposter transforms into the foe facing it and turns back when it leaves', () => {
    const s = board(
      [mon('Ditto', 'Imposter', 'Choice Scarf', ['Transform']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer']), SNORLAX],
      [mon('Incineroar', 'Blaze', 'Sitrus Berry', ['Flare Blitz']), mon('Kingambit', 'Supreme Overlord', 'Black Glasses', ['Kowtow Cleave'])],
    );
    const ditto = P(s, 0, 0);
    const gambit = P(s, 1, 1); // slot 0 faces the opposing slot 1
    expect(ditto.set.species).toBe('Kingambit');
    expect(ditto.set.moves).toEqual(['Kowtow Cleave']);
    expect(ditto.stats.atk).toBe(gambit.stats.atk);
    expect(ditto.stats.hp).not.toBe(gambit.stats.hp);
    expect(ditto.set.item).toBe('Choice Scarf');
    expect(displayName(ditto)).toBe('Ditto');
    const back = go(s, [{ kind: 'switch', to: 2 }, pass]);
    expect(P(back, 0, 0).set.species).toBe('Ditto');
    expect(P(back, 0, 0).set.moves).toEqual(['Transform']);
  });

  it('Illusion shows Zoroark as its last bench Pokémon until a damaging hit', () => {
    const s = board(
      [mon('Incineroar', 'Blaze', 'Sitrus Berry', ['Flare Blitz', 'Snarl']), mon('Rillaboom', 'Grassy Surge', 'Assault Vest', ['Wood Hammer'])],
      [mon('Zoroark-Hisui', 'Illusion', 'Focus Sash', ['Bitter Malice']), PELIPPER, SNORLAX, mon('Kingambit', 'Defiant', 'Black Glasses', ['Iron Head'])],
    );
    const zoro = P(s, 1, 0);
    expect(displayName(zoro)).toBe('Kingambit');
    const a = go(s, [self('Snarl'), pass]);
    expect(displayName(P(a, 1, 0))).toBe('Zoroark-Hisui');
  });
});
