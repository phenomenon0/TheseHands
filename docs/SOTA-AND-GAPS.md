# macOS computer-use: state of the art (June 2026) + our gaps

Synthesised from DeepWiki (trycua/cua, OmniParser, self-operating-computer,
open-interpreter, browser-use, macosworld) and web research. Sources at the end.

---

## 1. The SOTA picture

**The leader is `trycua/cua`** (17.7k★, YC-backed) — the reference macOS computer-use
stack. The field has converged on a few ideas:

- **Hybrid AX + vision, via Set-of-Marks (SoM)** is the winning observation. Return
  the **accessibility tree AND a screenshot**, tag actionable elements with an
  **index**, and have the model **click element #N** — not pixel coordinates.
  AX gives DOM-quality structure (50ms vs ~2.5s for a screenshot round-trip);
  vision disambiguates when AX is empty/duplicated. Pure-vision grounding tops out
  ~40% (OmniParser v2 = 39.5% on ScreenSpot-Pro), so tree-based addressing wins
  whenever a tree exists. ~40% of macOS apps have poor/no AX → vision is the fallback.
- **Composed planning + grounding**: a big LLM plans; a small specialist
  (UI-TARS-1.5-7B) does pixel grounding. (Agent-S3 = 72.6% on OSWorld with this.)
- **Background control via private SkyLight APIs**: `SLEventPostToPid` (auth-signed,
  Chromium-trusted, no cursor warp), `SLPSPostEventRecordTo` (yabai "focus-without-
  raise"), `SLEventSetAuthenticationMessage` (authentic keys for Chromium). cua is
  the only stack doing this; everyone else (pyautogui/VNC) steals focus by design.
- **AX-tree resurrection** for Chromium/Electron: set `AXManualAccessibility` +
  `AXEnhancedUserInterface` per snapshot; `_AXObserverAddNotificationAndCheckRemote`
  (private SPI) keeps occluded trees live; union `AXChildren ∪ AXWindows`;
  `_AXUIElementGetWindow` to scope to one window.
- **Isolation in a VM** (Lume / Virtualization.framework) — the field's answer to
  TCC/sandbox is "automate a VM, not the host," with TCC grants **baked into the
  image** (sqlite3 on TCC.db with SIP off, or a PPPC profile).

**Benchmarks tell the real story — macOS is HARD for everyone:**

| macOSWorld (202 macOS-native tasks) | English SR |
|---|--:|
| Claude Computer Use | ~40% (37% avg/5 langs) |
| OpenAI CUA | ~34% |
| Gemini 2.5 Pro | ~18% |
| GPT-4o | ~5% |
| UI-TARS-7B | ~5% |

Multi-app workflows: **3.7%**. ~70% of frontier agents are fooled by deceptive
pop-ups. So **even the best score ~37% on macOS** — the tasks we're failing are
the frontier for the whole field, not just us.

---

## 2. Where TheseHands stands

**What we have (solid):**
- A Swift **AX adapter** (tree/locate/AXPress-click/AXValue-type/key/menu) with
  bounded, frontmost-scoped resolution — **app-targeting / PID-pinning** so the
  user's other apps don't contaminate observations.
- An **LLM tool-calling loop** with batching, plan-first prompting, ping-back
  observations, **effect probes** (fs/clipboard), compact-text tree, context pruning.
- **`native_save_as` via app scripting** (`save document in POSIX file`) — this IS
  one of the SOTA techniques (background-safe, no panel) for scriptable apps.
- **PID-targeted CGEvent input** (`CGEventPostToPid`) — partial background control.
- A genuinely strong **eval harness**: execution-based verification, multi-run
  **pass@k/pass^k + Wilson CI**, **partial credit**, seeded **parameterization**,
  reward-labeled **trajectory traces**, and a **time eval** (per-tool latency,
  model-vs-hands split). This is *richer scoring than macOSWorld's* grading_command.
- A **dual adapter** (macOS AX + Linux AT-SPI) — the multi-platform seam SOTA lacks.

**Our gaps (vs SOTA), prioritized:**

| # | Gap | Impact | SOTA does |
|---|---|---|---|
| 1 | **No vision / Set-of-Marks** — we send a text tree only; blind on apps with sparse/no AX (Electron web, canvas, ~40% of apps) | **High** | AX tree + screenshot, click-by-index; vision fallback |
| 2 | **Out-of-process panel only half-solved** — we use app-script save (works for scriptable apps) but NOT driving the **panel service PID's AX tree** (Technique 1) or the Go-to-folder nested sheet. So non-scriptable apps + sandboxed off-limits paths fail. | **High** | enumerate "Open and Save Panel Service (App)" PID → `AXSetValue` its text field → Save (also grants the sandbox token) |
| 3 | **No VM isolation / baked TCC** — we run on the live host → sandbox + focus + contamination walls | **High (strategic)** | Lume/Tart VM with TCC grants baked in |
| 4 | **No SkyLight background input** — CGEventPostToPid fails for Chromium web + modal panels; we can leak focus | Medium | `SLEventPostToPid` + `SLPSPostEventRecordTo` |
| 5 | **No Chromium/Electron AX handling** — can't read web-content trees (affects Safari/web tasks) | Medium | `AXManualAccessibility`/`AXEnhancedUserInterface`/remote observer |
| 6 | **No grounding sub-model** — one model does plan + ground | Medium | big LLM plans, UI-TARS grounds |
| 7 | **AX-tree completeness** — no AXChildren∪AXWindows union / window-scoping (we hit empty/windowless trees) | Medium | union + `_AXUIElementGetWindow` |
| 8 | **No safety layer** for deceptive UI | Low (now) | (open problem for everyone) |

**Where we're arguably ahead:** the **eval methodology** (multi-run variance,
partial credit, parameterization, reward-labeled traces, time eval) is more
rigorous than most agent repos, which mostly have ad-hoc grading. That's a real asset.

