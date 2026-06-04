# The Shadow Realm — isolating the agent from (and for) the user

Deep research follow-up to Phase 1. **Why does your working / other apps disturb
the agent, and how do we run it in a parallel, isolated environment?**

Sourced from the macOS internals, Apple's Virtualization.framework, OSWorld /
WindowsAgentArena / Anthropic computer-use, the trycua/cua macOS internals
write-up, and a code audit of our own helper. Citations at the end.

---

## 1. Why your desktop disturbs the agent (root cause)

macOS has **one global keyboard focus and one frontmost app**, and two of our
behaviors collide with that:

1. **Synthetic input goes to whoever's frontmost.** `CGEventPost` (our `key` and
   `click_pixel` paths) injects into the global HID stream — it lands on the
   frontmost app. So a fullscreen game eats the agent's keystrokes, and the
   agent's keystrokes would land on *your* window. This is physics, not a bug.
2. **We observe the *frontmost* app.** Our `tree` / `locate` / `menu` default to
   `NSWorkspace.frontmostApplication`. When Dota 2 / Telegram is in front, the
   agent reads *that* app's tree (exactly the `root = "Dota 2"` contamination we
   kept hitting). It's not random flakiness — we literally pointed at the wrong app.

**The key realization:** these two are *separable*. The accessibility (AX) API
and synthetic input (`CGEvent`) are different subsystems with different focus
rules — and **most of what the agent does can run on a *background* app, by PID,
without touching global focus at all.**

---

## 2. AX vs CGEvent — what's background-safe (the map)

| Primitive | Background-safe on a non-frontmost app? | Mechanism |
|---|---|---|
| read tree | **Yes, fully** | `AXUIElementCreateApplication(pid)` — reads any app by PID |
| click element | **Yes** (most controls) | `AXUIElementPerformAction(kAXPressAction)` |
| set text value | **Yes** | `AXUIElementSetAttributeValue(kAXValue)` — what `native_type_into` uses |
| focus element / window | **Yes** | AX (`AXRaise`, `activate`) |
| invoke menu command | **Yes** (the AXPress itself) | `AXPress` on the menu item |
| send raw key (Cmd+S) | **No** (global) | `CGEventPost` → frontmost. `CGEventPostToPid` targets a PID (AppKit ok, Chromium web no) |
| click pixel | **No** (global cursor) | `CGEventPost` → moves the real cursor |

**Two hard rules:**
- `AXUIElementCreateApplication(pid)` + AX actions → **never need frontmost, never
  steal focus.** A screen reader drives background apps this way all day.
- `CGEventPost` (non-pid) → **always** global frontmost. The focus-stealer.

**Our code already half-does the right thing** (audit of `main.swift`):
- Handle IDs embed the PID (`"<pid>:<path>"`), so once `locate` returns a handle,
  every downstream `click`/`type`/`focus`/`tree` is **already PID-pinned** — not
  frontmost-dependent.
- `typeText` with a handle sets `AXValue` *first* (background-safe); only falls to
  CGEvent without a handle.
- `click` tries `AXPress` first (background-safe); only falls to CGEvent mouse on miss.
- **The contamination is only at *discovery*** — `locate`/`tree`/`menu` default to
  frontmost — **and in the two pure-CGEvent ops** (`key`, `click_pixel`).

Caveats from the research: menu items often report `AXEnabled=false` when their app
isn't frontmost (so background menu invocation is unreliable for some apps);
Electron apps freeze their AX tree when occluded (needs a private SPI
`_AXObserverAddNotificationAndCheckRemote`); Chromium *web content* rejects
`CGEventPostToPid` clicks unless stamped via the private SkyLight `SLEventPostToPid`.

---

## 3. Two tiers of "shadow realm"

### Tier A — same-machine **Background Mode** (no VM; near-term; fixes our pain)
Run the agent against a **specific app by PID** using **AX-first** primitives, so
it works *behind* your active window and your other apps stop contaminating it.

- **Pin to a target PID** (captured from `open_app`) and stop defaulting `locate`/
  `tree`/`menu` to frontmost → kills the Dota 2/Telegram contamination. *Code audit
  says: easy, mostly plumbing — handles are already PID-pinned; ~a few lines per op
  + a TS-side "current target PID" stamped onto each command.*
- **Prefer AX over CGEvent:** route "Cmd+S" → `native_menu_invoke ['File','Save…']`
  (already AXPress), use `set AXValue` for typing (already), `AXPress` for clicks.
