/**
 * Seeded parameterization (AndroidWorld's generate_random_params pattern).
 *
 * A task may define `parameterize(rng)` returning a record of values; per run we
 * derive a DETERMINISTIC seed from (taskId, run), generate the params, and
 * substitute `{{key}}` tokens throughout the task's instruction / setup / verify
 * / teardown. Same (taskId, run) → identical params, so runs are reproducible
 * while the agent never sees the same concrete values twice across runs — it
 * can't memorize a fixed answer, and the trace corpus isn't memorizable either.
 */

import type { EvalTask } from "./schema.js";

export interface Rng {
  /** Uniform float in [0,1). */
  next(): number;
  /** Integer in [min, max] inclusive. */
  int(min: number, max: number): number;
  /** Pick a uniformly-random element. */
  pick<T>(arr: readonly T[]): T;
}

/** mulberry32 — tiny, fast, deterministic PRNG. */
export function makeRng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)]!,
  };
}

/** Deterministic per-run seed from the task id + run index (FNV-1a + mix). */
export function seedFor(taskId: string, run: number): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < taskId.length; i++) {
    h ^= taskId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h ^ Math.imul(run + 1, 2654435761)) >>> 0;
}

export type Params = Record<string, string | number>;

/** Recursively replace `{{key}}` tokens in every string within `v`. */
function substDeep<T>(v: T, params: Params): T {
  if (typeof v === "string") {
    return v.replace(/\{\{(\w+)\}\}/g, (_m, k: string) =>
      k in params ? String(params[k]) : `{{${k}}}`,
    ) as unknown as T;
  }
  if (Array.isArray(v)) return v.map((x) => substDeep(x, params)) as unknown as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k] = substDeep(val, params);
    return out as T;
  }
  return v;
}

/** Produce a concrete task instance with all `{{key}}` tokens substituted. */
export function instantiate(task: EvalTask, params: Params): EvalTask {
  return {
    ...task,
    instruction: substDeep(task.instruction, params),
    setup: task.setup ? substDeep(task.setup, params) : undefined,
    postconfig: task.postconfig ? substDeep(task.postconfig, params) : undefined,
    verify: substDeep(task.verify, params),
    teardown: task.teardown ? substDeep(task.teardown, params) : undefined,
  };
}
