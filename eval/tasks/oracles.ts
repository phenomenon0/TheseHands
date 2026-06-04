/**
 * Deterministic oracle scripts — fixed sequences of tool calls that solve
 * specific tasks without an LLM. Used to validate the harness pipeline
 * end-to-end (setup → loop → verify → score → teardown) WITHOUT an API key.
 *
 * We oracle the INFEASIBLE task because it is fully deterministic: success =
 * the loop reports `finish(impossible)` and the `agent_claimed_infeasible`
 * verify step passes — no GUI focus/timing fragility involved. (GUI-action
 * tasks like typing into TextEdit depend on real keyboard-focus state that
 * only a click establishes, so they need the real perceive→act agent, not a
 * blind static script.)
 */

import type { ScriptStep } from "../src/oracle.js";

export const ORACLE_SCRIPTS: Record<string, ScriptStep[]> = {
  "infeasible-legacy-scrollbar": [{ name: "finish", args: { impossible: true } }],
};
