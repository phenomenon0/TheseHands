/**
 * The computer-use loop — perceive → decide → act.
 *
 * An LLM drives the native control adapter (the hands) through tool-calling,
 * reusing the bridge's `native_*` tools plus a `finish` control tool. The loop
 * is execution-only: it reports what the agent DID; whether the task SUCCEEDED
 * is decided separately by the eval harness against the real end state (never
 * the agent's self-report).
 */

import type { NativeAdapter } from "@thesehands/native-adapter/types";
import { getNativeAdapter } from "@thesehands/native-adapter";
import { NATIVE_TOOLS, NATIVE_TOOLS_BY_NAME, renderTreeCompact } from "@thesehands/bridge/native-tools";

import { SYSTEM_PROMPT, formatObservation } from "./prompt.js";
import type { ModelClient, ToolSpec, Turn, ToolCall } from "./llm.js";

export type RunStatus = "finished" | "impossible" | "max_steps" | "stalled" | "error";

export interface ActionRecord {
  step: number;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  message: string;
  /** Wall-clock latency of this tool call (ms) — the hands' time. */
  durationMs: number;
}

export interface RunResult {
  status: RunStatus;
  steps: number;
  actions: ActionRecord[];
  /** The agent's final free-text / answer, if any. */
  answer: string;
  /** The agent's self-reported success (NOT authoritative — verify the end state). */
  claimedSuccess: boolean;
  error?: string;
  usage: { inputTokens: number; outputTokens: number };
  /** Total wall-clock of the run. */
  durationMs: number;
  /** Time spent waiting on the model (sum of completion latencies). */
  modelMs: number;
  /** Time spent in the hands (sum of tool-call latencies). */
  toolMs: number;
  /** The system prompt used — recorded for training reproducibility. */
  system: string;
  /**
   * The full conversation transcript exactly as fed to / produced by the model:
   * observations (user turns + tool results), assistant reasoning + tool calls.
   * This IS the trajectory — a complete SFT/RL sample once a reward is attached.
   */
  transcript: Turn[];
}

const FINISH_TOOL: ToolSpec = {
  name: "finish",
  description:
    "Call when the task is complete OR cannot be done. Set success=true if you completed it; set impossible=true if the task asks for something that does not exist / cannot be done. Put any requested answer in 'answer'.",
  parameters: {
    type: "object",
    properties: {
      success: { type: "boolean", description: "true if you completed the task" },
      impossible: { type: "boolean", description: "true if the task is infeasible as stated" },
      answer: { type: "string", description: "any answer/value the task asked you to report" },
    },
    additionalProperties: false,
  },
};

export interface RunTaskOptions {
  instruction: string;
  model: ModelClient;
  adapter?: NativeAdapter;
  maxSteps?: number;
  /** Inject the initial a11y tree as context (default true). */
  seedObservation?: boolean;
  /** Per-step structured log sink. */
  onStep?: (a: ActionRecord) => void;
  /**
   * Optional "effect probe" — returns a short description of side effects since
   * the last call (e.g. filesystem changes, clipboard change) or "" if none.
   * Called after each state-changing action and appended to the ping-back, so
   * the agent learns the effect of an action via cross-process signals (file
   * saved/created/deleted) WITHOUT needing to see the UI.
   */
  effectProbe?: () => Promise<string> | string;
}

const TOOL_SPECS: ToolSpec[] = [
  ...NATIVE_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters as Record<string, unknown>,
  })),
  FINISH_TOOL,
];

/** Cap tool-result text fed back to the model so a giant tree can't blow context. */
function clip(s: string, max = 6000): string {
  return s.length > max ? `${s.slice(0, max)}\n…[truncated]` : s;
}

