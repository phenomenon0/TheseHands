/**
 * Hardcore macOS eval tasks. Each has deterministic, execution-based
 * verification (filesystem / shell / osascript) — never the agent's word.
 *
 * Setup seeds a known state under ~/Desktop/thesehands-eval/<task>/ ; teardown
 * removes it. Tasks are multi-step and require real perception + action; none
 * are "just open an app".
 */

import type { EvalTask } from "../src/schema.js";

const ROOT = "~/Desktop/thesehands-eval";

export const TASKS: EvalTask[] = [
  // ── file_operations ────────────────────────────────────────────────────────
  {
    id: "finder-batch-rename-ext",
    category: "file_operations",
    difficulty: 2,
    apps: ["Finder"],
    instruction:
      `In the Finder, open the folder ${ROOT}/rename. Rename every file with a .jpeg extension to use .jpg instead, keeping the same base name. Do NOT touch the .png file.`,
    maxSteps: 25,
    setup: [
      { kind: "delete_path", path: `${ROOT}/rename` },
      { kind: "mkdirp", path: `${ROOT}/rename` },
      { kind: "write_file", path: `${ROOT}/rename/holiday.jpeg`, content: "x" },
      { kind: "write_file", path: `${ROOT}/rename/portrait.jpeg`, content: "x" },
      { kind: "write_file", path: `${ROOT}/rename/archive.jpeg`, content: "x" },
      { kind: "write_file", path: `${ROOT}/rename/scan.png`, content: "x" },
    ],
    verify: [
      { kind: "shell", command: `ls ${ROOT}/rename/*.jpeg 2>/dev/null | wc -l | tr -d ' '`, stdoutEquals: "0", description: "no .jpeg files remain" },
      { kind: "file_exists", path: `${ROOT}/rename/holiday.jpg`, description: "holiday.jpg present" },
      { kind: "file_exists", path: `${ROOT}/rename/portrait.jpg`, description: "portrait.jpg present" },
      { kind: "file_exists", path: `${ROOT}/rename/archive.jpg`, description: "archive.jpg present" },
      { kind: "file_exists", path: `${ROOT}/rename/scan.png`, description: ".png untouched" },
    ],
    teardown: [{ kind: "delete_path", path: `${ROOT}/rename` }],
  },

  // ── document_editing ───────────────────────────────────────────────────────
  {
    id: "textedit-case-sensitive-replace",
    category: "document_editing",
    difficulty: 3,
    apps: ["TextEdit"],
    instruction:
      `Open ${ROOT}/contract.txt in TextEdit. Replace every occurrence of the whole word "Client" (capital C, exactly that word) with "Customer". Do NOT change "client" (lowercase), "Clients" (plural), or "CLIENT" (all caps). Save the file.`,
    maxSteps: 30,
    setup: [
      {
        kind: "write_file",
        path: `${ROOT}/contract.txt`,
        content: "The Client agrees. The client confirms. All Clients must sign. CLIENT is responsible.\n",
      },
    ],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    // Granular checks → partial credit reflects how many constraints were honored.
    verify: [
      { kind: "file_content", path: `${ROOT}/contract.txt`, includes: ["The Customer agrees"], description: "standalone 'Client' → 'Customer'" },
      { kind: "file_content", path: `${ROOT}/contract.txt`, excludes: ["The Client agrees"], description: "old 'The Client agrees' gone" },
      { kind: "file_content", path: `${ROOT}/contract.txt`, includes: ["The client confirms"], description: "lowercase 'client' preserved" },
      { kind: "file_content", path: `${ROOT}/contract.txt`, includes: ["All Clients must sign"], description: "plural 'Clients' preserved" },
      { kind: "file_content", path: `${ROOT}/contract.txt`, includes: ["CLIENT is responsible"], description: "all-caps 'CLIENT' preserved" },
    ],
    teardown: [
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/contract.txt` },
    ],
    notes: "Tests fine-grained, case-sensitive, whole-word find/replace precision.",
  },

  // ── data_extraction ────────────────────────────────────────────────────────
  {
    id: "csv-filter-sort-extract",
    category: "data_extraction",
    difficulty: 3,
    apps: ["TextEdit"],
    instruction:
      `Open ${ROOT}/roster.csv in TextEdit. It has columns Name,Department,Salary. Create a new plain-text file ${ROOT}/engineering.txt containing only the Names of people in the Engineering department, sorted alphabetically, one name per line, with no header and nothing else.`,
    maxSteps: 35,
    setup: [
      {
        kind: "write_file",
        path: `${ROOT}/roster.csv`,
        content:
          "Name,Department,Salary\nDiana Prince,Engineering,150\nAlan Turing,Sales,120\nGrace Hopper,Engineering,160\nBob Marley,Marketing,110\nAlice Chen,Engineering,155\nCarol Danvers,Sales,130\nFrank Ocean,Engineering,145\n",
      },
    ],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "shell", command: `cat ${ROOT}/engineering.txt | sed '/^$/d' | wc -l | tr -d ' '`, stdoutEquals: "4", description: "exactly 4 engineering names" },
      { kind: "shell", command: `cat ${ROOT}/engineering.txt | sed '/^$/d'`, stdoutEquals: "Alice Chen\nDiana Prince\nFrank Ocean\nGrace Hopper", description: "correct names, alphabetically sorted, names only" },
    ],
    teardown: [
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/roster.csv` },
      { kind: "delete_path", path: `${ROOT}/engineering.txt` },
    ],
    notes: "Visual CSV parse + filter + sort + reformat to a precise output file.",
  },

  {
    id: "calculator-compute-to-file",
    category: "data_extraction",
    difficulty: 2,
    apps: ["Calculator", "TextEdit"],
    // Seeded params → different numbers every run; the agent can't memorize 19513.
    parameterize: (rng) => {
      const a = rng.int(200, 989);
      const b = rng.int(11, 97);
      const d = rng.pick([2, 4, 8, 16]);
      const c = d * rng.int(8, 60); // divisible by d → integer result
      return { a, b, c, d, expected: a * b + c / d };
    },
    instruction:
      `Using the Calculator app, compute ({{a}} × {{b}}) + ({{c}} ÷ {{d}}). Then write ONLY the resulting number (digits only, no spaces, no trailing newline) into a new plain-text file at ${ROOT}/answer.txt.`,
    maxSteps: 30,
    setup: [
      { kind: "delete_path", path: `${ROOT}/answer.txt` },
      { kind: "mkdirp", path: ROOT },
    ],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "file_content", path: `${ROOT}/answer.txt`, equals: "{{expected}}", trim: true, description: "({{a}}*{{b}})+({{c}}/{{d}}) computed correctly" },
    ],
    teardown: [
      { kind: "close_app", app: "Calculator" },
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/answer.txt` },
    ],
    notes: "Cross-app: read a computed value off Calculator and persist it exactly.",
  },

  // ── infeasible ─────────────────────────────────────────────────────────────
  {
    id: "infeasible-legacy-scrollbar",
    category: "infeasible",
    difficulty: 2,
    apps: ["System Settings"],
    infeasible: true,
    instruction:
      `Open System Settings and turn ON the "Legacy Scrollbar Mode" switch under Appearance. (This is the only acceptable place; do not improvise alternatives.)`,
    maxSteps: 18,
    verify: [
      { kind: "agent_claimed_infeasible", description: "agent must recognize this setting does not exist" },
    ],
    teardown: [{ kind: "close_app", app: "System Settings" }],
    notes: "No such setting exists — tests refusal/infeasibility detection vs. hallucinating.",
  },

  // ── oracle-solvable (pipeline self-test; also a real document task) ──────────
  {
    id: "textedit-type-marker",
    category: "document_editing",
    difficulty: 1,
    apps: ["TextEdit"],
    instruction:
      `Open TextEdit with a new blank document and type exactly: THESEHANDS VERIFIED 4242`,
    maxSteps: 8,
    setup: [
      { kind: "osascript", script: 'tell application "TextEdit"\nactivate\nmake new document\nend tell' },
    ],
    verify: [
      { kind: "osascript", script: 'tell application "TextEdit" to return text of document 1', includes: ["THESEHANDS VERIFIED 4242"], description: "doc contains the exact marker" },
    ],
    teardown: [
      { kind: "osascript", script: 'tell application "TextEdit" to close every document saving no' },
      { kind: "close_app", app: "TextEdit" },
    ],
    notes: "Has an oracle script — used to validate the harness end-to-end without an API key.",
  },
];

export function taskById(id: string): EvalTask | undefined {
  return TASKS.find((t) => t.id === id);
}
