# Proving TheseHands end-to-end

A plan to prove the full stack — **persona instruction → agent loop → hands →
real macOS app → execution-based verification** — actually works, and to localize
**what breaks and where** along the way.

The eval harness, traces, and loop already exist. This document defines *what to
prove*, *how we'll know it's proven*, and *the ordered work to get there*.

---

## 1. Definition of done

TheseHands is "end-to-end working" when, **with verification we trust** (real end
state, never the agent's word), it reliably completes realistic tasks for real
users:

- **Tier 0 (smoke):** open an app, type, save → **100% full-solve** over 5 runs.
- **Tier 1 (core single-app):** file ops, dictate-a-note, simple settings →
  **≥ 80% full-solve**, mean partial-credit **≥ 0.9**.
- **Tier 2 (multi-step):** find/replace, data transform, system config →
  **≥ 50% full-solve**, mean **≥ 0.7**.
- **Tier 3 (cross-app):** read-from-A → act-in-B → **≥ 30% full-solve** (the
  OSWorld/macOSWorld frontier; SOTA agents sit ~3–20% here).

All numbers are **multi-run** (N ≥ 5 dev, ≥ 10 release) with pass@k / pass^k and
Wilson CIs, and **partial credit** so we see *progress*, not just pass/fail.

**Latency budgets (the time eval).** Speed is part of "working" — every run is also
timed, per-tool and model-vs-hands:

- **per-tool p95 ≤ 2.0s** (today `native_locate` blows this — the bottleneck).
- **Tier-1 task wall-clock ≤ 30s**, Tier-2 ≤ 75s, Tier-3 ≤ 150s (at N≥5).
- **majority of time should be the model thinking, not the hands** — once the
  hands are fast, `hands%` should drop well below `model%`. Today it's inverted
  (hands dominate because of `locate` timeouts), which is itself the signal.

---

## 2. The five personas

Each persona is a real user with real jobs-to-be-done; the tasks are their actual
problems, with deterministic checks.

| Persona | Who | Jobs-to-be-done | Apps | Why they stress the system |
|---|---|---|---|---|
| **Maya** | Executive assistant | organize files, fix documents, capture info into notes | Finder, TextEdit, Notes | breadth of everyday office work; cross-app capture |
| **Devon** | Developer / power user | toggle system settings, create config files | System Settings, Finder, TextEdit | deep nested settings UI; exact file content |
| **Priya** | Data analyst | filter/sort/transform text data, count, compute | TextEdit, Calculator | perception + reasoning over data; precise output |
| **Sam** | Researcher | read a web page, capture a value into a file/note | Safari, TextEdit, Notes | browser a11y; address bar; web → app |
| **Riley** | Hands-free / accessibility user | operate the Mac for everyday tasks reliably | TextEdit, Calculator, Notes | the *core* TheseHands use case — reliability is the product |

Riley is the north star: TheseHands exists so someone who can't drive a
mouse/keyboard can still operate their computer. If Riley's Tier-1 tasks aren't
rock-solid, nothing else matters.

---

## 3. Capability matrix

What each persona's tasks require from the hands. ✅ works · ⚠️ flaky · ❌ broken
(as of the first DeepSeek-V4 run).

| Capability | Hands tool | Status | Used by |
|---|---|---|---|
| Launch an app | `native_open_app` | ✅ (just added) | all |
| Read the a11y tree | `native_tree` | ✅ | all |
| Locate an element | `native_locate` | ❌ **slow / times out** | all |
| Click an element | `native_click` | ✅ (when located) | all |
| Type into focused field | `native_type` | ⚠️ **needs click-to-focus first** | all |
| Send key / combo | `native_key` | ✅ | all |
| Screenshot | `native_screen_grab` | ✅ | Sam, Priya |
| Pixel click (last resort) | `native_click_pixel` | ✅ | fallback |
| Address-bar navigation | (Cmd+L + type) | ⚠️ depends on type-focus | Sam |
| Menu / nested-settings nav | locate + click | ❌ (gated by locate) | Devon |

**The two ❌/⚠️ rows are the whole story.** Everything else works. Fix `locate`
and type-focus and most Tier-1/2 tasks become reachable.

---

## 4. The problem suite (encoded, runnable)

In `eval/tasks/personas.ts`. Every task has execution-based verification (fs /
shell / `osascript` / `defaults`), is parameterized where memorization is a risk,
and maps to an OSWorld task family.

| id | persona | tier | OSWorld family | verification |
|---|---|--:|---|---|
| `riley-open-and-front` | riley | 1 | OS / app launch | osascript frontmost == Calculator |
| `riley-dictate-note` | riley | 1 | Writer (text entry) | file content |
| `devon-write-config` | devon | 1 | VS Code (file create) | shell exact lines |
| `maya-organize-by-type` | maya | 1 | file manager ops | shell (moved + none-left) |
| `maya-fix-memo` ⚙️ | maya | 2 | Writer find/replace | file includes/excludes |
| `priya-dedupe-sort` | priya | 2 | Calc/text transform | shell (unique+sorted) |
| `priya-error-count` ⚙️ | priya | 2 | Calc/log analysis | file == count |
| `devon-finder-show-extensions` | devon | 2 | OS settings | `defaults read` == 1 |
| `devon-enable-dark-mode` | devon | 2 | OS settings | osascript appearance |
| `riley-grocery-note` | riley | 2 | Notes (structured) | osascript Notes body |
| `maya-note-from-file` ⚙️ | maya | 3 | multi-app capture | osascript Notes |
| `sam-read-local-page` ⚙️ | sam | 3 | Chrome read → file | file == value |
| `sam-page-to-note` ⚙️ | sam | 3 | Chrome → Notes | osascript Notes |

⚙️ = seeded-parameterized (fresh values per run; no memorization).
Plus the core suite (`calculator-compute-to-file`, `csv-filter-sort-extract`,
`textedit-case-sensitive-replace`, `finder-batch-rename-ext`, an infeasible task).

Web tasks use **local `file://` pages** seeded by setup — real browser a11y +
address-bar work, but **zero network flakiness** in verification.

Run them:
```bash
bun run eval --persona riley --tier 1 --runs 5     # Riley's smoke set
bun run eval --tier 2 --runs 5                       # all Tier-2
bun run eval --runs 10                               # the whole suite
```

---

## 5. Predicted breakage map — what will break, and where

From the first real run + the architecture, here's where failures will cluster
and the exact code to look at. This is the "test what breaks and where" map.

| Symptom | Root cause | Where in code | Affects |
|---|---|---|---|
| `native_locate` times out (5s) | unbounded a11y tree walk in the Swift helper; ~tens of seconds on big apps (Chrome, System Settings) | `scripts/macos-ax-helper/Sources/MacOSAXHelper/main.swift` (locate) + `HELPER_TIMEOUT_MS` in `packages/native-adapter/src/macos-ax.ts` | **all** — the #1 blocker |
| Typed text lands in the wrong app | blind `native_type` posts CGEvents to the frontmost key window; a fresh doc / Spotlight isn't first responder until clicked | helper `typeText` (no-handle path) + loop prompt | Riley, Maya, Priya, Sam |
| Can't reach a nested setting | locate gating + no scroll primitive for long settings panes | locate (above) + missing `native_scroll` | Devon |
| Address bar gets no text | type-focus (above) — Cmd+L opens the bar but keys go elsewhere | type-focus | Sam |
| Notes/Calendar verify is flaky | iCloud sync lag; AppleScript settle timing | task `knownFlaky` + settle delay | Maya, Riley, Sam |
| Cross-app state lost | no clipboard primitive; agent must retype | missing `native_clipboard_get/set` | Maya, Sam |
| Huge screenshots bloat reasoning | `native_screen_grab` returns full-desktop PNG | discourage in prompt; prefer tree | Priya, Sam |

---

## 6. Fix roadmap (ordered to unblock the suite)

1. **🔴 `native_locate` performance** — bound the helper's tree walk (max-nodes +
   max-depth, return partial matches), raise the adapter timeout to ~15s. *Unblocks
   essentially every task.* (Swift change + `swift build` + re-run 51 adapter tests.)
