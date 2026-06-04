/**
 * Scoring — multi-run variance metrics for stochastic agents.
 *
 *  - SR        success rate (mean of binary outcomes)
 *  - SD        standard deviation across runs
 *  - pass@k    unbiased estimator (Chen et al., HumanEval) — capability ceiling
 *  - pass^k    SR^k — probability all k consecutive runs succeed (reliability)
 *  - CI95      Wilson score interval on the binary outcomes
 *
 * Single-run numbers are unreliable (runs diverge early); default to N≥5 dev,
 * N≥10 release, and flag any task with SD>0.3 as non-deterministic.
 */

export interface TaskMetrics {
  nRuns: number;
  /** Number of FULL solves (score === 1). */
  nSuccess: number;
  /** Full-solve rate (binary score===1) — used for pass@k / pass^k. */
  sr: number;
  /** Mean partial-credit score in [0,1] — the fractional signal. */
  meanScore: number;
  /** Standard deviation of the per-run fractional scores. */
  sd: number;
  passAtK: number;
  passPowK: number;
  ci95: [number, number];
  k: number;
  flaky: boolean;
}

function combination(n: number, r: number): number {
  if (r < 0 || r > n) return 0;
  r = Math.min(r, n - r);
  let num = 1;
  let den = 1;
  for (let i = 0; i < r; i++) {
    num *= n - i;
    den *= i + 1;
  }
  return num / den;
}

/** pass@k = 1 - C(n-c, k) / C(n, k). */
export function passAtK(n: number, c: number, k: number): number {
  if (c <= 0) return 0;
  if (n - c < k) return 1;
  return 1 - combination(n - c, k) / combination(n, k);
}

/** Wilson score interval for a binomial proportion. */
export function wilson(c: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 0];
  const p = c / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return [Math.max(0, (center - margin) / denom), Math.min(1, (center + margin) / denom)];
}

export function stddev(xs: number[]): number {
  const n = xs.length;
  if (n < 2) return 0;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const variance = xs.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n;
  return Math.sqrt(variance);
}

/**
 * @param scores per-run fractional scores in [0,1] (booleans accepted as 1/0).
 * Full-solve metrics (pass@k, pass^k, CI, SR) use the binary score===1 count;
 * meanScore is the average fractional partial credit.
 */
export function taskMetrics(scores: Array<number | boolean>, k = 3): TaskMetrics {
  const xs: number[] = scores.map((s) => (typeof s === "boolean" ? (s ? 1 : 0) : s));
  const n = xs.length;
  const meanScore = n ? xs.reduce((a, b) => a + b, 0) / n : 0;
  const c = xs.filter((s) => s >= 1).length; // full solves
  const sr = n ? c / n : 0;
  const sd = stddev(xs);
  return {
    nRuns: n,
    nSuccess: c,
    sr,
    meanScore,
    sd,
    passAtK: passAtK(n, c, k),
    passPowK: Math.pow(sr, k),
    ci95: wilson(c, n),
    k,
    flaky: sd > 0.3,
  };
}

export function pct(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}
