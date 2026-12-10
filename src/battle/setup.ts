import type { StatSystem } from '../format.js';
import { megaForme } from '../data.js';
import { inferSpreads } from '../infer/spreads.js';
import type { BoostID, Spread, TeamMember } from '../types.js';
import { checkCommander, onSwitchIn } from './abilities.js';
import { megaEvolve } from './turn.js';
import { makeBattlePokemon, makeSide, type BattleState, type FieldState, type Status } from './state.js';

export interface PokemonStateInput {
  /** Remaining HP in percent (0-100). */
  hp?: number;
  status?: Status;
  boosts?: Partial<Record<BoostID, number>>;
  terastallized?: boolean;
  /** Already Mega Evolved. */
  megaEvolved?: boolean;
  fainted?: boolean;
  /** True if it has already been on the field a turn (Fake Out no longer works). */
  notFresh?: boolean;
  protectedLastTurn?: boolean;
  /** Turns already spent asleep (the counter does not reset on switching, Gen 6+). */
  sleepTurns?: number;
  /** Turns of Taunt left. */
  taunt?: number;
  /** Move a Choice item holder is locked into. */
  lockedMove?: string;
  /** The item was used up or knocked off. */
  itemLost?: boolean;
}

export interface SideStateInput {
  /** Names (species or nickname) of the two Pokémon on the field. */
  active: [string, string] | [string];
  /** The other Pokémon brought (defaults to the rest of the team, up to 4 total). */
  bench?: string[];
  tailwind?: number;
  reflect?: number;
  lightScreen?: number;
  auroraVeil?: number;
  /** Toxic Spikes layers on this side (0-2). */
  toxicSpikes?: number;
  teraUsed?: boolean;
  megaUsed?: boolean;
  pokemon?: Record<string, PokemonStateInput>;
}

export interface BoardInput {
  turn?: number;
  field?: Partial<FieldState>;
  me: SideStateInput;
  opp: SideStateInput;
  /** Apply switch-in abilities of the leads on turn 1 (default true). */
  applyLeadAbilities?: boolean;
}

const id = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function findMember(team: TeamMember[], name: string): number {
  const n = id(name);
  const i = team.findIndex((m) => id(m.species) === n || (m.nickname && id(m.nickname) === n));
  if (i < 0) throw new Error(`"${name}" is not on the team (${team.map((m) => m.nickname ?? m.species).join(', ')})`);
  return i;
}

export interface BuiltBoard {
  state: BattleState;
  opponentSpreads: Spread[][];
  myTeraUsed: boolean;
  oppTeraUsed: boolean;
  myMegaUsed: boolean;
  oppMegaUsed: boolean;
}

function buildSide(tag: string, team: TeamMember[], input: SideStateInput, spreads?: Spread[][]) {
  const activeIdx = input.active.map((n) => findMember(team, n));
  const benchIdx = input.bench
    ? input.bench.map((n) => findMember(team, n))
    : team.map((_, i) => i).filter((i) => !activeIdx.includes(i)).slice(0, 4 - activeIdx.length);
  const order = [...activeIdx, ...benchIdx];
  const members = order.map((i) => {
    const set = team[i];
    const spread = spreads ? spreads[i][0] : undefined;
    const p = makeBattlePokemon(tag, set, spread);
    const st = Object.entries(input.pokemon ?? {}).find(([k]) => id(k) === id(set.species) || (set.nickname && id(k) === id(set.nickname)))?.[1];
    if (st) {
      if (st.hp !== undefined) p.hp = (p.stats.hp * st.hp) / 100;
      if (st.fainted || st.hp === 0) {
        p.hp = 0;
        p.alive = 0;
      }
      p.status = st.status;
      p.boosts = { ...st.boosts };
      p.terastallized = !!st.terastallized;
      p.freshlyIn = !st.notFresh;
      p.protectedLastTurn = !!st.protectedLastTurn;
      p.taunt = st.taunt ?? 0;
      p.sleepTurns = st.sleepTurns ?? 0;
      p.lockedMove = st.lockedMove;
      if (st.megaEvolved && megaForme(p.set)) megaEvolve(p);
      if (st.itemLost) p.set = { ...p.set, item: undefined };
    }
    return p;
  });
  const side = makeSide(members, [0, activeIdx.length > 1 ? 1 : null]);
  side.tailwind = input.tailwind ?? 0;
  side.reflect = input.reflect ?? 0;
  side.lightScreen = input.lightScreen ?? 0;
  side.auroraVeil = input.auroraVeil ?? 0;
  side.toxicSpikes = input.toxicSpikes ?? 0;
  const reorderedSpreads = spreads ? order.map((i) => spreads[i]) : [];
  return {
    side,
    spreads: reorderedSpreads,
    teraUsed: !!input.teraUsed || members.some((m) => m.terastallized),
    megaUsed: !!input.megaUsed || members.some((m) => m.megaEvolved),
  };
}

/** Build a board from my team, the opponent's open team sheet and a description of the current turn. */
export interface BuildOptions {
  /** Stat system used by the format, so hidden opponent spreads are guessed in the same system. */
  statSystem?: StatSystem;
}

export function buildBoard(myTeam: TeamMember[], oppTeam: TeamMember[], input: BoardInput, options: BuildOptions = {}): BuiltBoard {
  const system = options.statSystem ?? 'ev';
  const oppSpreads = oppTeam.map((m) => inferSpreads(m, system));
  const me = buildSide('p1', myTeam, input.me);
  const opp = buildSide('p2', oppTeam, input.opp, oppSpreads);
  const state: BattleState = {
    turn: input.turn ?? 1,
    field: { trickRoom: 0, ...input.field },
    sides: [me.side, opp.side],
  };
  // At the start of the game, apply the leads' switch-in abilities (Intimidate, weather, terrain)
  // unless the board description already lists boosts.
  if (state.turn === 1 && input.applyLeadAbilities !== false) {
    const explicitBoosts = [input.me, input.opp].some((sd) => Object.values(sd.pokemon ?? {}).some((p) => p.boosts));
    if (!explicitBoosts) {
      const leads = ([0, 1] as const).flatMap((side) =>
        state.sides[side].active.filter((i): i is number => i !== null).map((i) => ({ side, p: state.sides[side].team[i] })),
      );
      // Faster Pokémon trigger first, which matters for weather/terrain wars.
      leads.sort((a, b) => b.p.stats.spe - a.p.stats.spe);
      for (const { side, p } of leads) onSwitchIn(state, side, p);
    }
  }
  // A board described mid-game with Tatsugiri next to Dondozo: Commander is already active (and its
  // boosts, if any, are in the description).
  for (const side of [0, 1] as const) checkCommander(state, side, false);
  return {
    state,
    opponentSpreads: opp.spreads,
    myTeraUsed: me.teraUsed,
    oppTeraUsed: opp.teraUsed,
    myMegaUsed: me.megaUsed,
    oppMegaUsed: opp.megaUsed,
  };
}