- **For raw keys to a background AppKit app:** `CGEventPostToPid(pid, …)` instead of
  global `CGEventPost`.
- **Limit:** not *true* isolation — a fullscreen game still owns the shared cursor
  (so `click_pixel` is unsafe), and some menus/Electron apps need brief activation.
  But it gets us "agent works while you keep using your Mac," and it removes the
  contamination that's been blocking our evals.

### Tier B — **true isolation** (VM/container; for clean, parallel eval)

| Option | AX/a11y | Input | Isolation | Parallel | Notes |
|---|---|---|---|---|---|
| **macOS VM** (Virtualization.framework via Tart/Lume) | full AX | full CGEvent | complete (separate OS) | **2 per host** (kernel-enforced) | best macOS correctness; ~5% overhead |
| **Linux Docker + Xvfb + AT-SPI** | full AT-SPI | xdotool/pyautogui | complete (per-DISPLAY) | **20–40 / host** | the OSWorld / Anthropic model — and **we already have a Linux AT-SPI adapter** |
| **Cloud Mac** (Scaleway ~€0.22/hr; EC2 Mac ~$6.50/hr, 24h min) | full | full | complete (separate machine) | fleet | macOS-native at scale; Scaleway cheap, EC2 expensive |
| Fast user switching | **broken** | broken | — | — | background session's WindowServer is severed; AX goes stale. Dead end. |
| Virtual display only (BetterDisplay/SkyLight) | partial | partial (private SPI) | **none** (shared session) | no | "shadow in plain sight"; fragile vs fullscreen apps |

**For parallel reproducible eval, the standout is Linux + Xvfb + AT-SPI** — because
TheseHands *already ships* `linux-atspi.ts`. The agent loop + harness can run
unchanged inside a headless Ubuntu container driving real Linux GUI apps, fully
isolated, dozens in parallel, snapshot-reset per task. This is exactly how OSWorld
(VMware/Docker + AT-SPI + an in-VM Flask `/screenshot` + `/accessibility` + `/action`
server) and Anthropic's computer-use-demo (Xvfb + x11vnc + xdotool) work.

---

## 4. Recommended plan (Phase 2)

- **Phase 2a — Background Mode (macOS, same machine).** PID-pinning + AX-first.
  *Directly fixes the contamination we keep hitting AND lets the agent run while you
  work.* Highest near-term value, modest code. Add a `targetPid` that `open_app`
  captures and every op honors; add an `axOnly` mode that turns CGEvent fallbacks
  into errors and routes hotkeys through `menu_invoke`.
- **Phase 2b — Linux headless sandbox (scale + true isolation for eval).** A Docker
  image (Xvfb + openbox + dbus + at-spi2-core, `GTK_MODULES=gail:atk-bridge`,
  `NO_AT_BRIDGE=0`) running the agent against our `linux-atspi` adapter; an
  OSWorld-style host wrapper resets an ephemeral container per task. Run the whole
  eval suite N-way parallel, reproducibly, on a Linux box — no Mac desktop involved.
- **Phase 2c — macOS VM (optional).** Tart/Lume guest for isolated macOS-native runs
  when a task needs a real Mac app; mind the 2-VM/host limit.

The pragmatic sequence: **2a unblocks daily use and our current evals now; 2b gives
the scalable, contamination-proof eval harness; 2c is for macOS-native breadth later.**

---

## 5. Sources

macOS internals & background automation: trycua/cua *inside-macos-window-internals*
(SkyLight `SLEventPostToPid`/`SLPSPostEventRecordTo`, `_AXObserverAddNotificationAndCheckRemote`),
Apple `AXUIElementCreateApplication` / `CGEvent.postToPid` docs, Hammerspoon FAQ,
`axcli`, cliclick #136, Keyboard Maestro per-app keystrokes, Apple Dev Forums 724835.
Virtualization: Apple Virtualization.framework, Tart/Orchard, trycua/Lume, the
XNU-enforced 2-VM limit (Khronokernel), AWS EC2 Mac (24h min), Scaleway Apple Silicon,
BetterDisplay. Isolation/eval: OSWorld (NeurIPS 2024) server/providers, WindowsAgentArena
(arXiv 2409.08264), Anthropic computer-use-demo Dockerfile, AT-SPI2 / pyatspi2,
Firecracker snapshots. (Full URLs in the research transcript.)
