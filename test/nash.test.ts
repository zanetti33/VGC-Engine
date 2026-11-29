import { describe, expect, it } from 'vitest';
import { maximin, solveZeroSum } from '../src/search/nash.js';

describe('zero-sum solver', () => {
  it('solves rock-paper-scissors to the uniform mix', () => {
    const sol = solveZeroSum([
      [0, -1, 1],
      [1, 0, -1],
      [-1, 1, 0],
    ]);
    for (const p of [...sol.row, ...sol.col]) expect(p).toBeCloseTo(1 / 3, 1);
    expect(sol.value).toBeCloseTo(0, 2);
  });

  it('finds a dominant pure strategy', () => {
    const sol = solveZeroSum([
      [3, 2],
      [1, 0],
    ]);
    expect(sol.row[0]).toBeGreaterThan(0.99);
    expect(sol.col[1]).toBeGreaterThan(0.99);
    expect(sol.value).toBeCloseTo(2, 1);
  });

  it('maximin picks the best worst case', () => {
    expect(maximin([[5, -10], [1, 1]])).toEqual({ index: 1, value: 1 });
  });
});
