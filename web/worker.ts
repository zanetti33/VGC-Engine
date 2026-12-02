/**
 * The engine running in the browser, for the static build (GitHub Pages). The page posts
 * { id, path, body } and gets back { id, ok, data | error }, the same JSON the local server returns.
 * It runs in a Web Worker so the page stays responsive while the bot thinks.
 */
import myTeam from '../examples/champions-team.txt';
import oppTeam from '../examples/champions-opp-sheet.txt';
import championsRegulation from '../data/regulations/champions-reg-m-d.json';
import type { Regulation } from '../src/regulation/index.js';
import { createRoutes } from '../src/play/api.js';
import { Game } from '../src/play/game.js';

Game.findRegulation = (system) => (system === 'sp' ? (championsRegulation as unknown as Regulation) : undefined);

const routes = createRoutes({ myTeam, oppTeam, settings: { depth: 2, botStyle: 'best', random: true } });

self.onmessage = (e: MessageEvent<{ id: number; path: string; body?: Record<string, unknown> }>) => {
  const { id, path, body } = e.data;
  try {
    const route = routes[`${body === undefined ? 'GET' : 'POST'} ${path}`];
    if (!route) throw new Error(`Not found: ${path}`);
    (self as unknown as Worker).postMessage({ id, ok: true, data: route(body ?? {}) });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
