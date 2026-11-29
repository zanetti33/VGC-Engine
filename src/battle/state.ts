import { Pokemon } from '@smogon/calc';
import { GEN } from '../data.js';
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
}

export interface SideState {
  /** Indexes into `team` of the two active Pokémon (null = empty slot). */
  active: [number | null, number | null];
  team: BattlePokemon[];
  tailwind: number;
  reflect: number;
  lightScreen: number;
  auroraVeil: number;
}

export interface FieldState {
  weather?: 'Sun' | 'Rain' | 'Sand' | 'Snow' | 'Harsh Sunshine' | 'Heavy Rain' | 'Strong Winds';
  terrain?: 'Electric' | 'Grassy' | 'Psychic' | 'Misty';
  trickRoom: number;
}

export interface BattleState {
  turn: number;
  sides: [SideState, SideState];
  field: FieldState;
}

export function computeStats(set: TeamMember, nature: string, evs: StatsTable, ivs: StatsTable): StatsTable {
  const p = new Pokemon(GEN, set.species, { level: set.level, nature, evs, ivs });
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
      team: side.team.map((p) => ({ ...p, boosts: { ...p.boosts } })),
    })) as [SideState, SideState],
  };
}

export function activePokemon(s: BattleState, side: SideID, slot: SlotID): BattlePokemon | undefined {
  const idx = s.sides[side].active[slot];
  if (idx === null) return undefined;
  const p = s.sides[side].team[idx];
  return isUp(p) ? p : undefined;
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
