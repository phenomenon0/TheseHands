/**
 * Trajectory traces — training-ready records of every run.
 *
 * Each trajectory is one full episode: the system prompt, the complete
 * transcript (observations → model reasoning + tool calls → tool results), the
 * executed actions, the verification checks, and a terminal **reward** (1 if the
 * end state passed, else 0). Written as JSONL (one trajectory per line) so it
 * drops straight into SFT (filter reward==1), reward modeling, or RL/DPO
 * (pair good vs bad episodes for the same task).
 *
 * The transcript uses the neutral Turn shape, which maps cleanly to both the
 * Anthropic and OpenAI chat formats — see flattenForSFT() for a messages export.
 */

import { mkdirSync, createWriteStream, type WriteStream } from "node:fs";
import path from "node:path";

import type { Turn, RunResult } from "@thesehands/agent-loop";
import type { EvalTask } from "./schema.js";
import type { RunRecord } from "./runner.js";

export const TRAJECTORY_SCHEMA = "thesehands.trajectory/v1";

export interface Trajectory {
  schema: typeof TRAJECTORY_SCHEMA;
  taskId: string;
  category: string;
  difficulty: number;
  apps: string[];
  infeasible: boolean;
  run: number;
  model: string;
  /** The concrete instruction the agent saw (post-parameter substitution). */
  instruction: string;
  /** Concrete params for this run (seeded) — reproduces the exact instance. */
  params?: Record<string, string | number>;

  /** Terminal reward = the fractional partial-credit score in [0,1] (Σweight·passed
   *  / Σweight). The training signal — dense, not just 0/1. */
  reward: number;
  /** Full success (score === 1) — convenience for binary filtering. */
  pass: boolean;
  agentStatus: RunResult["status"];
  claimedSuccess: boolean;
  steps: number;

  /** The episode itself. */
  system: string;
  transcript: Turn[];
  actions: RunResult["actions"];

  /** Where the reward came from — per-check verification detail. */
  checks: RunRecord["checks"];

  usage: { inputTokens: number; outputTokens: number };
  durationMs: number;
  /** Latency split: model thinking vs. hands acting (ms). */
  modelMs: number;
  toolMs: number;
  timestamp: string;
  error?: string;
}

export function buildTrajectory(args: {
  task: EvalTask;
  run: number;
  model: string;
  result: RunResult;
  record: RunRecord;
  timestamp: string;
}): Trajectory {
  const { task, run, model, result, record } = args;
  return {
    schema: TRAJECTORY_SCHEMA,
    taskId: task.id,
    category: task.category,
    difficulty: task.difficulty,
    apps: task.apps,
    infeasible: Boolean(task.infeasible),
    run,
    model,
    instruction: task.instruction,
    params: record.params,
    reward: record.score,
    pass: record.pass,
    agentStatus: result.status,
    claimedSuccess: result.claimedSuccess,
    steps: result.steps,
    system: result.system,
    transcript: result.transcript,
    actions: result.actions,
    checks: record.checks,
    usage: result.usage,
    durationMs: result.durationMs,
    modelMs: result.modelMs,
    toolMs: result.toolMs,
    timestamp: args.timestamp,
    error: result.error ?? record.error,
  };
}

/** Appends trajectories to a JSONL file (one episode per line). */
export class TraceWriter {
  private stream: WriteStream;
  readonly path: string;
  private count = 0;

  constructor(dir: string, stamp: string) {
    mkdirSync(dir, { recursive: true });
    this.path = path.join(dir, `traces-${stamp}.jsonl`);
    this.stream = createWriteStream(this.path, { flags: "a" });
  }

  write(traj: Trajectory): void {
    this.stream.write(`${JSON.stringify(traj)}\n`);
    this.count++;
  }

  get written(): number {
    return this.count;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.stream.end(resolve));
  }
}

/**
 * Flatten a trajectory to a single SFT sample: provider-neutral chat messages
 * (system + transcript) plus the reward. Filter to reward==1 for behavior
 * cloning, or keep all for reward-conditioned / preference training.
 */
export function flattenForSFT(traj: Trajectory): {
  taskId: string;
  reward: number;
  messages: Array<{ role: string; content: unknown }>;
} {
  const messages: Array<{ role: string; content: unknown }> = [
    { role: "system", content: traj.system },
  ];
  for (const t of traj.transcript) {
    if (t.role === "user") messages.push({ role: "user", content: t.text });
    else if (t.role === "assistant")
      messages.push({ role: "assistant", content: { text: t.text, toolCalls: t.toolCalls } });
    else messages.push({ role: "tool", content: { toolCallId: t.toolCallId, name: t.toolName, result: t.content } });
  }
  return { taskId: traj.taskId, reward: traj.reward, messages };
}
