/**
 * Native tool catalog + dispatcher.
 *
 * Maps the agent-facing bridge tools (`native_*`) onto the cross-platform
 * {@link NativeAdapter} methods. Each spec carries a JSON Schema (served at
 * `/api/tools/catalog`) and a `run` that calls the adapter and returns a
 * `{ message, data }` pair the bridge wraps into the dispatch response.
 *
 * Only the cross-platform core is exposed here (tree/locate/click/type/key/
 * focus/screen_grab/focus_window/click_pixel). The Windows-only UIA extras
 * (invoke/watch/baseline/…) are intentionally omitted from the default catalog.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type {
  NativeAdapter,
  NodeHandle,
  LocateQuery,
  ClickPixelArgs,
  PointerButton,
} from "@thesehands/native-adapter/types";

const execFileAsync = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function expandPath(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return path.join(homedir(), p.slice(2));
  return path.resolve(p);
}

/** Wait up to `ms` for a file to appear (cross-process Save-panel confirmation). */
async function waitForFile(target: string, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (existsSync(target)) return true;
    await sleep(120);
  }
  return existsSync(target);
}

/** Drive the frontmost UI (incl. out-of-process Save/Open panels) via System
 *  Events — more reliable for dialogs than CGEvent. */
async function sysKeystroke(text: string): Promise<void> {
  await execFileAsync("/usr/bin/osascript", [
    "-e",
    `tell application "System Events" to keystroke ${JSON.stringify(text)}`,
  ]);
}
async function sysKey(combo: { key: string; cmd?: boolean; shift?: boolean; opt?: boolean }): Promise<void> {
  const mods: string[] = [];
  if (combo.cmd) mods.push("command down");
  if (combo.shift) mods.push("shift down");
  if (combo.opt) mods.push("option down");
  const using = mods.length ? ` using {${mods.join(", ")}}` : "";
  await execFileAsync("/usr/bin/osascript", [
    "-e",
    `tell application "System Events" to keystroke ${JSON.stringify(combo.key)}${using}`,
  ]);
}
async function sysReturn(): Promise<void> {
  await execFileAsync("/usr/bin/osascript", ["-e", 'tell application "System Events" to key code 36']);
}
async function frontmostAppName(): Promise<string> {
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", [
      "-e",
      'tell application "System Events" to return name of first application process whose frontmost is true',
    ]);
    return stdout.trim();
  } catch {
    return "";
  }
}

export interface NativeToolResult {
  message: string;
  data?: unknown;
}

export interface NativeTool {
  name: string;
  description: string;
  /** JSON Schema for the tool's args (forwarded verbatim to the LLM spec). */
  parameters: Record<string, unknown>;
  run(adapter: NativeAdapter, args: Record<string, unknown>): Promise<NativeToolResult>;
}

const HANDLE_SCHEMA = {
  type: "object",
  description: "A NodeHandle returned by native_locate / native_tree.",
  properties: {
    id: { type: "string" },
    role: { type: "string" },
    name: { type: "string" },
    path: { type: "string" },
  },
  required: ["id"],
  additionalProperties: true,
} as const;

function asHandle(v: unknown): NodeHandle {
  if (!v || typeof v !== "object" || typeof (v as NodeHandle).id !== "string") {
    throw new Error("expected a NodeHandle object with a string `id`");
  }
  return v as NodeHandle;
}

function summarizeTree(node: { handle: NodeHandle; children: unknown[] }): string {
  let count = 0;
  const walk = (n: { children?: unknown[] }) => {
    count++;
    for (const c of n.children ?? []) walk(c as { children?: unknown[] });
  };
  walk(node);
  return `${count} node(s), root = ${node.handle.role ?? "?"} "${node.handle.name ?? ""}".`;
}

interface TreeNodeLike {
  handle: { id: string; role?: string; name?: string };
  children?: TreeNodeLike[];
}

/** Roles worth showing even without a name (they're actionable). */
const TREE_KEEP_ROLES = new Set([
  "AXButton", "AXTextField", "AXTextArea", "AXSecureTextField", "AXMenuItem",
  "AXMenuBarItem", "AXPopUpButton", "AXCheckBox", "AXRadioButton", "AXComboBox",
  "AXSheet", "AXDialog", "AXTabGroup", "AXLink", "AXSlider", "AXDisclosureTriangle",
]);

