import { dex } from '../data.js';
import type { BoostID } from '../types.js';
import { inflict, statusImmune } from './status.js';
import { activePokemon, checkWhiteHerb, isCommanding, isGrounded, isUp, loseItem, typesOf, type BattlePokemon, type BattleState, type SideID, type SlotID, type Terrain, type Weather } from './state.js';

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

/** A stat change from the Pokémon's own ability or item (Contrary and Simple apply). */
export function selfBoost(p: BattlePokemon, stat: BoostID, by: number) {
  const d = p.set.ability === 'Contrary' ? -by : p.set.ability === 'Simple' ? by * 2 : by;
  p.boosts[stat] = Math.max(-6, Math.min(6, (p.boosts[stat] ?? 0) + d));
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
    if (ab === 'Mirror Armor') {
      // Reflected back to the Intimidate user.
      const src = ([0, 1] as SlotID[]).map((sl) => activePokemon(state, side, sl)).find((q) => q?.set.ability === 'Intimidate');
      if (src && !INTIMIDATE_IMMUNE.has(src.set.ability ?? '')) {
        lower(src, 'atk', -1);
        checkWhiteHerb(src);
      }
      continue;
    }
    lower(t, 'atk', ab === 'Contrary' ? +1 : ab === 'Simple' ? -2 : -1);
    if (ab === 'Defiant') lower(t, 'atk', +2);
    if (ab === 'Competitive') t.boosts.spa = Math.min(6, (t.boosts.spa ?? 0) + 2);
    if (ab === 'Rattled') t.boosts.spe = Math.min(6, (t.boosts.spe ?? 0) + 1);
    checkWhiteHerb(t);
  }
}

/** Abilities Trace cannot copy. */
const UNTRACEABLE = new Set([
  'Trace', 'Commander', 'Illusion', 'Imposter', 'Stance Change', 'Zero to Hero', 'Disguise', 'Battle Bond',
  'Hunger Switch', 'Forecast', 'Multitype', 'RKS System', 'Schooling', 'Shields Down', 'Power Construct', 'Receiver',
  'Power of Alchemy', 'Flower Gift', 'Ice Face', 'Gulp Missile', 'Zen Mode', 'Neutralizing Gas', 'Comatose',
]);

const foesOf = (state: BattleState, side: SideID) =>
  ([0, 1] as SlotID[]).map((sl) => activePokemon(state, (1 - side) as SideID, sl)).filter((q): q is BattlePokemon => !!q);
const allyOf = (state: BattleState, side: SideID, p: BattlePokemon) =>
  ([0, 1] as SlotID[]).map((sl) => activePokemon(state, side, sl)).find((q) => q && q !== p);

/** Imposter: transform into the opposing Pokémon facing it (stats but HP, boosts, ability, moves). */
export function transformInto(p: BattlePokemon, target: BattlePokemon) {
  if (p.transformed || target.transformed || target.illusion !== undefined) return false;
  p.transformed = { set: p.set, stats: p.stats, nature: p.nature, evs: p.evs, ivs: p.ivs };
  p.set = { ...p.set, species: target.set.species, ability: target.set.ability, moves: [...target.set.moves] };
  p.nature = target.nature;
  p.evs = target.evs;
  p.ivs = target.ivs;
  p.stats = { ...target.stats, hp: p.stats.hp };
  p.boosts = { ...target.boosts };
  p.lockedMove = undefined;
  return true;
}

/** Undo Transform when the Pokémon leaves the field (it keeps its current item and HP). */
export function revertTransform(p: BattlePokemon) {
  const t = p.transformed;
  if (!t) return;
  p.set = { ...t.set, item: p.set.item };
  p.stats = t.stats;
  p.nature = t.nature;
  p.evs = t.evs;
  p.ivs = t.ivs;
  p.transformed = undefined;
}

/** Toxic Spikes on the Pokémon's side poison it when it lands (a grounded Poison type clears them). */
function toxicSpikesOnEntry(state: BattleState, side: SideID, p: BattlePokemon) {
  const sd = state.sides[side];
  const layers = sd.toxicSpikes ?? 0;
  if (layers <= 0 || !isGrounded(p, state)) return;
  if (typesOf(p).includes('Poison')) sd.toxicSpikes = 0;
  else if (p.set.item !== 'Heavy-Duty Boots' && !statusImmune(state, p, 'psn', '')) inflict(p, layers >= 2 ? 'tox' : 'psn');
}

