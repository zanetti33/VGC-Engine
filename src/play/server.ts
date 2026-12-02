/**
 * Local web interface to play against the engine.
 *
 *   npm run play -- [my-team] [opp-sheet] [--port 3000] [--depth 2] [--mix] [--no-luck]
 *
 * The bot always plays its best move unless --mix asks it to sample from its mixed strategy
 * (--best is still accepted and is the default).
 *
 * Then open http://localhost:3000. Plain node:http, no extra dependencies.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoutes, type Defaults } from './api.js';
import type { GameSettings } from './game.js';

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
takeFlag('--best');
const mix = takeFlag('--mix');
const noLuck = takeFlag('--no-luck');
const [teamFile = join(root, 'examples/champions-team.txt'), oppFile = join(root, 'examples/champions-opp-sheet.txt')] = args;

const defaults: Defaults = {
  myTeam: readFileSync(teamFile, 'utf8'),
  oppTeam: readFileSync(oppFile, 'utf8'),
  settings: { depth, botStyle: mix ? 'mix' : 'best', random: !noLuck } satisfies GameSettings,
};

const routes = createRoutes(defaults);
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