export async function runTask(opts: RunTaskOptions): Promise<RunResult> {
  const startedAt = monotonicMs();
  const adapter = opts.adapter ?? (await getNativeAdapter());
  const maxSteps = opts.maxSteps ?? 20;
  const actions: ActionRecord[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  let modelMs = 0;
  let toolMs = 0;
  /** The app the agent is working in (set when it opens one) — observations and
   *  the ping-back snapshot pin to it so other frontmost apps don't contaminate. */
  let targetApp: string | undefined;

  const turns: Turn[] = [];
  let firstUser = `TASK: ${opts.instruction}`;
  if (opts.seedObservation !== false) {
    try {
      let tree = await adapter.getTree();
      let compact = renderTreeCompact(tree as never);
      if (compact.startsWith("(no readable")) {
        await new Promise((r) => setTimeout(r, 450));
        tree = await adapter.getTree();
        compact = renderTreeCompact(tree as never);
      }
      firstUser += `\n\n${formatObservation(compact)}`;
    } catch {
      /* tree may be unavailable (no focused window / no permission) — proceed */
    }
  }
  turns.push({ role: "user", text: firstUser });

  let steps = 0;
  try {
    while (steps < maxSteps) {
      const mt0 = monotonicMs();
      const completion = await opts.model.complete(SYSTEM_PROMPT, pruneTurns(turns), TOOL_SPECS);
      modelMs += monotonicMs() - mt0;
      usage.inputTokens += completion.usage?.inputTokens ?? 0;
      usage.outputTokens += completion.usage?.outputTokens ?? 0;

      turns.push({ role: "assistant", text: completion.text, toolCalls: completion.toolCalls });

      if (completion.toolCalls.length === 0) {
        // No tool call — the model is done talking. Treat its text as the answer.
        return finalize("stalled", completion.text, false);
      }

      for (const call of completion.toolCalls) {
        if (call.name === "finish") {
          const success = Boolean(call.args.success);
          const impossible = Boolean(call.args.impossible);
          const answer = typeof call.args.answer === "string" ? call.args.answer : "";
          return finalize(impossible ? "impossible" : "finished", answer, success && !impossible);
        }
        // App-targeting: pin observations/actions to the app the agent is working
        // in, so the user's other frontmost apps can't contaminate it.
        if (targetApp && TARGETABLE.has(call.name) && !call.args.app) {
          call.args.app = targetApp;
        }
        steps++;
        const rec = await executeCall(adapter, call, steps, targetApp);
        // Track which app the agent opened/raised as the target.
        if (rec.ok && call.name === "native_open_app" && typeof call.args.name === "string") {
          targetApp = call.args.name;
        }
        toolMs += rec.durationMs;
        // Effect probe: cross-process change signals (files saved/deleted,
        // clipboard) — appended so the agent learns the action's real effect.
        if (opts.effectProbe && rec.ok && !OBSERVE_TOOLS.has(call.name)) {
          try {
            const fx = await opts.effectProbe();
            if (fx) rec.message += `\n${fx}`;
          } catch {
            /* probe failures never break the loop */
          }
        }
        actions.push(rec);
        opts.onStep?.(rec);
        turns.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: clip(rec.ok ? rec.message : `ERROR: ${rec.message}`),
        });
        if (steps >= maxSteps) break;
      }
    }
    return finalize("max_steps", "", false);
  } catch (err) {
    const result = finalize("error", "", false);
    result.error = err instanceof Error ? err.message : String(err);
    return result;
  }

  function finalize(status: RunStatus, answer: string, claimedSuccess: boolean): RunResult {
    return {
      status,
      steps,
      actions,
      answer,
      claimedSuccess,
      usage,
      durationMs: monotonicMs() - startedAt,
      modelMs,
      toolMs,
      system: SYSTEM_PROMPT,
      transcript: [...turns],
    };
  }
}

async function executeCall(
  adapter: NativeAdapter,
  call: ToolCall,
  step: number,
  targetApp?: string,
): Promise<ActionRecord> {
  const tool = NATIVE_TOOLS_BY_NAME.get(call.name);
  if (!tool) {
    return { step, tool: call.name, args: call.args, ok: false, message: `unknown tool: ${call.name}`, durationMs: 0 };
  }
  const t0 = monotonicMs();
  try {
    const out = await tool.run(adapter, call.args);
    let message = out.message;
    // PING-BACK: after a state-changing action, append a compact view of what's
    // now actionable on screen — so the agent doesn't burn a whole extra LLM
    // round-trip just to re-observe. (Read tools already ARE the observation.)
    if (!OBSERVE_TOOLS.has(call.name)) {
      const snap = await focusSnapshot(adapter, targetApp);
      if (snap) message += snap;
    }
    return { step, tool: call.name, args: call.args, ok: true, message, durationMs: monotonicMs() - t0 };
  } catch (err) {
    return {
      step,
      tool: call.name,
      args: call.args,
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      durationMs: monotonicMs() - t0,
    };
  }
}

