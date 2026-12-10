import { describe, expect, it } from 'vitest';
import { jointActions, slotActions, type Action, type JointAction } from '../src/battle/actions.js';
import { buildBoard } from '../src/battle/setup.js';
import { activePokemon, isCommanding, type BattleState } from '../src/battle/state.js';
import { resolveTurn } from '../src/battle/turn.js';
import { parseTeam } from '../src/parse/index.js';

// Issue #19: Dondozo + Tatsugiri Commander.
const MINE = parseTeam(`
Dondozo @ Leftovers
Ability: Unaware
Level: 50
EVs: 252 HP / 4 Def / 252 SpD
Impish Nature
- Wave Crash
- Order Up
- Body Press
- Protect

Glimmora @ Shuca Berry
Ability: Toxic Debris
Level: 50
EVs: 252 HP / 252 SpA / 4 Spe
Modest Nature
- Earth Power
- Sludge Bomb
- Power Gem
- Spiky Shield

Tatsugiri-Droopy @ Life Orb
Ability: Commander
Level: 50
EVs: 252 HP / 252 SpA / 4 Spe
Modest Nature
- Muddy Water
- Dragon Pulse
- Helping Hand
- Protect

Scizor @ Choice Band
Ability: Technician
Level: 50
EVs: 252 HP / 252 Atk / 4 Spe
Adamant Nature
- Bullet Punch
- U-turn
- Close Combat
- Bug Bite
`);

const THEIRS = parseTeam(`
Sneasler @ Grassy Seed
Ability: Unburden
Level: 50
EVs: 4 HP / 252 Atk / 252 Spe
Adamant Nature
- Close Combat
- Dire Claw
- Throat Chop
- Protect

Rillaboom @ Assault Vest
Ability: Grassy Surge
Level: 50
EVs: 252 HP / 252 Atk / 4 SpD
Adamant Nature
- Fake Out
- Wood Hammer
- Grassy Glide
- U-turn

Heatran @ Life Orb
Ability: Flash Fire
Level: 50
EVs: 4 HP / 252 SpA / 252 Spe
Modest Nature
- Heat Wave
- Earth Power
- Flash Cannon
- Protect
`);

const pass: Action = { kind: 'pass' };
const at = (slot: 0 | 1, move: string, side: 0 | 1 = 1): Action => ({ kind: 'move', move, target: { side, slot } });
const mv = (move: string): Action => ({ kind: 'move', move });
const idx = (s: BattleState, side: 0 | 1, species: string) => s.sides[side].team.findIndex((p) => p.set.species === species);
const get = (s: BattleState, side: 0 | 1, species: string) => s.sides[side].team[idx(s, side, species)];
const full = (s: BattleState, side: 0 | 1, species: string) => {
  const p = get(s, side, species);
  return p.hp === p.stats.hp;
};

const board = (mine: string[], theirs: string[], turn = 1, applyLeadAbilities = true) =>
  buildBoard(MINE, THEIRS, { turn, applyLeadAbilities, me: { active: mine }, opp: { active: theirs } }).state;

/** The turn from the issue: Glimmora switches to Tatsugiri while Sneasler attacks Glimmora's slot. */
function issueTurn(rng?: () => number) {
  const s = board(['Dondozo', 'Glimmora'], ['Sneasler', 'Rillaboom'], 5);
  const mine: JointAction = [mv('Protect'), { kind: 'switch', to: idx(s, 0, 'Tatsugiri-Droopy') }];
  const theirs: JointAction = [at(1, 'Throat Chop', 0), at(0, 'Wood Hammer', 0)];
  return resolveTurn(s, [mine, theirs], { replace: 'none', rng });
}

