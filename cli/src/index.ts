#!/usr/bin/env bun
/**
 * `thesehands` — drive the desktop from the terminal.
 *
 * Direct hands (no agent, no LLM):
 *   thesehands tree                       dump the active window's a11y tree
 *   thesehands locate --name Save --role button
 *   thesehands click <id>                 click a located element
 *   thesehands type [<id>] "hello"        type into element (or focus)
 *   thesehands key "Ctrl+l"               send a key / combo
 *   thesehands grab [out.png]             screenshot the desktop
 *   thesehands pixel <x> <y> [button]     click an absolute pixel
 *
 * Orchestration:
 *   thesehands bridge [--port 4250]       run the bridge host (agent ⇄ hands)
 *   thesehands agent                      start the bridge + launch the agent
 *   thesehands platform                   print the resolved adapter platform
 */

import { writeFileSync } from "node:fs";

import { getNativeAdapter } from "@thesehands/native-adapter";
import type { NodeHandle } from "@thesehands/native-adapter/types";
import { startBridge } from "@thesehands/bridge";

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string> } {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = "true";
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function out(v: unknown): void {
  console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
}

const HELP = `thesehands — read and drive the desktop (the hands)

Direct hands:
  tree                          dump the active window's accessibility tree
  locate --name <n> --role <r>  find elements (also --app, --limit)
  click <id>                    click a located element by handle id
  type [<id>] <text>            type into element (or the focused one)
  key <key>                     send a key/combo, e.g. "Ctrl+l", "Return"
  grab [out.png]                capture the desktop to a PNG (default screen.png)
  pixel <x> <y> [button]        click absolute desktop coords
  platform                      print the resolved adapter platform

Orchestration:
  bridge [--port 4250]          run the bridge host that exposes the hands
  agent                         start the bridge + launch the agent runtime
`;

/** locate() returns rich handles; the CLI lets you click/type by bare id. */
function handleFromId(id: string): NodeHandle {
  return { id };
}

async function main(): Promise<number> {
  const [, , cmd, ...rest] = process.argv;
  const { positional, flags } = parseFlags(rest);

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    out(HELP);
    return 0;
  }

  if (cmd === "bridge") {
    const port = flags.port ? Number(flags.port) : undefined;
    const h = await startBridge(port);
    console.log(`[thesehands] bridge listening on ${h.url}`);
    console.log(`[thesehands] catalog: ${h.catalogUrl}`);
    console.log(`[thesehands] bridge:  ${h.bridgeUrl}`);
    // Keep the process alive.
    await new Promise<never>(() => {});
    return 0;
  }

  if (cmd === "agent") {
    const h = await startBridge(flags.port ? Number(flags.port) : undefined);
    console.log(`[thesehands] bridge up on ${h.url} — point the agent's BRIDGE_URL here:`);
    console.log(`[thesehands]   BRIDGE_URL=${h.bridgeUrl}`);
    const { launchAgent } = await import("@thesehands/launcher");
    const res = await launchAgent();
    out(res);
    if (res.status === "failed") return 1;
    await new Promise<never>(() => {});
    return 0;
  }

  const adapter = await getNativeAdapter();

  switch (cmd) {
    case "platform": {
      out(adapter.platform);
      return 0;
    }
    case "tree": {
      const tree = await adapter.getTree();
      out(tree);
      return 0;
    }
    case "locate": {
      const handles = await adapter.locate({
        name: flags.name,
        role: flags.role,
        app: flags.app,
        limit: flags.limit ? Number(flags.limit) : undefined,
      });
      out(handles);
      return 0;
    }
    case "click": {
      const id = positional[0];
      if (!id) throw new Error("usage: thesehands click <id>");
      out(await adapter.click(handleFromId(id)));
      return 0;
    }
    case "type": {
      // `type <id> <text>` or `type <text>` (focused element).
      let id: string | null = null;
      let text: string;
      if (positional.length >= 2) {
        id = positional[0]!;
        text = positional.slice(1).join(" ");
      } else {
        text = positional.join(" ");
      }
      await adapter.typeText(id ? handleFromId(id) : null, text);
      out(`typed ${text.length} char(s)`);
      return 0;
    }
    case "key": {
      const key = positional.join(" ");
      if (!key) throw new Error('usage: thesehands key "Ctrl+l"');
      await adapter.key({ key });
      out(`sent: ${key}`);
      return 0;
    }
    case "grab": {
      const file = positional[0] ?? "screen.png";
      const grab = await adapter.screenGrab();
      writeFileSync(file, Buffer.from(grab.pngBase64, "base64"));
      out(`saved ${grab.width}x${grab.height} → ${file}`);
      return 0;
    }
    case "pixel": {
      const x = Number(positional[0]);
      const y = Number(positional[1]);
      if (Number.isNaN(x) || Number.isNaN(y)) throw new Error("usage: thesehands pixel <x> <y> [button]");
      const button = (positional[2] as "left" | "right" | "middle" | undefined) ?? "left";
      await adapter.clickPixel({ x, y, button });
      out(`clicked (${x}, ${y}) ${button}`);
      return 0;
    }
    default:
      out(`unknown command: ${cmd}\n\n${HELP}`);
      return 1;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`[thesehands] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
