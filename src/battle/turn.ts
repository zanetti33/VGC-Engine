import { damage, koChance } from '../calc/damage.js';
import { dex, megaForme, moveInfo } from '../data.js';
import type { BoostID } from '../types.js';
import { onSwitchIn } from './abilities.js';
import type { Action, JointAction } from './actions.js';
import {
  activePokemon,
  benchOf,
  cloneState,
  computeStats,
  isUp,
  type BattlePokemon,
  type BattleState,
  type SideID,
  type SlotID,
  type Status,
} from './state.js';

/** Turn a Pokémon into its Mega forme: new species, ability and stats (HP is unchanged). */
export function megaEvolve(p: BattlePokemon) {
  const forme = megaForme(p.set);
  if (!forme) return;
  const species = dex.species.get(forme);
  p.set = { ...p.set, species: species.name, ability: species.abilities[0] };
  p.stats = computeStats(p.set, p.nature, p.evs, p.ivs);
  p.megaEvolved = true;
}

const BOOST_MULT = (stage: number) => (stage >= 0 ? (2 + stage) / 2 : 2 / (2 - stage));

export function effectiveSpeed(state: BattleState, side: SideID, p: BattlePokemon): number {
  let spe = p.stats.spe * BOOST_MULT(p.boosts.spe ?? 0);
  if (state.sides[side].tailwind > 0) spe *= 2;
  if (p.set.item === 'Choice Scarf') spe *= 1.5;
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
  if (p.status === 'par') spe *= 0.5;
  return Math.floor(spe);
}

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

export function movePriority(state: BattleState, p: BattlePokemon, move: string): number {
  const info = moveInfo(move);
  let pr = info.priority;
  if (p.set.ability === 'Prankster' && info.category === 'Status') pr += 1;
  if (info.name === 'Grassy Glide' && state.field.terrain === 'Grassy') pr += 1;
  if (p.set.ability === 'Gale Wings' && p.hp >= p.stats.hp && dex.moves.get(move).type === 'Flying') pr += 1;
  return pr;
}

interface Mover {
  side: SideID;
  slot: SlotID;
  index: number;
  action: Extract<Action, { kind: 'move' }>;
  priority: number;
  speed: number;
}

function clampBoost(v: number) {
  return Math.max(-6, Math.min(6, v));
}

function applyBoosts(p: BattlePokemon, boosts: Partial<Record<string, number>> | undefined, scale = 1) {
  if (!boosts) return;
  for (const [k, v] of Object.entries(boosts)) {
    if (k === 'accuracy' || k === 'evasion' || v === undefined) continue;
    const key = k as BoostID;
    if (p.set.ability === 'Clear Body' && v < 0) continue;
    const delta = p.set.ability === 'Contrary' ? -v : p.set.ability === 'Simple' ? v * 2 : v;
    p.boosts[key] = clampBoost((p.boosts[key] ?? 0) + delta * scale);
  }
}

function statusImmune(p: BattlePokemon, status: Status, moveId: string): boolean {
  const types = p.terastallized && p.set.teraType ? [p.set.teraType] : dex.species.get(p.set.species).types;
  if (p.status) return true;
  if (status === 'par' && types.includes('Electric')) return true;
  if (status === 'brn' && types.includes('Fire')) return true;
  if ((status === 'psn' || status === 'tox') && (types.includes('Poison') || types.includes('Steel'))) return true;
  if (status === 'frz' && types.includes('Ice')) return true;
  if (moveId === 'thunderwave' && types.includes('Ground')) return true;
  if (dex.moves.get(moveId).flags.powder && (types.includes('Grass') || p.set.item === 'Safety Goggles' || p.set.ability === 'Overcoat'))
    return true;
  if (status === 'slp' && (p.set.ability === 'Insomnia' || p.set.ability === 'Vital Spirit' || p.set.ability === 'Sweet Veil')) return true;
  return false;
}

/** Chance that a Pokémon gets to act at all this turn because of its status. */
function statusActChance(p: BattlePokemon, move: string): number {
  if (p.status === 'slp') return move === 'Sleep Talk' ? 1 : 0;
  if (p.status === 'frz') return 0.2;
  if (p.status === 'par') return 0.75;
  return 1;
}

/**
 * Resolve one turn in expectation: damage is applied as (mean roll × probability of hitting), and each
 * Pokémon carries a probability of still standing. This keeps the payoff smooth for the matrix search.
 */