---

## 3. The two walls that bit us — the *real* fixes the research surfaced

1. **Out-of-process Save/Open panel.** The XPC boundary does **not** block AX reads.
   The fix we hadn't implemented: find the **panel service PID**
   ("Open and Save Panel Service (AppName)"), `AXUIElementCreateApplication(thatPID)`,
   walk to its `AXTextField`, **`AXSetValue` the path**, press Save — no host focus
   needed. (Our app-script save is the other valid path, but only for scriptable apps,
   and it does NOT grant a sandbox token, which is why off-limits paths fail.)
2. **Sandbox/TCC.** Driving the panel correctly makes the **kernel issue a
   sandbox-extension token** for the chosen path — so a *properly driven panel* is
   how a sandboxed app legitimately writes off-limits paths. The robust alternative
   is **baking TCC grants into a VM** (`sqlite3` TCC.db with SIP off, or a PPPC
   profile, or the Tart/Lume pipeline) — which also kills focus-leak + contamination.

---

## 4. Recommended roadmap (gap-closing, ordered)

1. **macOS VM track (Tart/Lume) with baked permissions** — strategic unlock for #2,
   #3, focus-leak, contamination, and Full Disk Access in one move. (TH-300.)
2. **Panel-service-PID driver** for Save/Open (Technique 1) — fixes the dialog wall
   for non-scriptable apps and grants sandbox tokens. (New helper op.)
3. **Vision + Set-of-Marks observation** — add screenshot + OmniParser-style numbered
   overlay + click-by-index, so we're not blind on no-AX apps. (Biggest capability gap.)
4. **AX-tree completeness** (AXChildren∪AXWindows, window-scoping) + **Chromium/Electron
   AX** enablement.
5. **SkyLight background input** (SLEventPostToPid) — true no-focus-steal. (Advanced.)
6. **Composed planning + grounding** model split.

The throughline: **our loop + harness are competitive; our hands are AX-only and
host-bound.** Closing the vision/SoM gap and moving to a VM (with the panel-service-PID
trick) is what separates us from the cua-class SOTA.

---

## Sources
trycua/cua (incl. `blog/inside-macos-window-internals.md`, `platform-macos/src/input/skylight.rs`),
macOSWorld (arXiv:2506.04135, showlab/macosworld), Agent-S3 (simular.ai),
UI-TARS (arXiv:2501.12326 / 2509.02544), OmniParser v2 (microsoft), Screen2AX
(arXiv:2507.16704, MacPaw), Holo3 (hcompany.ai), axcli (andelf), osaurus-macos-use,
Apple App Intents / WWDC25-26, Apple Dev Forums 724835 & 759745 (panel service),
DocSystem/tccutil, carlashley/tccprofile, cirruslabs/tart, alt-tab-macos PrivateApis.swift.
