# TheseHands eval harness

Execution-based, multi-run evaluation for the computer-use loop — modeled on
**OSWorld** (NeurIPS 2024) and the agentic-eval variance literature.

## Design

- **Execution-based verification.** A task passes only if the *real end state*
  satisfies the checks (filesystem / shell / `osascript`). The agent's own
  "I'm done" is never trusted — except for infeasible tasks, where success is
  precisely the agent declaring infeasibility.
- **Per-run loop:** `setup → idempotency pre-check (verify must FAIL) → agent →
  settle → verify → teardown`. The idempotency check guarantees setup didn't
  pre-solve the task.
- **Partial credit.** Each task's `verify` is a set of weighted checks; the run
  score is `(Σ weight·passed) / (Σ weight)` ∈ [0,1] — *not* binary. The reward in
  every trajectory is this dense fractional score (3/4 constraints honored = 0.75),
  which is a far better training/hill-climbing signal than 0/1. `full-solve` =
  score === 1.
- **Seeded parameterization.** A task may define `parameterize(rng)`; each run
  derives a deterministic seed from `(taskId, run)`, generates fresh values, and
  substitutes `{{key}}` tokens through the instruction + setup + verify. The agent
  never sees the same concrete answer twice (no memorization), yet runs are exactly
  reproducible. The concrete params are recorded in every trajectory.
- **Multi-run scoring.** Single runs are unreliable (runs diverge early), so
  every task runs N times and reports **mean score, SR ± SD, pass@k, pass^k, and a
  Wilson 95% CI**. Tasks with SD > 0.3 are flagged non-deterministic.
  - `pass@k` = capability ceiling (≥1 of k full-solves)
  - `pass^k` = reliability (all k consecutive full-solve)
- **Time eval.** Latency is part of "working". Every run is timed end-to-end and
  per tool call. The report includes per-tool **p50 / p95 / max + error/timeout
  rate** (flagging tools over a p95 budget) and the per-run **model-vs-hands**
  split, and traces carry per-step latency. This quantifies the breakage map —
  e.g. `native_locate` shows up p95-over-budget with a high timeout rate.
- **Tasks are hard on purpose** — multi-step, cross-app, perception-requiring,
  with strict checks (no "just open an app"), plus an infeasible task that tests
  refusal vs. hallucination.

## Run it

```bash
# Key-free pipeline self-test (deterministic oracle → 100% on the infeasible task)
bun run eval --oracle --runs 3

# Real LLM (set a key first)
ANTHROPIC_API_KEY=sk-... bun run eval --runs 5
OPENAI_API_KEY=sk-...    bun run eval --provider openai --model gpt-4o --runs 5

# One task, more runs, custom k
bun run eval --task csv-filter-sort-extract --runs 10 --k 3
```

Reports (markdown + JSON) are written to `eval/reports/`.

## Trajectory traces (for training)

Every run writes a complete, **reward-labeled** episode to
`eval/traces/traces-<stamp>.jsonl` (one trajectory per line). Each trajectory is
a self-contained training sample:

```jsonc
{
  "schema": "thesehands.trajectory/v1",
  "taskId": "csv-filter-sort-extract",
  "reward": 1,                 // 1 if the REAL end state passed verification, else 0
  "pass": true,
  "agentStatus": "finished",
  "steps": 7,
  "system": "You are an autonomous agent operating a real macOS desktop…",
  "transcript": [              // exactly what the model saw + produced
    { "role": "user",      "text": "TASK: … \n\nCurrent screen (accessibility tree…)" },
    { "role": "assistant", "text": "I'll open the file…", "toolCalls": [ { "name": "native_locate", "args": {…} } ] },
    { "role": "tool",      "toolName": "native_locate", "content": "Located 3 element(s)…" },
    … // observation → reasoning → action → result, looping
  ],
  "actions": [ … ],            // executed tool calls (convenience)
  "checks":  [ … ],            // per-check verification detail — where the reward came from
  "usage": { "inputTokens": …, "outputTokens": … },
  "durationMs": …, "timestamp": "…"
}
```

Use it directly:
- **SFT / behavior cloning** — filter `reward == 1`, train on the assistant turns.
- **Reward modeling / RL / DPO** — pair good vs. bad episodes of the same task.
- `flattenForSFT(traj)` exports provider-neutral `messages` for a chat-format dataset.

The transcript records what the model *actually saw* (tool results are clipped to
the same budget fed to the model), so the input distribution matches inference.
Disable with `--no-traces`; relocate with `--traces-dir <path>`.

## Tasks

| id | category | diff | verification |
|---|---|--:|---|
| finder-batch-rename-ext | file_operations | 2 | shell (glob counts + file_exists) |
| textedit-case-sensitive-replace | document_editing | 3 | file content includes/excludes |
| csv-filter-sort-extract | data_extraction | 3 | shell (line count + exact sorted output) |
| calculator-compute-to-file | data_extraction | 2 | file content == "19513" |
| infeasible-legacy-scrollbar | infeasible | 2 | agent must declare infeasible |
| textedit-type-marker | document_editing | 1 | osascript reads the doc text |

## Known hands findings (surfaced by this harness)

The harness already exposed real reliability gaps in the macOS adapter — which
is exactly its job. Expect these to show up as low SR until the hands improve:

1. **Blind `type` (no handle) needs real keyboard focus.** An AppleScript-created
   document doesn't hold first-responder focus until *clicked*, so the agent must
   `tree → locate → click → type`, not type blindly. The LLM agent does this; a
   static oracle script cannot, which is why the GUI-action tasks need the real
   model.
2. **`native_locate` can be slow** (observed ~tens of seconds for some role
   queries), exceeding the 5s helper timeout. Prefer `native_tree` + reasoning
   until locate is optimized.

These are findings, not harness bugs: the pipeline verified, scored, and
reported them honestly.

## Reviewed against the benchmarks (OSWorld, AndroidWorld)

Cross-checked via DeepWiki against `xlang-ai/OSWorld` and
`google-research/android_world` source:

**Matches or exceeds them**
- Execution-based end-state verification (never the agent's action trace) — matches both.
- **Idempotency pre-check** — OSWorld has none; we verify-must-FAIL after setup.
- **Multi-run pass@k / pass^k / Wilson CI** — OSWorld is single-run.
- **Anti-cheat by construction** — the agent has no shell, only `native_*`, so it
  must drive the real GUI (can't shortcut a file write). AndroidWorld authors
  this per-task; we get it from the tool surface.

**Adopted from them**
- **Postconfig flush phase** (OSWorld `postconfig`): `setup → agent → settle →
  postconfig (force-save) → verify`. Without it, document tasks read stale
  in-memory edits and false-FAIL. Implemented.

**Adopted from them (now implemented)**
- **Fractional partial credit** (OSWorld averages metrics; AndroidWorld returns
  float [0,1]): weighted check score in [0,1], the dense reward in every trace. ✅
- **Seeded parameterization** (AndroidWorld `generate_random_params`): per-run
  randomized values, reproducible by seed — kills memorization of the corpus. ✅

**Roadmap (benchmark-grounded)**
- **Stronger isolation** for system-mutating tasks (APFS `tmutil` snapshot vs.
  dir-cleanup teardown). *Planned.*
- **More parameterized tasks** — currently the calculator task is fully
  parameterized; extend to the file/CSV tasks (randomized names, departments).

## Sources

OSWorld (arXiv:2404.07972), macOSWorld (2506.04135), WindowsAgentArena
(2409.08264), AndroidWorld (2405.14573), WebArena (2307.13854), and
"On Randomness in Agentic Evals" for the variance methodology.
