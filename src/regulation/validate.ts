import { Dex } from '@pkmn/dex';
import type { TeamMember } from '../types.js';
import type { Regulation } from './build.js';

const dex = Dex.forGen(9);
const toID = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Learnset for a species, falling back to its base forme (formes share moves in the mod data). */
function learnset(reg: Regulation, speciesName: string): string[] | undefined {
  const sp = dex.species.get(speciesName);
  for (const id of [sp.id, toID(sp.changesFrom ?? ''), toID(sp.baseSpecies)]) {
    if (id && reg.learnsets[id]) return reg.learnsets[id];
  }
  return undefined;
}

/**
 * Check a team against a regulation: legal species, items and moves, Species Clause and Item
 * Clause. Returns readable problems; an empty list means the team is legal as far as we check.
 */
export function checkLegality(team: TeamMember[], reg: Regulation, label = 'team'): string[] {
  const out: string[] = [];
  const species = new Set(reg.legalSpecies);
  const items = new Set(reg.legalItems);
  const seenSpecies = new Map<string, string>();
  const seenItems = new Map<string, string>();
  for (const m of team) {
    const sp = dex.species.get(m.species);
    const who = `${label}: ${m.species}`;
    if (!species.has(sp.id) && !species.has(toID(sp.baseSpecies))) out.push(`${who} is not allowed in ${reg.name}`);
    if (reg.speciesClause) {
      const dexNum = String(sp.num);
      if (seenSpecies.has(dexNum)) out.push(`${who}: Species Clause (already have ${seenSpecies.get(dexNum)})`);
      seenSpecies.set(dexNum, m.species);
    }
    if (m.item) {
      const id = toID(m.item);
      if (!items.has(id)) out.push(`${who}: item ${m.item} is not allowed in ${reg.name}`);
      if (reg.itemClause) {
        if (seenItems.has(id)) out.push(`${who}: Item Clause (${m.item} already held by ${seenItems.get(id)})`);
        seenItems.set(id, m.species);
      }
    }
    const moves = learnset(reg, m.species);
    if (moves) {
      const known = new Set(moves);
      for (const mv of m.moves) if (!known.has(toID(mv))) out.push(`${who} cannot learn ${mv} in ${reg.name}`);
    }
  }
  return out;
}
