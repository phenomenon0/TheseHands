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

export interface RunRecord {
  run: number;
  pass: boolean;
  invalid?: string; // set when the run could not be scored (e.g. idempotency failed)
  agentStatus: RunResult["status"];
  steps: number;
  durationMs: number;
  usage: { inputTokens: number; outputTokens: number };
  checks: Array<CheckResult & { kind: string; description?: string }>;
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
    log(`  run ${i}/${runs}: setup`);
    await runMutations(task.setup);

    // Idempotency pre-check: setup must NOT have already satisfied the task.
    if (!task.skipIdempotencyCheck && !task.infeasible) {
      const pre = await verifyAll(task.verify, { claimedInfeasible: false });
      if (pre.pass) {
        records.push(invalidRecord(i, "idempotency: verify passed right after setup (task pre-solved)"));
        await runMutations(task.teardown);
        log(`  run ${i}: INVALID (pre-solved)`);
        continue;
      }
    }

    log(`  run ${i}: agent`);
    const model = resolveModel();
    let result: RunResult;
    let record: RunRecord;
    try {
      result = await runTask({
        instruction: task.instruction,
        model,
        adapter,
        maxSteps: task.maxSteps ?? 20,
      });
      await sleep(settleMs);
      // Flush phase (OSWorld postconfig): force-save etc. so verify reads
      // committed state, not stale in-memory edits.
      await runMutations(task.postconfig);
      if (task.postconfig?.length) await sleep(250);
      const { pass, checks } = await verifyAll(task.verify, {
        claimedInfeasible: result.status === "impossible",
      });
      record = {
        run: i,
        pass,
        agentStatus: result.status,
        steps: result.steps,
        durationMs: result.durationMs,
        usage: result.usage,
        checks,
        claimedSuccess: result.claimedSuccess,
        error: result.error,
      };
      log(`  run ${i}: ${pass ? "PASS" : "FAIL"} (agent ${result.status}, ${result.steps} steps)`);
    } catch (err) {
      result = errorResult(err);
      record = {
        run: i,
        pass: false,
        agentStatus: "error",
        steps: 0,
        durationMs: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
        checks: [],
        claimedSuccess: false,
        error: err instanceof Error ? err.message : String(err),
      };
      log(`  run ${i}: ERROR (${record.error})`);
    }

    records.push(record);
    opts.onTrajectory?.(
      buildTrajectory({ task, run: i, model: model.model, result, record, timestamp: nowIso() }),
    );

    await runMutations(task.teardown);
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
    system: "",
    transcript: [],
  };
}

function invalidRecord(run: number, reason: string): RunRecord {
  return {
    run,
    pass: false,
    invalid: reason,
    agentStatus: "error",
    steps: 0,
    durationMs: 0,
    usage: { inputTokens: 0, outputTokens: 0 },
    checks: [],
    claimedSuccess: false,
  };
}
