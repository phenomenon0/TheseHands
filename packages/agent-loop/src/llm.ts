/**
 * Minimal, dependency-free tool-calling LLM client for the agent loop.
 *
 * Supports Anthropic Messages and OpenAI Chat Completions behind one interface,
 * selected by `provider`. Tools are passed as {name, description, JSON Schema};
 * the client returns assistant text plus any tool calls, in a neutral shape the
 * loop can execute and feed back. Uses `fetch` only — no SDKs.
 *
 * Auth: ANTHROPIC_API_KEY / OPENAI_API_KEY (or an explicit apiKey). A custom
 * baseUrl lets you point OpenAI-compatible local servers (Ollama, vLLM, LM
 * Studio) at the same code path.
 */

export type Provider = "anthropic" | "openai";

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/** Neutral conversation turns the loop threads back into the client. */
export type Turn =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; toolCalls: ToolCall[] }
  | { role: "tool"; toolCallId: string; toolName: string; content: string };

export interface Completion {
  text: string;
  toolCalls: ToolCall[];
  /** Provider stop reason, normalized to "tool_calls" | "stop" | "length" | other. */
  stop: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface ModelConfig {
  provider: Provider;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  maxTokens?: number;
  temperature?: number;
}

export interface ModelClient {
  readonly model: string;
  readonly provider: Provider;
  complete(system: string, turns: Turn[], tools: ToolSpec[]): Promise<Completion>;
}

export function createModelClient(cfg: ModelConfig): ModelClient {
  return cfg.provider === "anthropic" ? new AnthropicClient(cfg) : new OpenAIClient(cfg);
}

/** Resolve a provider+model+key from env when not explicitly configured. */
export function modelFromEnv(override?: Partial<ModelConfig>): ModelConfig {
  const anthropic = process.env.ANTHROPIC_API_KEY;
  const openai = process.env.OPENAI_API_KEY;
  const provider: Provider =
    override?.provider ?? (anthropic ? "anthropic" : openai ? "openai" : "anthropic");
  const model =
    override?.model ??
    process.env.THESEHANDS_MODEL ??
    (provider === "anthropic" ? "claude-opus-4-8" : "gpt-4o");
  return {
    provider,
    model,
    apiKey: override?.apiKey ?? (provider === "anthropic" ? anthropic : openai),
    // OpenAI-compatible endpoints (DeepSeek, Ollama, vLLM, LM Studio, …).
    baseUrl: override?.baseUrl ?? process.env.OPENAI_BASE_URL ?? process.env.THESEHANDS_BASE_URL,
    maxTokens: override?.maxTokens ?? 2048,
    temperature: override?.temperature ?? 0,
  };
}

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`LLM ${res.status}: ${text.slice(0, 500)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`LLM returned non-JSON: ${text.slice(0, 300)}`);
  }
}

class AnthropicClient implements ModelClient {
  readonly provider = "anthropic" as const;
  readonly model: string;
  constructor(private cfg: ModelConfig) {
    this.model = cfg.model;
  }

  async complete(system: string, turns: Turn[], tools: ToolSpec[]): Promise<Completion> {
    const key = this.cfg.apiKey;
    if (!key) throw new Error("ANTHROPIC_API_KEY not set");
    const url = `${this.cfg.baseUrl ?? "https://api.anthropic.com"}/v1/messages`;
    const messages = anthropicMessages(turns);
    const body = {
      model: this.model,
      max_tokens: this.cfg.maxTokens ?? 2048,
      temperature: this.cfg.temperature ?? 0,
      system,
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      })),
      messages,
    };
    const data = await postJson(
      url,
      { "x-api-key": key, "anthropic-version": "2023-06-01" },
      body,
    );
    const blocks: any[] = data.content ?? [];
    const text = blocks
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    const toolCalls: ToolCall[] = blocks
      .filter((b) => b.type === "tool_use")
      .map((b) => ({ id: b.id, name: b.name, args: (b.input ?? {}) as Record<string, unknown> }));
    return {
      text,
      toolCalls,
      stop: data.stop_reason === "tool_use" ? "tool_calls" : (data.stop_reason ?? "stop"),
      usage: {
        inputTokens: data.usage?.input_tokens,
        outputTokens: data.usage?.output_tokens,
      },
    };
  }
}

function anthropicMessages(turns: Turn[]): any[] {
  const out: any[] = [];
  for (const t of turns) {
    if (t.role === "user") {
      out.push({ role: "user", content: [{ type: "text", text: t.text }] });
    } else if (t.role === "assistant") {
      const content: any[] = [];
      if (t.text) content.push({ type: "text", text: t.text });
      for (const tc of t.toolCalls) {
        content.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.args });
      }
      out.push({ role: "assistant", content });
    } else {
      // tool result → a user message carrying tool_result blocks
      out.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: t.toolCallId, content: t.content }],
      });
    }
  }
  return mergeAdjacentUser(out);
}

/** Anthropic requires tool_result blocks to ride on a user turn; merge runs. */
function mergeAdjacentUser(messages: any[]): any[] {
  const merged: any[] = [];
  for (const m of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === "user" && m.role === "user") {
      last.content = [...last.content, ...m.content];
    } else {
      merged.push(m);
    }
  }
  return merged;
}

class OpenAIClient implements ModelClient {
  readonly provider = "openai" as const;
  readonly model: string;
  constructor(private cfg: ModelConfig) {
    this.model = cfg.model;
  }

  async complete(system: string, turns: Turn[], tools: ToolSpec[]): Promise<Completion> {
    const key = this.cfg.apiKey;
    if (!key) throw new Error("OPENAI_API_KEY not set");
    const url = `${this.cfg.baseUrl ?? "https://api.openai.com"}/v1/chat/completions`;
    const messages = openaiMessages(system, turns);
    const body = {
      model: this.model,
      max_tokens: this.cfg.maxTokens ?? 2048,
      temperature: this.cfg.temperature ?? 0,
      tools: tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
      messages,
    };
    const data = await postJson(url, { Authorization: `Bearer ${key}` }, body);
    const choice = data.choices?.[0];
    const msg = choice?.message ?? {};
    const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((tc: any) => ({
      id: tc.id,
      name: tc.function?.name,
      args: safeParse(tc.function?.arguments),
    }));
    return {
      text: msg.content ?? "",
      toolCalls,
      stop: choice?.finish_reason === "tool_calls" ? "tool_calls" : (choice?.finish_reason ?? "stop"),
      usage: {
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens,
      },
    };
  }
}

function openaiMessages(system: string, turns: Turn[]): any[] {
  const out: any[] = [{ role: "system", content: system }];
  for (const t of turns) {
    if (t.role === "user") {
      out.push({ role: "user", content: t.text });
    } else if (t.role === "assistant") {
      out.push({
        role: "assistant",
        content: t.text || null,
        tool_calls: t.toolCalls.length
          ? t.toolCalls.map((tc) => ({
              id: tc.id,
              type: "function",
              function: { name: tc.name, arguments: JSON.stringify(tc.args) },
            }))
          : undefined,
      });
    } else {
      out.push({ role: "tool", tool_call_id: t.toolCallId, content: t.content });
    }
  }
  return out;
}

function safeParse(s: unknown): Record<string, unknown> {
  if (typeof s !== "string") return (s as Record<string, unknown>) ?? {};
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
