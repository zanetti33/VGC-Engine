import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { completeTeam } from '../src/arena/match.js';
import { seededRng } from '../src/battle/random.js';
import { ShowdownBattle } from '../src/showdown/referee.js';
import { applyStatSystem } from '../src/format.js';
import { parseTeamRaw } from '../src/parse/index.js';
import { encode, INPUT_SIZE, mirror } from '../src/nn/encode.js';
import { Mlp } from '../src/nn/mlp.js';

const load = (f: string) => completeTeam(applyStatSystem(parseTeamRaw(readFileSync(f, 'utf8')), 'sp').team, 'sp');

describe('value network', () => {
  it('encodes a board to a fixed-size vector, and the mirror swaps the two sides', () => {
    const a = load('examples/champions-team.txt').slice(0, 4);
    const b = load('examples/champions-opp-sheet.txt').slice(0, 4);
    const s = ShowdownBattle.create([a, b], 'sp', 3).state;
    const x = encode(s);
    const y = encode(mirror(s));
    expect(x.length).toBe(INPUT_SIZE);
    expect(x.every(Number.isFinite)).toBe(true);
    // Global differences flip sign under the mirror.
    expect(y[INPUT_SIZE - 6]).toBeCloseTo(-x[INPUT_SIZE - 6], 6);
    expect(y[INPUT_SIZE - 5]).toBeCloseTo(-x[INPUT_SIZE - 5], 6);
  });

  it('the MLP learns a simple non-linear target', () => {
    const rng = seededRng(1);
    const xs = Array.from({ length: 600 }, () => [rng() * 2 - 1, rng() * 2 - 1]);
    const ys = xs.map(([a, b]) => Math.tanh(2 * a * b));
    const net = Mlp.create([2, 16, 1], rng);
    net.fitNormalisation(xs);
    const before = net.loss(xs, ys);
    net.train(xs, ys, { epochs: 60, lr: 0.01, rng, valid: { xs, ys } });
    expect(net.loss(xs, ys)).toBeLessThan(before / 4);
  });
});
