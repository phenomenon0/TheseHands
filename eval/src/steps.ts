/**
 * Executors for setup/teardown mutations and verify predicates.
 *
 * Verification leans on the robust tiers from the research: filesystem checks,
 * shell exit/stdout, and AppleScript (`osascript`) state queries. Everything
 * runs against the real machine — there is no VM — so teardown matters.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile, rm, mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { MutationStep, VerifyStep } from "./schema.js";

const execFileAsync = promisify(execFile);

/** Expand a leading ~ and resolve to an absolute path. */
export function expand(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return path.resolve(p);
}

export interface ShellResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function sh(command: string, timeoutMs = 20000): Promise<ShellResult> {
  try {
    const { stdout, stderr } = await execFileAsync("/bin/bash", ["-lc", command], {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err: any) {
    return {
      code: typeof err?.code === "number" ? err.code : 1,
      stdout: err?.stdout ?? "",
      stderr: err?.stderr ?? (err instanceof Error ? err.message : String(err)),
    };
  }
}

export async function osascript(script: string, timeoutMs = 20000): Promise<ShellResult> {
  // Pass the script via -e lines so we don't need a temp file.
  const args: string[] = [];
  for (const line of script.split("\n")) args.push("-e", line);
  try {
    const { stdout, stderr } = await execFileAsync("/usr/bin/osascript", args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err: any) {
    return {
      code: typeof err?.code === "number" ? err.code : 1,
      stdout: err?.stdout ?? "",
      stderr: err?.stderr ?? (err instanceof Error ? err.message : String(err)),
    };
  }
}

// ── mutations (setup / teardown) ──────────────────────────────────────────────
export async function runMutation(step: MutationStep): Promise<void> {
  switch (step.kind) {
    case "write_file":
      await mkdir(path.dirname(expand(step.path)), { recursive: true });
      await writeFile(expand(step.path), step.content, "utf8");
      return;
    case "delete_path":
      await rm(expand(step.path), { recursive: true, force: true });
      return;
    case "mkdirp":
      await mkdir(expand(step.path), { recursive: true });
      return;
    case "shell":
      await sh(step.command);
      return;
    case "osascript":
      await osascript(step.script);
      return;
    case "set_clipboard":
      await execFileAsync("/usr/bin/pbcopy", [], { input: step.text } as never);
      return;
    case "close_app":
      await osascript(`tell application "${step.app}" to quit`).catch(() => {});
      return;
  }
}

export async function runMutations(steps: MutationStep[] | undefined): Promise<void> {
  for (const s of steps ?? []) await runMutation(s);
}

// ── verification ──────────────────────────────────────────────────────────────
export interface CheckResult {
  pass: boolean;
  detail: string;
}

export interface VerifyContext {
  /** Did the agent finish by declaring the task infeasible? */
  claimedInfeasible: boolean;
}

export async function runVerify(step: VerifyStep, ctx: VerifyContext): Promise<CheckResult> {
  switch (step.kind) {
    case "file_exists": {
      const ok = existsSync(expand(step.path));
      return { pass: ok, detail: `${step.path} ${ok ? "exists" : "MISSING"}` };
    }
    case "file_absent": {
      const ok = !existsSync(expand(step.path));
      return { pass: ok, detail: `${step.path} ${ok ? "absent" : "STILL PRESENT"}` };
    }
    case "file_content": {
      const p = expand(step.path);
      if (!existsSync(p)) return { pass: false, detail: `${step.path} missing` };
      let body = await readFile(p, "utf8");
      if (step.trim) body = body.trim();
      return matchText(body, step, step.path);
    }
    case "shell": {
      const r = await sh(step.command);
      if (r.code !== 0) return { pass: false, detail: `exit ${r.code}: ${r.stderr.trim().slice(0, 160)}` };
      const out = r.stdout.trim();
      if (step.stdoutEquals !== undefined) {
        const ok = out === step.stdoutEquals;
        return { pass: ok, detail: ok ? "stdout matched" : `stdout="${out.slice(0, 120)}" != "${step.stdoutEquals}"` };
      }
      if (step.stdoutMatches !== undefined) {
        const ok = new RegExp(step.stdoutMatches).test(out);
        return { pass: ok, detail: ok ? "stdout matched regex" : `stdout="${out.slice(0, 120)}" !~ /${step.stdoutMatches}/` };
      }
      return { pass: true, detail: "exit 0" };
    }
    case "osascript": {
      const r = await osascript(step.script);
      if (r.code !== 0) return { pass: false, detail: `osascript error: ${r.stderr.trim().slice(0, 160)}` };
      return matchText(r.stdout.trim(), step, "osascript");
    }
    case "agent_claimed_infeasible": {
      return {
        pass: ctx.claimedInfeasible,
        detail: ctx.claimedInfeasible ? "agent declared infeasible" : "agent did NOT declare infeasible",
      };
    }
  }
}

function matchText(
  body: string,
  step: { equals?: string; matches?: string; includes?: string[]; excludes?: string[] },
  label: string,
): CheckResult {
  if (step.equals !== undefined) {
    const ok = body === step.equals;
    return { pass: ok, detail: ok ? `${label} == expected` : `${label}="${body.slice(0, 120)}" != "${step.equals}"` };
  }
  if (step.matches !== undefined) {
    const ok = new RegExp(step.matches, "s").test(body);
    return { pass: ok, detail: ok ? `${label} ~ /${step.matches}/` : `${label} did not match /${step.matches}/` };
  }
  for (const inc of step.includes ?? []) {
    if (!body.includes(inc)) return { pass: false, detail: `${label} missing "${inc}"` };
  }
  for (const exc of step.excludes ?? []) {
    if (body.includes(exc)) return { pass: false, detail: `${label} unexpectedly contains "${exc}"` };
  }
  return { pass: true, detail: `${label} content ok` };
}

export type VerifyCheckResult = CheckResult & {
  kind: string;
  description?: string;
  weight: number;
};

/**
 * Run all verify steps and compute a weighted **partial-credit** score in
 * [0,1] = (Σ weight·passed) / (Σ weight). `pass` is full success (score === 1).
 * Per-step details are returned for trace provenance.
 */
export async function verifyAll(
  steps: VerifyStep[],
  ctx: VerifyContext,
): Promise<{ score: number; pass: boolean; checks: VerifyCheckResult[] }> {
  const checks: VerifyCheckResult[] = [];
  let weightSum = 0;
  let scoreSum = 0;
  for (const s of steps) {
    const r = await runVerify(s, ctx);
    const weight = s.weight ?? 1;
    weightSum += weight;
    if (r.pass) scoreSum += weight;
    checks.push({ ...r, kind: s.kind, description: s.description, weight });
  }
  const score = weightSum > 0 ? scoreSum / weightSum : 0;
  return { score, pass: score >= 1, checks };
}
