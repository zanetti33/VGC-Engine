import { getActiveRegulation } from './index.js';

/**
 * Mechanics that differ between games, as implemented by Pokémon Showdown
 * (data/mods/champions/conditions.ts for Pokémon Champions).
 */
export interface Mechanics {
  /** Chance that a paralysed Pokémon cannot move. */
  fullParalysis: number;
  /** Chance of being awake on the k-th attempt to move after falling asleep (k = 1, 2, ...). */
  awakeChance(attempt: number): number;
  /** Chance of thawing on the k-th attempt to move while frozen. */
  thawChance(attempt: number): number;
  /** Attempts after which the status is certainly gone. */
  sleepMaxAttempts: number;
  freezeMaxAttempts: number;
  /** Pokémon Champions rules (Unseen Fist through Protect for 1/4 damage, ...). */
  champions?: boolean;
}

/** Scarlet/Violet: full paralysis 25%, sleep 1-3 turns, 20% thaw per turn. */
export const SV_MECHANICS: Mechanics = {
  fullParalysis: 0.25,
  awakeChance: (k) => Math.min(1, (k - 1) / 3),
  thawChance: () => 0.2,
  sleepMaxAttempts: 4,
  freezeMaxAttempts: Infinity,
};

/**
 * Pokémon Champions: full paralysis 1/8; sleep lasts 1 turn (1/3) or 2 turns (2/3), so a Pokémon
 * always wakes by its third attempt; freeze thaws 25% per attempt and always by the third.
 */
export const CHAMPIONS_MECHANICS: Mechanics = {
  fullParalysis: 1 / 8,
  awakeChance: (k) => (k <= 1 ? 0 : k === 2 ? 1 / 3 : 1),
  thawChance: (k) => (k >= 3 ? 1 : 0.25),
  sleepMaxAttempts: 3,
  freezeMaxAttempts: 3,
  champions: true,
};

export function mechanics(): Mechanics {
  return getActiveRegulation()?.mechanics === 'champions' ? CHAMPIONS_MECHANICS : SV_MECHANICS;
}
