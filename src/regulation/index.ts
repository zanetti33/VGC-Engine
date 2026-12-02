import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Regulation } from './build.js';

export type { MoveOverride, Regulation } from './build.js';

/** data/regulations, next to src/ and dist/. */
export function regulationsDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    const candidate = join(dir, 'data', 'regulations');
    if (existsSync(candidate)) return candidate;
    dir = dirname(dir);
  }
  return join(process.cwd(), 'data', 'regulations');
}

export function listRegulations(): string[] {
  const dir = regulationsDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
}

export function loadRegulation(idOrPath: string): Regulation {
  const path = idOrPath.endsWith('.json') ? idOrPath : join(regulationsDir(), `${idOrPath}.json`);
  if (!existsSync(path)) throw new Error(`Unknown regulation "${idOrPath}". Available: ${listRegulations().join(', ') || '(none)'}`);
  return JSON.parse(readFileSync(path, 'utf8')) as Regulation;
}

/** The most recent saved regulation for a mechanics profile (ids sort by regulation letter). */
export function latestRegulation(mechanics: Regulation['mechanics']): Regulation | undefined {
  const ids = listRegulations().filter((id) => (mechanics === 'champions' ? id.startsWith('champions') : !id.startsWith('champions')));
  return ids.length ? loadRegulation(ids[ids.length - 1]) : undefined;
}

let active: Regulation | undefined;
const listeners: (() => void)[] = [];

/** Set the regulation the engine plays under (move changes, mechanics, legality). */
export function setActiveRegulation(reg: Regulation | undefined) {
  active = reg;
  for (const l of listeners) l();
}

export function getActiveRegulation(): Regulation | undefined {
  return active;
}

/** Caches that depend on the regulation register here to be cleared when it changes. */
export function onRegulationChange(fn: () => void) {
  listeners.push(fn);
}
