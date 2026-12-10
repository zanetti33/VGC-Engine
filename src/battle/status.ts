import { moveData } from '../data.js';
import { activePokemon, isGrounded, isUp, typesOf, type BattlePokemon, type BattleState, type SideID, type SlotID, type Status } from './state.js';

/** Status conditions: who is immune, and inflicting one. Shared by moves, abilities and hazards. */

export function powderImmune(p: BattlePokemon): boolean {
  return typesOf(p).includes('Grass') || p.set.item === 'Safety Goggles' || p.set.ability === 'Overcoat';
}

/** The Pokémon next to `p` on its own side, if any. */
export function partnerOf(s: BattleState, p: BattlePokemon): BattlePokemon | undefined {
  for (const side of [0, 1] as SideID[]) {
    if (!s.sides[side].team.includes(p)) continue;
    return ([0, 1] as SlotID[]).map((sl) => activePokemon(s, side, sl)).find((q) => q && q !== p && isUp(q));
  }
  return undefined;
}

export function statusImmune(s: BattleState, p: BattlePokemon, status: Status, moveId: string): boolean {
  const types = typesOf(p);
  if (p.status) return true;
  const partner = partnerOf(s, p);
  const veil = (ab: string) => p.set.ability === ab || partner?.set.ability === ab;
  // Leaf Guard in sun; Sweet Veil, Pastel Veil and Flower Veil also cover the partner.
  if (p.set.ability === 'Leaf Guard' && (s.field.weather === 'Sun' || s.field.weather === 'Harsh Sunshine')) return true;
  if (status === 'slp' && veil('Sweet Veil')) return true;
  if ((status === 'psn' || status === 'tox') && veil('Pastel Veil')) return true;
  if (types.includes('Grass') && veil('Flower Veil')) return true;
  if (p.set.ability === 'Purifying Salt' || p.set.ability === 'Comatose') return true;
  if (isGrounded(p, s) && s.field.terrain === 'Misty') return true;
  if (status === 'slp' && isGrounded(p, s) && s.field.terrain === 'Electric') return true;
  if (status === 'par' && (types.includes('Electric') || p.set.ability === 'Limber')) return true;
  if (status === 'brn' && (types.includes('Fire') || ['Water Veil', 'Water Bubble', 'Thermal Exchange'].includes(p.set.ability ?? ''))) return true;
  if ((status === 'psn' || status === 'tox') && (types.includes('Poison') || types.includes('Steel') || p.set.ability === 'Immunity'))
    return true;
  if (status === 'frz' && (types.includes('Ice') || p.set.ability === 'Magma Armor')) return true;
  if (moveId === 'thunderwave' && types.includes('Ground')) return true;
  if (moveData(moveId).flags.powder && powderImmune(p)) return true;
  if (status === 'slp' && ['Insomnia', 'Vital Spirit'].includes(p.set.ability ?? '')) return true;
  return false;
}

export function inflict(p: BattlePokemon, status: Status) {
  p.status = status;
  p.sleepTurns = 0;
  p.toxicCounter = 0;
}
