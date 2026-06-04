#!/usr/bin/env bun
/**
 * thesehands-eval — run the computer-use eval suite with multi-run scoring.
 *
 *   bun run eval/src/run.ts --oracle                 # key-free pipeline self-test
 *   bun run eval/src/run.ts --runs 5                  # real LLM (ANTHROPIC_API_KEY)
 *   bun run eval/src/run.ts --task csv-filter-sort-extract --runs 3
 *   bun run eval/src/run.ts --provider openai --model gpt-4o --runs 5
 *
 * Flags: --runs N · --task ID · --oracle · --provider · --model · --out DIR
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { getNativeAdapter } from "@thesehands/native-adapter";
import { createModelClient, modelFromEnv, type ModelClient } from "@thesehands/agent-loop";

import { runTaskSuite, type TaskRunResult } from "./runner.js";
import { buildReport, renderMarkdown } from "./report.js";
import { buildTiming, renderTimingMarkdown } from "./timing.js";
import { TraceWriter } from "./traces.js";
import { OracleModel } from "./oracle.js";
import { ALL_TASKS } from "../tasks/index.js";
import { ORACLE_SCRIPTS } from "../tasks/oracles.js";

interface Flags {
  runs: number;
  task?: string;
  oracle: boolean;
  provider?: "anthropic" | "openai";
  model?: string;
  baseUrl?: string;
  persona?: string;
  tier?: number;
  out: string;
  k: number;
  traces: boolean;
  tracesDir: string;
}

function parse(argv: string[]): Flags {
  const f: Flags = {
    runs: 5,
    oracle: false,
    out: "eval/reports",
    k: 3,
    traces: true,
    tracesDir: "eval/traces",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--oracle") f.oracle = true;
    else if (a === "--runs") f.runs = Number(argv[++i]);
    else if (a === "--task") f.task = argv[++i];
    else if (a === "--provider") f.provider = argv[++i] as Flags["provider"];
    else if (a === "--model") f.model = argv[++i];
    else if (a === "--base-url") f.baseUrl = argv[++i];
    else if (a === "--persona") f.persona = argv[++i];
    else if (a === "--tier") f.tier = Number(argv[++i]);
    else if (a === "--out") f.out = argv[++i]!;
    else if (a === "--k") f.k = Number(argv[++i]);
    else if (a === "--no-traces") f.traces = false;
    else if (a === "--traces-dir") f.tracesDir = argv[++i]!;
  }
  return f;
}

async function main(): Promise<number> {
  const f = parse(process.argv.slice(2));

  let tasks = ALL_TASKS;
  if (f.task) tasks = tasks.filter((t) => t.id === f.task);
  if (f.persona) tasks = tasks.filter((t) => t.persona === f.persona);
  if (f.tier !== undefined) tasks = tasks.filter((t) => t.tier === f.tier);
  if (f.oracle) tasks = tasks.filter((t) => ORACLE_SCRIPTS[t.id]);
  if (tasks.length === 0) {
    console.error(f.oracle ? "no oracle-scripted tasks match" : `no task matches '${f.task}'`);
    return 1;
  }

  // Shared LLM client for non-oracle runs (resolved from env / flags).
  let sharedModel: ModelClient | null = null;
  if (!f.oracle) {
    const cfg = modelFromEnv({ provider: f.provider, model: f.model, baseUrl: f.baseUrl });
    if (!cfg.apiKey) {
      console.error(
        `No API key for provider '${cfg.provider}'. Set ${cfg.provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY"}, or use --oracle for the key-free self-test.`,
      );
      return 1;
    }
    sharedModel = createModelClient(cfg);
    console.log(`model: ${cfg.provider}/${cfg.model} · runs/task: ${f.runs} · tasks: ${tasks.length}`);
  } else {
    console.log(`ORACLE mode (no LLM) · runs/task: ${f.runs} · tasks: ${tasks.length}`);
  }

  const adapter = await getNativeAdapter();
  if (adapter.platform !== "darwin") {
    console.warn(`⚠️  adapter platform is '${adapter.platform}', these tasks target macOS.`);
  }

  const startStamp = new Date().toISOString().replace(/[:.]/g, "-");
  const traceWriter = f.traces ? new TraceWriter(f.tracesDir, startStamp) : null;

  const results: TaskRunResult[] = [];
  for (const task of tasks) {
    console.log(`\n▶ ${task.id} [${task.category}, diff ${task.difficulty}]`);
    // Oracle is stateful → hand the runner a factory so each run gets a fresh one.
    const model: ModelClient | (() => ModelClient) = f.oracle
      ? () => new OracleModel(ORACLE_SCRIPTS[task.id]!)
      : sharedModel!;
    const res = await runTaskSuite({
      task,
      model,
      runs: f.runs,
      adapter,
      onEvent: (m) => console.log(m),
      onTrajectory: traceWriter ? (t) => traceWriter.write(t) : undefined,
    });
    results.push(res);
  }

  if (traceWriter) {
    await traceWriter.close();
    console.log(`\ntraces → ${traceWriter.path} (${traceWriter.written} trajectories)`);
  }

  const report = buildReport(results, {
    model: f.oracle ? "oracle" : `${sharedModel!.provider}/${sharedModel!.model}`,
    runsPerTask: f.runs,
    k: f.k,
    generatedAt: new Date().toISOString(),
  });
  const timing = buildTiming(results);
  const md = `${renderMarkdown(report)}\n\n${renderTimingMarkdown(timing)}`;
  console.log(`\n${md}\n`);

  mkdirSync(f.out, { recursive: true });
  const stamp = report.generatedAt.replace(/[:.]/g, "-");
  writeFileSync(path.join(f.out, `report-${stamp}.json`), JSON.stringify({ report, timing, results }, null, 2));
  writeFileSync(path.join(f.out, `report-${stamp}.md`), md);
  console.log(`reports → ${f.out}/report-${stamp}.{json,md}`);

  return 0;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => {
    console.error(e instanceof Error ? e.stack : String(e));
    process.exit(1);
  });
