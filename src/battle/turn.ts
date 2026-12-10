import { damage, koChance } from '../calc/damage.js';
import { dex, megaAbility, megaForme, moveData, moveInfo } from '../data.js';
import type { BoostID } from '../types.js';
import { mechanics } from '../regulation/mechanics.js';
import { checkCommander, onSwitchIn, setTerrain, setWeather } from './abilities.js';
import type { Action, JointAction, SlotRef } from './actions.js';
import { applyReplacements, greedyReplacement, needsReplacement } from './replace.js';
import {
  activePokemon,
  cloneState,
  computeStats,
  isCommanding,
  isGrounded,
  isTrapped,
  isUp,
  loseItem,
  typesOf,
  type BattlePokemon,
  type BattleState,
  type SideID,
  type SlotID,
  type Status,
  type Terrain,
  type Weather,
} from './state.js';

type MoveData = ReturnType<typeof dex.moves.get>;
type MoveAction = Extract<Action, { kind: 'move' }>;

/** Turn a Pokémon into its Mega forme: new species, ability and stats (HP is unchanged). */
export function megaEvolve(p: BattlePokemon) {
  const forme = megaForme(p.set);
  if (!forme) return;
  const species = dex.species.get(forme);
  p.set = { ...p.set, species: species.name, ability: megaAbility(species.name) };
  p.stats = computeStats(p.set, p.nature, p.evs, p.ivs);
  p.megaEvolved = true;
}

const BOOST_MULT = (stage: number) => (stage >= 0 ? (2 + stage) / 2 : 2 / (2 - stage));

/** Protosynthesis / Quark Drive boost Speed by 1.5x when Speed is the highest stat. */
function paradoxBoostsSpeed(state: BattleState, p: BattlePokemon): boolean {
  const ab = p.set.ability;
  const booster = p.set.item === 'Booster Energy';
  const on =
    (ab === 'Protosynthesis' && (booster || state.field.weather === 'Sun' || state.field.weather === 'Harsh Sunshine')) ||
    (ab === 'Quark Drive' && (booster || state.field.terrain === 'Electric'));
  if (!on) return false;
  const { atk, def, spa, spd, spe } = p.stats;
  return spe > Math.max(atk, def, spa, spd);
}

export function effectiveSpeed(state: BattleState, side: SideID, p: BattlePokemon): number {
  let spe = p.stats.spe * BOOST_MULT(p.boosts.spe ?? 0);
  if (state.sides[side].tailwind > 0) spe *= 2;
  if (p.set.item === 'Choice Scarf') spe *= 1.5;
  if (p.set.item === 'Iron Ball') spe *= 0.5;
  const w = state.field.weather;
  const ab = p.set.ability;
  if (
    (ab === 'Chlorophyll' && (w === 'Sun' || w === 'Harsh Sunshine')) ||
    (ab === 'Swift Swim' && (w === 'Rain' || w === 'Heavy Rain')) ||
    (ab === 'Sand Rush' && w === 'Sand') ||
    (ab === 'Slush Rush' && w === 'Snow') ||
    (ab === 'Surge Surfer' && state.field.terrain === 'Electric')
  )
    spe *= 2;
  if (paradoxBoostsSpeed(state, p)) spe *= 1.5;
  if (ab === 'Unburden' && p.unburden && !p.set.item) spe *= 2;
  if (p.status === 'par' && ab !== 'Quick Feet') spe *= 0.5;
  if (p.status && ab === 'Quick Feet') spe *= 1.5;
  return Math.floor(spe);
}

/** True if a Pokémon on this side has an ability that blocks opposing priority moves. */
function guardsPriority(state: BattleState, side: SideID): boolean {
  return ([0, 1] as SlotID[]).some((sl) => {
    const g = activePokemon(state, side, sl);
    return !!g && ['Armor Tail', 'Dazzling', 'Queenly Majesty'].includes(g.set.ability ?? '');
  });
}

export function movePriority(state: BattleState, p: BattlePokemon, move: string): number {
  const info = moveInfo(move);
  const data = moveData(move);
  let pr = info.priority;
  if (p.set.ability === 'Prankster' && info.category === 'Status') pr += 1;
  if (data.id === 'grassyglide' && state.field.terrain === 'Grassy' && isGrounded(p, state)) pr += 1;
  if (p.set.ability === 'Gale Wings' && p.hp >= p.stats.hp && data.type === 'Flying') pr += 1;
  if (p.set.ability === 'Triage' && (data.flags.heal || data.drain)) pr += 3;
  return pr;
}

/** Hit chance before Protect, including weather and accuracy-changing abilities and items. */
export function accuracy(state: BattleState, attacker: BattlePokemon, target: BattlePokemon, data: MoveData): number {
  if (data.accuracy === true) return 1;
  if (attacker.set.ability === 'No Guard' || target.set.ability === 'No Guard') return 1;
  const w = state.field.weather;
  const rainSure = ['bleakwindstorm', 'wildboltstorm', 'sandsearstorm'].includes(data.id);
  if (rainSure && (w === 'Rain' || w === 'Heavy Rain')) return 1;
  if (data.id === 'hurricane' || data.id === 'thunder') {
    if (w === 'Rain' || w === 'Heavy Rain') return 1;
    if (w === 'Sun' || w === 'Harsh Sunshine') return 0.5;
  }
  if (data.id === 'blizzard' && w === 'Snow') return 1;
  if (data.id === 'toxic' && typesOf(attacker).includes('Poison')) return 1;
  let acc = data.accuracy / 100;
  if (attacker.set.ability === 'Compound Eyes') acc *= 1.3;
  if (attacker.set.ability === 'Hustle' && data.category === 'Physical') acc *= 0.8;
  if (attacker.set.item === 'Wide Lens') acc *= 1.1;
  if ((target.set.ability === 'Snow Cloak' && w === 'Snow') || (target.set.ability === 'Sand Veil' && w === 'Sand')) acc *= 0.8;
  return Math.min(1, acc);
}

function clampBoost(v: number) {
  return Math.max(-6, Math.min(6, v));
}

/** Apply stat stage changes. `fromFoe` drops can be blocked (Clear Body) and trigger Defiant / Competitive. */
export function applyBoosts(p: BattlePokemon, boosts: Partial<Record<string, number>> | undefined, fromFoe = false) {
  if (!boosts) return;
  let dropped = false;
  for (const [k, v] of Object.entries(boosts)) {
    if (k === 'accuracy' || k === 'evasion' || v === undefined) continue;
    const key = k as BoostID;
    if (fromFoe && v < 0) {
      const ab = p.set.ability;
      if (ab === 'Clear Body' || ab === 'White Smoke' || ab === 'Full Metal Body' || p.set.item === 'Clear Amulet') continue;
      if (ab === 'Hyper Cutter' && key === 'atk') continue;
    }
    const delta = p.set.ability === 'Contrary' ? -v : p.set.ability === 'Simple' ? v * 2 : v;
    p.boosts[key] = clampBoost((p.boosts[key] ?? 0) + delta);
    if (delta < 0) dropped = true;
  }
  if (fromFoe && dropped) {
    if (p.set.ability === 'Defiant') p.boosts.atk = clampBoost((p.boosts.atk ?? 0) + 2);
    if (p.set.ability === 'Competitive') p.boosts.spa = clampBoost((p.boosts.spa ?? 0) + 2);
  }
}

