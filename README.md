# TheseHands

**A computer-use agent and the cross-platform native control adapter that gives it hands.**

TheseHands reads the desktop's *accessibility tree* — the same structured UI model
screen readers use — and drives it: locate an element by name/role, click it, type
into it, send keys, or click raw pixels. It works against the OS accessibility APIs
directly (no OCR, no brittle screen-scraping):

| Platform | Backend |
|----------|---------|
| macOS    | Accessibility (AX) |
| Linux    | AT-SPI |
| Windows  | UI Automation (UIA), via a bundled C# host (`win-host/`) |

On top of the hands sits an optional **agent** (a `pi-agent-core` runtime) that an
LLM drives through a small HTTP **bridge** — so a model can read the screen and act.

> Extracted from the Control-Deck project. The native adapter, agent runtime, and
> launcher are lifted as-is; the bridge host and CLI are new, purpose-built glue.

## Layout

```
packages/
  native-adapter/   the hands — getNativeAdapter() ⇒ locate/click/type/key/tree/grab
  bridge/           HTTP host exposing the hands over the agent tool-host contract
  agent-loop/       the brain — an LLM drives the hands via tool-calling (perceive→act)
  agent/            full pi-agent-core runtime (HTTP/SSE wire), self-contained
  launcher/         spawn + health-probe the agent runtime
cli/                the `thesehands` command
eval/               execution-based, multi-run eval harness (OSWorld-style)
win-host/           C# UI Automation host (Windows backend for native-adapter)
docs/native-adapter/ skill + per-app/workflow notes for driving real apps
```

## The brain (agent-loop)

`packages/agent-loop` is the perceive → decide → act loop: an LLM sees the
accessibility tree and calls the `native_*` tools to drive the desktop, looping
until done. It's not a script — it adapts to what's on screen. Pluggable model
(Anthropic / OpenAI / OpenAI-compatible local), reusing the bridge's tool specs.

```bash
ANTHROPIC_API_KEY=sk-...  # or OPENAI_API_KEY
bun run eval --runs 5     # measure it (see eval/README.md)
bun run eval --oracle     # key-free harness self-test
```

## Quick start

```bash
bun install

# read the active window's accessibility tree
bun run hands tree

# find and click a button
bun run hands locate --name "Save" --role button
bun run hands click <id-from-locate>

# type, send keys, screenshot, click a pixel
bun run hands type "hello world"
bun run hands key "Ctrl+l"
bun run hands grab out.png
bun run hands pixel 400 300
```

### Driving it with the agent

```bash
# expose the hands over HTTP for the agent
bun run bridge            # → http://127.0.0.1:4250

# or start the bridge AND the agent runtime together
bun run hands agent
```

The bridge serves:
- `GET /api/tools/catalog` — the `native_*` tool list (JSON Schema params)
- `POST /api/tools/bridge` — `{ tool, args, ctx }` ⇒ `{ success, message, data }`

Point the agent's `BRIDGE_URL` at the bridge and it picks up the hands as tools.

## macOS

The macOS backend drives Accessibility (AX) through a small compiled Swift
helper, `scripts/macos-ax-helper.bin`. A prebuilt **arm64** binary is committed,
so the hands run out of the box on Apple Silicon — no Xcode needed. To rebuild
(or build for Intel) from `scripts/macos-ax-helper/`:

```bash
bun run build:macos-helper   # requires Xcode Command Line Tools (swift)
```

**Permissions** (System Settings → Privacy & Security), granted to whatever runs
the process (your terminal, or the app bundle):
- **Accessibility** — required for `tree` / `locate` / `click` / `type` / `key` / `focus`
- **Screen Recording** — required for `grab`

`screenGrab` shells to the built-in `/usr/sbin/screencapture`; everything else
goes through the helper. Override the helper path with `THESEHANDS_MACOS_HELPER`.

## Windows

The Windows backend talks to a small .NET host:

```bash
bun run build:win-host    # builds win-host/ (requires the .NET SDK)
```

See `win-host/README.md` and `docs/native-adapter/windows.md`.

## Status

Early extraction. The native adapter and agent carry their original test suites
(`bun test`). macOS/Linux hands run directly; Windows needs the built host.
