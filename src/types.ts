export type StatID = 'hp' | 'atk' | 'def' | 'spa' | 'spd' | 'spe';
export type StatsTable = Record<StatID, number>;
export type BoostID = Exclude<StatID, 'hp'>;

export const STAT_IDS: StatID[] = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];

/** One Pokémon as written on a team sheet. EVs/IVs are optional for open team sheets. */
export interface TeamMember {
  species: string;
  nickname?: string;
  item?: string;
  ability?: string;
  nature?: string;
  teraType?: string;
  level: number;
  moves: string[];
  evs?: Partial<StatsTable>;
  ivs?: Partial<StatsTable>;
  /** Pokémon Champions Stat Points (0-32 per stat, 66 total), when the sheet uses them. */
  statPoints?: Partial<StatsTable>;
  gender?: 'M' | 'F' | 'N';
}

/** A spread hypothesis for a Pokémon whose stats are hidden. */
export interface Spread {
  label: string;
  nature: string;
  evs: StatsTable;
  ivs: StatsTable;
  weight: number;
}

export function fullStats(partial: Partial<StatsTable> | undefined, fill: number): StatsTable {
  return {
    hp: partial?.hp ?? fill,
    atk: partial?.atk ?? fill,
    def: partial?.def ?? fill,
    spa: partial?.spa ?? fill,
    spd: partial?.spd ?? fill,
    spe: partial?.spe ?? fill,
  };
}
