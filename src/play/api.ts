/**
 * The play interface's API, shared by the local server (server.ts) and the in-browser engine used by
 * the static GitHub Pages build (worker.ts). Each route takes a JSON body and returns JSON.
 */
import { Game, type GameSettings } from './game.js';

export interface Defaults {
  myTeam: string;
  oppTeam: string;
  settings: GameSettings;
}

export type Routes = Record<string, (body: Record<string, unknown>) => unknown>;

export function createRoutes(defaults: Defaults): Routes {
  let game = new Game(defaults.myTeam, defaults.oppTeam, defaults.settings);
  return {
    'GET /api/state': () => game.view(),
    'GET /api/defaults': () => defaults,
    'POST /api/new': (b) => {
      const settings: Partial<GameSettings> = {};
      if (b.depth !== undefined) settings.depth = Math.max(1, Math.min(3, Number(b.depth)));
      if (b.botStyle === 'best' || b.botStyle === 'mix') settings.botStyle = b.botStyle;
      if (typeof b.random === 'boolean') settings.random = b.random;
      game = new Game(String(b.myTeam ?? defaults.myTeam), String(b.oppTeam ?? defaults.oppTeam), { ...defaults.settings, ...settings });
      return game.view();
    },
    'GET /api/preview-hint': () => {
      const pv = game.previewAdvice();
      return { leads: pv.leads.slice(0, 5), bring: pv.bring, bringNames: pv.bringNames, matchups: pv.matchups };
    },
    'POST /api/start': (b) => {
      game.start((b.bring as number[]) ?? []);
      return game.view();
    },
    'GET /api/hint': () => game.hint(),
    'GET /api/replace-hint': () => game.replaceHint(),
    'GET /api/pivot-hint': () => game.pivotHint(),
    'POST /api/turn': (b) => {
      game.playTurn(b.choice as [number, number]);
      return game.view();
    },
    'POST /api/pivot': (b) => {
      game.choosePivot(Number(b.choice));
      return game.view();
    },
    // The engine's next decision never depends on the player's, so the page asks for it to be worked
    // out while the player is still choosing.
    'POST /api/think': () => {
      game.prepare();
      return { ok: true };
    },
    'POST /api/replace': (b) => {
      game.replace((b.choice as number[]) ?? []);
      return game.view();
    },
    'POST /api/undo': () => {
      game.undo();
      return game.view();
    },
  };
}
