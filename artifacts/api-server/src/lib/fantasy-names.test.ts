import { test } from "node:test";
import assert from "node:assert/strict";
import { generateFantasyNames } from "./fantasy-names";

test("names are unique and easy to type", () => {
  const names = generateFantasyNames(40, []);
  assert.equal(names.length, 40);
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, 40);
  for (const name of names) assert.match(name, /^[A-Z][a-z]+$/);
});

test("words do not repeat within a class-sized group", () => {
  const names = generateFantasyNames(24, []);
  assert.equal(new Set(names.map((n) => n.slice(0, 3))).size, 24);
});

test("taken names are skipped, ignoring case", () => {
  const all = generateFantasyNames(576, []);
  const free = all.pop()!;
  assert.deepEqual(generateFantasyNames(1, all.map((n) => n.toUpperCase())), [free]);
});

test("still works when every combination is taken", () => {
  const all = generateFantasyNames(576, []);
  const [name] = generateFantasyNames(1, all);
  assert.match(name, /2$/);
});
