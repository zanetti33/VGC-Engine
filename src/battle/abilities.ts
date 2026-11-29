import { activePokemon, type BattlePokemon, type BattleState, type SideID, type SlotID, type Terrain, type Weather } from './state.js';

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
