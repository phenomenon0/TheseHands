import { test, expect } from "bun:test";
import { passAtK, wilson, stddev, taskMetrics } from "./score.js";

test("passAtK: all fail → 0, all pass → 1", () => {
  expect(passAtK(10, 0, 3)).toBe(0);
  expect(passAtK(10, 10, 3)).toBe(1);
});

test("passAtK: monotonic in c and matches closed form", () => {
  // n=5, c=1, k=3 → 1 - C(4,3)/C(5,3) = 1 - 4/10 = 0.6
  expect(passAtK(5, 1, 3)).toBeCloseTo(0.6, 6);
  // n=5, c=2, k=3 → 1 - C(3,3)/C(5,3) = 1 - 1/10 = 0.9
  expect(passAtK(5, 2, 3)).toBeCloseTo(0.9, 6);
  // when n-c < k it's guaranteed
  expect(passAtK(5, 4, 3)).toBe(1);
});

test("wilson interval brackets the point estimate and is within [0,1]", () => {
  const [lo, hi] = wilson(7, 10);
  expect(lo).toBeGreaterThanOrEqual(0);
  expect(hi).toBeLessThanOrEqual(1);
  expect(lo).toBeLessThan(0.7);
  expect(hi).toBeGreaterThan(0.7);
});

test("stddev of constant is 0; of mixed is positive", () => {
  expect(stddev([1, 1, 1])).toBe(0);
  expect(stddev([0, 1, 0, 1])).toBeGreaterThan(0);
});

test("taskMetrics: pass^k = SR^k and flaky flag on high variance", () => {
  const m = taskMetrics([true, false, true, false, true], 3); // SR=0.6
  expect(m.sr).toBeCloseTo(0.6, 6);
  expect(m.passPowK).toBeCloseTo(0.216, 6); // 0.6^3
  expect(m.flaky).toBe(true); // SD of {1,0,1,0,1} ≈ 0.49 > 0.3
});

test("taskMetrics: perfect run is non-flaky, pass@k=1", () => {
  const m = taskMetrics([true, true, true, true, true], 3);
  expect(m.sr).toBe(1);
  expect(m.meanScore).toBe(1);
  expect(m.flaky).toBe(false);
  expect(m.passAtK).toBe(1);
  expect(m.passPowK).toBe(1);
});

test("taskMetrics: fractional partial credit — meanScore vs full-solve rate diverge", () => {
  // Partial scores: never a full solve, but real signal.
  const m = taskMetrics([0.5, 0.75, 0.25, 1.0], 3);
  expect(m.meanScore).toBeCloseTo(0.625, 6); // (0.5+0.75+0.25+1)/4
  expect(m.sr).toBeCloseTo(0.25, 6); // one full solve out of 4
  expect(m.nSuccess).toBe(1);
  // pass@3 with n=4, c=1: 1 - C(3,3)/C(4,3) = 1 - 1/4 = 0.75
  expect(m.passAtK).toBeCloseTo(0.75, 6);
  expect(m.passPowK).toBeCloseTo(0.25 ** 3, 6);
});
