import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSystemPrompt, buildConversation, COMMON_RULES, MODE_RULES, SUGGESTION_INSTRUCTION } from "./ai-prompt";
import { PYLEARN_LIBRARY_REFERENCE } from "./pylearn-ref";

const config = (mode: string) => ({
  mode,
  chatSystemPrompt: "CHAT-TEACHER",
  suggestionSystemPrompt: "SUGGESTION-TEACHER",
  agentSystemPrompt: "AGENT-TEACHER",
});

for (const mode of ["chat", "suggestion", "agent"] as const) {
  test(`${mode} mode gets the PyLearn reference, the ground rules and its own level`, () => {
    const p = buildSystemPrompt(config(mode));
    assert.ok(p.includes(PYLEARN_LIBRARY_REFERENCE), "reference missing");
    assert.ok(p.includes(COMMON_RULES), "ground rules missing");
    assert.ok(p.includes(MODE_RULES[mode]), "level rules missing");
    for (const other of ["chat", "suggestion", "agent"] as const) {
      if (other !== mode) assert.ok(!p.includes(MODE_RULES[other]), `${other} level leaked into ${mode}`);
    }
    assert.ok(p.startsWith(`${mode.toUpperCase()}-TEACHER`), "teacher prompt must come first");
  });
}

test("only the agent mode gets the machine-readable change format", () => {
  assert.ok(buildSystemPrompt(config("agent")).includes(SUGGESTION_INSTRUCTION));
  assert.ok(!buildSystemPrompt(config("chat")).includes("---SUGGESTION---"));
  assert.ok(!buildSystemPrompt(config("suggestion")).includes("---SUGGESTION---"));
});

test("an unknown mode falls back to the suggestion level", () => {
  assert.ok(buildSystemPrompt(config("weird")).includes(MODE_RULES.suggestion));
});

test("the current file goes into the last user message, after the history", () => {
  const turns = buildConversation({
    message: "why?",
    history: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello ---SUGGESTION---{}---END_SUGGESTION---" },
    ],
    fileContext: "print(1)",
    filename: "main.py",
  });
  assert.deepEqual(turns.map((t) => t.role), ["user", "assistant", "user"]);
  assert.equal(turns[1].content, "hello");
  assert.match(turns[2].content, /Current file \(main\.py\):\n```python\nprint\(1\)\n```/);
  assert.match(turns[2].content, /My question: why\?$/);
});

test("no system turns reach the provider conversation (Anthropic and Gemini would drop them)", () => {
  const turns = buildConversation({
    message: "x",
    history: [{ role: "system", content: "sneaky" }],
  });
  assert.deepEqual(turns, [{ role: "user", content: "x" }]);
});

test("an answer that was only a change proposal keeps its turn, so roles still alternate", () => {
  const turns = buildConversation({
    message: "and now a door",
    history: [
      { role: "user", content: "add a roof" },
      { role: "assistant", content: "---SUGGESTION---{}---END_SUGGESTION---" },
    ],
  });
  assert.deepEqual(turns.map((t) => t.role), ["user", "assistant", "user"]);
  assert.equal(turns[1].content, "(I proposed a code change.)");
});

test("backticks in the student's file cannot close the code fence", () => {
  const [turn] = buildConversation({ message: "q", fileContext: 's = "```"\nprint(s)', filename: "a.py" });
  assert.match(turn.content, /^Current file \(a\.py\):\n````python\n[\s\S]*\n````\n\nMy question: q$/);
});
