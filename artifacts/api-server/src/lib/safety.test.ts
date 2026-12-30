import { test } from "node:test";
import assert from "node:assert/strict";
import { safeScriptFilename, runFilenames, isUnsafePathSegment, getSafeReturnTo, shadowedModuleName } from "./safety";

test("safeScriptFilename keeps ordinary names", () => {
  assert.equal(safeScriptFilename("main.py"), "main.py");
  assert.equal(safeScriptFilename("my_adventure.py"), "my_adventure.py");
});

test("safeScriptFilename strips directory traversal and absolute paths", () => {
  assert.equal(safeScriptFilename("../../../etc/passwd"), "passwd");
  assert.equal(safeScriptFilename("/abs/path/script.py"), "script.py");
  assert.equal(safeScriptFilename("..\\..\\windows\\evil.py"), "evil.py");
  assert.equal(safeScriptFilename("foo/../bar.py"), "bar.py");
});

test("safeScriptFilename replaces unsafe chars and leading dots", () => {
  assert.equal(safeScriptFilename("a b.py"), "a_b.py");
  assert.equal(safeScriptFilename("na;me$.py"), "na_me_.py");
  assert.equal(safeScriptFilename("...hidden.py"), "hidden.py");
});

test("safeScriptFilename falls back on empty/invalid", () => {
  assert.equal(safeScriptFilename(""), "script.py");
  assert.equal(safeScriptFilename(".."), "script.py");
  assert.equal(safeScriptFilename("/"), "script.py");
  assert.equal(safeScriptFilename(undefined), "script.py");
  assert.equal(safeScriptFilename(123 as unknown as string, "x.py"), "x.py");
});

test("isUnsafePathSegment accepts real ids, rejects traversal", () => {
  assert.equal(isUnsafePathSegment("teacher-demo"), false);
  assert.equal(isUnsafePathSegment("1029384756"), false);
  assert.equal(isUnsafePathSegment("a1b2-c3d4"), false);

  assert.equal(isUnsafePathSegment(""), true);
  assert.equal(isUnsafePathSegment(".."), true);
  assert.equal(isUnsafePathSegment("a/b"), true);
  assert.equal(isUnsafePathSegment("a\\b"), true);
  assert.equal(isUnsafePathSegment("a..b"), true);
  assert.equal(isUnsafePathSegment("x\0y"), true);
  assert.equal(isUnsafePathSegment(undefined), true);
});

test("getSafeReturnTo only allows same-origin absolute paths", () => {
  assert.equal(getSafeReturnTo("/admin"), "/admin");
  assert.equal(getSafeReturnTo("/a?b=1#c"), "/a?b=1#c");
  assert.equal(getSafeReturnTo("//evil.com"), "/");
  assert.equal(getSafeReturnTo("/\\evil.com"), "/");
  assert.equal(getSafeReturnTo("/\t/evil.com"), "/");
  assert.equal(getSafeReturnTo("/.//evil.com"), "/");
  assert.equal(getSafeReturnTo("https://evil.com"), "/");
  assert.equal(getSafeReturnTo("relative"), "/");
  assert.equal(getSafeReturnTo(""), "/");
  assert.equal(getSafeReturnTo(undefined), "/");
});

test("shadowedModuleName flags files that would hide a real module", () => {
  assert.equal(shadowedModuleName("random.py"), "random");
  assert.equal(shadowedModuleName("Turtle.py"), "turtle");
  assert.equal(shadowedModuleName("pylearn.py"), "pylearn");
  assert.equal(shadowedModuleName("my_random.py"), null);
  assert.equal(shadowedModuleName("lesson1.py"), null);
  assert.equal(shadowedModuleName(42), null);
});

test("safeScriptFilename keeps umlauts, also when they arrive decomposed", () => {
  assert.equal(safeScriptFilename("rätsel.py"), "rätsel.py");
  assert.equal(safeScriptFilename("ra\u0308tsel.py"), "r\u00e4tsel.py");
  assert.ok(Buffer.byteLength(safeScriptFilename("ä".repeat(300) + ".py")) < 255);
});

test("runFilenames: no two files share a name, and the active program keeps its own", () => {
  assert.deepEqual(runFilenames(["spiel_1.py", "spiel 1.py", "größe.py", "grüße.py"], "spiel 1.py"),
    { names: ["spiel_1_2.py", "spiel_1.py", "größe.py", "grüße.py"], activeIndex: 1 });
  assert.deepEqual(runFilenames(["spiel 1.py", "spiel_1.py", "x.py"], "x.py"),
    { names: ["spiel_1_2.py", "spiel_1.py", "x.py"], activeIndex: 2 });
  assert.equal(runFilenames(["a.py"], "b.py").activeIndex, -1);
});
