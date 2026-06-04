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
  nSuccess: number;
  sr: number;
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

export function taskMetrics(outcomes: boolean[], k = 3): TaskMetrics {
  const n = outcomes.length;
  const scores: number[] = outcomes.map((o) => (o ? 1 : 0));
  const c = scores.reduce((a, b) => a + b, 0);
  const sr = n ? c / n : 0;
  const sd = stddev(scores);
  return {
    nRuns: n,
    nSuccess: c,
    sr,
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
