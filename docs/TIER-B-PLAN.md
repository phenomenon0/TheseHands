# Tier B — Isolated parallel sandbox ("Shadow Realm") · Engineering plan

Written as a Jira epic with vertical-slice tickets, acceptance criteria,
dependencies, and estimates. Grounded in the shadow-realm research
([SHADOW-REALM.md](./SHADOW-REALM.md)) and the OSWorld / Anthropic computer-use
reference architectures.

---

## EPIC — TH-200: Run the agent in an isolated, parallel sandbox

**Goal.** Run the full TheseHands agent + eval harness inside a disposable,
reproducible environment that (a) the user's desktop can't disturb and (b) can't
disturb the user's desktop, and that scales to **N tasks in parallel** with clean
per-task state — so we get trustworthy, contamination-free eval numbers and a
training-data factory.

**Why now.** Every recent eval run was corrupted by host desktop state (fullscreen
games stealing focus, frontmost-app contamination, out-of-process panels). Tier A
mitigates this on-device; Tier B removes the host from the loop entirely and unlocks
parallelism the laptop can't give us.

**Primary bet.** Linux + Xvfb + AT-SPI in Docker (the OSWorld / Anthropic model) —
**we already ship `linux-atspi.ts`**, so the agent loop + harness run unchanged
against real Linux GUI apps, 20–40 per host. A macOS-VM variant (Tart/Lume) is a
parallel track for macOS-native breadth.

**Success metrics (Definition of Done for the epic).**
- The Tier-1 eval suite runs **0% host-contaminated** (no frontmost/focus flakiness) and **≥10× parallel** on one Linux host.
- A task starts from **byte-identical clean state** every run (idempotency pre-check passes 100%).
- A full Tier-1+2 suite (N≥10 runs/task) completes in **< 15 min** wall-clock.
- Trajectory traces + scores produced identically to local runs (same schema).

**Out of scope (this epic).** macOS-native VM at scale (separate epic TH-300);
Windows sandbox (TH-400); GPU-accelerated rendering.

**Cross-modality coverage** — the sandbox must serve the agent's full modality set:

| Modality | Linux sandbox | macOS VM (TH-300) | Notes |
|---|---|---|---|
| Accessibility tree (perception) | AT-SPI2 / `linux-atspi.ts` | AX / `macos-ax` | our dual adapter already covers both |
| Screenshot (perception) | `scrot`/X11 grab | `screencapture` | for vision/OCR fallback |
| Element actions (AXPress/setValue) | AT-SPI actions | AX actions | background-safe |
| Synthetic input (keys/mouse) | `xdotool`/XTEST or `uinput` | CGEvent | fully isolated per DISPLAY |
| Menu/commands | AT-SPI menus | AX menu_invoke | parity target |

---

## Tickets

### TH-201 · Base sandbox image (Xvfb + AT-SPI + WM)  ·  `infra`  ·  5 pts
**As** the harness, **I want** a Docker image with a headless display + accessibility
bus **so that** GUI apps run and expose an a11y tree with no physical display.

**Scope.** `Dockerfile` (Ubuntu 22.04): `xvfb`, `openbox`, `dbus`,
`at-spi2-core`/`at-spi2-utils`, `gir1.2-atspi-2.0`, `xdotool`, `scrot`; env
`GTK_MODULES=gail:atk-bridge`, `NO_AT_BRIDGE=0`, `QT_ACCESSIBILITY=1`. `entrypoint.sh`
starts `Xvfb :99`, `dbus-launch`, `at-spi-bus-launcher --launch-immediately`, `openbox`.

**Acceptance criteria.**
- [ ] `docker run` boots; `DISPLAY=:99` live.
- [ ] Launch `gedit`; `python3 -c "import pyatspi; ..."` returns a non-empty tree for it.
- [ ] `xdotool type` lands keystrokes in the focused app; `scrot` produces a PNG.
- [ ] No systemd; D-Bus **session** bus used (not system bus).

**Risks/notes.** The 6 AT-SPI gotchas (session-vs-system bus, `DBUS_SESSION_BUS_ADDRESS`
inheritance, `NO_AT_BRIDGE`, `GTK_MODULES`, explicit `at-spi-bus-launcher`, env-on-`Popen`)
— document each in the image README. **Dep:** none. **Blocks:** TH-202, TH-203.

