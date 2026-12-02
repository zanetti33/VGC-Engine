/**
 * Local web interface to play against the engine.
 *
 *   npm run play -- [my-team] [opp-sheet] [--port 3000] [--depth 2] [--best] [--no-luck]
 *
 * Then open http://localhost:3000. Plain node:http, no extra dependencies.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Game, type GameSettings } from './game.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const port = Number(flag('--port') ?? process.env.PORT ?? 3000);
const depth = Number(flag('--depth') ?? 2);
const takeFlag = (name: string) => {
  const i = args.indexOf(name);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};
const best = takeFlag('--best');
const noLuck = takeFlag('--no-luck');
const [teamFile = join(root, 'examples/champions-team.txt'), oppFile = join(root, 'examples/champions-opp-sheet.txt')] = args;

const defaults = {
  myTeam: readFileSync(teamFile, 'utf8'),
  oppTeam: readFileSync(oppFile, 'utf8'),
  settings: { depth, botStyle: best ? 'best' : 'mix', random: !noLuck } as GameSettings,
};

let game = new Game(defaults.myTeam, defaults.oppTeam, defaults.settings);
const page = () => readFileSync(join(root, 'web', 'play.html'), 'utf8');

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json') {
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 1_000_000) throw new Error('Request too large');
  }
  return data ? JSON.parse(data) : {};
}

const routes: Record<string, (body: Record<string, unknown>) => unknown> = {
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
  'POST /api/turn': (b) => {
    game.playTurn(b.choice as [number, number]);
    return game.view();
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

const server = createServer(async (req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  try {
    if (req.method === 'GET' && (path === '/' || path === '/index.html')) return send(res, 200, page(), 'text/html');
    const route = routes[`${req.method} ${path}`];
    if (!route) return send(res, 404, { error: 'Not found' });
    const body = req.method === 'POST' ? await readJson(req) : {};
    send(res, 200, route(body));
  } catch (e) {
    send(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`VGC engine: play against the bot at http://localhost:${port}`);
  console.log(`  your team: ${teamFile}`);
  console.log(`  opponent:  ${oppFile}  (engine look-ahead depth ${depth})`);
});
