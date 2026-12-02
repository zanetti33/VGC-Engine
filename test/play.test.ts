import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Game } from '../src/play/game.js';

const team = readFileSync('examples/champions-team.txt', 'utf8');
const opp = readFileSync('examples/champions-opp-sheet.txt', 'utf8');

/** Deterministic random source so the test does not flake. */
function seeded(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

describe('play against the engine', () => {
  it('runs a full game from team preview to the end', () => {
    const g = new Game(team, opp, { depth: 1 }, seeded(7));
    expect(g.phase).toBe('preview');
    expect(() => g.start([0, 1, 2])).toThrow();
    g.start([0, 1, 2, 3]);
    expect(g.phase).toBe('turn');
    const v = g.view() as { sides: { team: unknown[] }[]; options: unknown[][] };
    expect(v.sides[0].team).toHaveLength(4);
    expect(v.sides[1].team).toHaveLength(4);
    expect(v.options[0].length).toBeGreaterThan(0);

    for (let i = 0; i < 40 && g.phase !== 'over'; i++) {
      if (g.phase === 'pivot') {
        g.choosePivot((g.view() as { pivot: { bench: number[] } }).pivot.bench[0]);
        continue;
      }
      if (g.phase === 'replace') {
        const r = (g.view() as { replace: { count: number; bench: number[] } }).replace;
        g.replace(r.bench.slice(0, r.count));
        continue;
      }
      // Follow the engine's own advice for my side: the first attacking option of each slot.
      const opts = (g.view() as { options: { id: number; kind: string }[][] }).options;
      const pick = opts.map((o) => (o.find((x) => x.kind === 'move') ?? o[0])?.id ?? 0) as [number, number];
      try {
        g.playTurn(pick);
      } catch {
        g.playTurn([pick[0], 0]);
      }
    }
    expect(g.history.length).toBeGreaterThan(0);
    expect(g.history[0].log.length).toBeGreaterThan(0);
  }, 60_000);

  it('undoes a turn', () => {
    const g = new Game(team, opp, { depth: 1 }, seeded(1));
    g.start([0, 1, 2, 3]);
    const before = JSON.stringify(g.view());
    g.playTurn([0, 0]);
    expect(g.history).toHaveLength(1);
    g.undo();
    expect(g.history).toHaveLength(0);
    expect(JSON.stringify(g.view())).toBe(before);
  }, 30_000);

  it('gives a hint for the current turn', () => {
    const g = new Game(team, opp, { depth: 1 }, seeded(3));
    g.start([0, 1, 2, 3]);
    const h = g.hint();
    expect(h.plays.length).toBeGreaterThan(0);
    expect(h.plays[0].text).toHaveLength(2);
  }, 30_000);
});

describe('a bot team with full spreads', () => {
  // The bot's sheet with Stat Points: they are used in the battle but never shown to the player.
  const fullOpp = readFileSync('examples/champions-team.txt', 'utf8');

  it('plays with the given spreads and keeps them hidden', () => {
    const g = new Game(team, fullOpp, { depth: 1, botStyle: 'best' }, seeded(2));
    g.start([0, 1, 2, 3]);
    const bot = g.state!.sides[1].team;
    for (const p of bot) {
      expect(p.spreadLabel).toBe('known');
      // Same Pokémon, same set on both sides: identical stats.
      const mineSame = g.state!.sides[0].team.find((m) => m.set.species === p.set.species);
      if (mineSame) expect(p.stats).toEqual(mineSame.stats);
    }
    const v = g.view() as { oppTeam: { spread?: unknown }[]; sides: { team: { stats?: unknown }[] }[] };
    expect(v.oppTeam.every((m) => m.spread === undefined)).toBe(true);
    expect(v.sides[1].team.every((m) => m.stats === undefined)).toBe(true);
    const h = g.hint();
    expect(h.plays.length).toBeGreaterThan(0);
    g.playTurn([0, 0]);
    expect(g.history).toHaveLength(1);
  }, 60_000);
});

describe('pivot moves in a game', () => {
  // No Protect on the bot's side, so Parting Shot lands.
  const noProtect = `Garchomp @ Choice Scarf
Ability: Rough Skin
Jolly Nature
- Earthquake
- Dragon Claw
- Rock Slide
- Stomping Tantrum

Kingambit @ Black Glasses
Ability: Defiant
Adamant Nature
- Kowtow Cleave
- Sucker Punch
- Iron Head
- Low Kick

Whimsicott @ Focus Sash
Ability: Prankster
Timid Nature
- Tailwind
- Moonblast
- Encore
- Helping Hand

Incineroar @ Sitrus Berry
Ability: Intimidate
Careful Nature
- Flare Blitz
- Throat Chop
- Knock Off
- Will-O-Wisp
`;

  it('asks for the replacement when Parting Shot takes effect, then continues the turn', () => {
    const g = new Game(team, noProtect, { depth: 1, botStyle: 'mix' }, seeded(4));
    // Grimmsnarl (Prankster Parting Shot) and Charizard lead; Venusaur and Runerigus in the back.
    g.start([3, 1, 2, 0]);
    g.prepare();
    const v = g.view() as { options: { id: number; label: string; move?: string }[][] };
    const ps = v.options[0].filter((o) => o.move === 'Parting Shot');
    // One option per target, no pre-chosen replacement.
    expect(ps.length).toBe(2);
    expect(ps.every((o) => !o.label.includes('then'))).toBe(true);
    const protect = v.options[1].find((o) => o.move === 'Protect')!;
    // The bot may Protect the target; try again (undo) until Parting Shot lands.
    for (let attempt = 0; attempt < 20; attempt++) {
      g.playTurn([ps[attempt % 2].id, protect.id]);
      if (g.phase !== 'pivot') {
        g.undo();
        continue;
      }
      const pv = (g.view() as { pivot: { bench: number[]; log: string[]; name: string } }).pivot;
      expect(pv.name).toBe('Grimmsnarl');
      // The engine's advice comes from a search on the board at that moment.
      const hint = g.pivotHint();
      expect(hint.map((o) => o.to).sort()).toEqual([...pv.bench].sort());
      expect(hint[0].value).toBeGreaterThanOrEqual(hint[hint.length - 1].value);
      expect(pv.log.some((l) => l.startsWith('Grimmsnarl uses Parting Shot'))).toBe(true);
      const chosen = pv.bench[pv.bench.length - 1];
      g.choosePivot(chosen);
      expect(g.phase).not.toBe('pivot');
      const turn = g.history[g.history.length - 1];
      // Everything before the question happened exactly the same way.
      expect(turn.log.slice(0, pv.log.length)).toEqual(pv.log);
      const comes = turn.log.findIndex((l) => l.includes('comes in'));
      expect(comes).toBeGreaterThanOrEqual(0);
      // After the switch, nothing hits Grimmsnarl any more.
      expect(turn.log.slice(comes + 1).some((l) => l.includes('→ Grimmsnarl'))).toBe(false);
      if (g.phase === 'turn') expect(g.state!.sides[0].active[0]).toBe(chosen);
      return;
    }
    throw new Error('Parting Shot never took effect');
  }, 60_000);
});

describe('replacement hint', () => {
  it('suggests who to send in after a knockout', () => {
    const g = new Game(team, opp, { depth: 1, botStyle: 'best' }, seeded(11));
    g.start([0, 1, 2, 3]);
    expect(() => g.replaceHint()).toThrow();
    for (let i = 0; i < 40 && g.phase !== 'replace' && g.phase !== 'over'; i++) {
      if (g.phase === 'pivot') {
        g.choosePivot((g.view() as { pivot: { bench: number[] } }).pivot.bench[0]);
        continue;
      }
      const opts = (g.view() as { options: { id: number; kind: string }[][] }).options;
      const pick = opts.map((o) => (o.find((x) => x.kind === 'move') ?? o[0])?.id ?? 0) as [number, number];
      try {
        g.playTurn(pick);
      } catch {
        g.playTurn([pick[0], 0]);
      }
    }
    expect(g.phase).toBe('replace');
    const r = (g.view() as { replace: { count: number; bench: number[] } }).replace;
    const h = g.replaceHint();
    expect(h.plays.length).toBeGreaterThan(0);
    expect(h.plays[0].choice).toHaveLength(r.count);
    expect(h.plays[0].choice.every((i) => r.bench.includes(i))).toBe(true);
    expect(h.plays.reduce((a, p) => a + p.probability, 0)).toBeLessThanOrEqual(1.0001);
    // The suggestion is a valid replacement.
    g.replace(h.plays[0].choice);
    expect(g.phase).not.toBe('replace');
  }, 60_000);
});

describe('team preview hint', () => {
  it('ignores the bot\'s hidden spreads', () => {
    const full = readFileSync('examples/champions-team.txt', 'utf8');
    const stripped = full.replace(/^EVs:.*\n/gm, '');
    const a = new Game(team, full, { depth: 1 }, seeded(1)).previewAdvice();
    const b = new Game(team, stripped, { depth: 1 }, seeded(1)).previewAdvice();
    expect(a.bring).toEqual(b.bring);
    expect(a.leads.map((l) => l.probability)).toEqual(b.leads.map((l) => l.probability));
  }, 60_000);
});