describe('Commander (Tatsugiri + Dondozo)', () => {
  it('Tatsugiri switching in next to Dondozo goes inside it: not hit, and Dondozo gets +2 everywhere', () => {
    for (const rng of [undefined, () => 0.42]) {
      const s = issueTurn(rng);
      const tatsu = get(s, 0, 'Tatsugiri-Droopy');
      const dozo = get(s, 0, 'Dondozo');
      expect(s.sides[0].active).toContain(idx(s, 0, 'Tatsugiri-Droopy'));
      expect(full(s, 0, 'Tatsugiri-Droopy')).toBe(true);
      expect(isCommanding(s, tatsu)).toBe(true);
      expect(dozo.boosts).toMatchObject({ atk: 2, def: 2, spa: 2, spd: 2, spe: 2 });
    }
  });

  it('the commanding Tatsugiri cannot act; neither Pokémon can switch out', () => {
    const s = issueTurn();
    const tSlot = s.sides[0].active.indexOf(idx(s, 0, 'Tatsugiri-Droopy')) as 0 | 1;
    const dSlot = (1 - tSlot) as 0 | 1;
    expect(slotActions(s, 0, tSlot, { switches: true })).toEqual([pass]);
    const dozo = slotActions(s, 0, dSlot, { switches: true });
    expect(dozo.some((a) => a.kind === 'switch')).toBe(false);
    expect(dozo.length).toBeGreaterThan(0);

    // A queued move does nothing, and a switch order is ignored.
    const before = get(s, 1, 'Sneasler').hp;
    const mine: JointAction = tSlot === 1 ? [mv('Protect'), at(0, 'Dragon Pulse')] : [at(0, 'Dragon Pulse'), mv('Protect')];
    const next = resolveTurn(s, [mine, [pass, pass]], { replace: 'none' });
    expect(get(next, 1, 'Sneasler').hp).toBe(before);
    const sw: JointAction = [pass, pass];
    sw[dSlot] = { kind: 'switch', to: idx(s, 0, 'Scizor') };
    expect(resolveTurn(s, [sw, [pass, pass]], { replace: 'none' }).sides[0].active).toEqual(s.sides[0].active);
  });

  it('opponents cannot target it, and spread moves only hit Dondozo', () => {
    const s = issueTurn();
    const tSlot = s.sides[0].active.indexOf(idx(s, 0, 'Tatsugiri-Droopy')) as 0 | 1;
    for (const [a, b] of jointActions(s, 1))
      for (const x of [a, b]) if (x.kind === 'move' && x.target) expect(x.target).not.toEqual({ side: 0, slot: tSlot });

    const r = board(['Dondozo', 'Tatsugiri-Droopy'], ['Heatran', 'Sneasler']);
    const next = resolveTurn(r, [[pass, pass], [mv('Heat Wave'), at(1, 'Close Combat', 0)]], { replace: 'none' });
    expect(full(next, 0, 'Tatsugiri-Droopy')).toBe(true);
    expect(full(next, 0, 'Dondozo')).toBe(false);
  });

  it('applies when both lead, but not twice on a board described mid-game', () => {
    expect(get(board(['Dondozo', 'Tatsugiri-Droopy'], ['Heatran', 'Sneasler']), 0, 'Dondozo').boosts.atk).toBe(2);
    const mid = board(['Dondozo', 'Tatsugiri-Droopy'], ['Heatran', 'Sneasler'], 4);
    expect(get(mid, 0, 'Dondozo').boosts.atk ?? 0).toBe(0);
    expect(isCommanding(mid, get(mid, 0, 'Tatsugiri-Droopy'))).toBe(true);
  });

  it('Order Up raises Defense with a Droopy Tatsugiri inside', () => {
    const s = board(['Dondozo', 'Tatsugiri-Droopy'], ['Heatran', 'Sneasler']);
    const next = resolveTurn(s, [[at(1, 'Order Up'), pass], [pass, pass]], { replace: 'none' });
    expect(get(next, 0, 'Dondozo').boosts).toMatchObject({ atk: 2, def: 3 });
  });

  it('ends when Dondozo faints: Tatsugiri comes out and can act again', () => {
    const s = board(['Dondozo', 'Tatsugiri-Droopy'], ['Heatran', 'Sneasler']);
    const dozo = get(s, 0, 'Dondozo');
    dozo.hp = 1;
    dozo.boosts = {};
    const next = resolveTurn(s, [[pass, pass], [pass, at(0, 'Close Combat', 0)]], { replace: 'none', rng: () => 0.5 });
    const tatsu = get(next, 0, 'Tatsugiri-Droopy');
    expect(get(next, 0, 'Dondozo').alive).toBe(0);
    expect(isCommanding(next, tatsu)).toBe(false);
    expect(slotActions(next, 0, 1, { switches: true }).some((a) => a.kind === 'move')).toBe(true);
    expect(activePokemon(next, 0, 1)).toBe(tatsu);
  });
});