/**
 * Render the a11y tree as compact, indented TEXT — only named or actionable
 * nodes, capped. Far fewer tokens than JSON, and the model can actually read it
 * (the old count-only summary was useless and forced extra locate calls).
 */
export function renderTreeCompact(node: TreeNodeLike, cap = 70): string {
  const lines: string[] = [];
  const walk = (n: TreeNodeLike, depth: number): void => {
    if (lines.length >= cap) return;
    const role = n.handle.role ?? "";
    const name = (n.handle.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    const show = Boolean(role) && (name.length > 0 || TREE_KEEP_ROLES.has(role));
    if (show) {
      lines.push(`${"  ".repeat(Math.min(depth, 8))}${role}${name ? ` "${name}"` : ""} #${n.handle.id}`);
    }
    for (const c of n.children ?? []) walk(c, show ? depth + 1 : depth);
  };
  walk(node, 0);
  if (lines.length === 0) return "(no readable elements — the window may be empty or out-of-process)";
  return lines.join("\n") + (lines.length >= cap ? "\n…(truncated; native_locate to find more)" : "");
}

export const NATIVE_TOOLS: NativeTool[] = [
  {
    name: "native_tree",
    description:
      "Dump the accessibility tree of the active window (or a subtree under a given handle). Use this to see what's on screen before acting.",
    parameters: {
      type: "object",
      properties: { handle: HANDLE_SCHEMA, app: { type: "string", description: "Target app name (else the focused window)." } },
      additionalProperties: false,
    },
    async run(adapter, args) {
      const handle = args.handle ? asHandle(args.handle) : undefined;
      const app = args.app as string | undefined;
      let tree = await adapter.getTree(handle, app);
      let compact = renderTreeCompact(tree as unknown as TreeNodeLike);
      // AX can lag right after an app activates / a new window opens — the tree
      // comes back empty for a beat. Retry a few times with backoff.
      for (let i = 0; !handle && compact.startsWith("(no readable") && i < 3; i++) {
        await sleep(500 + i * 400);
        tree = await adapter.getTree(undefined, app);
        compact = renderTreeCompact(tree as unknown as TreeNodeLike);
      }
      return { message: `Screen (${summarizeTree(tree as never)})\n${compact}`, data: tree };
    },
  },
  {
    name: "native_locate",
    description:
      "Find UI elements in the accessibility tree by name/role/app. Returns NodeHandles to click, type into, or focus.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Accessible name (exact or substring)." },
        role: { type: "string", description: "Role filter, e.g. 'button', 'window'." },
        app: { type: "string", description: "App/process hint, e.g. 'Firefox'." },
        limit: { type: "number", description: "Max results." },
      },
      additionalProperties: false,
    },
    async run(adapter, args) {
      const handles = await adapter.locate(args as LocateQuery);
      const list = handles
        .map((h, i) => `  [${i}] ${h.role ?? "?"} "${h.name ?? ""}" (id=${h.id})`)
        .join("\n");
      return {
        message: `Located ${handles.length} element(s):\n${list}`,
        data: handles,
      };
    },
  },
  {
    name: "native_click",
    description: "Click an element previously returned by native_locate / native_tree.",
    parameters: {
      type: "object",
      properties: { handle: HANDLE_SCHEMA },
      required: ["handle"],
      additionalProperties: false,
    },
    async run(adapter, args) {
      const result = await adapter.click(asHandle(args.handle));
      return { message: `Clicked (method: ${result.method}).`, data: result };
    },
  },
  {
    name: "native_type",
    description:
      "Type text into an element (or the focused element if no handle is given).",
    parameters: {
      type: "object",
      properties: {
        handle: HANDLE_SCHEMA,
        text: { type: "string", description: "Text to type." },
        app: { type: "string", description: "Target app name (delivers to that app)." },
      },
      required: ["text"],
      additionalProperties: false,
    },
    async run(adapter, args) {
      const handle = args.handle ? asHandle(args.handle) : null;
      const text = String(args.text ?? "");
      await adapter.typeText(handle, text, args.app as string | undefined);
      return { message: `Typed ${text.length} character(s).` };
    },
  },
  {
    name: "native_type_into",
    description:
      "Find a field by name/role and type text into it RELIABLY (sets the field's value via accessibility — no focus guessing). Prefer this over native_type for entering text into a specific field, e.g. role 'AXTextArea' for a TextEdit document or 'AXTextField' for an input.",
    parameters: {
      type: "object",
      properties: {
        role: { type: "string", description: "Role of the field, e.g. 'AXTextArea', 'AXTextField'." },
        name: { type: "string", description: "Optional accessible name to disambiguate." },
        app: { type: "string", description: "Optional app hint." },
        text: { type: "string", description: "Text to set." },
      },
      required: ["text"],
      additionalProperties: false,
    },
    async run(adapter, args) {
      const handles = await adapter.locate({
        role: args.role as string | undefined,
        name: args.name as string | undefined,
        app: args.app as string | undefined,
        limit: 1,
      });
      const target = handles[0];
      if (!target) throw new Error(`no element matched role=${args.role ?? "*"} name=${args.name ?? "*"}`);
      await adapter.typeText(target, String(args.text ?? ""));
      return { message: `Typed ${String(args.text ?? "").length} char(s) into ${target.role ?? "?"} "${target.name ?? ""}".`, data: target };
    },
  },
  {
    name: "native_menu",
    description:
      "List the frontmost app's menu commands with their keyboard shortcuts (e.g. 'File > Save As… (⇧⌘S)'). Use this to discover what you can do and the hotkey for it, then native_key the shortcut or native_menu_invoke the command.",
    parameters: { type: "object", properties: { app: { type: "string", description: "Target app name (else frontmost)." } }, additionalProperties: false },
    async run(adapter, args) {
      if (!adapter.menuCommands) throw new Error("menu listing not supported on this platform");
      const cmds = await adapter.menuCommands(args.app as string | undefined);
      const enabled = cmds.filter((c) => c.enabled !== false);
      const lines = enabled.map((c) => `${c.path}${c.shortcut ? ` (${c.shortcut})` : ""}`).slice(0, 120);
      return { message: `Menu commands (${enabled.length}):\n${lines.join("\n")}`, data: cmds };
    },
  },
  {
    name: "native_menu_invoke",
    description:
      "Run a menu command directly by its title path, e.g. path ['File','Save As…'] or ['Format','Font','Bold']. The reliable way to execute an app command without hunting for a button. Opens the menu and presses the item.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "array", items: { type: "string" }, description: "Title path, e.g. ['File','Save As…']." },
        title: { type: "string", description: "Single command title (used if path is omitted)." },
        app: { type: "string", description: "Target app name (else frontmost)." },
      },
      additionalProperties: false,
    },
    async run(adapter, args) {
      if (!adapter.menuInvoke) throw new Error("menu invoke not supported on this platform");
      const res = await adapter.menuInvoke({
        path: args.path as string[] | undefined,
        title: args.title as string | undefined,
        app: args.app as string | undefined,
      });
      return { message: `Invoked menu command: ${res.invoked}`, data: res };
    },
  },
  {
    name: "native_key",
    description:
      "Send a key or key combo to the focused widget. Accepts chars ('a'), keysyms ('Return', 'Tab', 'Escape', 'F10'), or combos ('Ctrl+l', 'Alt+F10').",
    parameters: {
      type: "object",
      properties: {
        key: { type: "string" },
        app: { type: "string", description: "Target app name (delivers to that app, no focus steal)." },
      },
      required: ["key"],
      additionalProperties: false,
    },
    async run(adapter, args) {
      const key = String(args.key ?? "");
      await adapter.key({ key }, args.app as string | undefined);
      return { message: `Sent key: ${key}` };
    },
  },
  {
    name: "native_focus",
    description: "Move keyboard focus to an element. Returns whether it accepted focus.",
    parameters: {
      type: "object",
      properties: { handle: HANDLE_SCHEMA },
      required: ["handle"],
      additionalProperties: false,
    },
    async run(adapter, args) {
      const ok = await adapter.focus(asHandle(args.handle));
      return { message: ok ? "Focused." : "Element did not accept focus.", data: { focused: ok } };
    },
  },
  {
    name: "native_open_app",
    description:
      "Launch (or focus, if already running) a macOS app by its display name, e.g. 'System Settings', 'TextEdit', 'Calculator', 'Safari'. Use this to OPEN an app — native_focus_window only works on already-running apps. Waits briefly for the app to come to the front.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "App display name, e.g. 'System Settings'." } },
      required: ["name"],
      additionalProperties: false,
    },
    async run(_adapter, args) {
      const name = String(args.name ?? "").trim();
      if (!name) throw new Error("native_open_app: missing app name");
      // `open -a` is the reliable macOS launch path (resolves display names,
      // launches if needed, foregrounds if already running).
      await execFileAsync("/usr/bin/open", ["-a", name]);
      // CONFIRM it actually came to the front (don't blindly claim success — a
      // fullscreen app / game can hold focus). Poll the frontmost process.
      const key = name.toLowerCase().split(" ")[0]!;
      let front = "";
      for (let i = 0; i < 8; i++) {
        await sleep(300);
        try {
          const { stdout } = await execFileAsync("/usr/bin/osascript", [
            "-e",
            'tell application "System Events" to return name of first application process whose frontmost is true',
          ]);
          front = stdout.trim();
        } catch {
          /* ignore */
        }
        if (front.toLowerCase().includes(key) || name.toLowerCase().includes(front.toLowerCase())) break;
      }
      const ok = front.toLowerCase().includes(key);
      return ok
        ? { message: `"${name}" is now frontmost and ready.`, data: { frontmost: front } }
        : {
            message: `Launched "${name}", but "${front}" is still frontmost — another app (e.g. a fullscreen window/game) is holding focus. It must be closed or dismissed before "${name}" can be driven.`,
            data: { frontmost: front, blocked: true },
          };
    },
  },
  {
    name: "native_save_as",
    description:
      "Save the CURRENT document to an exact absolute file path in ONE step. Drives the Save dialog by keyboard and CONFIRMS the file landed on disk — use this instead of Cmd+S + hunting the panel (the panel is a separate process you can't see in the tree). The document's app must be frontmost. For a PLAIN-TEXT file, first run native_menu_invoke ['Format','Make Plain Text'] so it isn't saved as RTF.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute path, e.g. /Users/me/Desktop/out/app.conf" } },
      required: ["path"],
      additionalProperties: false,
    },
    async run(_adapter, args) {
      const target = expandPath(String(args.path ?? ""));
      if (!path.isAbsolute(target)) throw new Error("native_save_as needs an absolute path");
      // Reliable path: ask the FRONT app to save its document directly (no
      // out-of-process dialog to fight). Works for scriptable doc apps (TextEdit,
      // Pages, …) and lands the exact content on disk.
      const front = await frontmostAppName();
      if (front) {
        // Timeout-guard: a sandboxed app denied the path pops a blocking error
        // dialog and the AppleEvent hangs ~2 min. Cap at 4s, then dismiss the
        // dialog so the loop never stalls.
        await execFileAsync(
          "/usr/bin/osascript",
          ["-e", `tell application ${JSON.stringify(front)} to save document 1 in POSIX file ${JSON.stringify(target)}`],
          { timeout: 4000 },
        ).catch(() => {});
        if (await waitForFile(target, 1500)) {
          return { message: `Saved to ${target} via ${front} (confirmed on disk).`, data: { saved: true, path: target, via: "app-save" } };
        }
        // Dismiss a "couldn't save / no permission" error sheet if one is up.
        await sysReturn().catch(() => {});
        await sleep(200);
      }
      // Fallback: drive the Save panel by System Events keystrokes.
      const dir = path.dirname(target);
      const base = path.basename(target);
      await sysKey({ key: "s", cmd: true });
      await sleep(1000);
      await sysKey({ key: "a", cmd: true });
      await sleep(150);
      await sysKeystroke(base);
      await sleep(300);
      await sysKey({ key: "g", cmd: true, shift: true });
      await sleep(650);
      await sysKeystroke(dir);
      await sleep(300);
      await sysReturn();
      await sleep(650);
      await sysReturn();
      await sleep(400);
      await sysReturn(); // dismiss any keep-format/replace sheet
      if (await waitForFile(target, 2500)) {
        return { message: `Saved to ${target} (confirmed on disk).`, data: { saved: true, path: target, via: "dialog" } };
      }
      return {
        message: `Save did NOT reach ${target} (file not on disk). The document may not be frontmost, or the app isn't a standard document app.`,
        data: { saved: false },
      };
    },
  },
  {
    name: "native_open_file",
    description:
      "Open an EXISTING file (by absolute path) into the current app via the Open dialog, in one step. Drives the out-of-process Open panel by keyboard. The app must be frontmost; after this, native_tree to read the loaded content.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute path of the file to open." } },
      required: ["path"],
      additionalProperties: false,
    },
    async run(adapter, args) {
      const target = expandPath(String(args.path ?? ""));
      if (!existsSync(target)) throw new Error(`native_open_file: ${target} does not exist`);
      // Reliable: ask the front app to open the file directly (no dialog).
      const front = await frontmostAppName();
      if (front) {
        const r = await execFileAsync("/usr/bin/osascript", [
          "-e",
          `tell application ${JSON.stringify(front)} to open POSIX file ${JSON.stringify(target)}`,
        ]).then(() => true).catch(() => false);
        if (r) {
          await sleep(500);
          return { message: `Opened ${target} in ${front}. Read native_tree to see the content.`, data: { path: target, via: "app-open" } };
        }
      }
      // Fallback: drive the Open panel by System Events keystrokes.
      await sysKey({ key: "o", cmd: true });
      await sleep(900);
      await sysKey({ key: "g", cmd: true, shift: true });
      await sleep(650);
      await sysKeystroke(target);
      await sleep(300);
      await sysReturn();
      await sleep(650);
      await sysReturn();
      await sleep(500);
      return { message: `Requested open of ${target}. Read native_tree to see the loaded content.`, data: { path: target } };
    },
  },
  {
    name: "native_focus_window",
    description: "Raise + focus an ALREADY-RUNNING app by desktop app-id (e.g. 'org.telegram.desktop'). To launch an app, use native_open_app instead.",
    parameters: {
      type: "object",
      properties: { appId: { type: "string" } },
      required: ["appId"],
      additionalProperties: false,
    },
    async run(adapter, args) {
      const result = await adapter.focusWindow(String(args.appId ?? ""));
      return { message: `focus_window dispatched=${result.dispatched}`, data: result };
    },
  },
  {
    name: "native_clipboard_get",
    description: "Read the current clipboard (pasteboard) text. Use to capture a value you copied (Cmd+C) and carry it across apps.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async run() {
      const { stdout } = await execFileAsync("/usr/bin/pbpaste", [], { maxBuffer: 4 * 1024 * 1024 });
      return { message: `Clipboard: ${stdout.slice(0, 400)}`, data: { text: stdout } };
    },
  },
  {
    name: "native_clipboard_set",
    description: "Set the clipboard (pasteboard) text, so you can paste it (Cmd+V) into a field.",
    parameters: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
    async run(_adapter, args) {
      await execFileAsync("/usr/bin/pbcopy", [], { input: String(args.text ?? "") } as never);
      return { message: `Clipboard set (${String(args.text ?? "").length} chars).` };
    },
  },
  {
    name: "native_screen_grab",
    description: "Capture the full desktop as a PNG. Returns dimensions + base64 PNG bytes.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async run(adapter) {
      const grab = await adapter.screenGrab();
      return {
        message: `Captured desktop ${grab.width}x${grab.height} (PNG, ${grab.pngBase64.length} b64 chars).`,
        data: grab,
      };
    },
  },
  {
    name: "native_click_pixel",
    description: "Click at absolute desktop pixel coordinates.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number" },
        y: { type: "number" },
        button: { type: "string", enum: ["left", "right", "middle"] },
        app: { type: "string", description: "Target app name (delivers to that app)." },
      },
      required: ["x", "y"],
      additionalProperties: false,
    },
    async run(adapter, args) {
      const a: ClickPixelArgs = {
        x: Number(args.x),
        y: Number(args.y),
        button: (args.button as PointerButton | undefined) ?? "left",
      };
      await adapter.clickPixel(a, args.app as string | undefined);
      return { message: `Clicked pixel (${a.x}, ${a.y}) with ${a.button}.` };
    },
  },
];

export const NATIVE_TOOLS_BY_NAME: Map<string, NativeTool> = new Map(
  NATIVE_TOOLS.map((t) => [t.name, t]),
);
