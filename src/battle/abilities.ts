import { activePokemon, type BattlePokemon, type BattleState, type SideID, type SlotID } from './state.js';

const INTIMIDATE_IMMUNE = new Set([
  'Clear Body',
  'Hyper Cutter',
  'Inner Focus',
  'Oblivious',
  'Own Tempo',
  'Scrappy',
  'White Smoke',
  'Full Metal Body',
]);

function lower(p: BattlePokemon, stat: 'atk', by: number) {
  p.boosts[stat] = Math.max(-6, Math.min(6, (p.boosts[stat] ?? 0) + by));
}

/** Apply Intimidate from `source` (on `side`) to the opposing active Pokémon. */
export function intimidate(state: BattleState, side: SideID) {
  const foe = (1 - side) as SideID;
  for (const slot of [0, 1] as SlotID[]) {
    const t = activePokemon(state, foe, slot);
    if (!t) continue;
    const ab = t.set.ability ?? '';
    if (ab === 'Guard Dog') {
      lower(t, 'atk', +1);
      continue;
    }
    if (INTIMIDATE_IMMUNE.has(ab) || t.set.item === 'Clear Amulet') continue;
    lower(t, 'atk', ab === 'Contrary' ? +1 : ab === 'Simple' ? -2 : -1);
    if (ab === 'Defiant') lower(t, 'atk', +2);
    if (ab === 'Competitive') t.boosts.spa = Math.min(6, (t.boosts.spa ?? 0) + 2);
    if (ab === 'Rattled') t.boosts.spe = Math.min(6, (t.boosts.spe ?? 0) + 1);
  }
}

/** Run switch-in abilities for a Pokémon that just entered the field. */
export function onSwitchIn(state: BattleState, side: SideID, p: BattlePokemon) {
  const ab = p.set.ability;
  if (ab === 'Intimidate') intimidate(state, side);
  else if (ab === 'Drought' || ab === 'Orichalcum Pulse') state.field.weather = 'Sun';
  else if (ab === 'Drizzle') state.field.weather = 'Rain';
  else if (ab === 'Sand Stream') state.field.weather = 'Sand';
  else if (ab === 'Snow Warning') state.field.weather = 'Snow';
  else if (ab === 'Electric Surge' || ab === 'Hadron Engine') state.field.terrain = 'Electric';
  else if (ab === 'Grassy Surge') state.field.terrain = 'Grassy';
  else if (ab === 'Psychic Surge') state.field.terrain = 'Psychic';
  else if (ab === 'Misty Surge') state.field.terrain = 'Misty';
}

/** Ruin abilities affect everyone else on the field, including the holder's ally. */
export function ruinFlags(state: BattleState) {
  const abilities = new Set<string>();
  for (const side of [0, 1] as SideID[])
    for (const slot of [0, 1] as SlotID[]) {
      const p = activePokemon(state, side, slot);
      if (p?.set.ability) abilities.add(p.set.ability);
    }
  return {
    isBeadsOfRuin: abilities.has('Beads of Ruin'),
    isSwordOfRuin: abilities.has('Sword of Ruin'),
    isTabletsOfRuin: abilities.has('Tablets of Ruin'),
    isVesselOfRuin: abilities.has('Vessel of Ruin'),
  };
}
