/**
 * Time eval — latency is a first-class measure of "working". A computer-use
 * agent that takes minutes per simple task isn't usable, and the per-tool
 * breakdown quantifies the breakage map (e.g. native_locate timeouts).
 *
 * Aggregates, across every run:
 *   - per-tool latency: n, p50, p95, max, error/timeout rate
 *   - per-run split: model time vs. hands (tool) time vs. total
 *   - per-task mean wall-clock
 * and flags tools whose p95 exceeds a latency budget.
 */

import type { TaskRunResult } from "./runner.js";

export interface ToolLatency {
  tool: string;
  n: number;
  p50: number;
  p95: number;
  max: number;
  errPct: number;
  overBudget: boolean;
}

export interface TaskTiming {
  id: string;
  meanRunMs: number;
  meanModelMs: number;
  meanToolMs: number;
}

export interface TimingSummary {
  budgetMs: number;
  meanRunMs: number;
  meanModelMs: number;
  meanToolMs: number;
  modelPct: number;
  toolPct: number;
  tools: ToolLatency[]; // sorted slowest p95 first
  tasks: TaskTiming[];
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sortedAsc.length);
  return sortedAsc[Math.min(sortedAsc.length - 1, Math.max(0, rank - 1))]!;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function buildTiming(results: TaskRunResult[], budgetMs = 2000): TimingSummary {
  // Per-tool latency pooled across all runs.
  const byTool = new Map<string, { ms: number[]; errors: number }>();
  const runTotals: number[] = [];
  const runModel: number[] = [];
  const runTool: number[] = [];
  const tasks: TaskTiming[] = [];

  for (const r of results) {
    const valid = r.records.filter((rec) => !rec.invalid && rec.agentStatus !== "error");
    for (const rec of valid) {
      runTotals.push(rec.durationMs);
      runModel.push(rec.modelMs);
      runTool.push(rec.toolMs);
      for (const t of rec.toolTimings) {
        const e = byTool.get(t.tool) ?? { ms: [], errors: 0 };
        e.ms.push(t.ms);
        if (!t.ok) e.errors++;
        byTool.set(t.tool, e);
      }
    }
    tasks.push({
      id: r.task.id,
      meanRunMs: mean(valid.map((v) => v.durationMs)),
      meanModelMs: mean(valid.map((v) => v.modelMs)),
      meanToolMs: mean(valid.map((v) => v.toolMs)),
    });
  }

  const tools: ToolLatency[] = [...byTool.entries()]
    .map(([tool, e]) => {
      const sorted = [...e.ms].sort((a, b) => a - b);
      const p95 = percentile(sorted, 95);
      return {
        tool,
        n: e.ms.length,
        p50: Math.round(percentile(sorted, 50)),
        p95: Math.round(p95),
        max: Math.round(sorted[sorted.length - 1] ?? 0),
        errPct: e.ms.length ? e.errors / e.ms.length : 0,
        overBudget: p95 > budgetMs,
      };
    })
    .sort((a, b) => b.p95 - a.p95);

  const meanModelMs = mean(runModel);
  const meanToolMs = mean(runTool);
  const denom = meanModelMs + meanToolMs || 1;

  return {
    budgetMs,
    meanRunMs: mean(runTotals),
    meanModelMs,
    meanToolMs,
    modelPct: meanModelMs / denom,
    toolPct: meanToolMs / denom,
    tools,
    tasks,
  };
}

const s = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;
const pctStr = (x: number): string => `${(x * 100).toFixed(0)}%`;

export function renderTimingMarkdown(t: TimingSummary): string {
  const L: string[] = [];
  L.push("## Timing (time eval)");
  L.push("");
  L.push(
    `- mean run: **${s(t.meanRunMs)}** · model ${s(t.meanModelMs)} (${pctStr(t.modelPct)}) vs hands ${s(t.meanToolMs)} (${pctStr(t.toolPct)})`,
  );
  L.push(`- latency budget: per-tool p95 ≤ ${s(t.budgetMs)}`);
  L.push("");
  L.push("### Per-tool latency");
  L.push("");
  L.push("| tool | calls | p50 | p95 | max | err/timeout | over budget |");
  L.push("|---|--:|--:|--:|--:|--:|:-:|");
  for (const tl of t.tools) {
    L.push(
      `| ${tl.tool} | ${tl.n} | ${s(tl.p50)} | ${s(tl.p95)} | ${s(tl.max)} | ${pctStr(tl.errPct)} | ${tl.overBudget ? "🔴" : "✅"} |`,
    );
  }
  const slow = t.tools.filter((x) => x.overBudget);
  if (slow.length) {
    L.push("");
    L.push(`> 🔴 ${slow.map((x) => x.tool).join(", ")} exceed the p95 budget — latency bottleneck(s).`);
  }
  return L.join("\n");
}