---

### TH-202 · In-container agent host (the modality server)  ·  `backend`  ·  5 pts
**As** the agent loop, **I want** to drive the sandbox over a thin local interface
**so that** the same loop runs in-container against the Linux hands.

**Scope.** Run the agent loop *inside* the container using `linux-atspi.ts` directly
(no HTTP needed — the loop + adapter are already in-process). Provide a small CLI
entry (`thesehands-sandbox-run`) that takes a task + model config and emits the
trajectory/score JSON to a mounted volume. (Optional: an OSWorld-compatible
`/screenshot` + `/accessibility` + `/action` HTTP shim for interop — separate ticket.)

**Acceptance criteria.**
- [ ] `getNativeAdapter()` selects the linux adapter in-container; `tree/locate/click/type/key` work against a real app (gedit).
- [ ] A trajectory + report JSON is written to the mounted output dir, identical schema to local runs.
- [ ] `--effect-probe` watches the container's working dir (reuses `effects.ts`).

**Dep:** TH-201. **Blocks:** TH-204, TH-205.

---

### TH-203 · `linux-atspi` adapter parity audit  ·  `backend`  ·  3 pts
**As** the agent, **I want** the Linux adapter to expose the same capabilities as macOS
**so that** tasks behave the same across modalities.

**Scope.** Audit `linux-atspi.ts` against the `NativeAdapter` interface: confirm
`tree/locate/click/type/key/focus/screenGrab` work; add `menuCommands`/`menuInvoke`
(AT-SPI menus) and app-targeting (by application name/pid) to match Tier A. Map the
compact-tree renderer + ping-back to AT-SPI roles.

