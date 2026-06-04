/**
 * TheseHands bridge host.
 *
 * Serves the same HTTP contract the agent expects from a tool host:
 *   GET  /api/tools/catalog  → { tools: [{ name, description, parameters }] }
 *   POST /api/tools/bridge   → { tool, args, ctx } ⇒ { success, message?, data?, error? }
 *   GET  /health             → { ok: true }
 *
 * It backs the catalog with the native control adapter (the hands), so the
 * agent can read the screen and drive the desktop without Control-Deck.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { getNativeAdapter } from "@thesehands/native-adapter";
import { NATIVE_TOOLS, NATIVE_TOOLS_BY_NAME } from "./native-tools.js";

const DEFAULT_PORT = Number(process.env.BRIDGE_PORT ?? 4250);

interface BridgeServerHandle {
  port: number;
  url: string;
  bridgeUrl: string;
  catalogUrl: string;
  close(): Promise<void>;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("request body was not valid JSON");
  }
}

export async function startBridge(port = DEFAULT_PORT): Promise<BridgeServerHandle> {
  // Resolve the platform adapter once; fail fast if this host can't drive it.
  const adapter = await getNativeAdapter();

  const server = createServer((req, res) => {
    void handle(req, res, adapter).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) json(res, 500, { success: false, error: msg });
    });
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${port}`;
  return {
    port,
    url,
    bridgeUrl: `${url}/api/tools/bridge`,
    catalogUrl: `${url}/api/tools/catalog`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  adapter: Awaited<ReturnType<typeof getNativeAdapter>>,
): Promise<void> {
  const { method, url } = req;
  const path = (url ?? "").split("?")[0];

  if (method === "GET" && path === "/health") {
    json(res, 200, { ok: true, platform: adapter.platform });
    return;
  }

  if (method === "GET" && path === "/api/tools/catalog") {
    json(res, 200, {
      tools: NATIVE_TOOLS.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    });
    return;
  }

  if (method === "POST" && path === "/api/tools/bridge") {
    const body = (await readBody(req)) as { tool?: string; args?: Record<string, unknown> };
    const tool = body.tool ? NATIVE_TOOLS_BY_NAME.get(body.tool) : undefined;
    if (!tool) {
      json(res, 404, { success: false, error: `unknown tool: ${body.tool ?? "(none)"}` });
      return;
    }
    try {
      const out = await tool.run(adapter, body.args ?? {});
      json(res, 200, { success: true, message: out.message, data: out.data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      json(res, 200, { success: false, error: msg });
    }
    return;
  }

  json(res, 404, { success: false, error: `no route for ${method} ${path}` });
}

// Run standalone: `bun run packages/bridge/src/server.ts`
if (import.meta.url === `file://${process.argv[1]}`) {
  startBridge().then((h) => {
    console.log(`[thesehands-bridge] listening on ${h.url}`);
    console.log(`[thesehands-bridge] catalog: ${h.catalogUrl}`);
    console.log(`[thesehands-bridge] bridge:  ${h.bridgeUrl}`);
  });
}
