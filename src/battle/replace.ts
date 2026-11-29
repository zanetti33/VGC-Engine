import { onSwitchIn } from './abilities.js';
import { benchOf, isUp, type BattleState, type SideID, type SlotID } from './state.js';

/**
 * Replacements after a knockout. At the end of a turn every empty slot is refilled from the bench;
 * both players choose at the same time, then switch-in abilities trigger (fastest first).
 */

/** Slots of a side that are empty or hold a fainted Pokémon. */
export function emptySlots(s: BattleState, side: SideID): SlotID[] {
  const sd = s.sides[side];
  return ([0, 1] as SlotID[]).filter((slot) => {
    const idx = sd.active[slot];
    return idx === null || !isUp(sd.team[idx]);
  });
}

export function needsReplacement(s: BattleState, side?: SideID): boolean {
  const sides = side === undefined ? ([0, 1] as SideID[]) : [side];
  return sides.some((sd) => emptySlots(s, sd).length > 0 && benchOf(s, sd).length > 0);
}

function combinations<T>(items: T[], k: number): T[][] {
  if (k === 0) return [[]];
  if (items.length < k) return [];
  const [first, ...rest] = items;
  return [...combinations(rest, k - 1).map((c) => [first, ...c]), ...combinations(rest, k)];
}

/**
 * Every way a side can refill its empty slots: each choice lists team indexes in slot order.
 * Returns [[]] when the side has nothing to do. If both slots are empty, which slot each Pokémon
 * goes to is also a choice (it changes who is next to whom).
 */
export function replacementChoices(s: BattleState, side: SideID): number[][] {
  const slots = emptySlots(s, side);
  const bench = benchOf(s, side);
  if (slots.length === 0 || bench.length === 0) return [[]];
  const k = Math.min(slots.length, bench.length);
  const combos = combinations(bench, k);
  if (k < 2) return combos;
  return combos.flatMap((c) => [c, [...c].reverse()]);
}

/** Put the chosen Pokémon on the field and run their switch-in abilities. */
export function applyReplacements(s: BattleState, choices: [number[], number[]], speedOf?: (side: SideID, idx: number) => number) {
  const entered: { side: SideID; idx: number }[] = [];
  for (const side of [0, 1] as SideID[]) {
    const sd = s.sides[side];
    const slots = emptySlots(s, side);
    for (const slot of slots) sd.active[slot] = null;
    choices[side].forEach((idx, i) => {
      if (i >= slots.length) return;
      sd.active[slots[i]] = idx;
      const p = sd.team[idx];
      p.freshlyIn = true;
      p.protectedLastTurn = false;
      entered.push({ side, idx });
    });
  }
  if (speedOf) entered.sort((a, b) => speedOf(b.side, b.idx) - speedOf(a.side, a.idx));
  for (const { side, idx } of entered) onSwitchIn(s, side, s.sides[side].team[idx]);
}

/** Greedy replacement: the healthiest bench Pokémon (used when the search does not choose). */
export function greedyReplacement(s: BattleState, side: SideID): number[] {
  const sd = s.sides[side];
  const health = (i: number) => (sd.team[i].alive * sd.team[i].hp) / sd.team[i].stats.hp;
  const slots = emptySlots(s, side);
  return benchOf(s, side)
    .sort((a, b) => health(b) - health(a))
    .slice(0, slots.length);
}
