import { Pokemon } from '@smogon/calc';
import { calcSpecies, dex, GEN } from '../data.js';
import type { BoostID, Spread, StatsTable, TeamMember } from '../types.js';
import { fullStats } from '../types.js';

export type Status = 'brn' | 'par' | 'psn' | 'tox' | 'slp' | 'frz';
export type SideID = 0 | 1;
export type SlotID = 0 | 1;

export interface BattlePokemon {
  /** Stable id, unique within the battle, e.g. "p1:Flutter Mane". */
  id: string;
  set: TeamMember;
  nature: string;
  evs: StatsTable;
  ivs: StatsTable;
  spreadLabel?: string;
  stats: StatsTable;
  /** Expected current HP. */
  hp: number;
  /** Probability that the Pokémon is still standing (expected-value resolution). */
  alive: number;
  status?: Status;
  boosts: Partial<Record<BoostID, number>>;
  /** True on the first turn after entering the field (Fake Out works). */
  freshlyIn: boolean;
  /** Protect used successfully last turn (next one succeeds 1/3 of the time). */
  protectedLastTurn: boolean;
  terastallized: boolean;
  megaEvolved: boolean;
  /** Action attempts made while asleep (sleep lasts 1-3 turns). */
  sleepTurns: number;
  /** Badly poisoned counter (1/16, 2/16, ... per turn). */
  toxicCounter: number;
  /** Turns of Taunt left (0 = not taunted). */
  taunt: number;
  /** Move a Choice item holder is locked into. */
  lockedMove?: string;
  /** Two-turn move being charged, released next turn. */
  charging?: { move: string; target?: { side: SideID; slot: SlotID } };
  /** Commander: this Tatsugiri is inside its ally Dondozo (it cannot act, be targeted or switch out). */
  commanding?: boolean;
  /** Commander: the Tatsugiri forme inside this Dondozo (Order Up's boost); Dondozo cannot switch out. */
  commandedBy?: string;
  /** Unburden: the held item was used up or lost while on the field (Speed doubled). */
  unburden?: boolean;
  /** Disguise already took a hit. */
  disguiseBroken?: boolean;
  /** Last move it used while on the field (Disable, Cursed Body). */
  lastMove?: string;
  /** Disable / Cursed Body: this move cannot be used for `turns` more end-of-turns. */
  disabled?: { move: string; turns: number };
  /** Imposter / Transform: what the Pokémon was before, restored when it leaves the field. */
  transformed?: { set: TeamMember; stats: StatsTable; nature: string; evs: StatsTable; ivs: StatsTable };
  /** Illusion: the team member it is disguised as (index in its team and name), until a damaging hit. */
  illusion?: { index: number; name: string };
}

export interface SideState {
  /** Indexes into `team` of the two active Pokémon (null = empty slot). */
  active: [number | null, number | null];
  team: BattlePokemon[];
  tailwind: number;
  reflect: number;
  lightScreen: number;
  auroraVeil: number;
  /** Toxic Spikes layers on this side (1: poison, 2: bad poison). */
  toxicSpikes?: number;
}

export type Weather = 'Sun' | 'Rain' | 'Sand' | 'Snow' | 'Harsh Sunshine' | 'Heavy Rain' | 'Strong Winds';
export type Terrain = 'Electric' | 'Grassy' | 'Psychic' | 'Misty';

export interface FieldState {
  weather?: Weather;
  /** Turns of weather left (undefined = unlimited, e.g. a board description without a count). */
  weatherTurns?: number;
  terrain?: Terrain;
  terrainTurns?: number;
  trickRoom: number;
}

export interface BattleState {
  turn: number;
  sides: [SideState, SideState];
  field: FieldState;
}

export function computeStats(set: TeamMember, nature: string, evs: StatsTable, ivs: StatsTable): StatsTable {
  const p = new Pokemon(GEN, calcSpecies(set.species), { level: set.level, nature, evs, ivs });
  return { ...p.rawStats };
}

export function makeBattlePokemon(sideTag: string, set: TeamMember, spread?: Spread): BattlePokemon {
  const nature = spread?.nature ?? set.nature ?? 'Serious';
  const evs = spread?.evs ?? fullStats(set.evs, 0);
  const ivs = spread?.ivs ?? fullStats(set.ivs, 31);
  const stats = computeStats(set, nature, evs, ivs);
  return {
    id: `${sideTag}:${set.nickname ?? set.species}`,
    set,
    nature,
    evs,
    ivs,
    spreadLabel: spread?.label,
    stats,
    hp: stats.hp,
    alive: 1,
    boosts: {},
    freshlyIn: true,
    protectedLastTurn: false,
    terastallized: false,
    megaEvolved: false,
    sleepTurns: 0,
    toxicCounter: 0,
    taunt: 0,
  };
}

