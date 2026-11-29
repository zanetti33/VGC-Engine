import type { StatsTable, TeamMember } from './types.js';

/**
 * Stat systems:
 * - 'ev': classic EVs (0-252 per stat, 510 total) and IVs.
 * - 'sp': Pokémon Champions Stat Points (0-32 per stat, 66 total, IVs always 31). At level 50 each
 *   Stat Point adds exactly +1 to the stat, which is the same as 4 EVs for the first point and
 *   8 EVs for every further point, so SP are converted to that EV amount for the damage calc.
 */
export type StatSystem = 'ev' | 'sp';

export const SP_MAX_PER_STAT = 32;
export const SP_MAX_TOTAL = 66;

export function spToEv(sp: number): number {
  return sp <= 0 ? 0 : Math.min(252, sp * 8 - 4);
}

export function spToEvs(sp: Partial<StatsTable>): Partial<StatsTable> {
  const out: Partial<StatsTable> = {};
  for (const [k, v] of Object.entries(sp)) out[k as keyof StatsTable] = spToEv(v ?? 0);
  return out;
}

export function statTotal(t: Partial<StatsTable> | undefined): number {
  return Object.values(t ?? {}).reduce((a, b) => a + (b ?? 0), 0);
}

/** An "EVs:" line that only makes sense as Stat Points (every value ≤ 32, total ≤ 66). */
export function looksLikeStatPoints(evs: Partial<StatsTable> | undefined): boolean {
  if (!evs) return false;
  const values = Object.values(evs).filter((v): v is number => v !== undefined);
  return values.length > 0 && values.every((v) => v <= SP_MAX_PER_STAT) && statTotal(evs) <= SP_MAX_TOTAL;
}

/** Decide whether a team sheet uses EVs or Stat Points. */
export function detectStatSystem(team: TeamMember[]): StatSystem {
  if (team.some((m) => m.statPoints)) return 'sp';
  const withEvs = team.filter((m) => m.evs && statTotal(m.evs) > 0);
  if (withEvs.length > 0 && withEvs.every((m) => looksLikeStatPoints(m.evs))) return 'sp';
  return 'ev';
}

/**
 * Convert a team to the internal representation: when the sheet uses Stat Points, keep them in
 * `statPoints`, store the equivalent EVs in `evs`, and force IVs to 31 and level 50.
 */
export function applyStatSystem(team: TeamMember[], system: StatSystem | 'auto' = 'auto'): { team: TeamMember[]; system: StatSystem } {
  const resolved = system === 'auto' ? detectStatSystem(team) : system;
  if (resolved === 'ev') return { team, system: resolved };
  const converted = team.map((m) => {
    const sp = m.statPoints ?? m.evs;
    if (!sp) return { ...m, level: 50, ivs: undefined };
    return { ...m, statPoints: { ...sp }, evs: spToEvs(sp), ivs: undefined, level: 50 };
  });
  return { team: converted, system: resolved };
}
