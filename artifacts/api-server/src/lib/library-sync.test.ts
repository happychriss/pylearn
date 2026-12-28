import { test } from "node:test";
import assert from "node:assert/strict";
import { planLibrarySync, promptFilename, uniqueByFilename } from "./library-sync";

const nothing = { create: [], update: [], remove: [], track: [], untrack: [] };
const lib = [{ filename: "a.py", content: "v2" }];
const copy = (sourceContent: string, filename = "a.py") => [{ fileId: 1, filename, sourceContent }];
const file = (content: string, filename = "a.py") => [{ id: 1, filename, content }];

test("a missing library item is created", () => {
  assert.deepEqual(planLibrarySync(lib, [], []), { ...nothing, create: lib });
});
test("an up-to-date copy needs nothing", () => {
  assert.deepEqual(planLibrarySync(lib, file("v2"), copy("v2")), nothing);
});
test("an untouched copy follows a library update", () => {
  assert.deepEqual(planLibrarySync(lib, file("v1"), copy("v1")), { ...nothing, update: [{ fileId: 1, content: "v2" }] });
});
test("an edited copy is never overwritten", () => {
  assert.deepEqual(planLibrarySync(lib, file("mine"), copy("v1")), nothing);
});
test("an existing file with the library text becomes a copy, one with other text stays as it is", () => {
  assert.deepEqual(planLibrarySync(lib, file("v2"), []), { ...nothing, track: copy("v2") });
  assert.deepEqual(planLibrarySync(lib, file("mine"), []), nothing);
});
test("a program removed from the library disappears only if it was not edited", () => {
  assert.deepEqual(planLibrarySync([], file("v1"), copy("v1")), { ...nothing, remove: [1] });
  assert.deepEqual(planLibrarySync([], file("mine"), copy("v1")), { ...nothing, untrack: [1] });
});
test("a renamed copy becomes the teacher's own file and the original comes back", () => {
  assert.deepEqual(planLibrarySync(lib, file("v2", "mine.py"), copy("v2")), { ...nothing, create: lib, untrack: [1] });
});
test("own files are ignored", () => {
  assert.deepEqual(planLibrarySync([], file("x", "own.py"), []), nothing);
});
test("prompt titles become safe file names and duplicate names count once", () => {
  assert.equal(promptFilename("a/b\\c"), "a-b-c.prompt");
  assert.deepEqual(uniqueByFilename([{ filename: "a", content: "1" }, { filename: "a", content: "2" }]), [{ filename: "a", content: "1" }]);
});
