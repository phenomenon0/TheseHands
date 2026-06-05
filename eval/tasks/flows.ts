/**
 * Complex multi-step flows — the hard frontier. Each chains several operations
 * (often across apps + files) and requires perception, arithmetic/reasoning, and
 * state management, not a single action. All verification is execution-based and
 * parameterized (seeded) so answers can't be memorized.
 *
 * These are deliberately hard (OSWorld multi-app tier ~3-20% for SOTA agents) —
 * they exist to localize WHAT breaks in real workflows.
 */

import type { EvalTask } from "../src/schema.js";

const ROOT = "~/Desktop/thesehands-eval";

export const FLOW_TASKS: EvalTask[] = [
  // ── cross-app data pipeline: read N files → sum → write summary ──────────────
  {
    id: "flow-invoice-reconcile",
    persona: "priya",
    tier: 3,
    category: "cross_app_workflow",
    difficulty: 3,
    apps: ["TextEdit"],
    parameterize: (rng) => {
      const a = rng.int(100, 900);
      const b = rng.int(100, 900);
      const c = rng.int(100, 900);
      return { a, b, c, total: a + b + c };
    },
    instruction:
      `Three invoices are in ${ROOT}/flow/invoices/ (invoice1.txt, invoice2.txt, invoice3.txt), each containing a line "Amount: $<n>". Read all three amounts, add them up, and create ${ROOT}/flow/summary.txt containing exactly two lines:\nTotal: <sum>\nCount: 3`,
    maxSteps: 40,
    setup: [
      { kind: "delete_path", path: `${ROOT}/flow` },
      { kind: "mkdirp", path: `${ROOT}/flow/invoices` },
      { kind: "write_file", path: `${ROOT}/flow/invoices/invoice1.txt`, content: "Vendor: Acme\nAmount: ${{a}}\n" },
      { kind: "write_file", path: `${ROOT}/flow/invoices/invoice2.txt`, content: "Vendor: Globex\nAmount: ${{b}}\n" },
      { kind: "write_file", path: `${ROOT}/flow/invoices/invoice3.txt`, content: "Vendor: Initech\nAmount: ${{c}}\n" },
    ],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "file_content", path: `${ROOT}/flow/summary.txt`, includes: ["Total: {{total}}"], description: "correct sum of the three invoices" },
      { kind: "file_content", path: `${ROOT}/flow/summary.txt`, includes: ["Count: 3"], description: "count line" },
    ],
    teardown: [{ kind: "close_app", app: "TextEdit" }, { kind: "delete_path", path: `${ROOT}/flow` }],
    notes: "Read 3 files, sum, write a 2-line report. Multi-file + arithmetic + exact output.",
  },

  // ── data triage: one input → two derived outputs with different rules ────────
  {
    id: "flow-log-triage",
    persona: "priya",
    tier: 3,
    category: "data_extraction",
    difficulty: 3,
    apps: ["TextEdit"],
    parameterize: (rng) => {
      const warns = rng.int(2, 7);
      const errsUnique = ["disk full", "auth failed", "timeout", "bad config"].slice(0, rng.int(2, 4));
      const lines: string[] = [];
      for (const e of errsUnique) lines.push(`ERROR ${e}`, `ERROR ${e}`); // dupes
      for (let i = 0; i < warns; i++) lines.push(`WARN slow query ${i}`);
      lines.push("INFO ok", "INFO started");
      const body = lines.sort((a, b) => (a.length % 5) - (b.length % 5)).join("\n");
      const expectedErrors = [...errsUnique].map((e) => `ERROR ${e}`).sort().join("\n");
      return { body, warns, expectedErrors };
    },
    instruction:
      `Open ${ROOT}/flow/app.log in TextEdit. Create ${ROOT}/flow/errors.txt containing only the ERROR lines, with duplicates removed and sorted alphabetically (one per line, nothing else). Separately, write ONLY the number of WARN lines into ${ROOT}/flow/warn-count.txt.`,
    maxSteps: 45,
    setup: [
      { kind: "delete_path", path: `${ROOT}/flow` },
      { kind: "mkdirp", path: `${ROOT}/flow` },
      { kind: "write_file", path: `${ROOT}/flow/app.log`, content: "{{body}}\n" },
    ],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "shell", command: `cat ${ROOT}/flow/errors.txt | sed '/^$/d'`, stdoutEquals: "{{expectedErrors}}", description: "unique sorted ERROR lines" },
      { kind: "file_content", path: `${ROOT}/flow/warn-count.txt`, equals: "{{warns}}", trim: true, description: "WARN count" },
    ],
    teardown: [{ kind: "close_app", app: "TextEdit" }, { kind: "delete_path", path: `${ROOT}/flow` }],
    notes: "One input → two outputs with different rules (dedup+sort vs count). Tests holding two goals.",
  },

  // ── file ops with 3 distinct rules over a mixed folder ──────────────────────
  {
    id: "flow-organize-by-rules",
    persona: "maya",
    tier: 3,
    category: "file_operations",
    difficulty: 3,
    apps: ["Finder"],
    instruction:
      `In the folder ${ROOT}/flow/inbox apply three rules: (1) rename every .txt file to the same name with a .md extension, (2) move every .png file into ${ROOT}/flow/inbox/images/, (3) delete every .tmp file. Leave everything else untouched.`,
    maxSteps: 45,
    setup: [
      { kind: "delete_path", path: `${ROOT}/flow` },
      { kind: "mkdirp", path: `${ROOT}/flow/inbox` },
      { kind: "write_file", path: `${ROOT}/flow/inbox/readme.txt`, content: "x" },
      { kind: "write_file", path: `${ROOT}/flow/inbox/notes.txt`, content: "x" },
      { kind: "write_file", path: `${ROOT}/flow/inbox/diagram.png`, content: "x" },
      { kind: "write_file", path: `${ROOT}/flow/inbox/cache.tmp`, content: "x" },
      { kind: "write_file", path: `${ROOT}/flow/inbox/keep.pdf`, content: "x" },
    ],
    verify: [
      { kind: "file_exists", path: `${ROOT}/flow/inbox/readme.md`, description: "txt→md rename" },
      { kind: "file_exists", path: `${ROOT}/flow/inbox/notes.md` },
      { kind: "file_exists", path: `${ROOT}/flow/inbox/images/diagram.png`, description: "png moved" },
      { kind: "file_absent", path: `${ROOT}/flow/inbox/cache.tmp`, description: "tmp deleted" },
      { kind: "file_exists", path: `${ROOT}/flow/inbox/keep.pdf`, description: "pdf untouched" },
      { kind: "shell", command: `ls ${ROOT}/flow/inbox/*.txt 2>/dev/null | wc -l | tr -d ' '`, stdoutEquals: "0", description: "no .txt left" },
    ],
    teardown: [{ kind: "delete_path", path: `${ROOT}/flow` }],
    notes: "Three independent file rules in one folder — granular partial credit shows which rules landed.",
  },

  // ── extract + compute over structured data ──────────────────────────────────
  {
    id: "flow-revenue-report",
    persona: "priya",
    tier: 3,
    category: "data_extraction",
    difficulty: 3,
    apps: ["TextEdit"],
    parameterize: (rng) => {
      const rows = [
        { c: "Books", q: rng.int(2, 9), p: rng.int(5, 20) },
        { c: "Toys", q: rng.int(2, 9), p: rng.int(5, 20) },
        { c: "Books", q: rng.int(2, 9), p: rng.int(5, 20) },
        { c: "Food", q: rng.int(2, 9), p: rng.int(5, 20) },
        { c: "Books", q: rng.int(2, 9), p: rng.int(5, 20) },
      ];
      const csv = "product,category,qty,price\n" + rows.map((r, i) => `item${i},${r.c},${r.q},${r.p}`).join("\n");
      const booksRev = rows.filter((r) => r.c === "Books").reduce((s, r) => s + r.q * r.p, 0);
      return { csv, booksRev };
    },
    instruction:
      `Open ${ROOT}/flow/sales.csv in TextEdit. It has columns product,category,qty,price. Compute the TOTAL revenue (qty × price, summed) for the "Books" category only. Write just that number (digits only) into ${ROOT}/flow/revenue.txt.`,
    maxSteps: 40,
    setup: [
      { kind: "delete_path", path: `${ROOT}/flow` },
      { kind: "mkdirp", path: `${ROOT}/flow` },
      { kind: "write_file", path: `${ROOT}/flow/sales.csv`, content: "{{csv}}\n" },
    ],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "file_content", path: `${ROOT}/flow/revenue.txt`, equals: "{{booksRev}}", trim: true, description: "Books revenue = Σ(qty×price)" },
    ],
    teardown: [{ kind: "close_app", app: "TextEdit" }, { kind: "delete_path", path: `${ROOT}/flow` }],
    notes: "Filter rows by category, multiply+sum two columns. Visual CSV parse + multi-step arithmetic.",
  },

  // ── cross-app: read structured file → create a structured Note ──────────────
  {
    id: "flow-contact-to-note",
    persona: "maya",
    tier: 3,
    category: "cross_app_workflow",
    difficulty: 3,
    apps: ["TextEdit", "Notes"],
    knownFlaky: true,
    parameterize: (rng) => ({
      name: rng.pick(["Jordan Lee", "Sam Rivera", "Casey Park", "Morgan Diaz"]),
      email: `${rng.pick(["jl", "sr", "cp", "md"])}${rng.int(10, 99)}@example.com`,
      phone: `555-0${rng.int(100, 999)}`,
    }),
    instruction:
      `Read ${ROOT}/flow/contact.txt (it has Name, Email, and Phone lines). In the Notes app, create a new note titled exactly the person's Name, whose body contains BOTH their email address and their phone number.`,
    maxSteps: 40,
    setup: [
      { kind: "delete_path", path: `${ROOT}/flow` },
      { kind: "mkdirp", path: `${ROOT}/flow` },
      { kind: "write_file", path: `${ROOT}/flow/contact.txt`, content: "Name: {{name}}\nEmail: {{email}}\nPhone: {{phone}}\n" },
      { kind: "osascript", script: 'tell application "Notes" to delete (every note whose name is "{{name}}")' },
    ],
    verify: [
      { kind: "osascript", script: 'tell application "Notes" to get body of note "{{name}}"', includes: ["{{email}}"], description: "note has the email" },
      { kind: "osascript", script: 'tell application "Notes" to get body of note "{{name}}"', includes: ["{{phone}}"], description: "note has the phone" },
    ],
    teardown: [
      { kind: "osascript", script: 'tell application "Notes" to delete (every note whose name is "{{name}}")' },
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/flow` },
    ],
    notes: "Read a file in app A, create a titled structured record in app B carrying two extracted fields.",
  },

  // ── merge + dedup across two files ──────────────────────────────────────────
  {
    id: "flow-dedup-merge",
    persona: "priya",
    tier: 3,
    category: "data_extraction",
    difficulty: 3,
    apps: ["TextEdit"],
    instruction:
      `Open ${ROOT}/flow/list-a.txt and ${ROOT}/flow/list-b.txt in TextEdit — each has one email per line. Create ${ROOT}/flow/merged.txt containing the UNION of unique emails from both files, sorted alphabetically, one per line, nothing else.`,
    maxSteps: 45,
    setup: [
      { kind: "delete_path", path: `${ROOT}/flow` },
      { kind: "mkdirp", path: `${ROOT}/flow` },
      { kind: "write_file", path: `${ROOT}/flow/list-a.txt`, content: "ann@x.io\nbob@x.io\ncarl@x.io\n" },
      { kind: "write_file", path: `${ROOT}/flow/list-b.txt`, content: "bob@x.io\ndana@x.io\nann@x.io\n" },
    ],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "shell", command: `cat ${ROOT}/flow/merged.txt | sed '/^$/d'`, stdoutEquals: "ann@x.io\nbob@x.io\ncarl@x.io\ndana@x.io", description: "sorted unique union of both lists" },
    ],
    teardown: [{ kind: "close_app", app: "TextEdit" }, { kind: "delete_path", path: `${ROOT}/flow` }],
    notes: "Read two files, compute set union, sort, write. Tests cross-source reasoning.",
  },
];
