/**
 * Effect probes — instant, cross-process change detection fed back to the agent.
 *
 * Reading the AX tree to confirm an action is slow and sometimes blind (the
 * macOS Save panel is out-of-process). These probes watch the *effects* directly:
 *   - filesystem: a file saved / created / deleted / moved (via fs.watch) — the
 *     reliable way to confirm a save without seeing the dialog.
 *   - clipboard: a copy/paste changed the pasteboard (changeCount via pbpaste).
 *
 * makeEffectProbe(dir) returns { probe, close }: probe() drains the changes seen
 * since the last call into a short string ("" if none); close() stops watching.
 */

import { watch, type FSWatcher } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

const execFileAsync = promisify(execFile);

function expand(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return path.resolve(p);
}

export interface EffectProbe {
  probe: () => Promise<string>;
  close: () => void;
}

async function clipboardHash(): Promise<string> {
  try {
    const { stdout } = await execFileAsync("/usr/bin/pbpaste", [], { maxBuffer: 4 * 1024 * 1024 });
    return createHash("sha1").update(stdout).digest("hex").slice(0, 12);
  } catch {
    return "";
  }
}

/**
 * Watch `dir` recursively for file changes and the clipboard for content
 * changes. Buffers events; each probe() returns + clears them.
 */
export function makeEffectProbe(dir: string): EffectProbe {
  const root = expand(dir);
  const changed = new Set<string>();
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(root, { recursive: true }, (_event, filename) => {
      if (filename) changed.add(filename.toString());
    });
  } catch {
    watcher = null; // dir may not exist yet; probe still does clipboard
  }

  let lastClip: string | null = null;

  return {
    async probe(): Promise<string> {
      const parts: string[] = [];

      if (changed.size > 0) {
        const files = [...changed].slice(0, 12);
        changed.clear();
        parts.push(`Filesystem changed: ${files.join(", ")}`);
      }

      const clip = await clipboardHash();
      if (lastClip !== null && clip && clip !== lastClip) {
        parts.push("Clipboard changed");
      }
      lastClip = clip;

      return parts.join(" · ");
    },
    close(): void {
      watcher?.close();
    },
  };
}
