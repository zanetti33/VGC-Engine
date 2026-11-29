export interface MatrixSolution {
  /** Mixed strategy of the row (maximising) player. */
  row: number[];
  /** Mixed strategy of the column (minimising) player. */
  col: number[];
  /** Expected payoff of the equilibrium, row player's view. */
  value: number;
}

/**
 * Approximate Nash equilibrium of a zero-sum matrix game with regret matching+
 * (linear averaging). M[i][j] is the payoff to the row player.
 */
export function solveZeroSum(M: number[][], iterations = 3000): MatrixSolution {
  const n = M.length;
  const m = M[0]?.length ?? 0;
  if (n === 0 || m === 0) return { row: [], col: [], value: 0 };
  const rReg = new Float64Array(n);
  const cReg = new Float64Array(m);
  const rSum = new Float64Array(n);
  const cSum = new Float64Array(m);
  const rStrat = new Float64Array(n);
  const cStrat = new Float64Array(m);
  const normalise = (reg: Float64Array, out: Float64Array) => {
    let total = 0;
    for (let i = 0; i < reg.length; i++) total += Math.max(0, reg[i]);
    for (let i = 0; i < reg.length; i++) out[i] = total > 0 ? Math.max(0, reg[i]) / total : 1 / reg.length;
  };
  const rowVals = new Float64Array(n);
  const colVals = new Float64Array(m);
  for (let t = 1; t <= iterations; t++) {
    normalise(rReg, rStrat);
    normalise(cReg, cStrat);
    rowVals.fill(0);
    colVals.fill(0);
    let ev = 0;
    for (let i = 0; i < n; i++) {
      const Mi = M[i];
      for (let j = 0; j < m; j++) {
        rowVals[i] += Mi[j] * cStrat[j];
        colVals[j] += Mi[j] * rStrat[i];
      }
      ev += rowVals[i] * rStrat[i];
    }
    for (let i = 0; i < n; i++) rReg[i] = Math.max(0, rReg[i] + rowVals[i] - ev);
    for (let j = 0; j < m; j++) cReg[j] = Math.max(0, cReg[j] + ev - colVals[j]);
    for (let i = 0; i < n; i++) rSum[i] += t * rStrat[i];
    for (let j = 0; j < m; j++) cSum[j] += t * cStrat[j];
  }
  const rTot = rSum.reduce((a, b) => a + b, 0);
  const cTot = cSum.reduce((a, b) => a + b, 0);
  const row = Array.from(rSum, (x) => x / rTot);
  const col = Array.from(cSum, (x) => x / cTot);
  let value = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) value += row[i] * M[i][j] * col[j];
  return { row, col, value };
}

/** Row whose worst-case payoff is highest (pure maximin). */
export function maximin(M: number[][]): { index: number; value: number } {
  let best = -Infinity;
  let index = 0;
  M.forEach((r, i) => {
    const worst = Math.min(...r);
    if (worst > best) {
      best = worst;
      index = i;
    }
  });
  return { index, value: best };
}
