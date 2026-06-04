/**
 * Oracle model — a deterministic ModelClient that replays a fixed script of
 * tool calls. Used to validate the whole harness (setup → agent-loop → hands →
 * verify → score → teardown) end-to-end WITHOUT an API key. The real evals swap
 * this for createModelClient(modelFromEnv()).
 */

import type { ModelClient, Completion, Turn, ToolSpec, ToolCall } from "@thesehands/agent-loop";

export interface ScriptStep {
  name: string;
  args?: Record<string, unknown>;
}

export class OracleModel implements ModelClient {
  readonly provider = "anthropic" as const;
  readonly model = "oracle";
  private i = 0;

  constructor(private script: ScriptStep[]) {}

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async complete(_system: string, _turns: Turn[], _tools: ToolSpec[]): Promise<Completion> {
    const step = this.script[this.i];
    this.i++;
    if (!step) {
      // Script exhausted → declare success and stop.
      return finishCompletion({ success: true });
    }
    if (step.name === "finish") {
      return finishCompletion(step.args ?? { success: true });
    }
    const call: ToolCall = { id: `oracle-${this.i}`, name: step.name, args: step.args ?? {} };
    return { text: "", toolCalls: [call], stop: "tool_calls", usage: { inputTokens: 0, outputTokens: 0 } };
  }
}

function finishCompletion(args: Record<string, unknown>): Completion {
  return {
    text: "",
    toolCalls: [{ id: "oracle-finish", name: "finish", args }],
    stop: "tool_calls",
    usage: { inputTokens: 0, outputTokens: 0 },
  };
}
