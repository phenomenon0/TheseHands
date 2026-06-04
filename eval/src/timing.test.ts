import { test, expect } from "bun:test";
import { buildTiming } from "./timing.js";
import type { TaskRunResult, RunRecord } from "./runner.js";
import type { EvalTask } from "./schema.js";

function rec(over: Partial<RunRecord>): RunRecord {
  return {
    run: 1,
    score: 1,
    pass: true,
    agentStatus: "finished",
    steps: 2,
    durationMs: 10000,
    modelMs: 4000,
    toolMs: 6000,
    toolTimings: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    checks: [],
    claimedSuccess: true,
    ...over,
  };
}

const task = (id: string): EvalTask => ({
  id,
  instruction: "x",
  category: "file_operations",
  difficulty: 1,
  apps: [],
  verify: [],
});

test("buildTiming: per-tool p50/p95 + over-budget flag + error rate", () => {
  const records: RunRecord[] = [
    rec({
      toolTimings: [
        { tool: "native_locate", ms: 5000, ok: false }, // timeout
        { tool: "native_locate", ms: 4800, ok: false },
        { tool: "native_tree", ms: 300, ok: true },
        { tool: "native_click", ms: 120, ok: true },
      ],
    }),
    rec({
      toolTimings: [
        { tool: "native_locate", ms: 200, ok: true },
        { tool: "native_tree", ms: 350, ok: true },
      ],
    }),
  ];
  const results: TaskRunResult[] = [{ task: task("t1"), records }];
  const summary = buildTiming(results, 2000);

  const locate = summary.tools.find((x) => x.tool === "native_locate")!;
  expect(locate.n).toBe(3);
  expect(locate.max).toBe(5000);
  expect(locate.p95).toBeGreaterThan(2000);
  expect(locate.overBudget).toBe(true);
  expect(locate.errPct).toBeCloseTo(2 / 3, 5); // 2 of 3 timed out

  const tree = summary.tools.find((x) => x.tool === "native_tree")!;
  expect(tree.overBudget).toBe(false);

  // slowest first
  expect(summary.tools[0]!.tool).toBe("native_locate");
});

test("buildTiming: model vs hands split", () => {
  const results: TaskRunResult[] = [
    { task: task("t1"), records: [rec({ modelMs: 4000, toolMs: 6000, durationMs: 10000 })] },
  ];
  const t = buildTiming(results);
  expect(t.meanModelMs).toBe(4000);
  expect(t.meanToolMs).toBe(6000);
  expect(t.modelPct).toBeCloseTo(0.4, 5);
  expect(t.toolPct).toBeCloseTo(0.6, 5);
});

test("buildTiming: excludes invalid/error runs", () => {
  const results: TaskRunResult[] = [
    {
      task: task("t1"),
      records: [
        rec({ durationMs: 8000 }),
        rec({ invalid: "pre-solved", durationMs: 999999, agentStatus: "error" }),
      ],
    },
  ];
  const t = buildTiming(results);
  expect(t.meanRunMs).toBe(8000); // the invalid run is ignored
});
