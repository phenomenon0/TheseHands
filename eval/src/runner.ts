/**
 * The eval run loop (research Part 7), per task per run:
 *   setup → idempotency pre-check (verify must FAIL) → agent → settle →
 *   verify (the REAL end state) → record → teardown.
 *
 * Success is decided by `verifyAll`, never by the agent's self-report. The only
 * exception is infeasible tasks, where success = the agent declared infeasible
 * (an `agent_claimed_infeasible` verify step).
 */

import type { NativeAdapter } from "@thesehands/native-adapter/types";
import { getNativeAdapter } from "@thesehands/native-adapter";
import { runTask, type ModelClient, type RunResult } from "@thesehands/agent-loop";

import type { EvalTask } from "./schema.js";
import { runMutations, verifyAll, type CheckResult } from "./steps.js";
import { buildTrajectory, type Trajectory } from "./traces.js";
import { makeRng, seedFor, instantiate, type Params } from "./params.js";
import { makeEffectProbe } from "./effects.js";

/** All tasks operate under this dir — watched for instant change feedback. */
const EVAL_ROOT = "~/Desktop/thesehands-eval";

export interface RunRecord {
  run: number;
  /** Fractional partial-credit score in [0,1]. */
  score: number;
  /** Full success (score === 1). */
  pass: boolean;
  /** Concrete params used this run (when the task is parameterized). */
  params?: Params;
  invalid?: string; // set when the run could not be scored (e.g. idempotency failed)
  agentStatus: RunResult["status"];
  steps: number;
  durationMs: number;
  /** Time waiting on the model vs. in the hands (ms). */
  modelMs: number;
  toolMs: number;
  /** Per-tool-call latencies for this run — fuel for the time eval. */
  toolTimings: Array<{ tool: string; ms: number; ok: boolean }>;
  usage: { inputTokens: number; outputTokens: number };
  checks: Array<CheckResult & { kind: string; description?: string; weight?: number }>;
  claimedSuccess: boolean;
  error?: string;
}

export interface TaskRunResult {
  task: EvalTask;
  records: RunRecord[];
}

export interface RunnerOptions {
  task: EvalTask;
  /** A client, or a factory invoked fresh PER RUN (needed for stateful oracles). */
  model: ModelClient | (() => ModelClient);
  runs: number;
  adapter?: NativeAdapter;
  settleMs?: number;
  onEvent?: (msg: string) => void;
  /** Called once per run with the full reward-labeled trajectory (for traces). */
  onTrajectory?: (t: Trajectory) => void;
}

const nowIso = (): string => new Date().toISOString();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runTaskSuite(opts: RunnerOptions): Promise<TaskRunResult> {
  const adapter = opts.adapter ?? (await getNativeAdapter());
  const { task, runs } = opts;
  const resolveModel = (): ModelClient =>
    typeof opts.model === "function" ? opts.model() : opts.model;
  const settleMs = opts.settleMs ?? 600;
  const log = opts.onEvent ?? (() => {});
  const records: RunRecord[] = [];

  for (let i = 1; i <= runs; i++) {
    // Seeded parameterization → a fresh, reproducible task instance per run.
    const params: Params | undefined = task.parameterize
      ? task.parameterize(makeRng(seedFor(task.id, i)))
      : undefined;
    const t = params ? instantiate(task, params) : task;

    log(`  run ${i}/${runs}: setup`);
    await runMutations(t.setup);

    // Idempotency pre-check: setup must NOT have already satisfied the task.
    if (!t.skipIdempotencyCheck && !t.infeasible) {
      const pre = await verifyAll(t.verify, { claimedInfeasible: false });
      if (pre.pass) {
        records.push(invalidRecord(i, "idempotency: verify passed right after setup (task pre-solved)"));
        await runMutations(t.teardown);
        log(`  run ${i}: INVALID (pre-solved)`);
        continue;
      }
    }

    log(`  run ${i}: agent`);
    const model = resolveModel();
    const effects = makeEffectProbe(EVAL_ROOT);
    let result: RunResult;
    let record: RunRecord;
    try {
      result = await runTask({
        instruction: t.instruction,
        model,
        adapter,
        maxSteps: t.maxSteps ?? 20,
        effectProbe: effects.probe,
      });
      effects.close();
      await sleep(settleMs);
      // Flush phase (OSWorld postconfig): force-save etc. so verify reads
      // committed state, not stale in-memory edits.
      await runMutations(t.postconfig);
      if (t.postconfig?.length) await sleep(250);
      const { score, pass, checks } = await verifyAll(t.verify, {
        claimedInfeasible: result.status === "impossible",
      });
      record = {
        run: i,
        score,
        pass,
        params,
        agentStatus: result.status,
        steps: result.steps,
        durationMs: result.durationMs,
        modelMs: result.modelMs,
        toolMs: result.toolMs,
        toolTimings: result.actions.map((a) => ({ tool: a.tool, ms: a.durationMs, ok: a.ok })),
        usage: result.usage,
        checks,
        claimedSuccess: result.claimedSuccess,
        error: result.error,
      };
      const scoreStr = pass ? "PASS" : `${(score * 100).toFixed(0)}%`;
      log(`  run ${i}: ${scoreStr} (agent ${result.status}, ${result.steps} steps)`);
    } catch (err) {
      effects.close();
      result = errorResult(err);
      record = {
        run: i,
        score: 0,
        pass: false,
        params,
        agentStatus: "error",
        steps: 0,
        durationMs: 0,
        modelMs: 0,
        toolMs: 0,
        toolTimings: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        checks: [],
        claimedSuccess: false,
        error: err instanceof Error ? err.message : String(err),
      };
      log(`  run ${i}: ERROR (${record.error})`);
    }

    records.push(record);
    opts.onTrajectory?.(
      buildTrajectory({ task: t, run: i, model: model.model, result, record, timestamp: nowIso() }),
    );

    await runMutations(t.teardown);
  }

  return { task, records };
}

/** A minimal RunResult for the hard-error path (no transcript captured). */
function errorResult(err: unknown): RunResult {
  return {
    status: "error",
    steps: 0,
    actions: [],
    answer: "",
    claimedSuccess: false,
    error: err instanceof Error ? err.message : String(err),
    usage: { inputTokens: 0, outputTokens: 0 },
    durationMs: 0,
    modelMs: 0,
    toolMs: 0,
    system: "",
    transcript: [],
  };
}

function invalidRecord(run: number, reason: string): RunRecord {
  return {
    run,
    score: 0,
    pass: false,
    invalid: reason,
    agentStatus: "error",
    steps: 0,
    durationMs: 0,
    modelMs: 0,
    toolMs: 0,
    toolTimings: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    checks: [],
    claimedSuccess: false,
  };
}