/** Run switch-in abilities for a Pokémon that just entered the field. */
export function onSwitchIn(state: BattleState, side: SideID, p: BattlePokemon) {
  toxicSpikesOnEntry(state, side, p);
  if (p.set.ability === 'Illusion') {
    // Disguised as the last Pokémon of its team still able to battle that is not on the field.
    const sd = state.sides[side];
    const idx = sd.team.map((_, i) => i).filter((i) => sd.team[i] !== p && isUp(sd.team[i]) && !sd.active.includes(i));
    const as = idx.length ? sd.team[idx[idx.length - 1]] : undefined;
    p.illusion = as ? { index: idx[idx.length - 1], name: as.set.nickname ?? as.set.species } : undefined;
  }
  if (p.set.ability === 'Imposter') {
    const mine = state.sides[side].active.findIndex((i) => i !== null && state.sides[side].team[i] === p);
    const facing = mine < 0 ? undefined : activePokemon(state, (1 - side) as SideID, (1 - mine) as SlotID);
    const target = facing ?? foesOf(state, side)[0];
    if (target && !isCommanding(state, target)) transformInto(p, target);
    checkCommander(state, side);
    return; // a transformed Pokémon does not run its new ability's switch-in effect
  }
  if (p.set.ability === 'Trace') {
    const copy = foesOf(state, side).map((q) => q.set.ability).find((a) => a && !UNTRACEABLE.has(a));
    if (copy) p.set = { ...p.set, ability: copy };
  }
  const ab = p.set.ability;
  const ally = allyOf(state, side, p);
  if (ab === 'Special Order') selfBoost(p, 'spa', 1);
  else if (ab === 'Costar' && ally) p.boosts = { ...ally.boosts };
  else if (ab === 'Hospitality' && ally) ally.hp = Math.min(ally.stats.hp, ally.hp + ally.stats.hp / 4);
  else if (ab === 'Curious Medicine' && ally) ally.boosts = {};
  else if (ab === 'Screen Cleaner') for (const sd of state.sides) sd.reflect = sd.lightScreen = sd.auroraVeil = 0;
  else if (ab === 'Download') {
    const foes = foesOf(state, side);
    const def = foes.reduce((a, q) => a + q.stats.def * stageMult(q.boosts.def ?? 0), 0);
    const spd = foes.reduce((a, q) => a + q.stats.spd * stageMult(q.boosts.spd ?? 0), 0);
    if (foes.length > 0) selfBoost(p, def < spd ? 'atk' : 'spa', 1);
  }
  if (ab === 'Intimidate') intimidate(state, side);
  else if (ab === 'Drought' || ab === 'Orichalcum Pulse') setWeather(state, p, 'Sun');
  else if (ab === 'Drizzle') setWeather(state, p, 'Rain');
  else if (ab === 'Sand Stream') setWeather(state, p, 'Sand');
  else if (ab === 'Snow Warning') setWeather(state, p, 'Snow');
  else if (ab === 'Electric Surge' || ab === 'Hadron Engine') setTerrain(state, p, 'Electric');
  else if (ab === 'Grassy Surge') setTerrain(state, p, 'Grassy');
  else if (ab === 'Psychic Surge') setTerrain(state, p, 'Psychic');
  else if (ab === 'Misty Surge') setTerrain(state, p, 'Misty');
  useTerrainSeed(state, p);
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
    if (boost) for (const k of ['atk', 'def', 'spa', 'spd', 'spe'] as const) selfBoost(ally, k, 2);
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
  for (const side of [0, 1] as SideID[])
    for (const slot of [0, 1] as SlotID[]) {
      const q = activePokemon(state, side, slot);
      if (q) useTerrainSeed(state, q);
    }
}

const SEEDS: Record<string, [Terrain, BoostID]> = {
  'Electric Seed': ['Electric', 'def'],
  'Grassy Seed': ['Grassy', 'def'],
  'Psychic Seed': ['Psychic', 'spd'],
  'Misty Seed': ['Misty', 'spd'],
};

/** Terrain seeds are used up on the matching terrain: +1 Def (Electric, Grassy) or SpD (Psychic, Misty). */
export function useTerrainSeed(state: BattleState, p: BattlePokemon) {
  const seed = p.set.item ? SEEDS[p.set.item] : undefined;
  if (!seed || state.field.terrain !== seed[0]) return;
  selfBoost(p, seed[1], 1);
  loseItem(p);
}

const stageMult = (stage: number) => (stage >= 0 ? (2 + stage) / 2 : 2 / (2 - stage));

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
