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
- **Multi-run scoring.** Single runs are unreliable (runs diverge early), so
  every task runs N times and reports **SR ± SD, pass@k, pass^k, and a Wilson
  95% CI**. Tasks with SD > 0.3 are flagged non-deterministic.
  - `pass@k` = capability ceiling (≥1 of k succeeds)
  - `pass^k` = reliability (all k consecutive succeed)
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

## Sources

OSWorld (arXiv:2404.07972), macOSWorld (2506.04135), WindowsAgentArena
(2409.08264), AndroidWorld (2405.14573), WebArena (2307.13854), and
"On Randomness in Agentic Evals" for the variance methodology.