export function resolveTurn(input: BattleState, actions: [JointAction, JointAction]): BattleState {
  const s = cloneState(input);
  const startedActive = new Set<string>();
  for (const side of [0, 1] as SideID[])
    for (const slot of [0, 1] as SlotID[]) {
      const p = activePokemon(s, side, slot);
      if (p) startedActive.add(p.id);
    }

  // Terastallization and switches happen before any move.
  for (const side of [0, 1] as SideID[])
    for (const slot of [0, 1] as SlotID[]) {
      const a = actions[side][slot];
      const p = activePokemon(s, side, slot);
      if (!p) continue;
      if (a.kind === 'move' && a.tera && p.set.teraType) p.terastallized = true;
      if (a.kind === 'switch') {
        p.boosts = {};
        p.protectedLastTurn = false;
        s.sides[side].active[slot] = a.to;
        const incoming = s.sides[side].team[a.to];
        incoming.freshlyIn = true;
        incoming.protectedLastTurn = false;
        onSwitchIn(s, side, incoming);
      }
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

  const movers: Mover[] = [];
  for (const side of [0, 1] as SideID[])
    for (const slot of [0, 1] as SlotID[]) {
      const a = actions[side][slot];
      const index = s.sides[side].active[slot];
      if (a.kind !== 'move' || index === null) continue;
      const p = s.sides[side].team[index];
      if (!isUp(p)) continue;
      movers.push({ side, slot, index, action: a, priority: movePriority(s, p, a.move), speed: effectiveSpeed(s, side, p) });
    }
  const trickRoom = s.field.trickRoom > 0;
  movers.sort((x, y) => y.priority - x.priority || (trickRoom ? x.speed - y.speed : y.speed - x.speed));

  const flinch = new Map<string, number>();
  const protecting = new Map<string, number>();
  const helped = new Map<string, number>();
  const moved = new Set<string>();
  const protectedNow = new Set<string>();

  for (const m of movers) {
    const p = s.sides[m.side].team[m.index];
    // The Pokémon may have been switched out of this slot or knocked out before acting.
    if (s.sides[m.side].active[m.slot] !== m.index || !isUp(p)) continue;
    const act = p.alive * (1 - (flinch.get(p.id) ?? 0)) * statusActChance(p, m.action.move);
    moved.add(p.id);
    if (act <= 0) continue;
    const info = moveInfo(m.action.move);
    const data = dex.moves.get(m.action.move);
    const foe = (1 - m.side) as SideID;
    const allySlot = (1 - m.slot) as SlotID;

    if (info.isProtect) {
      const success = act * (p.protectedLastTurn ? 1 / 3 : 1);
      protecting.set(p.id, success);
      if (success >= 0.5) protectedNow.add(p.id);
      continue;
    }
    if (data.id === 'helpinghand') {
      const ally = activePokemon(s, m.side, allySlot);
      if (ally) helped.set(ally.id, act);
      continue;
    }
    if (data.id === 'fakeout' && !p.freshlyIn) continue; // fails after the first turn

    if (act >= 0.5) {
      const sd = s.sides[m.side];
      if (data.id === 'tailwind') sd.tailwind = 4;
      else if (data.id === 'trickroom') s.field.trickRoom = s.field.trickRoom > 0 ? 0 : 5;
      else if (data.id === 'reflect') sd.reflect = p.set.item === 'Light Clay' ? 8 : 5;
      else if (data.id === 'lightscreen') sd.lightScreen = p.set.item === 'Light Clay' ? 8 : 5;
      else if (data.id === 'auroraveil' && s.field.weather === 'Snow') sd.auroraVeil = p.set.item === 'Light Clay' ? 8 : 5;
      if (info.category === 'Status' && data.boosts && (data.target === 'self' || data.target === 'adjacentAllyOrSelf')) {
        applyBoosts(p, data.boosts);
      }
    }

    // Work out the targets.
    let targets: BattlePokemon[] = [];
    if (info.target === 'single-foe' || info.target === 'random-foe') {
      const wanted = m.action.target && m.action.target.side === foe ? activePokemon(s, foe, m.action.target.slot) : undefined;
      const fallback = activePokemon(s, foe, 0) ?? activePokemon(s, foe, 1);
      const t = wanted ?? fallback;
      if (t) targets = [t];
    } else if (info.target === 'single-ally') {
      const t = activePokemon(s, m.side, allySlot);
      if (t) targets = [t];
    } else if (info.target === 'all-foes') {
      targets = [activePokemon(s, foe, 0), activePokemon(s, foe, 1)].filter((x): x is BattlePokemon => !!x);
    } else if (info.target === 'all-others') {
      targets = [activePokemon(s, foe, 0), activePokemon(s, foe, 1), activePokemon(s, m.side, allySlot)].filter(
        (x): x is BattlePokemon => !!x,
      );
    }

    const isAllyTarget = (t: BattlePokemon) => s.sides[m.side].team.includes(t);
    for (const t of targets) {
      const blocked = isAllyTarget(t) && info.target === 'single-ally' ? 0 : protecting.get(t.id) ?? 0;
      const hit = act * info.accuracy * (1 - blocked);
      if (hit <= 0) continue;

      if (info.category === 'Status') {
        if (data.status && !isAllyTarget(t) && hit >= 0.5 && !statusImmune(t, data.status as Status, data.id)) {
          t.status = data.status as Status;
        }
        if (data.boosts && data.target !== 'self' && hit >= 0.5) applyBoosts(t, data.boosts);
        continue;
      }

      const dmg = damage(s, m.side, p, t, m.action.move, {
        helpingHand: (helped.get(p.id) ?? 0) >= 0.5,
        multipleTargets: info.isSpread ? targets.length > 1 : undefined,
      });
      if (dmg.max <= 0) continue;
      const pKo = koChance(dmg.rolls, t.hp);
      t.alive *= 1 - hit * pKo;
      t.hp = Math.max(0, t.hp - hit * dmg.mean);
      if (t.hp <= 0) t.alive = 0;

      if (!moved.has(t.id)) {
        const f = data.id === 'fakeout' ? 1 : info.flinchChance;
        const immune = t.set.ability === 'Inner Focus' || t.set.item === 'Covert Cloak' || t.set.ability === 'Shield Dust';
        if (f > 0 && !immune) flinch.set(t.id, 1 - (1 - (flinch.get(t.id) ?? 0)) * (1 - hit * f));
      }
      const sec = data.secondary;
      if (sec?.boosts && (sec.chance ?? 100) >= 100 && hit >= 0.5 && t.set.item !== 'Covert Cloak') applyBoosts(t, sec.boosts);
      if (sec?.status && hit * ((sec.chance ?? 100) / 100) >= 0.5 && !statusImmune(t, sec.status as Status, data.id)) {
        t.status = sec.status as Status;
      }
      if (data.drain) {
        p.hp = Math.min(p.stats.hp, p.hp + hit * dmg.mean * (data.drain[0] / data.drain[1]));
      }
      if (data.recoil && p.set.ability !== 'Rock Head') {
        p.hp = Math.max(0, p.hp - hit * dmg.mean * (data.recoil[0] / data.recoil[1]));
      }
    }
    if (targets.length > 0 && act >= 0.5 && data.self?.boosts) applyBoosts(p, data.self.boosts);
  }

  endOfTurn(s, startedActive, protectedNow);
  return s;
}

function endOfTurn(s: BattleState, startedActive: Set<string>, protectedNow: Set<string>) {
  for (const side of [0, 1] as SideID[]) {
    const sd = s.sides[side];
    for (const slot of [0, 1] as SlotID[]) {
      const p = activePokemon(s, side, slot);
      if (!p) continue;
      const max = p.stats.hp;
      const magicGuard = p.set.ability === 'Magic Guard';
      if (!magicGuard) {
        if (p.status === 'brn') p.hp -= max / 16;
        if (p.status === 'psn' && p.set.ability !== 'Poison Heal') p.hp -= max / 8;
        if (p.status === 'tox' && p.set.ability !== 'Poison Heal') p.hp -= max / 16;
      }
      if (p.set.item === 'Leftovers') p.hp += max / 16;
      if (s.field.terrain === 'Grassy' && !dex.species.get(p.set.species).types.includes('Flying')) p.hp += max / 16;
      p.hp = Math.max(0, Math.min(max, p.hp));
      if (p.hp <= 0) p.alive = 0;
      p.protectedLastTurn = protectedNow.has(p.id);
      if (startedActive.has(p.id)) p.freshlyIn = false;
    }
    sd.tailwind = Math.max(0, sd.tailwind - 1);
    sd.reflect = Math.max(0, sd.reflect - 1);
    sd.lightScreen = Math.max(0, sd.lightScreen - 1);
    sd.auroraVeil = Math.max(0, sd.auroraVeil - 1);

    // Replace fainted Pokémon with the first healthy bench member.
    for (const slot of [0, 1] as SlotID[]) {
      const idx = sd.active[slot];
      if (idx !== null && isUp(sd.team[idx])) continue;
      const bench = benchOf(s, side);
      sd.active[slot] = bench.length > 0 ? bench[0] : null;
      if (bench.length > 0) {
        sd.team[bench[0]].freshlyIn = true;
        onSwitchIn(s, side, sd.team[bench[0]]);
      }
    }
  }
  s.field.trickRoom = Math.max(0, s.field.trickRoom - 1);
  s.turn += 1;
}
