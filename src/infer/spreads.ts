import { baseStats, dex, moveInfo } from '../data.js';
import { spToEvs, type StatSystem } from '../format.js';
import type { BoostID, Spread, StatsTable, TeamMember } from '../types.js';

const zero = (): StatsTable => ({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 });
const perfect = (): StatsTable => ({ hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 });

function evs(parts: Partial<StatsTable>): StatsTable {
  return { ...zero(), ...parts };
}

/**
 * Archetype investments, written as [EV version, Stat Point version]. Stat Point versions use the
 * full 66 points (32 + 32 + 2 and so on) and are converted to equivalent EVs for the calc.
 */
type Inv = Partial<StatsTable>;
function pick(system: StatSystem, ev: Inv, sp: Inv): StatsTable {
  return evs(system === 'sp' ? spToEvs(sp) : ev);
}

export interface Role {
  offense: 'atk' | 'spa' | 'mixed' | 'none';
  plus?: BoostID;
  minus?: BoostID;
  trickRoom: boolean;
}

/** Work out what a Pokémon is trying to do from its nature and moves. */
export function inferRole(m: TeamMember): Role {
  let physical = 0;
  let special = 0;
  for (const name of m.moves) {
    let info;
    try {
      info = moveInfo(name);
    } catch {
      continue;
    }
    if (info.category === 'Physical' && info.basePower > 0) physical++;
    if (info.category === 'Special' && info.basePower > 0) special++;
  }
  const nature = m.nature ? dex.natures.get(m.nature) : undefined;
  const plus = nature?.plus as BoostID | undefined;
  const minus = nature?.minus as BoostID | undefined;
  let offense: Role['offense'] = 'none';
  if (physical > 0 && special > 0) offense = physical >= special ? 'atk' : 'spa';
  else if (physical > 0) offense = 'atk';
  else if (special > 0) offense = 'spa';
  if (plus === 'atk' && physical > 0) offense = 'atk';
  if (plus === 'spa' && special > 0) offense = 'spa';
  // A Speed-lowering nature is the tell-tale sign of a Trick Room set.
  const trickRoom = minus === 'spe';
  return { offense, plus, minus, trickRoom };
}

/** Pick a plausible nature when the open team sheet does not show one. */
export function guessNature(m: TeamMember, role: Role): string {
  const fast = baseStats(m.species).spe >= 95;
  if (role.offense === 'atk') return fast ? 'Jolly' : 'Adamant';
  if (role.offense === 'spa') return fast ? 'Timid' : 'Modest';
  return 'Bold';
}

/**
 * Candidate EV spreads for an opponent Pokémon whose EVs are hidden.
 * These are deliberately simple archetypes; they are weighted so the search hedges across them.
 */
export function inferSpreads(m: TeamMember, system: StatSystem = 'ev'): Spread[] {
  if (m.evs && Object.keys(m.evs).length > 0) {
    return [
      {
        label: 'known',
        nature: m.nature ?? 'Serious',
        evs: { ...zero(), ...m.evs },
        ivs: { ...perfect(), ...m.ivs },
        weight: 1,
      },
    ];
  }
  const role = inferRole(m);
  const nature = m.nature ?? guessNature(m, role);
  const ivs = perfect();
  // Stat Points have no IVs: everything is 31, so no 0 Atk / 0 Spe tricks.
  const flexibleIvs = system === 'ev';
  const usesFoulPlay = m.moves.some((mv) => dex.moves.get(mv).id === 'foulplay');
  if (flexibleIvs && role.offense !== 'atk' && role.offense !== 'mixed' && !usesFoulPlay) ivs.atk = 0;
  if (flexibleIvs && role.trickRoom) ivs.spe = 0;
  const off = role.offense === 'spa' ? 'spa' : 'atk';
  const spreads: Spread[] = [];

  if (role.offense === 'none') {
    const bulk = role.plus === 'spd' ? 'spd' : 'def';
    const other = bulk === 'def' ? 'spd' : 'def';
    spreads.push({ label: 'support bulk', nature, ivs, weight: 0.6, evs: pick(system, { hp: 252, [bulk]: 252, [other]: 4 }, { hp: 32, [bulk]: 32, [other]: 2 }) });
    spreads.push({ label: 'support speed', nature, ivs, weight: 0.4, evs: pick(system, { hp: 252, [bulk]: 4, spe: 252 }, { hp: 32, [bulk]: 2, spe: 32 }) });
    return spreads;
  }
  if (role.trickRoom) {
    spreads.push({ label: 'trick room max', nature, ivs, weight: 0.6, evs: pick(system, { hp: 252, [off]: 252, def: 4 }, { hp: 32, [off]: 32, def: 2 }) });
    spreads.push({ label: 'trick room bulky', nature, ivs, weight: 0.4, evs: pick(system, { hp: 252, [off]: 156, def: 100 }, { hp: 32, [off]: 20, def: 14 }) });
    return spreads;
  }
  spreads.push({ label: 'max offense', nature, ivs, weight: 0.45, evs: pick(system, { hp: 4, [off]: 252, spe: 252 }, { hp: 2, [off]: 32, spe: 32 }) });
  spreads.push({ label: 'bulky offense', nature, ivs, weight: 0.35, evs: pick(system, { hp: 252, [off]: 252, spd: 4 }, { hp: 32, [off]: 32, spd: 2 }) });
  spreads.push({ label: 'balanced', nature, ivs, weight: 0.2, evs: pick(system, { hp: 164, [off]: 124, def: 20, spd: 4, spe: 196 }, { hp: 21, [off]: 16, def: 3, spd: 1, spe: 25 }) });
  return spreads;
}

/** The single most likely spread, used when the search needs one concrete set. */
export function mostLikelySpread(m: TeamMember, system: StatSystem = 'ev'): Spread {
  return inferSpreads(m, system).reduce((a, b) => (b.weight > a.weight ? b : a));
}