2. **🟠 Type-focus** — make `native_type` click/focus the target first when given a
   handle; teach the loop to `locate → click → type`. Add a `native_type_into`
   compound (locate-by-query → click → type) so the agent has a one-shot reliable path.
3. **🟡 `native_scroll`** — scroll a pane/list (System Settings, long docs).
4. **🟡 `native_clipboard_get/set`** — robust cross-app value transfer (Maya, Sam)
   instead of retyping.
5. **🟢 Address-bar helper** — a `native_open_url` (or `open <url>`) so Sam's web
   tasks don't depend on typing into Safari's bar.
6. **🟢 Isolation hardening** — APFS `tmutil` snapshot per task for system-mutating
   tasks (Devon), beyond dir-cleanup teardown.

Each fix is validated by re-running the affected persona/tier and watching the
mean-score move — the harness *is* the regression test.

---

## 7. OSWorld integration (the real thing, later)

The persona suite above is macOS-native adaptations of OSWorld task *families*.
For the actual benchmark:

- **TheseHands already ships a Linux AT-SPI adapter** (`linux-atspi.ts`). OSWorld
  runs on Ubuntu VMs with AT-SPI — so the same loop + hands can target **real
  OSWorld tasks** by selecting the Linux adapter inside the VM. That's the path to
  leaderboard-comparable numbers.
