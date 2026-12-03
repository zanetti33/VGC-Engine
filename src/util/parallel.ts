import { availableParallelism, totalmem } from 'node:os';

/** Peak memory of one self-play / arena worker (damage caches included), measured ~2 GB. */
const WORKER_MEMORY = 2 * 1024 ** 3;

/**
 * How many worker processes to run: one per logical core (an i5 14th gen has 10-20 threads),
 * capped so the workers fit in 80% of the machine's memory.
 */
export function autoWorkers(): number {
  const byMemory = Math.floor((0.8 * totalmem()) / WORKER_MEMORY);
  return Math.max(1, Math.min(availableParallelism(), byMemory));
}

/** Parse a --workers value: a number, or "auto" (default). */
export function parseWorkers(v: string | undefined): number {
  return !v || v === 'auto' ? autoWorkers() : Math.max(1, Number(v));
}
