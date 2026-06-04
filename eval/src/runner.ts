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
}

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
    let result: RunResult;
    try {
      result = await runTask({
        instruction: task.instruction,
        model: resolveModel(),
        adapter,
        maxSteps: task.maxSteps ?? 20,
      });
    } catch (err) {
      records.push({
        run: i,
        pass: false,
        agentStatus: "error",
        steps: 0,
        durationMs: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
        checks: [],
        claimedSuccess: false,
        error: err instanceof Error ? err.message : String(err),
      });
      await runMutations(task.teardown);
      continue;
    }

    await sleep(settleMs);

    const { pass, checks } = await verifyAll(task.verify, {
      claimedInfeasible: result.status === "impossible",
    });

    records.push({
      run: i,
      pass,
      agentStatus: result.status,
      steps: result.steps,
      durationMs: result.durationMs,
      usage: result.usage,
      checks,
      claimedSuccess: result.claimedSuccess,
      error: result.error,
    });
    log(`  run ${i}: ${pass ? "PASS" : "FAIL"} (agent ${result.status}, ${result.steps} steps)`);

    await runMutations(task.teardown);
  }

  return { task, records };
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
