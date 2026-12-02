import { linearEvaluator, type FeatureVector } from './features.js';

/**
 * Evaluation weights fitted on self-play games (scripts/tune-eval.ts, 240 games with luck on the
 * Champions and Scarlet/Violet example teams). Values are log-odds of winning per unit of each
 * feature difference.
 */
export const TUNED_WEIGHTS: Partial<FeatureVector> = {
  alive: 0.557,
  hp: 0.947,
  activeHp: 0.601,
  sleep: -0.424,
  status: -0.11,
  offBoosts: -0.11,
  defBoosts: 0.59,
  tailwind: -0.009,
  screens: 0,
  speed: -0.016,
  pressure: 0.526,
  items: 0.564,
  mega: 0.176,
};

export const evaluateTuned = linearEvaluator(TUNED_WEIGHTS);

/** The hand-set evaluation (evaluate.ts) written over the same features, as a starting point. */
export const BASE_WEIGHTS: Partial<FeatureVector> = {
  alive: 0.5,
  hp: 0.5,
  sleep: -0.1,
  status: -0.1,
  offBoosts: 0.04,
  defBoosts: 0.02,
  tailwind: 0.06,
  items: 0.03,
};
