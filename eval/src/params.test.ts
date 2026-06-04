import { test, expect } from "bun:test";
import { makeRng, seedFor, instantiate } from "./params.js";
import type { EvalTask } from "./schema.js";

test("seedFor is deterministic per (taskId, run) and varies across runs", () => {
  expect(seedFor("calc", 1)).toBe(seedFor("calc", 1));
  expect(seedFor("calc", 1)).not.toBe(seedFor("calc", 2));
  expect(seedFor("calc", 1)).not.toBe(seedFor("other", 1));
});

test("makeRng with same seed yields the same sequence", () => {
  const a = makeRng(123);
  const b = makeRng(123);
  const seqA = [a.next(), a.int(0, 100), a.pick([1, 2, 3, 4])];
  const seqB = [b.next(), b.int(0, 100), b.pick([1, 2, 3, 4])];
  expect(seqA).toEqual(seqB);
});

test("rng.int stays within inclusive bounds", () => {
  const r = makeRng(7);
  for (let i = 0; i < 200; i++) {
    const v = r.int(5, 9);
    expect(v).toBeGreaterThanOrEqual(5);
    expect(v).toBeLessThanOrEqual(9);
  }
});

test("instantiate substitutes {{key}} in instruction and nested verify", () => {
  const task: EvalTask = {
    id: "t",
    instruction: "compute {{a}} + {{b}}",
    category: "data_extraction",
    difficulty: 2,
    apps: [],
    verify: [{ kind: "file_content", path: "/tmp/{{name}}.txt", equals: "{{expected}}" }],
    setup: [{ kind: "write_file", path: "/tmp/{{name}}.txt", content: "x" }],
  };
  const inst = instantiate(task, { a: 2, b: 3, name: "out", expected: 5 });
  expect(inst.instruction).toBe("compute 2 + 3");
  const v = inst.verify[0] as { path: string; equals: string };
  expect(v.path).toBe("/tmp/out.txt");
  expect(v.equals).toBe("5");
  expect(inst.setup![0]).toMatchObject({ path: "/tmp/out.txt" });
});

test("parameterized calculator: result is an integer and matches the formula", () => {
  const rng = makeRng(seedFor("calculator-compute-to-file", 1));
  const a = rng.int(200, 989);
  const b = rng.int(11, 97);
  const d = rng.pick([2, 4, 8, 16]);
  const c = d * rng.int(8, 60);
  const expected = a * b + c / d;
  expect(Number.isInteger(expected)).toBe(true);
  expect(c % d).toBe(0);
});
