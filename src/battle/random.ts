import { isUp, type BattleState } from './state.js';

export type Rng = () => number;

/** Small fast seeded generator (mulberry32), so games and searches can be replayed exactly. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Turn a turn's result into a concrete board: a Pokémon either fainted or did not. */
export function settleFaints(s: BattleState) {
  for (const side of s.sides)
    for (const p of side.team) {
      if (p.alive < 0.5 || p.hp <= 0) {
        p.alive = 0;
        p.hp = 0;
      } else p.alive = 1;
    }
  for (const side of s.sides) side.active = side.active.map((i) => (i !== null && isUp(side.team[i]) ? i : null)) as [number | null, number | null];
}