export function makeSide(team: BattlePokemon[], leads: [number | null, number | null]): SideState {
  return { active: [leads[0], leads[1]], team, tailwind: 0, reflect: 0, lightScreen: 0, auroraVeil: 0 };
}

export function cloneState(s: BattleState): BattleState {
  return {
    turn: s.turn,
    field: { ...s.field },
    sides: s.sides.map((side) => ({
      ...side,
      active: [...side.active] as [number | null, number | null],
      team: side.team.map((p) => ({ ...p, boosts: { ...p.boosts }, disabled: p.disabled && { ...p.disabled } })),
      // `set` objects are shared between clones: code that changes a set (Mega Evolution, losing an
      // item) must replace p.set with a copy rather than mutate it.
    })) as [SideState, SideState],
  };
}

export function activePokemon(s: BattleState, side: SideID, slot: SlotID): BattlePokemon | undefined {
  const idx = s.sides[side].active[slot];
  if (idx === null) return undefined;
  const p = s.sides[side].team[idx];
  return isUp(p) ? p : undefined;
}

/**
 * True while this Pokémon is a Tatsugiri inside its ally Dondozo (Commander): it skips its moves and
 * no move can hit it. It ends when Dondozo faints.
 */
export function isCommanding(s: BattleState, p: BattlePokemon): boolean {
  if (!p.commanding) return false;
  for (const side of [0, 1] as SideID[]) {
    const sd = s.sides[side];
    const slot = sd.active.findIndex((i) => i !== null && sd.team[i] === p);
    if (slot < 0) continue;
    const allyIdx = sd.active[1 - slot];
    const ally = allyIdx === null ? undefined : sd.team[allyIdx];
    return !!ally && ally.commandedBy !== undefined && isUp(ally);
  }
  return false;
}

/** Commander keeps both Tatsugiri (while inside) and its Dondozo from switching out. */
export function isTrapped(s: BattleState, p: BattlePokemon): boolean {
  return p.commandedBy !== undefined || isCommanding(s, p);
}

/** A Pokémon counts as fainted once it is very unlikely to still be standing. */
export const FAINT_THRESHOLD = 0.05;

export function isUp(p: BattlePokemon): boolean {
  return p.alive > FAINT_THRESHOLD && p.hp > 0;
}

export function benchOf(s: BattleState, side: SideID): number[] {
  const sd = s.sides[side];
  return sd.team.map((_, i) => i).filter((i) => !sd.active.includes(i) && isUp(sd.team[i]));
}

/** Current types, taking Terastallization into account. */
export function typesOf(p: BattlePokemon): string[] {
  if (p.terastallized && p.set.teraType && p.set.teraType !== 'Stellar') return [p.set.teraType];
  return [...dex.species.get(p.set.species).types];
}

export function isGrounded(p: BattlePokemon, s: BattleState): boolean {
  void s;
  if (p.set.item === 'Iron Ball') return true;
  if (typesOf(p).includes('Flying')) return false;
  if (p.set.ability === 'Levitate' || p.set.item === 'Air Balloon') return false;
  return true;
}

/** Replace a Pokémon's item (consumed berry, popped Sash, knocked off) without touching shared sets. */
export function loseItem(p: BattlePokemon) {
  if (!p.set.item) return;
  p.set = { ...p.set, item: undefined };
  if (p.set.ability === 'Unburden') p.unburden = true;
}

/** White Herb: once any stat is lowered, the herb resets every lowered stat and is used up. */
export function checkWhiteHerb(p: BattlePokemon) {
  if (p.set.item !== 'White Herb') return;
  let reset = false;
  for (const k of Object.keys(p.boosts) as BoostID[]) {
    if ((p.boosts[k] ?? 0) < 0) {
      p.boosts[k] = 0;
      reset = true;
    }
  }
  if (reset) loseItem(p);
}

/** The name other players see: an Illusion shows the Pokémon it is disguised as. */
export function displayName(p: BattlePokemon): string {
  return p.illusion?.name ?? p.set.nickname ?? p.transformed?.set.species ?? p.set.species;
}
