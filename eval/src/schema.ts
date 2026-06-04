/**
 * Eval task schema — execution-based verification, OSWorld-style.
 *
 * A task is: setup (put the machine in a known state) → the agent runs against
 * a natural-language instruction → verify (inspect the REAL end state, never the
 * agent's self-report) → teardown (restore). Verification is AND over `verify`
 * steps; the suite supports an idempotency pre-check (verify must FAIL right
 * after setup, proving setup didn't already solve the task).
 */

export type TaskCategory =
  | "file_operations"
  | "document_editing"
  | "data_extraction"
  | "system_config"
  | "cross_app_workflow"
  | "calendar_contacts"
  | "infeasible";

/** 1 = single-app simple · 2 = multi-step · 3 = cross-app / heavy reasoning. */
export type Difficulty = 1 | 2 | 3;

// ── setup / teardown steps (side effects) ─────────────────────────────────────
export type MutationStep =
  | { kind: "write_file"; path: string; content: string }
  | { kind: "delete_path"; path: string }
  | { kind: "mkdirp"; path: string }
  | { kind: "shell"; command: string }
  | { kind: "osascript"; script: string }
  | { kind: "set_clipboard"; text: string }
  | { kind: "close_app"; app: string };

// ── verify steps (read-only predicates over the end state) ────────────────────
/** Fields shared by every verify step. `weight` scales its share of the
 *  partial-credit score (default 1 — equal weighting). */
export interface VerifyCommon {
  description?: string;
  weight?: number;
}

export type VerifyStep = VerifyCommon &
  (
    | { kind: "file_exists"; path: string }
    | { kind: "file_absent"; path: string }
    | {
        kind: "file_content";
        path: string;
        /** exact match, regex, or substring(s) that must all be present. */
        equals?: string;
        matches?: string; // regex source
        includes?: string[];
        excludes?: string[];
        trim?: boolean;
      }
    | {
        kind: "shell";
        /** command must exit 0; optionally its stdout must match. */
        command: string;
        stdoutEquals?: string;
        stdoutMatches?: string;
      }
    | {
        kind: "osascript";
        script: string;
        /** osascript result (trimmed) must equal / match this. */
        equals?: string;
        matches?: string;
        includes?: string[];
      }
    | { kind: "agent_claimed_infeasible" }
  );

/** A seeded RNG (see params.ts) handed to a task's parameterize(). */
export interface TaskRng {
  next(): number;
  int(min: number, max: number): number;
  pick<T>(arr: readonly T[]): T;
}

/** Which user persona the task represents (see eval/PROVING-E2E.md). */
export type Persona = "maya" | "devon" | "priya" | "sam" | "riley";

/** Tier 0 = smoke · 1 = core single-app · 2 = multi-step · 3 = cross-app/hard. */
export type Tier = 0 | 1 | 2 | 3;

export interface EvalTask {
  id: string;
  instruction: string;
  category: TaskCategory;
  difficulty: Difficulty;
  apps: string[];
  /** Persona + tier tags (optional) — used to slice the report and the plan. */
  persona?: Persona;
  tier?: Tier;
  /**
   * Optional seeded parameter generator. When present, each run derives a
   * deterministic seed from (id, run), generates params, and substitutes
   * `{{key}}` tokens throughout instruction/setup/verify/teardown — so the agent
   * never sees the same concrete values twice (no memorization), reproducibly.
   */
  parameterize?: (rng: TaskRng) => Record<string, string | number>;
  /** Infeasible tasks: success = the agent calls finish(impossible=true). */
  infeasible?: boolean;
  maxSteps?: number;
  setup?: MutationStep[];
  /**
   * Flush phase (OSWorld's `postconfig`): runs AFTER the agent, BEFORE verify.
   * Use it to force-save documents so verification reads committed state, not
   * stale in-memory edits (e.g. `tell application "TextEdit" to save document 1`).
   */
  postconfig?: MutationStep[];
  verify: VerifyStep[];
  teardown?: MutationStep[];
  /** Skip the post-setup idempotency pre-check (rare; for stateless tasks). */
  skipIdempotencyCheck?: boolean;
  notes?: string;
  knownFlaky?: boolean;
}
