import { test } from "node:test";
import assert from "node:assert/strict";
import { readSuggestionBlock } from "./suggestion-block";

const code = 'import pylearn\nprint("a } b")\n';
const json = JSON.stringify({ explanation: "ok", new_content: code });
const wrap = (body: string, end = "---END_SUGGESTION---") => `Klar!\n\n---SUGGESTION---\n${body}\n${end}`;
const content = (text: string) =>
  (readSuggestionBlock(text)?.payload as { new_content?: string } | null | undefined)?.new_content;

test("reads a correct proposal and the text before it", () => {
  const r = readSuggestionBlock(wrap(json));
  assert.equal(r?.cleanText, "Klar!");
  assert.equal(content(wrap(json)), code);
});

test("ignores a literal \\n after the closing brace", () => {
  assert.equal(content(wrap(`${json}\\n`)), code);
});

test("accepts an incomplete or missing end marker when the JSON is complete", () => {
  assert.equal(content(wrap(json, "---END_SUGGESTION")), code);
  assert.equal(content(wrap(json, "")), code);
});

test("accepts a code fence around the JSON", () => {
  assert.equal(content(wrap("```json\n" + json + "\n```")), code);
});

test("still repairs invalid JSON", () => {
  assert.equal(content(wrap(`{"explanation": "ok", "new_content": "x = 1\\n",}`)), "x = 1\n");
});

test("never uses a proposal that was cut off", () => {
  const r = readSuggestionBlock(wrap(json.slice(0, -20), ""));
  assert.equal(r?.payload, null);
  assert.equal(r?.cleanText, "Klar!");
});

test("returns null without a proposal", () => {
  assert.equal(readSuggestionBlock("Nur Text."), null);
});
