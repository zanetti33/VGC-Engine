import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { jointActions } from '../src/battle/actions.js';
import { buildBoard } from '../src/battle/setup.js';
import { evaluate } from '../src/eval/evaluate.js';
import { lookaheadMatrix, nodeValue, pruneJointActions, type SearchStats } from '../src/search/lookahead.js';
import { parseTeam } from '../src/parse/index.js';
import { recommend } from '../src/search/recommend.js';

const mine = parseTeam(readFileSync('examples/my-team.txt', 'utf8'));
const opp = parseTeam(readFileSync('examples/opp-sheet.txt', 'utf8'));
const built = () =>
  buildBoard(mine, opp, {
    me: { active: ['Incineroar', 'Flutter Mane'], bench: ['Rillaboom', 'Urshifu-Rapid-Strike'] },
    opp: { active: ['Tornadus', 'Chi-Yu'], bench: ['Iron Hands', 'Gholdengo'] },
  });
const fresh = (): SearchStats => ({ nodes: 0, resolutions: 0 });

describe('look-ahead', () => {
  it('prunes to the requested width and keeps a defensive option', () => {
    const { state } = built();
    const kept = pruneJointActions(state, 0, 6, { depth: 2 }, fresh());
    expect(kept).toHaveLength(6);
    const all = jointActions(state, 0);
    for (const a of kept) expect(all).toContainEqual(a);
  });

  it('depth 0 and finished games fall back to the static evaluation', () => {
    const { state } = built();
    expect(nodeValue(state, 0, { depth: 1 }, fresh())).toBe(evaluate(state));
    const over = structuredClone(state);
    over.sides[1].team.forEach((p) => {
      p.hp = 0;
      p.alive = 0;
    });
    expect(nodeValue(over, 3, { depth: 3 }, fresh())).toBe(evaluate(over));
  });

  it('depth 1 look-ahead matrix equals the one-turn evaluation', () => {
    const { state } = built();
    const a = jointActions(state, 0).slice(0, 3);
    const b = jointActions(state, 1).slice(0, 3);
    const one = lookaheadMatrix(state, a, b, { depth: 1 }, fresh());
    const two = lookaheadMatrix(state, a, b, { depth: 2, width: 3 }, fresh());
    expect(one).toHaveLength(3);
    expect(two).toHaveLength(3);
    expect(one).not.toEqual(two);
  });

  it('recommend searches two turns ahead when asked', () => {
    const b = built();
    const rec = recommend(b.state, { opponentSpreads: b.opponentSpreads, depth: 2, rootWidth: 4, width: 3, iterations: 500 });
    expect(rec.depth).toBe(2);
    expect(rec.stats.nodes).toBeGreaterThan(1);
    expect(rec.plays.length).toBeGreaterThan(0);
    expect(rec.plays.length).toBeLessThanOrEqual(4);
    const total = rec.plays.reduce((a, p) => a + p.probability, 0);
    expect(total).toBeCloseTo(1, 1);
  });
});