**Acceptance criteria.**
- [ ] Capability matrix (macOS vs Linux) in the doc; every core op ✅ on Linux or a logged gap.
- [ ] App-targeting works (read a specific app's tree, not "active window").
- [ ] At least one persona task (e.g. `priya-dedupe-sort` adapted to gedit) passes end-to-end in-container with the oracle.

**Dep:** TH-201. **Parallel with:** TH-202.

---

### TH-204 · Ephemeral-container host orchestrator  ·  `backend`  ·  5 pts
**As** the eval harness, **I want** to spawn one disposable container per task
**so that** every run starts clean and many run at once.

**Scope.** A host-side `ContainerEnv` (TS): `reset()` = `docker run --rm` from the
committed image on a free port; `run(task)` = exec the in-container runner; collect
JSON; `docker stop/rm`. Port-allocation lock; readiness poll. Wire into `runner.ts`
behind an `--env=container` flag (default stays local).

**Acceptance criteria.**
- [ ] `bun run eval --env=container --task X` runs the task in a fresh container and returns the same report shape.
- [ ] Container is removed after each run (no leak); `docker ps` clean.
- [ ] Idempotency pre-check passes (clean state) on every run.

**Dep:** TH-202. **Blocks:** TH-205, TH-206.

---

### TH-205 · Parallel scheduling  ·  `backend`  ·  3 pts
**As** the harness, **I want** to run K tasks concurrently **so that** a full suite
finishes fast.

**Scope.** A bounded worker pool (K = min(cpu, configured)) over the task list, each
task → its own `ContainerEnv`. Aggregate into the existing report + timing.

**Acceptance criteria.**
- [ ] `--env=container --parallel 8` runs 8 containers at once; results match serial.
- [ ] Per-container resource caps (`--memory`, `--cpus`); host stays responsive.
- [ ] Timing report shows wall-clock ≈ slowest-task, not sum.

**Dep:** TH-204.

---

### TH-206 · Clean-state snapshot / reset strategy  ·  `infra`  ·  3 pts
**As** the harness, **I want** deterministic per-task initial state **so that** results
are reproducible.

**Scope.** Decide + implement: ephemeral `--rm` from a committed `:task-init` image
(default), with an optional faster path (tmpfs working dir, or pre-warmed pool).
Document the reset contract; ensure task `setup` seeds inside the container.

**Acceptance criteria.**
- [ ] Two runs of the same parameterized task with the same seed → identical setup state.
- [ ] No cross-task contamination (run A's files never visible to run B).
- [ ] Reset adds < 3s/task at the chosen fidelity.

**Dep:** TH-204.

---

### TH-207 · Port the persona suite to Linux apps  ·  `content`  ·  5 pts
**As** an evaluator, **I want** the tasks to target Linux equivalents **so that** the
suite runs in the sandbox.

**Scope.** Map macOS apps → Linux (TextEdit→gedit, Finder→Nautilus/`gio`, Calculator→
gnome-calculator, Safari→Firefox, Notes→a local notes app or file). Keep verification
execution-based (fs/shell; AT-SPI state where needed). Tag tasks `platform: linux|macos|both`.

**Acceptance criteria.**
- [ ] ≥8 persona tasks runnable in-container, verify well-formed (FAIL after setup).
- [ ] Shared verification (fs/shell) reused; only app-driving differs.

**Dep:** TH-203.

---

### TH-208 · CI integration + artifacts  ·  `infra`  ·  3 pts
**As** the team, **I want** the sandbox suite in CI **so that** every change is scored.

**Scope.** A workflow that builds the image, runs `--env=container --parallel` on a
Linux runner (oracle mode for key-free PR runs; gated real-model run on demand),
uploads reports + traces as artifacts, and posts the macro score + timing summary.

**Acceptance criteria.**
- [ ] PR CI runs the oracle suite green in the container.
- [ ] Reports/traces uploaded; score + timing summarized in the run.
- [ ] A manual-dispatch job runs the real model with a secret key.

**Dep:** TH-205, TH-206.

---

### TH-209 · Observability + failure triage  ·  `backend`  ·  2 pts
**Scope.** Capture per-container `recording.mp4` (ffmpeg) or step screenshots + the
container log alongside the trajectory, so a failed sandbox run is debuggable like
the local traces. Surface container-infra failures distinctly from task failures.

**Acceptance criteria.**
- [ ] Each run's artifacts include trajectory + (screens or video) + container log.
- [ ] Infra errors (image/boot/timeout) reported as `invalid`, not task FAIL.

**Dep:** TH-204.

---

## Sequencing

```
TH-201 base image ─┬─ TH-202 in-container host ─┬─ TH-204 orchestrator ─┬─ TH-205 parallel ─┐
                   └─ TH-203 adapter parity ────┴─ TH-207 linux tasks    ├─ TH-206 reset     ├─ TH-208 CI
                                                                          └─ TH-209 observ.  ─┘
```

**Milestone B1 (walking skeleton):** TH-201 + TH-202 + TH-203 → one task runs end-to-end
in a single container. *Proves the shadow realm exists.*
**Milestone B2 (parallel suite):** TH-204 + TH-205 + TH-206 → the suite runs clean and
parallel. *The epic's core value.*
**Milestone B3 (productionized):** TH-207 + TH-208 + TH-209 → broad task coverage, CI,
debuggability.

## Risks & mitigations
- **AT-SPI flakiness in headless containers** (the 6 gotchas) → TH-201 bakes the exact
  env + an explicit `at-spi-bus-launcher`; add a boot self-test that asserts a non-empty tree.
- **App parity gaps** (a macOS task with no clean Linux analog) → tag `platform`; keep a
  macOS-VM track (TH-300) for those.
- **Container resource exhaustion under parallelism** → per-container caps (TH-205);
  start conservative (K=4) and tune from the timing report.
- **Adapter drift** between macOS and Linux → TH-203 capability matrix + shared
  execution-based verification keep tasks platform-portable.

## Parallel track — TH-300: macOS-native VM (Tart/Lume)
Separate epic for macOS-only apps: a Virtualization.framework guest (Tart/Lume),
pre-authorized TCC, `--no-display` headless + VNC, the same in-guest runner. Bounded by
Apple's **2-VM-per-host** kernel limit → scale via a small Mac fleet or Scaleway/EC2-Mac.
Pull only when a task genuinely needs a macOS-native app the Linux sandbox can't cover.
