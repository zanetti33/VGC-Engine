/**
 * A small fully connected network (tanh hidden layers, tanh output in [-1, 1]) with training by
 * Adam on mean squared error. Plain TypeScript, no dependencies: small enough to train on a CPU in
 * minutes and to evaluate thousands of positions per second inside the search.
 */
export interface MlpWeights {
  sizes: number[];
  /** Per layer: weights[out][in] flattened row-major, then biases. */
  w: number[][];
  b: number[][];
  /** Input normalisation (mean, std per input). */
  mean: number[];
  std: number[];
  /** Linear output (a logit) instead of tanh. */
  linearOut?: boolean;
}

function randn(rng: () => number) {
  const u = Math.max(1e-12, rng());
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export class Mlp {
  constructor(public p: MlpWeights) {}

  static create(sizes: number[], rng: () => number): Mlp {
    const w: number[][] = [];
    const b: number[][] = [];
    for (let l = 0; l + 1 < sizes.length; l++) {
      const fanIn = sizes[l];
      const scale = Math.sqrt(1 / fanIn);
      w.push(Array.from({ length: sizes[l + 1] * fanIn }, () => randn(rng) * scale));
      b.push(new Array(sizes[l + 1]).fill(0));
    }
    return new Mlp({ sizes, w, b, mean: new Array(sizes[0]).fill(0), std: new Array(sizes[0]).fill(1) });
  }

  /** Forward pass; returns every layer's activations (input normalised first). */
  private forwardAll(x: ArrayLike<number>): Float64Array[] {
    const { sizes, w, b, mean, std } = this.p;
    const acts: Float64Array[] = [];
    const a0 = new Float64Array(sizes[0]);
    for (let i = 0; i < sizes[0]; i++) a0[i] = (x[i] - mean[i]) / std[i];
    acts.push(a0);
    for (let l = 0; l + 1 < sizes.length; l++) {
      const inp = acts[l];
      const n = sizes[l + 1];
      const m = sizes[l];
      const out = new Float64Array(n);
      const W = w[l];
      for (let j = 0; j < n; j++) {
        let z = b[l][j];
        const off = j * m;
        for (let i = 0; i < m; i++) z += W[off + i] * inp[i];
        out[j] = l + 2 === sizes.length && this.p.linearOut ? z : Math.tanh(z);
      }
      acts.push(out);
    }
    return acts;
  }

  predict(x: ArrayLike<number>): number {
    const acts = this.forwardAll(x);
    return acts[acts.length - 1][0];
  }

  /** Set the input normalisation from training data. */
  fitNormalisation(xs: ArrayLike<number>[]) {
    const n = this.p.sizes[0];
    const mean = new Array(n).fill(0);
    const sq = new Array(n).fill(0);
    for (const x of xs) for (let i = 0; i < n; i++) mean[i] += x[i];
    for (let i = 0; i < n; i++) mean[i] /= xs.length;
    for (const x of xs) for (let i = 0; i < n; i++) sq[i] += (x[i] - mean[i]) ** 2;
    this.p.mean = mean;
    this.p.std = sq.map((v) => Math.sqrt(v / xs.length) || 1);
  }

  /**
   * Train with Adam on mean squared error. Returns the loss per epoch on `valid` (if given),
   * keeping the weights of the best epoch.
   */
  train(
    xs: ArrayLike<number>[],
    ys: number[],
    opts: { epochs?: number; batch?: number; lr?: number; l2?: number; rng: () => number; valid?: { xs: ArrayLike<number>[]; ys: number[] }; log?: (s: string) => void },
  ): number[] {
    const { sizes, w, b } = this.p;
    const L = sizes.length - 1;
    const lr = opts.lr ?? 1e-3;
    const l2 = opts.l2 ?? 1e-5;
    const batch = opts.batch ?? 64;
    const m1w = w.map((x) => new Float64Array(x.length));
    const m2w = w.map((x) => new Float64Array(x.length));
    const m1b = b.map((x) => new Float64Array(x.length));
    const m2b = b.map((x) => new Float64Array(x.length));
    let step = 0;
    const history: number[] = [];
    let best = Infinity;
    let bestWeights = JSON.stringify({ w, b });
    const idx = xs.map((_, i) => i);
    for (let epoch = 0; epoch < (opts.epochs ?? 30); epoch++) {
      for (let i = idx.length - 1; i > 0; i--) {
        const j = Math.floor(opts.rng() * (i + 1));
        [idx[i], idx[j]] = [idx[j], idx[i]];
      }
      for (let start = 0; start < idx.length; start += batch) {
        const gw = w.map((x) => new Float64Array(x.length));
        const gb = b.map((x) => new Float64Array(x.length));
        const end = Math.min(idx.length, start + batch);
        for (let k = start; k < end; k++) {
          const acts = this.forwardAll(xs[idx[k]]);
          // dL/dz for the output (MSE through tanh).
          let delta = new Float64Array(1);
          const out = acts[L][0];
          delta[0] = 2 * (out - ys[idx[k]]) * (this.p.linearOut ? 1 : 1 - out * out);
          for (let l = L - 1; l >= 0; l--) {
            const inp = acts[l];
            const m = sizes[l];
            const n = sizes[l + 1];
            const prev = new Float64Array(m);
            for (let j = 0; j < n; j++) {
              const dj = delta[j];
              if (dj === 0) continue;
              gb[l][j] += dj;
              const off = j * m;
              for (let i = 0; i < m; i++) {
                gw[l][off + i] += dj * inp[i];
                prev[i] += dj * w[l][off + i];
              }
            }
            if (l > 0) for (let i = 0; i < m; i++) prev[i] *= 1 - inp[i] * inp[i];
            delta = prev;
          }
        }
        step++;
        const bs = end - start;
        const b1 = 0.9;
        const b2 = 0.999;
        const c1 = 1 - b1 ** step;
        const c2 = 1 - b2 ** step;
        for (let l = 0; l < L; l++) {
          for (let i = 0; i < w[l].length; i++) {
            const g = gw[l][i] / bs + l2 * w[l][i];
            m1w[l][i] = b1 * m1w[l][i] + (1 - b1) * g;
            m2w[l][i] = b2 * m2w[l][i] + (1 - b2) * g * g;
            w[l][i] -= (lr * (m1w[l][i] / c1)) / (Math.sqrt(m2w[l][i] / c2) + 1e-8);
          }
          for (let i = 0; i < b[l].length; i++) {
            const g = gb[l][i] / bs;
            m1b[l][i] = b1 * m1b[l][i] + (1 - b1) * g;
            m2b[l][i] = b2 * m2b[l][i] + (1 - b2) * g * g;
            b[l][i] -= (lr * (m1b[l][i] / c1)) / (Math.sqrt(m2b[l][i] / c2) + 1e-8);
          }
        }
      }
      if (opts.valid) {
        const loss = this.loss(opts.valid.xs, opts.valid.ys);
        history.push(loss);
        opts.log?.(`epoch ${epoch + 1}: validation MSE ${loss.toFixed(4)}`);
        if (loss < best) {
          best = loss;
          bestWeights = JSON.stringify({ w, b });
        }
      }
    }
    if (opts.valid) {
      const saved = JSON.parse(bestWeights) as { w: number[][]; b: number[][] };
      this.p.w = saved.w;
      this.p.b = saved.b;
    }
    return history;
  }

  /**
   * Train a scorer: each group is a set of candidates with a target distribution; the network's
   * outputs (linear logits) go through a softmax per group and the loss is the cross-entropy.
   */
  trainGroups(
    groups: { xs: ArrayLike<number>[]; t: number[] }[],
    opts: { epochs?: number; lr?: number; l2?: number; batch?: number; rng: () => number; valid?: { xs: ArrayLike<number>[]; t: number[] }[]; log?: (s: string) => void },
  ): void {
    const { sizes, w, b } = this.p;
    const L = sizes.length - 1;
    const lr = opts.lr ?? 1e-3;
    const l2 = opts.l2 ?? 1e-5;
    const batch = opts.batch ?? 16;
    const m1w = w.map((x) => new Float64Array(x.length));
    const m2w = w.map((x) => new Float64Array(x.length));
    const m1b = b.map((x) => new Float64Array(x.length));
    const m2b = b.map((x) => new Float64Array(x.length));
    let step = 0;
    let best = Infinity;
    let bestWeights = JSON.stringify({ w, b });
    const idx = groups.map((_, i) => i);
    for (let epoch = 0; epoch < (opts.epochs ?? 20); epoch++) {
      for (let i = idx.length - 1; i > 0; i--) {
        const j = Math.floor(opts.rng() * (i + 1));
        [idx[i], idx[j]] = [idx[j], idx[i]];
      }
      for (let start = 0; start < idx.length; start += batch) {
        const gw = w.map((x) => new Float64Array(x.length));
        const gb = b.map((x) => new Float64Array(x.length));
        const end = Math.min(idx.length, start + batch);
        for (let k = start; k < end; k++) {
          const g = groups[idx[k]];
          const all = g.xs.map((x) => this.forwardAll(x));
          const logits = all.map((a) => a[L][0]);
          const mx = Math.max(...logits);
          const ex = logits.map((z) => Math.exp(z - mx));
          const sum = ex.reduce((a, c) => a + c, 0);
          all.forEach((acts, c) => {
            let delta = new Float64Array([ex[c] / sum - g.t[c]]);
            for (let l = L - 1; l >= 0; l--) {
              const inp = acts[l];
              const m = sizes[l];
              const n = sizes[l + 1];
              const prev = new Float64Array(m);
              for (let j = 0; j < n; j++) {
                const dj = delta[j];
                if (dj === 0) continue;
                gb[l][j] += dj;
                const off = j * m;
                for (let i = 0; i < m; i++) {
                  gw[l][off + i] += dj * inp[i];
                  prev[i] += dj * w[l][off + i];
                }
              }
              if (l > 0) for (let i = 0; i < m; i++) prev[i] *= 1 - inp[i] * inp[i];
              delta = prev;
            }
          });
        }
        step++;
        const bs = end - start;
        const c1 = 1 - 0.9 ** step;
        const c2 = 1 - 0.999 ** step;
        for (let l = 0; l < L; l++) {
          for (let i = 0; i < w[l].length; i++) {
            const g = gw[l][i] / bs + l2 * w[l][i];
            m1w[l][i] = 0.9 * m1w[l][i] + 0.1 * g;
            m2w[l][i] = 0.999 * m2w[l][i] + 0.001 * g * g;
            w[l][i] -= (lr * (m1w[l][i] / c1)) / (Math.sqrt(m2w[l][i] / c2) + 1e-8);
          }
          for (let i = 0; i < b[l].length; i++) {
            const g = gb[l][i] / bs;
            m1b[l][i] = 0.9 * m1b[l][i] + 0.1 * g;
            m2b[l][i] = 0.999 * m2b[l][i] + 0.001 * g * g;
            b[l][i] -= (lr * (m1b[l][i] / c1)) / (Math.sqrt(m2b[l][i] / c2) + 1e-8);
          }
        }
      }
      if (opts.valid) {
        const loss = this.groupLoss(opts.valid);
        opts.log?.(`epoch ${epoch + 1}: validation cross-entropy ${loss.toFixed(4)}`);
        if (loss < best) {
          best = loss;
          bestWeights = JSON.stringify({ w, b });
        }
      }
    }
    if (opts.valid) {
      const saved = JSON.parse(bestWeights) as { w: number[][]; b: number[][] };
      this.p.w = saved.w;
      this.p.b = saved.b;
    }
  }

  groupLoss(groups: { xs: ArrayLike<number>[]; t: number[] }[]): number {
    let s = 0;
    for (const g of groups) {
      const z = g.xs.map((x) => this.predict(x));
      const mx = Math.max(...z);
      const lse = mx + Math.log(z.reduce((a, c) => a + Math.exp(c - mx), 0));
      for (let c = 0; c < z.length; c++) if (g.t[c] > 0) s -= g.t[c] * (z[c] - lse);
    }
    return s / groups.length;
  }

  loss(xs: ArrayLike<number>[], ys: number[]): number {
    let s = 0;
    for (let i = 0; i < xs.length; i++) s += (this.predict(xs[i]) - ys[i]) ** 2;
    return s / xs.length;
  }

  toJSON(): MlpWeights {
    return this.p;
  }
}