function powderImmune(p: BattlePokemon): boolean {
  return typesOf(p).includes('Grass') || p.set.item === 'Safety Goggles' || p.set.ability === 'Overcoat';
}

/** The Pokémon next to `p` on its own side, if any. */
function partnerOf(s: BattleState, p: BattlePokemon): BattlePokemon | undefined {
  for (const side of [0, 1] as SideID[]) {
    if (!s.sides[side].team.includes(p)) continue;
    return ([0, 1] as SlotID[]).map((sl) => activePokemon(s, side, sl)).find((q) => q && q !== p && isUp(q));
  }
  return undefined;
}

/** Abilities that make a Pokémon immune to moves of a type, status moves included. */
const TYPE_ABSORB: Record<string, string[]> = {
  Electric: ['Volt Absorb', 'Lightning Rod', 'Motor Drive'],
  Fire: ['Flash Fire', 'Well-Baked Body'],
  Grass: ['Sap Sipper'],
  Water: ['Water Absorb', 'Storm Drain', 'Dry Skin'],
  Ground: ['Levitate', 'Earth Eater'],
};

/** A status move aimed at `t` has no effect because of its ability (Volt Absorb vs Thunder Wave...). */
function absorbsStatusMove(t: BattlePokemon, moveType: string): boolean {
  return (TYPE_ABSORB[moveType] ?? []).includes(t.set.ability ?? '');
}

