import type { Action, JointAction } from '../battle/actions.js';
import { moveInfo } from '../data.js';
import type { Recommendation } from './recommend.js';

/**
 * Opponent modelling: learn a player's habits during a game (how often they Protect, switch or
 * attack) and lean the engine's choice towards the best answer to those habits, instead of
 * always playing the safe equilibrium mix. With no observations it plays the equilibrium.
 */
export type Habit = 'protect' | 'switch' | 'attack' | 'status';
const HABITS: Habit[] = ['protect', 'switch', 'attack', 'status'];

export function habitOf(a: Action): Habit | undefined {
  if (a.kind === 'pass') return undefined;
  if (a.kind === 'switch') return 'switch';
  const info = moveInfo(a.move);
  if (/^(Protect|Detect|Spiky Shield|King's Shield|Baneful Bunker|Silk Trap|Burning Bulwark|Obstruct)$/.test(info.name)) return 'protect';
  return info.category === 'Status' ? 'status' : 'attack';
}

export class OpponentModel {
  /** Observed choices per habit, and the equilibrium's predicted share for the same turns. */
  private seen: Record<Habit, number> = { protect: 0, switch: 0, attack: 0, status: 0 };
  private expected: Record<Habit, number> = { protect: 0, switch: 0, attack: 0, status: 0 };
  private turns = 0;

  /**
   * Record what the opponent actually played, together with the equilibrium mix the engine
   * expected from them that turn (rec.game.col over rec.game.cols).
   */
  observe(played: JointAction, expectedMix?: { cols: JointAction[]; col: number[] }) {
    for (const a of played) {
      const h = habitOf(a);
      if (h) this.seen[h]++;
    }
    if (expectedMix) {
      expectedMix.cols.forEach((j, idx) => {
        for (const a of j) {
          const h = habitOf(a);
          if (h) this.expected[h] += expectedMix.col[idx];
        }
      });
    }
    this.turns++;
  }

  /** How much more (>1) or less (<1) often than the equilibrium the player picks each habit. */
  ratios(): Record<Habit, number> {
    const out = {} as Record<Habit, number>;
    for (const h of HABITS) out[h] = (this.seen[h] + 1) / (this.expected[h] + 1);
    return out;
  }

  /** Confidence in the habits, from 0 (no data) towards 0.6 after many turns. */
  confidence(): number {
    return 0.6 * (this.turns / (this.turns + 4));
  }

  /**
   * My mixed strategy against the predicted opponent: their equilibrium mix reweighted by their
   * habits, blended with the equilibrium by confidence; then a sharp softmax over my plays'
   * values against that prediction, mixed with my equilibrium strategy for safety.
   */
  adjust(rec: Recommendation): { action: JointAction; probability: number }[] {
    const { rows, cols, matrix, row, col } = rec.game;
    const lambda = this.confidence();
    if (lambda <= 0 || cols.length === 0) return rows.map((a, i) => ({ action: a, probability: row[i] }));
    const r = this.ratios();
    const prior = cols.map((j) => j.reduce((acc, a) => acc * (habitOf(a) ? r[habitOf(a)!] : 1), 1));
    // The habit-weighted prediction spreads over every candidate play, not only the ones the
    // equilibrium uses: an all-in attacker's "bad" plays are exactly what we want to punish.
    const base = cols.map((_, j) => 0.5 * col[j] + 0.5 / cols.length);
    let q = base.map((b, j) => b * prior[j]);
    const qt = q.reduce((a, b) => a + b, 0) || 1;
    q = q.map((x, j) => (1 - lambda) * col[j] + (lambda * x) / qt);
    const values = matrix.map((m) => m.reduce((acc, v, j) => acc + v * q[j], 0));
    const best = Math.max(...values);
    const temp = 0.05;
    const soft = values.map((v) => Math.exp((v - best) / temp));
    const st = soft.reduce((a, b) => a + b, 0);
    return rows.map((a, i) => ({ action: a, probability: (1 - lambda) * row[i] + (lambda * soft[i]) / st }));
  }
}
