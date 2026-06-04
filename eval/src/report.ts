/**
 * Aggregate per-task run records into a report: per-task SR/SD/pass@k/pass^k/CI,
 * macro-average success rate (each task weighted equally, OSWorld convention),
 * and a per-category breakdown. Emits a markdown summary and a JSON artifact.
 */

import type { TaskRunResult } from "./runner.js";
import { taskMetrics, pct, type TaskMetrics } from "./score.js";

export interface TaskReport {
  id: string;
  category: string;
  difficulty: number;
  metrics: TaskMetrics;
  invalidRuns: number;
  avgSteps: number;
  meanRunMs: number;
  totalTokens: number;
}

export interface SuiteReport {
  model: string;
  runsPerTask: number;
  k: number;
  generatedAt: string;
  /** Macro full-solve rate (score===1, equal task weighting). */
  macroSR: number;
  /** Macro mean partial-credit score. */
  macroMeanScore: number;
  byCategory: Record<string, { sr: number; meanScore: number; tasks: number }>;
  tasks: TaskReport[];
}

export function buildReport(
  results: TaskRunResult[],
  meta: { model: string; runsPerTask: number; k: number; generatedAt: string },
): SuiteReport {
  const tasks: TaskReport[] = results.map((r) => {
    const valid = r.records.filter((rec) => !rec.invalid);
    const scores = valid.map((rec) => rec.score);
    const metrics = taskMetrics(scores, meta.k);
    const avgSteps = valid.length ? valid.reduce((a, b) => a + b.steps, 0) / valid.length : 0;
    const meanRunMs = valid.length ? valid.reduce((a, b) => a + b.durationMs, 0) / valid.length : 0;
    const totalTokens = r.records.reduce(
      (a, b) => a + b.usage.inputTokens + b.usage.outputTokens,
      0,
    );
    return {
      id: r.task.id,
      category: r.task.category,
      difficulty: r.task.difficulty,
      metrics,
      invalidRuns: r.records.length - valid.length,
      avgSteps,
      meanRunMs,
      totalTokens,
    };
  });

  const macroSR = tasks.length ? tasks.reduce((a, b) => a + b.metrics.sr, 0) / tasks.length : 0;
  const macroMeanScore = tasks.length
    ? tasks.reduce((a, b) => a + b.metrics.meanScore, 0) / tasks.length
    : 0;

  const byCategory: Record<string, { sr: number; meanScore: number; tasks: number }> = {};
  for (const t of tasks) {
    const c = (byCategory[t.category] ??= { sr: 0, meanScore: 0, tasks: 0 });
    c.sr += t.metrics.sr;
    c.meanScore += t.metrics.meanScore;
    c.tasks += 1;
  }
  for (const c of Object.values(byCategory)) {
    c.sr /= c.tasks;
    c.meanScore /= c.tasks;
  }

  return { ...meta, macroSR, macroMeanScore, byCategory, tasks };
}

export function renderMarkdown(report: SuiteReport): string {
  const L: string[] = [];
  L.push(`# TheseHands eval — ${report.model}`);
  L.push("");
  L.push(`- generated: ${report.generatedAt}`);
  L.push(`- runs/task: **${report.runsPerTask}**, k=${report.k}`);
  L.push(
    `- **mean score: ${pct(report.macroMeanScore)}** (partial credit) · **full-solve rate: ${pct(report.macroSR)}** over ${report.tasks.length} tasks`,
  );
  L.push("");
  L.push("## By category");
  L.push("");
  L.push("| category | tasks | mean score | full-solve |");
  L.push("|---|--:|--:|--:|");
  for (const [cat, v] of Object.entries(report.byCategory)) {
    L.push(`| ${cat} | ${v.tasks} | ${pct(v.meanScore)} | ${pct(v.sr)} |`);
  }
  L.push("");
  L.push("## Per task");
  L.push("");
  L.push("| task | diff | mean score | ±SD | full-solve | pass@k | pass^k | 95% CI | steps | secs | flaky |");
  L.push("|---|--:|--:|--:|--:|--:|--:|---|--:|--:|:-:|");
  for (const t of report.tasks) {
    const m = t.metrics;
    const ci = `${pct(m.ci95[0])}–${pct(m.ci95[1])}`;
    L.push(
      `| ${t.id} | ${t.difficulty} | ${pct(m.meanScore)} | ${m.sd.toFixed(2)} | ${pct(m.sr)} (${m.nSuccess}/${m.nRuns}) | ${pct(m.passAtK)} | ${pct(m.passPowK)} | ${ci} | ${t.avgSteps.toFixed(1)} | ${(t.meanRunMs / 1000).toFixed(1)} | ${m.flaky ? "⚠️" : ""} |`,
    );
  }
  const flaky = report.tasks.filter((t) => t.metrics.flaky);
  const invalid = report.tasks.filter((t) => t.invalidRuns > 0);
  if (flaky.length) {
    L.push("");
    L.push(`> ⚠️ ${flaky.length} task(s) with SD>0.3 — non-deterministic, investigate.`);
  }
  if (invalid.length) {
    L.push("");
    L.push(`> ${invalid.length} task(s) had invalid runs (idempotency pre-check failed).`);
  }
  return L.join("\n");
}