function statusImmune(s: BattleState, p: BattlePokemon, status: Status, moveId: string): boolean {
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

function inflict(p: BattlePokemon, status: Status) {
  p.status = status;
  p.sleepTurns = 0;
  p.toxicCounter = 0;
}

/** Chance that a Pokémon gets to act this turn because of its status (see regulation/mechanics.ts). */
function statusActChance(p: BattlePokemon, data: MoveData, ctx?: TurnContext): number {
  if (ctx?.rng) return statusActRandom(p, data, ctx);
  const mech = mechanics();
  if (p.status === 'slp') {
    if (data.id === 'sleeptalk') return 1;
    p.sleepTurns += 1;
    const awake = mech.awakeChance(p.sleepTurns);
    if (p.sleepTurns >= mech.sleepMaxAttempts) p.status = undefined;
    return awake;
  }
  if (p.status === 'frz') {
    if (data.flags.defrost) return 1;
    p.sleepTurns += 1; // shared "turns in this status" counter
    const thaw = mech.thawChance(p.sleepTurns);
    if (p.sleepTurns >= mech.freezeMaxAttempts) p.status = undefined;
    return thaw;
  }
  if (p.status === 'par') return 1 - mech.fullParalysis;
  return 1;
}

/**
 * Random-mode version (a real game), with the regulation's rules (regulation/mechanics.ts): the
 * Pokémon wakes on attempt k with the chance of waking then given it slept through the attempts
 * before, thaws with the per-attempt thaw chance, and is fully paralysed with its chance.
 */
function statusActRandom(p: BattlePokemon, data: MoveData, ctx: TurnContext): number {
  const mech = mechanics();
  if (p.status === 'slp') {
    if (data.id === 'sleeptalk') return 1;
    p.sleepTurns += 1;
    const k = p.sleepTurns;
    const before = k <= 1 ? 0 : mech.awakeChance(k - 1);
    const now = k >= mech.sleepMaxAttempts ? 1 : mech.awakeChance(k);
    const wake = before >= 1 ? 1 : (now - before) / (1 - before);
    if (ctx.roll(wake)) {
      p.status = undefined;
      p.sleepTurns = 0;
      ctx.say(`${nameOf(p)} woke up!`);
      return 1;
    }
    return 0;
  }
  if (p.status === 'frz') {
    p.sleepTurns += 1; // shared "turns in this status" counter
    const thaw = data.flags.defrost || p.sleepTurns >= mech.freezeMaxAttempts ? 1 : mech.thawChance(p.sleepTurns);
    if (ctx.roll(thaw)) {
      p.status = undefined;
      p.sleepTurns = 0;
      ctx.say(`${nameOf(p)} thawed out!`);
      return 1;
    }
    return 0;
  }
  if (p.status === 'par') return ctx.roll(1 - mech.fullParalysis) ? 1 : 0;
  return 1;
}

/** Critical-hit chance (Gen 7+ stages: 1/24, 1/8, 1/2, always). */
function critChance(attacker: BattlePokemon, target: BattlePokemon, data: MoveData): number {
  if (['Battle Armor', 'Shell Armor'].includes(target.set.ability ?? '')) return 0;
  if (data.willCrit) return 1;
  let stage = (data.critRatio ?? 1) - 1;
  if (attacker.set.item === 'Scope Lens' || attacker.set.item === 'Razor Claw') stage += 1;
  if (attacker.set.ability === 'Super Luck') stage += 1;
  return [1 / 24, 1 / 8, 1 / 2, 1][Math.min(3, stage)];
}

const WEATHER_MOVES: Record<string, Weather> = { raindance: 'Rain', sunnyday: 'Sun', sandstorm: 'Sand', snowscape: 'Snow', snow: 'Snow' };
const TERRAIN_MOVES: Record<string, Terrain> = {
  electricterrain: 'Electric',
  grassyterrain: 'Grassy',
  psychicterrain: 'Psychic',
  mistyterrain: 'Misty',
};
/** Stat drops that the data files implement in code rather than as a `boosts` field. */
const EXTRA_TARGET_BOOSTS: Record<string, Partial<Record<BoostID, number>>> = {
  partingshot: { atk: -1, spa: -1 },
  memento: { atk: -2, spa: -2 },
};

const REDIRECT_IMMUNE_ABILITIES = new Set(['Stalwart', 'Propeller Tail']);

interface Mover {
  side: SideID;
  slot: SlotID;
  index: number;
  action: MoveAction;
  /** Random-mode Speed tie breaker. */
  tiebreak?: number;
}

interface WeightedTarget {
  t: BattlePokemon;
  w: number;
}

interface Redirect {
  id: string;
  chance: number;
  powder: boolean;
}

/** Per-turn bookkeeping for effects that only last until the end of the turn. */
class TurnContext {
  flinch = new Map<string, number>();
  protecting = new Map<string, { chance: number; kind: string }>();
  helped = new Map<string, number>();
  moved = new Set<string>();
  protectedNow = new Set<string>();
  chosen = new Map<string, Action>();
  wideGuard: [number, number] = [0, 0];
  quickGuard: [number, number] = [0, 0];
  redirect: [Redirect | undefined, Redirect | undefined] = [undefined, undefined];
  choosePivot?: PivotChooser;
  constructor(
    public log?: string[],
    /** Random source: when set, every chance is rolled like in a real game instead of averaged. */
    public rng?: () => number,
  ) {}
  /** In random mode, 1 with probability p and 0 otherwise; in expectation mode, p itself. */
  chance(p: number): number {
    if (!this.rng || p <= 0 || p >= 1) return Math.max(0, Math.min(1, p));
    return this.rng() < p ? 1 : 0;
  }
  roll(p: number): boolean {
    return this.chance(p) >= 0.5;
  }
  say(msg: string) {
    this.log?.push(msg);
  }
}

const nameOf = (p: BattlePokemon) => p.set.nickname ?? p.set.species;
const pct = (x: number) => `${Math.round(x * 100)}%`;

function needsCharge(s: BattleState, p: BattlePokemon, data: MoveData): boolean {
  if (!data.flags.charge) return false;
  if (p.set.item === 'Power Herb') return false;
  const w = s.field.weather;
  if ((data.id === 'solarbeam' || data.id === 'solarblade') && (w === 'Sun' || w === 'Harsh Sunshine' || p.set.ability === 'Mega Sol')) return false;
  if (data.id === 'electroshot' && (w === 'Rain' || w === 'Heavy Rain')) return false;
  return true;
}

/**
 * Resolve one turn in expectation: damage is applied as (mean roll × probability of hitting), and each
 * Pokémon carries a probability of still standing. This keeps the payoff smooth for the matrix search.
 *
 * Speed ties go to side 1 (the opponent), which keeps recommendations on the safe side.
 */
export interface ResolveOptions {
  /**
   * 'auto' (default): refill empty slots with the healthiest bench Pokémon.
   * 'none': leave them empty so a search can choose the replacements (see replace.ts).
   */
  replace?: 'auto' | 'none';
  /** Collect a human-readable account of the turn (for explaining a recommendation). */
  log?: string[];
  /**
   * Random source (0 <= x < 1). When given, the turn is played like a real game: damage rolls,
   * accuracy, critical hits, secondary effects, flinch, paralysis, sleep and freeze, Protect
   * chains and Speed ties are all rolled, and every Pokémon either faints or does not.
   */
  rng?: () => number;
  /**
   * Called when a pivot move (Parting Shot, U-turn...) takes effect and its action names no (or no
   * longer valid) replacement: returns the bench index to bring in. The board passed in is the one
   * at that moment of the turn.
   */
  choosePivot?: PivotChooser;
}

export type PivotChooser = (state: BattleState, side: SideID, slot: SlotID, bench: number[]) => number | undefined;

export function resolveTurn(input: BattleState, actions: [JointAction, JointAction], opts: ResolveOptions = {}): BattleState {
  const s = cloneState(input);
  const ctx = new TurnContext(opts.log, opts.rng);
  ctx.choosePivot = opts.choosePivot;
  const startedActive = new Set<string>();
  for (const side of [0, 1] as SideID[])
    for (const slot of [0, 1] as SlotID[]) {
      const p = activePokemon(s, side, slot);
      if (!p) continue;
      startedActive.add(p.id);
      ctx.chosen.set(p.id, actions[side][slot]);
    }

  // Switches and Terastallization happen before any move.
  for (const side of [0, 1] as SideID[])
    for (const slot of [0, 1] as SlotID[]) {
      const a = actions[side][slot];
      const p = activePokemon(s, side, slot);
      if (!p) continue;
      if (a.kind === 'move' && a.tera && p.set.teraType && !s.sides[side].team.some((x) => x.terastallized)) p.terastallized = true;
      if (a.kind === 'switch' && isUp(s.sides[side].team[a.to]) && !s.sides[side].active.includes(a.to) && !isTrapped(s, p))
        switchOut(s, side, slot, a.to);
    }

  // Mega Evolution happens after switches and before moves, fastest first, and uses the new
  // forme's Speed for this turn's order (Gen 7+ rules).
  const megas: { side: SideID; p: BattlePokemon }[] = [];
  for (const side of [0, 1] as SideID[])
    for (const slot of [0, 1] as SlotID[]) {
      const a = actions[side][slot];
      const p = activePokemon(s, side, slot);
      if (p && a.kind === 'move' && a.mega && !p.megaEvolved && !s.sides[side].team.some((x) => x.megaEvolved)) megas.push({ side, p });
    }
  megas.sort((x, y) => effectiveSpeed(s, y.side, y.p) - effectiveSpeed(s, x.side, x.p));
  for (const { side, p } of megas) {
    megaEvolve(p);
    onSwitchIn(s, side, p);
  }

  const pending: Mover[] = [];
  for (const side of [0, 1] as SideID[])
    for (const slot of [0, 1] as SlotID[]) {
      const a = actions[side][slot];
      const index = s.sides[side].active[slot];
      if (a.kind !== 'move' || index === null) continue;
      if (!isUp(s.sides[side].team[index])) continue;
      pending.push({ side, slot, index, action: a, tiebreak: ctx.rng ? ctx.rng() : undefined });
    }

  // Gen 8+ recalculates Speed after every action (Tailwind, Icy Wind and friends take effect at once).
  while (pending.length > 0) {
    let best = 0;
    for (let i = 1; i < pending.length; i++) if (before(s, pending[i], pending[best])) best = i;
    const [m] = pending.splice(best, 1);
    runMove(s, ctx, m);
  }

  endOfTurn(s, startedActive, ctx);
  if (opts.replace !== 'none' && needsReplacement(s)) {
    applyReplacements(s, [greedyReplacement(s, 0), greedyReplacement(s, 1)], (side, idx) =>
      effectiveSpeed(s, side, s.sides[side].team[idx]),
    );
  }
  return s;
}

function orderKey(s: BattleState, m: Mover) {
  const p = s.sides[m.side].team[m.index];
  return { priority: movePriority(s, p, m.action.move), speed: effectiveSpeed(s, m.side, p) };
}

/** True if mover a acts before mover b. */
function before(s: BattleState, a: Mover, b: Mover): boolean {
  const ka = orderKey(s, a);
  const kb = orderKey(s, b);
  if (ka.priority !== kb.priority) return ka.priority > kb.priority;
  if (ka.speed !== kb.speed) return s.field.trickRoom > 0 ? ka.speed < kb.speed : ka.speed > kb.speed;
  if (a.tiebreak !== undefined && b.tiebreak !== undefined) return a.tiebreak > b.tiebreak;
  return a.side > b.side;
}

export function switchOut(s: BattleState, side: SideID, slot: SlotID, to: number) {
  const sd = s.sides[side];
  const idx = sd.active[slot];
  if (idx !== null) {
    const out = sd.team[idx];
    out.boosts = {};
    out.protectedLastTurn = false;
    out.lockedMove = undefined;
    out.charging = undefined;
    out.taunt = 0;
    out.commanding = undefined;
    out.commandedBy = undefined;
    out.unburden = undefined;
    // Zero to Hero: Palafin comes back as Palafin-Hero for the rest of the battle.
    if (out.set.ability === 'Zero to Hero' && out.set.species === 'Palafin' && isUp(out)) {
      out.set = { ...out.set, species: 'Palafin-Hero' };
      out.stats = computeStats(out.set, out.nature, out.evs, out.ivs);
    }
    if (out.set.ability === 'Regenerator' && isUp(out)) out.hp = Math.min(out.stats.hp, out.hp + out.stats.hp / 3);
    if (out.set.ability === 'Natural Cure') out.status = undefined;
    if (out.status === 'tox') out.toxicCounter = 0;
    // The sleep counter is kept: since Gen 6 it no longer resets on switching out.
  }
  sd.active[slot] = to;
  const incoming = sd.team[to];
  incoming.freshlyIn = true;
  incoming.protectedLastTurn = false;
  onSwitchIn(s, side, incoming);
}

function protectBlocks(data: MoveData, attacker: BattlePokemon): boolean {
  if (!data.flags.protect) return false;
  if (data.breaksProtect) return false;
  if (attacker.set.ability === 'Unseen Fist' && data.flags.contact && !mechanics().champions) return false;
  if (piercesProtect(data, attacker)) return false;
  return true;
}

/**
 * Contact moves that go through Protect for a quarter of the damage: Piercing Drill, and Unseen
 * Fist in Pokémon Champions (in Scarlet/Violet Unseen Fist does full damage).
 */
function piercesProtect(data: MoveData, attacker: BattlePokemon): boolean {
  if (!data.flags.protect || !data.flags.contact || data.category === 'Status') return false;
  return attacker.set.ability === 'Piercing Drill' || (attacker.set.ability === 'Unseen Fist' && !!mechanics().champions);
}

const ATE: Record<string, string> = { Aerilate: 'Flying', Pixilate: 'Fairy', Refrigerate: 'Ice', Galvanize: 'Electric', Dragonize: 'Dragon' };

/** The type a move hits with, after type-changing abilities (Pixilate, Liquid Voice...). */
function hitType(p: BattlePokemon, data: MoveData): string {
  const ab = p.set.ability ?? '';
  if (data.type === 'Normal' && ATE[ab]) return ATE[ab];
  if (ab === 'Liquid Voice' && data.flags.sound) return 'Water';
  return data.type;
}

function tryStatus(s: BattleState, ctx: TurnContext, p: BattlePokemon, status: Status, why: string) {
  if (!isUp(p) || statusImmune(s, p, status, '')) return;
  inflict(p, status);
  ctx.say(`  → ${nameOf(p)} gets ${status} (${why})`);
}

/**
 * Abilities that react to a damaging hit: the target's own (Water Compaction, Weak Armor, Berserk,
 * Emergency Exit, contact abilities...) and those that care about a knockout (Moxie, Aftermath,
 * Innards Out). In expectation mode an effect happens when the hit is more likely than not.
 */
function afterHit(
  s: BattleState,
  ctx: TurnContext,
  side: SideID,
  p: BattlePokemon,
  t: BattlePokemon,
  data: MoveData,
  hit: number,
  hpBefore: number,
  aliveBefore: number,
) {
  const landed = ctx.rng ? hit > 0 : hit >= 0.5;
  const tAb = t.set.ability ?? '';
  const contact = !!data.flags.contact && p.set.item !== 'Protective Pads' && p.set.ability !== 'Long Reach';
  const magicGuard = p.set.ability === 'Magic Guard';
  // Share of the target's chance of standing that this hit took away (1 = sure knockout).
  const ko = !isUp(t) ? 1 : aliveBefore > 0 ? Math.max(0, (aliveBefore - t.alive) / aliveBefore) : 0;
  if (ko > 0) {
    if (p.set.ability === 'Moxie' && ko >= 0.5 && isUp(p)) applyBoosts(p, { atk: 1 });
    if (tAb === 'Aftermath' && contact && !magicGuard) p.hp = Math.max(0, p.hp - (ko * p.stats.hp) / 4);
    if (tAb === 'Innards Out' && !magicGuard) p.hp = Math.max(0, p.hp - ko * hpBefore);
  }
  if (!landed) return;
  if (tAb === 'Spicy Spray') tryStatus(s, ctx, p, 'brn', 'Spicy Spray');
  if (contact && tAb === 'Gooey') applyBoosts(p, { spe: -1 }, true);
  // 30% contact effects: rolled in a real game, left out of the expectation (like other secondaries).
  if (ctx.rng && contact) {
    if (tAb === 'Static' && ctx.roll(0.3)) tryStatus(s, ctx, p, 'par', 'Static');
    if (tAb === 'Flame Body' && ctx.roll(0.3)) tryStatus(s, ctx, p, 'brn', 'Flame Body');
    if (tAb === 'Poison Point' && ctx.roll(0.3)) tryStatus(s, ctx, p, 'psn', 'Poison Point');
    if (tAb === 'Effect Spore' && !powderImmune(p)) {
      const r = ctx.rng();
      if (r < 0.11) tryStatus(s, ctx, p, 'slp', 'Effect Spore');
      else if (r < 0.21) tryStatus(s, ctx, p, 'par', 'Effect Spore');
      else if (r < 0.3) tryStatus(s, ctx, p, 'psn', 'Effect Spore');
    }
    if (p.set.ability === 'Poison Touch' && t.set.ability !== 'Shield Dust' && ctx.roll(0.3)) tryStatus(s, ctx, t, 'psn', 'Poison Touch');
  }
  if (!isUp(t)) return;
  const type = hitType(p, data);
  if (tAb === 'Water Compaction' && type === 'Water') applyBoosts(t, { def: 2 });
  if (tAb === 'Justified' && type === 'Dark') applyBoosts(t, { atk: 1 });
  if (tAb === 'Thermal Exchange' && type === 'Fire') applyBoosts(t, { atk: 1 });
  if (tAb === 'Weak Armor' && data.category === 'Physical') applyBoosts(t, { def: -1, spe: 2 });
  if (tAb === 'Sand Spit') setWeather(s, t, 'Sand');
  if (tAb === 'Seed Sower') setTerrain(s, t, 'Grassy');
  const half = t.stats.hp / 2;
  const fellBelowHalf = hpBefore > half && t.hp <= half;
  if (tAb === 'Berserk' && fellBelowHalf) applyBoosts(t, { spa: 1 });
  if (tAb === 'Emergency Exit' && fellBelowHalf) emergencyExit(s, ctx, (1 - side) as SideID, t);
}

/** Emergency Exit: the Pokémon leaves the field at once, replaced like after a pivot move. */
function emergencyExit(s: BattleState, ctx: TurnContext, side: SideID, t: BattlePokemon) {
  const sd = s.sides[side];
  const found = sd.active.findIndex((i) => i !== null && sd.team[i] === t);
  if (found < 0 || isTrapped(s, t)) return;
  const slot = found as SlotID;
  const bench = sd.team.map((_, i) => i).filter((i) => isUp(sd.team[i]) && !sd.active.includes(i));
  if (bench.length === 0) return;
  const health = (i: number) => (sd.team[i].alive * sd.team[i].hp) / sd.team[i].stats.hp;
  let to = ctx.choosePivot?.(s, side, slot, bench);
  if (to === undefined || !bench.includes(to)) to = [...bench].sort((a, b) => health(b) - health(a))[0];
  ctx.say(`  ${nameOf(t)} uses Emergency Exit; ${nameOf(sd.team[to])} comes in`);
  switchOut(s, side, slot, to);
}

function runMove(s: BattleState, ctx: TurnContext, m: Mover) {
  const p = s.sides[m.side].team[m.index];
  // The Pokémon may have been switched out of this slot or knocked out before acting.
  if (s.sides[m.side].active[m.slot] !== m.index || !isUp(p)) return;
  // Commander: a Tatsugiri inside Dondozo does nothing (its action is cancelled).
  if (isCommanding(s, p)) return;
  const data = moveData(m.action.move);
  const info = moveInfo(m.action.move);
  ctx.moved.add(p.id);
  const flinched = ctx.flinch.get(p.id) ?? 0;
  const statusBefore = p.status;
  const act = p.alive * (1 - flinched) * statusActChance(p, data, ctx);
  const notes = [p.alive < 0.995 ? `${pct(p.alive)} to still be standing` : '', flinched > 0.005 ? `${pct(flinched)} flinched` : '']
    .filter(Boolean)
    .join(', ');
  ctx.say(`${nameOf(p)} uses ${info.name}${notes ? ` (${notes})` : ''}`);
  if (act <= 0) {
    const why = flinched >= 0.995 ? 'flinched' : statusBefore === 'slp' ? 'is asleep' : statusBefore === 'frz' ? 'is frozen' : statusBefore === 'par' ? 'is fully paralyzed' : 'cannot act';
    ctx.say(`  ...but it ${why}`);
    return;
  }
  if (p.taunt > 0 && info.category === 'Status') return;
  if (p.set.item === 'Assault Vest' && info.category === 'Status') return;
  const foe = (1 - m.side) as SideID;
  const allySlot = (1 - m.slot) as SlotID;
  const sd = s.sides[m.side];
  const priority = movePriority(s, p, m.action.move);
  if (p.set.item?.startsWith('Choice') && info.category !== 'Status') p.lockedMove = info.name;

  // Two-turn moves: charge now, attack next turn.
  if (p.charging?.move === info.name) {
    p.charging = undefined;
  } else if (needsCharge(s, p, data)) {
    p.charging = { move: info.name, target: m.action.target };
    ctx.say(`  charges up, attacks next turn`);
    if (data.id === 'electroshot' || data.id === 'meteorbeam') applyBoosts(p, { spa: 1 });
    return;
  } else if (data.flags.charge) {
    if (data.id === 'electroshot' || data.id === 'meteorbeam') applyBoosts(p, { spa: 1 });
    if (p.set.item === 'Power Herb') loseItem(p);
  }

  // Protection and other moves that only matter for the rest of the turn.
  if (info.isProtect) {
    const chance = act * ctx.chance(p.protectedLastTurn ? 1 / 3 : 1);
    if (ctx.rng && chance < 0.5) ctx.say('  ...but it fails');
    ctx.protecting.set(p.id, { chance, kind: data.id });
    if (chance >= 0.5) ctx.protectedNow.add(p.id);
    return;
  }
  if (data.id === 'endure') return;
  if (data.id === 'wideguard') {
    ctx.wideGuard[m.side] = act;
    return;
  }
  if (data.id === 'quickguard') {
    ctx.quickGuard[m.side] = act;
    return;
  }
  if (data.id === 'followme' || data.id === 'ragepowder') {
    ctx.redirect[m.side] = { id: p.id, chance: act, powder: data.id === 'ragepowder' };
    return;
  }
  if (data.id === 'helpinghand') {
    const ally = activePokemon(s, m.side, allySlot);
    if (ally) ctx.helped.set(ally.id, act);
    return;
  }
  if ((data.id === 'fakeout' || data.id === 'firstimpression') && !p.freshlyIn) {
    ctx.say('  ...but it fails (only works on the first turn out)');
    return;
  }
  if (data.id === 'suckerpunch' || data.id === 'thunderclap') {
    // Fails unless the target is about to use an attacking move.
    const t = m.action.target ? activePokemon(s, m.action.target.side, m.action.target.slot) : undefined;
    const chosen = t ? ctx.chosen.get(t.id) : undefined;
    const attacking = chosen?.kind === 'move' && moveInfo(chosen.move).category !== 'Status';
    if (!t || ctx.moved.has(t.id) || !attacking) {
      ctx.say('  ...but it fails (the target is not attacking first)');
      return;
    }
  }

  // Field and side effects of status moves.
  if (act >= 0.5) {
    if (data.sideCondition === 'tailwind') sd.tailwind = 4;
    else if (data.sideCondition === 'reflect') sd.reflect = p.set.item === 'Light Clay' ? 8 : 5;
    else if (data.sideCondition === 'lightscreen') sd.lightScreen = p.set.item === 'Light Clay' ? 8 : 5;
    else if (data.sideCondition === 'auroraveil' && s.field.weather === 'Snow') sd.auroraVeil = p.set.item === 'Light Clay' ? 8 : 5;
    if (data.pseudoWeather === 'trickroom') s.field.trickRoom = s.field.trickRoom > 0 ? 0 : 5;
    const w = data.weather ? WEATHER_MOVES[data.weather.toLowerCase()] : undefined;
    if (w) setWeather(s, p, w);
    const t = data.terrain ? TERRAIN_MOVES[data.terrain] : undefined;
    if (t) setTerrain(s, p, t);
    if (info.category === 'Status' && data.boosts && (data.target === 'self' || data.target === 'adjacentAllyOrSelf')) {
      applyBoosts(p, data.boosts);
    }
    if (data.heal && (data.target === 'self' || data.target === 'allies')) {
      for (const x of data.target === 'allies' ? [p, activePokemon(s, m.side, allySlot)] : [p]) {
        if (x) x.hp = Math.min(x.stats.hp, x.hp + (x.stats.hp * data.heal[0]) / data.heal[1]);
      }
    }
  }

  const targets = pickTargets(s, ctx, m, p, data, info.target);
  const isAlly = (t: BattlePokemon) => sd.team.includes(t);
  const spread = info.isSpread && targets.length > 1;
  const pranksterBoosted = p.set.ability === 'Prankster' && info.category === 'Status';
  let anyHit = 0;

  for (const { t, w } of targets) {
    const ally = isAlly(t);
    let blocked = 0;
    // Damage multiplier when a move goes through Protect at reduced power (Piercing Drill).
    let pierced = 1;
    if (!(ally && info.target === 'single-ally')) {
      const prot = ctx.protecting.get(t.id);
      if (prot && piercesProtect(data, p)) pierced = 1 - 0.75 * prot.chance;
      if (prot && protectBlocks(data, p)) {
        blocked = prot.chance;
        if (data.flags.contact && prot.kind === 'spikyshield') p.hp = Math.max(0, p.hp - (act * blocked * p.stats.hp) / 8);
      }
      const tSide = ally ? m.side : foe;
      if (spread) blocked = 1 - (1 - blocked) * (1 - ctx.wideGuard[tSide]);
      if (priority > 0 && !ally) blocked = 1 - (1 - blocked) * (1 - ctx.quickGuard[tSide]);
    }
    // Telepathy: no damage from the partner's attacks.
    if (ally && t.set.ability === 'Telepathy' && info.category !== 'Status') continue;
    // Psychic Terrain stops priority moves into grounded foes.
    if (!ally && priority > 0 && s.field.terrain === 'Psychic' && isGrounded(t, s)) continue;
    // Armor Tail (and Dazzling / Queenly Majesty) stop opposing priority moves aimed at its whole side.
    if (!ally && priority > 0 && guardsPriority(s, foe)) {
      ctx.say(`  → ${nameOf(t)} is protected by an ability`);
      continue;
    }
    const hit = act * w * ctx.chance(accuracy(s, p, t, data)) * (1 - blocked);
    if (ctx.rng && hit <= 0 && blocked <= 0 && act * w > 0) {
      ctx.say(`  → ${nameOf(t)} avoids the attack`);
      continue;
    }
    if (hit <= 0) {
      if (blocked > 0) ctx.say(`  → ${nameOf(t)} is protected`);
      continue;
    }

    if (info.category === 'Status') {
      if (!ally && pranksterBoosted && typesOf(t).includes('Dark')) continue;
      if (!ally && (t.set.ability === 'Good as Gold' || t.set.ability === 'Magic Bounce')) continue;
      if (data.flags.powder && powderImmune(t)) continue;
      if (!ally && absorbsStatusMove(t, data.type)) continue;
      if (hit < 0.5) continue;
      if (data.status && !ally && !statusImmune(s, t, data.status as Status, data.id)) {
        inflict(t, data.status as Status);
        ctx.say(`  → ${nameOf(t)} gets ${data.status}`);
      }
      const boosts = data.boosts ?? EXTRA_TARGET_BOOSTS[data.id];
      if (boosts && data.target !== 'self') applyBoosts(t, boosts, !ally);
      if (data.volatileStatus === 'taunt' && !['Oblivious'].includes(t.set.ability ?? '') && t.set.ability !== 'Aroma Veil' && partnerOf(s, t)?.set.ability !== 'Aroma Veil') {
        if (t.set.item === 'Mental Herb') loseItem(t);
        else t.taunt = ctx.moved.has(t.id) ? 4 : 3;
      }
      anyHit = Math.max(anyHit, hit);
      continue;
    }

    // Disguise (Mimikyu) takes the first hit for 1/8 of its HP; Piercing Drill hits through Protect for 1/4.
    const disguised = t.set.ability === 'Disguise' && !t.disguiseBroken && dex.species.get(t.set.species).baseSpecies === 'Mimikyu';
    const adjust = (r: number) => (disguised ? Math.floor(t.stats.hp / 8) : pierced < 1 ? Math.floor(r * pierced) : r);
    const hpBefore = t.hp;
    const aliveBefore = t.alive;
    let mean: number;
    if (ctx.rng) {
      // A real hit: one critical-hit roll and one of the 16 damage rolls.
      const crit = ctx.roll(critChance(p, t, data));
      const dmg = damage(s, m.side, p, t, m.action.move, {
        helpingHand: (ctx.helped.get(p.id) ?? 0) >= 0.5,
        multipleTargets: info.isSpread ? targets.length > 1 : undefined,
        crit: crit || undefined,
      });
      if (dmg.max <= 0) {
        ctx.say(`  → ${nameOf(t)}: no effect`);
        continue;
      }
      anyHit = 1;
      let dealt = adjust(dmg.rolls[Math.floor(ctx.rng() * dmg.rolls.length)]);
      if (disguised) {
        t.disguiseBroken = true;
        ctx.say(`  → ${nameOf(t)}'s disguise was busted`);
      }
      const sash = t.hp >= t.stats.hp && !data.multihit && (t.set.item === 'Focus Sash' || t.set.ability === 'Sturdy');
      let held = false;
      if (sash && dealt >= t.hp) {
        dealt = t.hp - 1;
        held = true;
        if (t.set.item === 'Focus Sash') loseItem(t);
      }
      dealt = Math.min(dealt, t.hp);
      const notes = [crit ? 'critical hit!' : '', held ? 'hung on with Focus Sash/Sturdy' : ''].filter(Boolean).join(', ');
      ctx.say(`  → ${nameOf(t)}: lost ${((100 * dealt) / t.stats.hp).toFixed(1)}%${notes ? ` (${notes})` : ''}`);
      t.hp = Math.max(0, t.hp - dealt);
      if (t.hp <= 0) {
        t.alive = 0;
        ctx.say(`  ${nameOf(t)} fainted!`);
      }
      mean = dealt;
      if (crit && isUp(t) && t.set.ability === 'Anger Point') t.boosts.atk = 6;
    } else {
      const dmg = damage(s, m.side, p, t, m.action.move, {
        helpingHand: (ctx.helped.get(p.id) ?? 0) >= 0.5,
        multipleTargets: info.isSpread ? targets.length > 1 : undefined,
      });
      if (dmg.max <= 0) {
        ctx.say(`  → ${nameOf(t)}: no effect`);
        continue;
      }
      anyHit = Math.max(anyHit, hit);

      // Focus Sash and Sturdy keep a full-HP Pokémon at 1 HP against a single hit.
      let rolls = dmg.rolls.map(adjust);
      if (disguised && hit >= 0.5) t.disguiseBroken = true;
      const sash = t.hp >= t.stats.hp && !data.multihit && (t.set.item === 'Focus Sash' || t.set.ability === 'Sturdy');
      if (sash) rolls = rolls.map((r) => Math.min(r, t.hp - 1));
      mean = rolls.reduce((a, b) => a + b, 0) / rolls.length;
      const pKo = koChance(rolls, t.hp);
      if (sash && hit >= 0.5 && dmg.max >= t.hp && t.set.item === 'Focus Sash') loseItem(t);
      const lo = Math.min(...rolls) / t.stats.hp;
      const hi = Math.max(...rolls) / t.stats.hp;
      const extras = [hit < 0.995 ? `${pct(hit)} to land` : '', pKo > 0 ? `${pct(pKo)} KO` : '', sash && dmg.max >= t.hp ? 'Sash/Sturdy holds' : '']
        .filter(Boolean)
        .join(', ');
      ctx.say(`  → ${nameOf(t)}: ${(lo * 100).toFixed(1)}-${(hi * 100).toFixed(1)}%${extras ? ` (${extras})` : ''}`);
      t.alive *= 1 - hit * pKo;
      t.hp = Math.max(0, t.hp - hit * mean);
      if (t.hp <= 0) t.alive = 0;
    }

    if (data.flags.contact && p.set.item !== 'Protective Pads' && p.set.ability !== 'Long Reach') {
      if (t.set.item === 'Rocky Helmet') p.hp -= (hit * p.stats.hp) / 6;
      if (t.set.ability === 'Rough Skin' || t.set.ability === 'Iron Barbs') p.hp -= (hit * p.stats.hp) / 8;
    }
    if (data.drain) {
      // Liquid Ooze turns the drain into damage.
      const drained = hit * mean * (data.drain[0] / data.drain[1]);
      p.hp = t.set.ability === 'Liquid Ooze' ? Math.max(0, p.hp - drained) : Math.min(p.stats.hp, p.hp + drained);
    }
    if (data.recoil && p.set.ability !== 'Rock Head' && p.set.ability !== 'Magic Guard') {
      p.hp = Math.max(0, p.hp - hit * mean * (data.recoil[0] / data.recoil[1]));
    }
    afterHit(s, ctx, m.side, p, t, data, hit, hpBefore, aliveBefore);
    if (!isUp(t)) continue;

    if (t.set.item === 'Sitrus Berry' && t.hp <= t.stats.hp / 2) {
      t.hp = Math.min(t.stats.hp, t.hp + t.stats.hp / 4);
      loseItem(t);
    }
    if (t.set.ability === 'Stamina') applyBoosts(t, { def: 1 });
    if (data.id === 'knockoff' && hit >= 0.5 && t.set.item && t.set.ability !== 'Sticky Hold' && !megaForme(t.set)) loseItem(t);

    const shielded = t.set.item === 'Covert Cloak' || t.set.ability === 'Shield Dust';
    if (!ctx.moved.has(t.id)) {
      const f = data.id === 'fakeout' ? 1 : info.flinchChance;
      if (f > 0 && !shielded && t.set.ability !== 'Inner Focus') {
        ctx.flinch.set(t.id, 1 - (1 - (ctx.flinch.get(t.id) ?? 0)) * (1 - hit * ctx.chance(f)));
      }
    }
    const sec = data.secondary;
    if (sec && !shielded) {
      const chance = ((sec.chance ?? 100) / 100) * (p.set.ability === 'Serene Grace' ? 2 : 1);
      // Expectation mode keeps only sure (or likely) effects; random mode rolls each one.
      const fires = ctx.rng ? hit >= 0.5 && ctx.roll(chance) : undefined;
      if (sec.boosts && (fires ?? (chance >= 1 && hit >= 0.5)) && isUp(t)) applyBoosts(t, sec.boosts, true);
      if (sec.status && (fires ?? hit * chance >= 0.5) && isUp(t) && !statusImmune(s, t, sec.status as Status, data.id)) {
        inflict(t, sec.status as Status);
        if (ctx.rng) ctx.say(`  → ${nameOf(t)} gets ${sec.status}`);
      }
    }
  }

  if (anyHit > 0 && info.category !== 'Status') {
    // Order Up from a Dondozo holding a Tatsugiri: +1 Atk (Curly), Def (Droopy) or Spe (Stretchy).
    if (data.id === 'orderup' && p.commandedBy && act >= 0.5) {
      const forme = dex.species.get(p.commandedBy).forme;
      applyBoosts(p, forme.startsWith('Droopy') ? { def: 1 } : forme.startsWith('Stretchy') ? { spe: 1 } : { atk: 1 });
    }
    if (p.set.item === 'Life Orb' && p.set.ability !== 'Magic Guard' && p.set.ability !== 'Sheer Force') p.hp -= (anyHit * p.stats.hp) / 10;
    if (data.self?.boosts && act >= 0.5) applyBoosts(p, data.self.boosts);
    if (data.secondary?.self?.boosts && act >= 0.5 && (ctx.rng ? anyHit >= 0.5 && ctx.roll((data.secondary.chance ?? 100) / 100) : (data.secondary.chance ?? 100) >= 100))
      applyBoosts(p, data.secondary.self.boosts);
  }
  if (data.selfdestruct === 'always' && targets.length > 0) {
    p.alive *= 1 - act;
    if (act >= 0.5) p.hp = 0;
  }
  p.hp = Math.max(0, p.hp);
  if (p.hp <= 0) p.alive = 0;

  // Pivot moves (U-turn, Volt Switch, Parting Shot, Flip Turn) switch out as soon as they take
  // effect, so later moves this turn hit the Pokémon coming in. The replacement is the one planned in
  // the action (search) or, in a real game, chosen right now through `choosePivot`.
  if (data.selfSwitch && isUp(p) && anyHit >= 0.5 && !isTrapped(s, p)) {
    const bench = sd.team.map((_, i) => i).filter((i) => isUp(sd.team[i]) && !sd.active.includes(i));
    let to = m.action.switchTo;
    if ((to === undefined || !bench.includes(to)) && ctx.choosePivot && bench.length > 0) to = ctx.choosePivot(s, m.side, m.slot, bench);
    if (to !== undefined && bench.includes(to)) {
      ctx.say(`  ${nameOf(p)} goes back; ${nameOf(sd.team[to])} comes in`);
      switchOut(s, m.side, m.slot, to);
    }
  }
}

function pickTargets(
  s: BattleState,
  ctx: TurnContext,
  m: Mover,
  p: BattlePokemon,
  data: MoveData,
  kind: ReturnType<typeof moveInfo>['target'],
): WeightedTarget[] {
  const foe = (1 - m.side) as SideID;
  const allySlot = (1 - m.slot) as SlotID;
  // Commander: a Tatsugiri inside Dondozo cannot be hit by anything, spread moves included.
  const up = (x: BattlePokemon | undefined): x is BattlePokemon => !!x && !isCommanding(s, x);
  if (kind === 'single-ally') {
    const t = activePokemon(s, m.side, allySlot);
    return up(t) ? [{ t, w: 1 }] : [];
  }
  if (kind === 'all-foes') return [activePokemon(s, foe, 0), activePokemon(s, foe, 1)].filter(up).map((t) => ({ t, w: 1 }));
  if (kind === 'all-others') {
    return [activePokemon(s, foe, 0), activePokemon(s, foe, 1), activePokemon(s, m.side, allySlot)].filter(up).map((t) => ({ t, w: 1 }));
  }
  if (kind !== 'single-foe' && kind !== 'random-foe') return [];

  const target: SlotRef | undefined = m.action.target ?? p.charging?.target;
  const wanted = target && target.side === foe ? activePokemon(s, foe, target.slot) : undefined;
  // A move aimed at a Tatsugiri that is inside Dondozo fails (it is not redirected).
  if (wanted && isCommanding(s, wanted)) {
    ctx.say(`  → ${nameOf(wanted)} is inside its Dondozo (Commander): the move fails`);
    return [];
  }
  const t = wanted ?? [activePokemon(s, foe, 0), activePokemon(s, foe, 1)].find(up);
  if (!t) return [];

  // Follow Me / Rage Powder pull single-target moves.
  const r = ctx.redirect[foe];
  if (!r) return [{ t, w: 1 }];
  const redirector = ([0, 1] as SlotID[]).map((slot) => activePokemon(s, foe, slot)).find((x) => x?.id === r.id);
  const ignores = REDIRECT_IMMUNE_ABILITIES.has(p.set.ability ?? '') || data.id === 'snipeshot' || (r.powder && powderImmune(p));
  if (!redirector || redirector === t || ignores) return [{ t, w: 1 }];
  return [
    { t: redirector, w: r.chance },
    { t, w: 1 - r.chance },
  ].filter((x) => x.w > 0);
}

const MOODY_STATS: BoostID[] = ['atk', 'def', 'spa', 'spd', 'spe'];

/** Moody: +2 to a random stat that is not maxed, then -1 to a different one. Random mode only (stages are integers). */
function moody(p: BattlePokemon, ctx: TurnContext) {
  const pick = (list: BoostID[]) => list[Math.min(list.length - 1, Math.floor(ctx.rng!() * list.length))];
  const up = MOODY_STATS.filter((k) => (p.boosts[k] ?? 0) < 6);
  let raised: BoostID | undefined;
  if (up.length > 0) {
    raised = pick(up);
    p.boosts[raised] = clampBoost((p.boosts[raised] ?? 0) + 2);
    ctx.say(`  ${nameOf(p)}'s Moody raises its ${raised}`);
  }
  const down = MOODY_STATS.filter((k) => k !== raised && (p.boosts[k] ?? 0) > -6);
  if (down.length > 0) {
    const k = pick(down);
    p.boosts[k] = clampBoost((p.boosts[k] ?? 0) - 1);
    ctx.say(`  ${nameOf(p)}'s Moody lowers its ${k}`);
  }
}

function endOfTurn(s: BattleState, startedActive: Set<string>, ctx: TurnContext) {
  const protectedNow = ctx.protectedNow;
  const w = s.field.weather;
  for (const side of [0, 1] as SideID[]) {
    const sd = s.sides[side];
    for (const slot of [0, 1] as SlotID[]) {
      const p = activePokemon(s, side, slot);
      if (!p) continue;
      const max = p.stats.hp;
      const types = typesOf(p);
      const magicGuard = p.set.ability === 'Magic Guard';
      if (
        w === 'Sand' &&
        !magicGuard &&
        !types.some((t) => t === 'Rock' || t === 'Ground' || t === 'Steel') &&
        !['Sand Veil', 'Sand Rush', 'Sand Force', 'Overcoat'].includes(p.set.ability ?? '') &&
        p.set.item !== 'Safety Goggles'
      )
        p.hp -= max / 16;
      if (s.field.terrain === 'Grassy' && isGrounded(p, s)) p.hp += max / 16;
      if (p.set.item === 'Leftovers') p.hp += max / 16;
      const ab = p.set.ability;
      const sun = w === 'Sun' || w === 'Harsh Sunshine';
      const rain = w === 'Rain' || w === 'Heavy Rain';
      if (ab === 'Ice Body' && w === 'Snow') p.hp += max / 16;
      if (ab === 'Rain Dish' && rain) p.hp += max / 16;
      if (ab === 'Dry Skin' && rain) p.hp += max / 8;
      if (!magicGuard && ((ab === 'Dry Skin' && sun) || (ab === 'Solar Power' && sun))) p.hp -= max / 8;
      if (p.set.item === 'Black Sludge') p.hp += types.includes('Poison') ? max / 16 : -max / 8;
      if (!magicGuard) {
        if (p.status === 'brn') p.hp -= max / 16;
        if ((p.status === 'psn' || p.status === 'tox') && p.set.ability === 'Poison Heal') p.hp += max / 8;
        else if (p.status === 'psn') p.hp -= max / 8;
        else if (p.status === 'tox') {
          p.toxicCounter = Math.min(15, p.toxicCounter + 1);
          p.hp -= (max * p.toxicCounter) / 16;
        }
      }
      p.hp = Math.max(0, Math.min(max, p.hp));
      if (p.hp <= 0) p.alive = 0;
      p.protectedLastTurn = protectedNow.has(p.id);
      if (p.taunt > 0) p.taunt -= 1;
      if (ctx.rng && p.alive > 0 && p.set.ability === 'Moody') moody(p, ctx);
      // Speed Boost: +1 Speed at the end of every turn it started on the field.
      if (p.set.ability === 'Speed Boost' && startedActive.has(p.id)) applyBoosts(p, { spe: 1 });
      if (startedActive.has(p.id)) p.freshlyIn = false;
    }
    sd.tailwind = Math.max(0, sd.tailwind - 1);
    sd.reflect = Math.max(0, sd.reflect - 1);
    sd.lightScreen = Math.max(0, sd.lightScreen - 1);
    sd.auroraVeil = Math.max(0, sd.auroraVeil - 1);
  }
  if (s.field.weatherTurns !== undefined) {
    s.field.weatherTurns -= 1;
    if (s.field.weatherTurns <= 0) {
      s.field.weather = undefined;
      s.field.weatherTurns = undefined;
    }
  }
  if (s.field.terrainTurns !== undefined) {
    s.field.terrainTurns -= 1;
    if (s.field.terrainTurns <= 0) {
      s.field.terrain = undefined;
      s.field.terrainTurns = undefined;
    }
  }
  s.field.trickRoom = Math.max(0, s.field.trickRoom - 1);

  // Fainted Pokémon leave the field; their slots are refilled by the caller (see replace.ts).
  for (const side of [0, 1] as SideID[]) {
    const sd = s.sides[side];
    for (const slot of [0, 1] as SlotID[]) {
      const idx = sd.active[slot];
      if (idx !== null && !isUp(sd.team[idx])) sd.active[slot] = null;
    }
    // Commander ends when Dondozo faints: Tatsugiri comes back out.
    checkCommander(s, side);
  }
  s.turn += 1;
}
