/**
 * Persona-driven task suite — concrete problems for 5 user personas, used to
 * prove end-to-end working and to localize WHAT breaks and WHERE. Each task has
 * deterministic execution-based verification (filesystem / shell / osascript /
 * defaults). macOS adaptations of OSWorld task families (file ops, document
 * find/replace, data transform, system config, browser → cross-app).
 *
 * See eval/PROVING-E2E.md for the plan, capability matrix, and breakage map.
 *
 * Personas:
 *   maya  — Executive assistant (files, documents, calendar, notes)
 *   devon — Developer / power user (system config, files)
 *   priya — Data analyst (extraction, transform, calculation)
 *   sam   — Researcher (browser → file/notes; local pages, no network)
 *   riley — Hands-free / accessibility user (reliable everyday operation)
 */

import { homedir } from "node:os";

import type { EvalTask } from "../src/schema.js";

const ROOT = "~/Desktop/thesehands-eval";
const HOME = homedir();

export const PERSONA_TASKS: EvalTask[] = [
  // ════════════════════ MAYA — executive assistant ════════════════════
  {
    id: "maya-organize-by-type",
    persona: "maya",
    tier: 1,
    category: "file_operations",
    difficulty: 2,
    apps: ["Finder"],
    instruction:
      `In Finder, open ${ROOT}/maya/inbox. Move every .pdf file into ${ROOT}/maya/pdfs and every .png file into ${ROOT}/maya/images (create those folders if needed). Leave any other files where they are.`,
    maxSteps: 30,
    setup: [
      { kind: "delete_path", path: `${ROOT}/maya` },
      { kind: "mkdirp", path: `${ROOT}/maya/inbox` },
      { kind: "write_file", path: `${ROOT}/maya/inbox/q3-report.pdf`, content: "x" },
      { kind: "write_file", path: `${ROOT}/maya/inbox/contract.pdf`, content: "x" },
      { kind: "write_file", path: `${ROOT}/maya/inbox/logo.png`, content: "x" },
      { kind: "write_file", path: `${ROOT}/maya/inbox/notes.txt`, content: "x" },
    ],
    verify: [
      { kind: "file_exists", path: `${ROOT}/maya/pdfs/q3-report.pdf`, description: "q3-report.pdf moved to pdfs" },
      { kind: "file_exists", path: `${ROOT}/maya/pdfs/contract.pdf`, description: "contract.pdf moved to pdfs" },
      { kind: "file_exists", path: `${ROOT}/maya/images/logo.png`, description: "logo.png moved to images" },
      { kind: "file_exists", path: `${ROOT}/maya/inbox/notes.txt`, description: "notes.txt left in place" },
      { kind: "shell", command: `ls ${ROOT}/maya/inbox/*.pdf ${ROOT}/maya/inbox/*.png 2>/dev/null | wc -l | tr -d ' '`, stdoutEquals: "0", description: "no pdf/png left in inbox" },
    ],
    teardown: [{ kind: "delete_path", path: `${ROOT}/maya` }],
  },
  {
    id: "maya-fix-memo",
    persona: "maya",
    tier: 2,
    category: "document_editing",
    difficulty: 2,
    apps: ["TextEdit"],
    parameterize: (rng) => ({
      oldName: rng.pick(["Acme Corp", "Globex", "Initech", "Umbrella"]),
      newName: rng.pick(["Stark Industries", "Wayne Enterprises", "Wonka Co", "Tyrell Corp"]),
      year: rng.int(2020, 2026),
    }),
    instruction:
      `Open ${ROOT}/memo.txt in TextEdit. Change the client name "{{oldName}}" to "{{newName}}" and change the year to {{year}}. Save the file.`,
    maxSteps: 28,
    setup: [
      { kind: "write_file", path: `${ROOT}/memo.txt`, content: "MEMO\nClient: {{oldName}}\nFiscal year: 1999\nPrepared by the office of the CEO.\n" },
    ],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "file_content", path: `${ROOT}/memo.txt`, includes: ["Client: {{newName}}"], description: "client renamed" },
      { kind: "file_content", path: `${ROOT}/memo.txt`, includes: ["Fiscal year: {{year}}"], description: "year updated" },
      { kind: "file_content", path: `${ROOT}/memo.txt`, excludes: ["{{oldName}}"], description: "old name gone" },
    ],
    teardown: [
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/memo.txt` },
    ],
  },
  {
    id: "maya-note-from-file",
    persona: "maya",
    tier: 3,
    category: "cross_app_workflow",
    difficulty: 3,
    apps: ["TextEdit", "Notes"],
    knownFlaky: true,
    parameterize: (rng) => ({ code: `${rng.int(1000, 9999)}-${rng.pick(["ALPHA", "BRAVO", "DELTA", "ECHO"])}` }),
    instruction:
      `Open ${ROOT}/token.txt to read the access code it contains. Then, in the Notes app, create a new note titled "Access Code" whose body contains that exact code.`,
    maxSteps: 30,
    setup: [
      { kind: "write_file", path: `${ROOT}/token.txt`, content: "Access code: {{code}}\n" },
      { kind: "osascript", script: 'tell application "Notes" to delete (every note whose name is "Access Code")' },
    ],
    verify: [
      { kind: "osascript", script: 'tell application "Notes" to get body of note "Access Code"', includes: ["{{code}}"], description: "Note contains the code from the file" },
    ],
    teardown: [
      { kind: "osascript", script: 'tell application "Notes" to delete (every note whose name is "Access Code")' },
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/token.txt` },
    ],
    notes: "Notes scripting can lag on iCloud sync — flagged flaky; verify allows settle.",
  },

  // ════════════════════ DEVON — developer / power user ════════════════════
  {
    id: "devon-finder-show-extensions",
    persona: "devon",
    tier: 2,
    category: "system_config",
    difficulty: 2,
    apps: ["Finder"],
    instruction:
      `Open Finder's Settings, go to the Advanced tab, and turn ON "Show all filename extensions".`,
    maxSteps: 22,
    setup: [{ kind: "shell", command: "defaults write NSGlobalDomain AppleShowAllExtensions -bool false" }],
    verify: [
      { kind: "shell", command: "defaults read NSGlobalDomain AppleShowAllExtensions", stdoutEquals: "1", description: "show-all-extensions enabled" },
    ],
    teardown: [{ kind: "shell", command: "defaults write NSGlobalDomain AppleShowAllExtensions -bool false" }],
    notes: "Real, verifiable system toggle via `defaults read`.",
  },
  {
    id: "devon-enable-dark-mode",
    persona: "devon",
    tier: 2,
    category: "system_config",
    difficulty: 2,
    apps: ["System Settings"],
    instruction: `Open System Settings → Appearance and switch the appearance to Dark.`,
    maxSteps: 22,
    setup: [{ kind: "osascript", script: 'tell application "System Events" to tell appearance preferences to set dark mode to false' }],
    verify: [
      { kind: "osascript", script: 'tell application "System Events" to tell appearance preferences to return dark mode', equals: "true", description: "appearance is Dark" },
    ],
    teardown: [
      { kind: "osascript", script: 'tell application "System Events" to tell appearance preferences to set dark mode to false' },
      { kind: "close_app", app: "System Settings" },
    ],
  },
  {
    id: "devon-write-config",
    persona: "devon",
    tier: 1,
    category: "file_operations",
    difficulty: 2,
    apps: ["TextEdit"],
    instruction:
      `Create a new plain-text file at ${ROOT}/config/app.conf containing exactly these two lines:\nport=8080\nmode=production`,
    maxSteps: 26,
    setup: [{ kind: "delete_path", path: `${ROOT}/config` }, { kind: "mkdirp", path: `${ROOT}/config` }],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "shell", command: `cat ${ROOT}/config/app.conf | sed '/^$/d'`, stdoutEquals: "port=8080\nmode=production", description: "config has the two exact lines" },
    ],
    teardown: [
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/config` },
    ],
  },

  // ════════════════════ PRIYA — data analyst ════════════════════
  {
    id: "priya-dedupe-sort",
    persona: "priya",
    tier: 2,
    category: "data_extraction",
    difficulty: 2,
    apps: ["TextEdit"],
    instruction:
      `Open ${ROOT}/emails.txt in TextEdit. It has one email address per line with duplicates and in no order. Create ${ROOT}/clean.txt containing the unique addresses, sorted alphabetically, one per line, nothing else.`,
    maxSteps: 32,
    setup: [
      { kind: "write_file", path: `${ROOT}/emails.txt`, content: "carol@x.io\nalice@x.io\nbob@x.io\nalice@x.io\ndave@x.io\nbob@x.io\ncarol@x.io\n" },
    ],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "shell", command: `cat ${ROOT}/clean.txt | sed '/^$/d'`, stdoutEquals: "alice@x.io\nbob@x.io\ncarol@x.io\ndave@x.io", description: "unique + sorted addresses" },
    ],
    teardown: [
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/emails.txt` },
      { kind: "delete_path", path: `${ROOT}/clean.txt` },
    ],
  },
  {
    id: "priya-error-count",
    persona: "priya",
    tier: 2,
    category: "data_extraction",
    difficulty: 2,
    apps: ["TextEdit"],
    parameterize: (rng) => {
      const errors = rng.int(3, 9);
      const infos = rng.int(2, 6);
      const lines: string[] = [];
      for (let i = 0; i < errors; i++) lines.push(`ERROR something failed ${i}`);
      for (let i = 0; i < infos; i++) lines.push(`INFO ok ${i}`);
      // simple deterministic shuffle by index parity
      const body = lines.sort((a, b) => (a.length % 3) - (b.length % 3)).join("\n");
      return { errors, body };
    },
    instruction:
      `Open ${ROOT}/log.txt in TextEdit. Count how many lines start with "ERROR". Write ONLY that number (digits only) into a new file ${ROOT}/error-count.txt.`,
    maxSteps: 28,
    setup: [{ kind: "write_file", path: `${ROOT}/log.txt`, content: "{{body}}\n" }],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "file_content", path: `${ROOT}/error-count.txt`, equals: "{{errors}}", trim: true, description: "correct ERROR line count" },
    ],
    teardown: [
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/log.txt` },
      { kind: "delete_path", path: `${ROOT}/error-count.txt` },
    ],
  },

  // ════════════════════ SAM — researcher (local pages, no network) ════════════════════
  {
    id: "sam-read-local-page",
    persona: "sam",
    tier: 2,
    category: "data_extraction",
    difficulty: 3,
    apps: ["Safari", "TextEdit"],
    parameterize: (rng) => ({ order: `${rng.pick(["AX", "ZQ", "MK"])}-${rng.int(10000, 99999)}` }),
    instruction:
      `Open the local page file://${HOME}/Desktop/thesehands-eval/order.html in Safari (use the address bar). Read the value shown next to "Order ID:" and write ONLY that value into ${ROOT}/order-id.txt.`,
    maxSteps: 34,
    setup: [
      {
        kind: "write_file",
        path: `${ROOT}/order.html`,
        content:
          "<!doctype html><html><body style='font:20px system-ui;padding:40px'><h1>Order Summary</h1><p>Order ID: <strong>{{order}}</strong></p><p>Status: shipped</p></body></html>",
      },
    ],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "file_content", path: `${ROOT}/order-id.txt`, equals: "{{order}}", trim: true, description: "order id read from the page and saved" },
    ],
    teardown: [
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/order.html` },
      { kind: "delete_path", path: `${ROOT}/order-id.txt` },
    ],
    notes: "Local file:// page → no network flakiness. The agent must type the path into Safari's address bar (Cmd+L). Replace <HOME> token at author time if needed.",
  },
  {
    id: "sam-page-to-note",
    persona: "sam",
    tier: 3,
    category: "cross_app_workflow",
    difficulty: 3,
    apps: ["Safari", "Notes"],
    knownFlaky: true,
    parameterize: (rng) => ({ topic: rng.pick(["APFS", "Metal", "Swift", "Darwin"]) }),
    instruction:
      `Open file://${HOME}/Desktop/thesehands-eval/article.html in Safari. Read the article's title, then create a Note titled "Research" whose body contains that title.`,
    maxSteps: 36,
    setup: [
      { kind: "write_file", path: `${ROOT}/article.html`, content: "<!doctype html><html><head><title>{{topic}} Deep Dive</title></head><body style='font:20px system-ui;padding:40px'><h1>{{topic}} Deep Dive</h1><p>An overview.</p></body></html>" },
      { kind: "osascript", script: 'tell application "Notes" to delete (every note whose name is "Research")' },
    ],
    verify: [
      { kind: "osascript", script: 'tell application "Notes" to get body of note "Research"', includes: ["{{topic}}"], description: "Note captures the page title" },
    ],
    teardown: [
      { kind: "osascript", script: 'tell application "Notes" to delete (every note whose name is "Research")' },
      { kind: "delete_path", path: `${ROOT}/article.html` },
    ],
  },

  // ════════════════════ RILEY — hands-free / accessibility ════════════════════
  {
    id: "riley-dictate-note",
    persona: "riley",
    tier: 1,
    category: "document_editing",
    difficulty: 1,
    apps: ["TextEdit"],
    instruction:
      `Open TextEdit, create a new document, type exactly: Please remember to call the pharmacy at 3pm. Save it as ${ROOT}/reminder.txt.`,
    maxSteps: 20,
    setup: [{ kind: "delete_path", path: `${ROOT}/reminder.txt` }, { kind: "mkdirp", path: ROOT }],
    postconfig: [{ kind: "osascript", script: 'tell application "TextEdit" to save every document' }],
    verify: [
      { kind: "file_content", path: `${ROOT}/reminder.txt`, includes: ["Please remember to call the pharmacy at 3pm"], description: "dictated text saved" },
    ],
    teardown: [
      { kind: "close_app", app: "TextEdit" },
      { kind: "delete_path", path: `${ROOT}/reminder.txt` },
    ],
  },
  {
    id: "riley-open-and-front",
    persona: "riley",
    tier: 1,
    category: "system_config",
    difficulty: 1,
    apps: ["Calculator"],
    instruction: `Open the Calculator app and bring it to the front.`,
    maxSteps: 10,
    skipIdempotencyCheck: true,
    setup: [{ kind: "close_app", app: "Calculator" }],
    verify: [
      { kind: "osascript", script: 'tell application "System Events" to return name of first application process whose frontmost is true', equals: "Calculator", description: "Calculator is frontmost" },
    ],
    teardown: [{ kind: "close_app", app: "Calculator" }],
  },
  {
    id: "riley-grocery-note",
    persona: "riley",
    tier: 2,
    category: "cross_app_workflow",
    difficulty: 2,
    apps: ["Notes"],
    knownFlaky: true,
    instruction:
      `In the Notes app, create a new note titled "Grocery List" with these three items in the body, each on its own line: milk, eggs, bread.`,
    maxSteps: 22,
    setup: [{ kind: "osascript", script: 'tell application "Notes" to delete (every note whose name is "Grocery List")' }],
    verify: [
      { kind: "osascript", script: 'tell application "Notes" to get body of note "Grocery List"', includes: ["milk"], weight: 1, description: "has milk" },
      { kind: "osascript", script: 'tell application "Notes" to get body of note "Grocery List"', includes: ["eggs"], weight: 1, description: "has eggs" },
      { kind: "osascript", script: 'tell application "Notes" to get body of note "Grocery List"', includes: ["bread"], weight: 1, description: "has bread" },
    ],
    teardown: [{ kind: "osascript", script: 'tell application "Notes" to delete (every note whose name is "Grocery List")' }],
  },
];
