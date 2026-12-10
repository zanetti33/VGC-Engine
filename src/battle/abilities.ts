import { dex } from '../data.js';
import { activePokemon, isUp, type BattlePokemon, type BattleState, type SideID, type SlotID, type Terrain, type Weather } from './state.js';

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
  else if (ab === 'Drought' || ab === 'Orichalcum Pulse') setWeather(state, p, 'Sun');
  else if (ab === 'Drizzle') setWeather(state, p, 'Rain');
  else if (ab === 'Sand Stream') setWeather(state, p, 'Sand');
  else if (ab === 'Snow Warning') setWeather(state, p, 'Snow');
  else if (ab === 'Electric Surge' || ab === 'Hadron Engine') setTerrain(state, p, 'Electric');
  else if (ab === 'Grassy Surge') setTerrain(state, p, 'Grassy');
  else if (ab === 'Psychic Surge') setTerrain(state, p, 'Psychic');
  else if (ab === 'Misty Surge') setTerrain(state, p, 'Misty');
  checkCommander(state, side);
}

const baseSpecies = (p: BattlePokemon) => dex.species.get(p.set.species).baseSpecies;

/**
 * Commander: when a Tatsugiri with Commander and a Dondozo are next to each other (either one
 * switching in), Tatsugiri goes inside Dondozo and Dondozo gets +2 in every stat. From then on
 * Tatsugiri cannot act or be hit, and neither can switch out, until Dondozo faints.
 * `boost: false` only marks the pair (a board described mid-game already lists Dondozo's boosts).
 */
export function checkCommander(state: BattleState, side: SideID, boost = true) {
  for (const slot of [0, 1] as SlotID[]) {
    const t = activePokemon(state, side, slot);
    if (!t || t.set.ability !== 'Commander' || baseSpecies(t) !== 'Tatsugiri') continue;
    const ally = activePokemon(state, side, (1 - slot) as SlotID);
    if (t.commanding) {
      if (!ally || !isUp(ally) || ally.commandedBy === undefined) t.commanding = false;
      continue;
    }
    if (!ally || baseSpecies(ally) !== 'Dondozo' || ally.commandedBy !== undefined) continue;
    t.commanding = true;
    ally.commandedBy = t.set.species;
    if (boost) {
      const by = ally.set.ability === 'Contrary' ? -2 : ally.set.ability === 'Simple' ? 4 : 2;
      for (const k of ['atk', 'def', 'spa', 'spd', 'spe'] as const) ally.boosts[k] = Math.max(-6, Math.min(6, (ally.boosts[k] ?? 0) + by));
    }
  }
}

const WEATHER_ROCK: Record<string, string> = { Sun: 'Heat Rock', Rain: 'Damp Rock', Sand: 'Smooth Rock', Snow: 'Icy Rock' };
const STRONG_WEATHER = new Set(['Harsh Sunshine', 'Heavy Rain', 'Strong Winds']);

/** Weather lasts 5 turns (8 with the matching rock), counting the turn it is set. */
export function setWeather(state: BattleState, setter: BattlePokemon, weather: Weather) {
  if (state.field.weather && STRONG_WEATHER.has(state.field.weather) && !STRONG_WEATHER.has(weather)) return;
  state.field.weather = weather;
  state.field.weatherTurns = setter.set.item === WEATHER_ROCK[weather] ? 8 : 5;
}

export function setTerrain(state: BattleState, setter: BattlePokemon, terrain: Terrain) {
  state.field.terrain = terrain;
  state.field.terrainTurns = setter.set.item === 'Terrain Extender' ? 8 : 5;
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
