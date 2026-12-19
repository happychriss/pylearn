/**
 * Keeps the AI's library reference (pylearn-ref.ts) and the real library (python-modules/pylearn.py) in step:
 *   - every public command of pylearn.py is documented, so the AI knows ALL commands;
 *   - every turtle / Figure / pylearn command the reference shows really exists, so the reference
 *     itself never teaches the AI a wrong tip.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PYLEARN_LIBRARY_REFERENCE as REF } from "./pylearn-ref";
import { pylearnApi } from "./pylearn-api";

const here = path.dirname(fileURLToPath(import.meta.url));
const MODULES_DIR = path.join(here, "..", "python-modules");
const api = pylearnApi(MODULES_DIR);

// Short names like "up", "show" or "say" are also ordinary words, so require code form: name( or .name or `name`.
const mentioned = (name: string) => new RegExp(`(\\.${name}\\b|\\b${name}\\(|\`${name}\`)`).test(REF);

test("every public pylearn function and class is in the reference", () => {
  const missing = api.functions.filter((n) => !mentioned(n));
  assert.deepEqual(missing, [], `document these in pylearn-ref.ts: ${missing.join(", ")}`);
});

test("every public Turtle method and alias is in the reference", () => {
  const missing = api.turtle.filter((n) => !mentioned(n));
  assert.deepEqual(missing, [], `document these in pylearn-ref.ts: ${missing.join(", ")}`);
});

test("every public Figure method is in the reference", () => {
  const missing = api.figure.filter((n) => n !== "to_plotly_json" && !mentioned(n));
  assert.deepEqual(missing, [], `document these in pylearn-ref.ts: ${missing.join(", ")}`);
});

test("every t.<method>() in the reference exists on pylearn.Turtle", () => {
  // Only code blocks: the prose names forbidden calls on purpose ("Do NOT use: stamp(), ...").
  const code = [...REF.matchAll(/```python\n([\s\S]*?)```/g)].map((m) => m[1]).join("\n");
  const used = new Set([...code.matchAll(/\bt\.(\w+)\(/g)].map((m) => m[1]));
  const unknown = [...used].filter((n) => !api.turtle.includes(n));
  assert.deepEqual(unknown, [], `the reference shows turtle methods that do not exist: ${unknown.join(", ")}`);
});

test("every pylearn.<name> and fig.<method>() in the reference exists", () => {
  const used = [...REF.matchAll(/\bpylearn\.(\w+)/g)].map((m) => m[1]);
  const unknown = used.filter((n) => !api.functions.includes(n));
  assert.deepEqual([...new Set(unknown)], []);
  const figUsed = [...REF.matchAll(/\bfig\.(\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(figUsed.filter((n) => !api.figure.includes(n)))], []);
});

test("the complete examples in the reference run without errors", () => {
  // Only blocks that are whole programs (they import pylearn and have no placeholders).
  const blocks = [...REF.matchAll(/```python\n([\s\S]*?)```/g)]
    .map((m) => m[1].replace(/\\`/g, "`").replace(/\\\\/g, "\\"))
    .filter((code) => /^(import pylearn|from pylearn import)/m.test(code))
    .filter((code) => !/\b(distance|angle|width|filename)\)/.test(code) && !/^import forest/m.test(code));
  assert.ok(blocks.length >= 2, "expected runnable examples in the reference");
  for (const code of blocks) {
    const r = spawnSync("python3", ["-c", code], {
      input: "Alex\n".repeat(10),
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, PYTHONPATH: MODULES_DIR },
    });
    assert.equal(r.status, 0, `example failed:\n${code}\n---\n${r.stderr}`);
  }
});
