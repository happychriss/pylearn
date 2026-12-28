import { test } from "node:test";
import assert from "node:assert/strict";
import { generateLoginNames, ONE_SYLLABLE, TWO_SYLLABLES } from "./login-names";

const ALL = [...ONE_SYLLABLE, ...TWO_SYLLABLES];

function differByOneLetter(a: string, b: string): boolean {
  if (a.length > b.length) [a, b] = [b, a];
  if (b.length - a.length > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(a.length === b.length ? i + 1 : i) === b.slice(i + 1);
}

test("words are lowercase, unique and easy to type", () => {
  assert.equal(new Set(ALL).size, ALL.length);
  for (const word of ALL) assert.match(word, /^[a-z]{3,8}$/);
});

test("no two words differ by a single letter", () => {
  const pairs = ALL.flatMap((a, i) => ALL.slice(i + 1).filter((b) => differByOneLetter(a, b)).map((b) => `${a}/${b}`));
  assert.deepEqual(pairs, []);
});

test("the largest group gets different one-syllable names", () => {
  const names = generateLoginNames(40, []);
  assert.equal(new Set(names).size, 40);
  assert.ok(names.every((n) => ONE_SYLLABLE.includes(n)));
});

test("taken names are skipped, ignoring case", () => {
  const taken = ALL.filter((w) => w !== "haus").map((w) => w.toUpperCase());
  assert.deepEqual(generateLoginNames(1, taken), ["haus"]);
});

test("numbers are added when every word is taken", () => {
  const names = generateLoginNames(3, ALL);
  assert.equal(new Set(names).size, 3);
  for (const name of names) assert.match(name, /^[a-z]+2$/);
});