- Plan: (a) stand up an OSWorld Ubuntu VM; (b) run the agent-loop inside it against
  the Linux hands; (c) adopt OSWorld's `config`/`evaluator` JSON directly (our
  schema already mirrors setup/postconfig/verify/teardown); (d) add an OSWorld
  task-JSON → `EvalTask` importer so their 369 tasks load into this harness.
- Until then, the macOS persona suite proves the stack end-to-end on the platform
  the hands are most mature on, and the breakage map tells us where to invest.

---

## 8. Milestones

| Phase | Exit criterion |
|---|---|
| **P0 — rig proven** | ✅ done: harness + traces + loop run end-to-end; oracle green; DeepSeek-V4 integrated |
| **P1 — hands reliable** | `locate` < 2s p95, type-focus fixed; Tier-0 smoke = 100% over 5 runs |
| **P2 — Riley solid** | Riley Tier-1 ≥ 80% full-solve, mean ≥ 0.9 (the product floor) |
| **P3 — single-app breadth** | all Tier-1 ≥ 80%; Tier-2 ≥ 50% mean ≥ 0.7 |
| **P4 — cross-app** | Tier-3 ≥ 30% full-solve; web → app works |
| **P5 — OSWorld** | agent-loop runs real OSWorld on Ubuntu via the Linux adapter |

We are at the **P0 → P1** boundary: the rig is proven; the next unit of work is
the `native_locate` fix, which P1 hinges on.

---

## 9. How we'll read results

Every run emits:
- a markdown/JSON **report** — mean score, full-solve SR, pass@k, pass^k, CI,
  flaky flags, per-task steps + wall-clock seconds;
- a **time eval** section — per-tool latency (n, p50, p95, max, error/timeout %,
  over-budget 🔴), and the per-run **model-vs-hands** split. This is how we'll
  prove the `locate` fix worked: its p95 drops under budget and `hands%` falls;
- **reward-labeled trajectory traces** (now also carrying per-step latency +
  model/tool split). The traces are the debugger: when a task fails, the action
  log shows the exact tool that broke, how long it took, and why — that's how the
  breakage map was built and how we verify each fix moves the number.