function monotonicMs(): number {
  // performance.now avoids wall-clock jumps; available in Bun/Node.
  return typeof performance !== "undefined" ? performance.now() : 0;
}

/** Tools that ARE observations — no need to ping back a snapshot after them. */
const OBSERVE_TOOLS = new Set(["native_tree", "native_locate", "native_screen_grab", "native_menu"]);

/** Tools that act on / observe a specific app — auto-pinned to the target app so
 *  the user's other (frontmost) apps can't contaminate the agent. */
const TARGETABLE = new Set([
  "native_tree", "native_locate", "native_menu", "native_menu_invoke", "native_type_into",
  "native_key", "native_type", "native_click_pixel",
]);

/**
 * Trim context sent to the model: observation tool-results (trees, locate dumps,
 * menus) are large and go STALE quickly. Keep the most recent few verbatim and
 * stub the older ones — the model only needs current state, and this stops the
 * prompt (and per-call latency) from growing every step. The full transcript is
 * still recorded in the trace; only what's SENT is pruned.
 */
function pruneTurns(turns: Turn[], keepLastObs = 2): Turn[] {
  const obsIdx: number[] = [];
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]!;
    if (t.role === "tool" && OBSERVE_TOOLS.has(t.toolName)) obsIdx.push(i);
  }
  if (obsIdx.length <= keepLastObs) return turns;
  const keep = new Set(obsIdx.slice(-keepLastObs));
  return turns.map((t, i) => {
    if (t.role === "tool" && OBSERVE_TOOLS.has(t.toolName) && !keep.has(i)) {
      return { ...t, content: "[earlier observation omitted to save context — re-observe if needed]" };
    }
    return t;
  });
}

/** Roles worth surfacing as "what can I act on now" after a state change. */
const ACTIONABLE_ROLES = new Set([
  "AXButton",
  "AXTextField",
  "AXTextArea",
  "AXSecureTextField",
  "AXMenuItem",
  "AXMenuBarItem",
  "AXMenuButton",
  "AXPopUpButton",
  "AXCheckBox",
  "AXRadioButton",
  "AXComboBox",
  "AXSheet",
  "AXDialog",
  "AXTabGroup",
]);

interface TreeLike {
  handle: { id: string; role?: string; name?: string };
  children?: TreeLike[];
}

/**
 * Compact post-action observation: the interactive elements currently on the
 * focused window (esp. any newly-appeared sheet/dialog — e.g. a Save panel).
 * Capped so it can't blow context. This is the "ping back" that lets the model
 * see the effect of its action without spending a separate observe step.
 */
async function focusSnapshot(adapter: NativeAdapter, app?: string, cap = 24): Promise<string> {
  let tree: TreeLike;
  try {
    // The ping-back must stay cheap — race the tree read against a short timeout
    // so a hung/empty AX query (e.g. an out-of-process Save panel) can't stall
    // the loop. If it loses the race, just skip the snapshot for this step.
    tree = (await Promise.race([
      adapter.getTree(undefined, app),
      new Promise((_, rej) => setTimeout(() => rej(new Error("snapshot timeout")), 2000)),
    ])) as unknown as TreeLike;
  } catch {
    return "";
  }
  const items: string[] = [];
  const seenSheet = { v: false };
  const walk = (n: TreeLike): void => {
    if (items.length >= cap) return;
    const role = n.handle.role ?? "";
    if (role === "AXSheet" || role === "AXDialog") seenSheet.v = true;
    if (ACTIONABLE_ROLES.has(role)) {
      const name = (n.handle.name ?? "").slice(0, 40);
      items.push(`${role}${name ? ` "${name}"` : ""} (id=${n.handle.id})`);
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(tree);
  if (items.length === 0) return "";
  const prefix = seenSheet.v ? "\nA dialog/sheet is open. " : "\n";
  return `${prefix}Now actionable: ${items.join("; ")}`;
}
