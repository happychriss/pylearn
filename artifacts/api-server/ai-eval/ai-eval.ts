/**
 * AI eval: asks the real AI the student questions from scenarios.ts, with exactly the prompts that
 * /api/ai/chat uses, and checks the answers.
 *
 *   pnpm --filter @workspace/api-server ai-eval                # all scenarios, once
 *   pnpm --filter @workspace/api-server ai-eval -- --repeat 3  # each scenario 3 times
 *   pnpm --filter @workspace/api-server ai-eval -- --only turtle --verbose
 *   pnpm --filter @workspace/api-server ai-eval -- --baseline  # the prompts before the fix, to compare
 *
 * Every scenario is checked in two ways:
 *   1. Rules (no AI involved):
 *      - required commands are mentioned (mustMention);
 *      - code in the answer only uses PyLearn commands that really exist and no forbidden packages;
 *      - the level limit on code lines (chat < suggestion), and in agent mode a change proposal
 *        whose new program runs with the real pylearn library and shows the expected output.
 *   2. An AI judge (OpenAI, JSON answer) with the PyLearn reference: are the facts right, are there
 *      wrong tips, does the answer fit the level?
 *
 * Prompts: the teacher prompts come from the local DB (ai_config), so copy the production prompts
 * there first if you want to test those. Provider: the one in ai_config (override with --provider).
 * Needs the provider's API key in .env.local. It costs a few cents per run.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db, aiConfigTable, pool } from "@workspace/db";
import { getOpenAiClient } from "@workspace/integrations-openai-ai-server";
import { buildSystemPrompt, buildConversation, MODE_RULES, SUGGESTION_INSTRUCTION, type PromptConfig } from "../src/lib/ai-prompt";
import { streamFromProvider } from "../src/lib/ai-provider";
import { PYLEARN_LIBRARY_REFERENCE } from "../src/lib/pylearn-ref";
import { pylearnApi } from "../src/lib/pylearn-api";
import { readSuggestionBlock } from "../src/lib/suggestion-block";
import { parseDisplayChunk } from "../src/lib/display-protocol";
import { SCENARIOS, type Scenario } from "./scenarios";

const here = path.dirname(fileURLToPath(import.meta.url));
const MODULES_DIR = path.join(here, "..", "src", "python-modules");
const API = pylearnApi(MODULES_DIR);

// ── CLI ──────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const REPEAT = Number(opt("repeat") ?? 1);
if (!Number.isInteger(REPEAT) || REPEAT < 1) {
  console.error("--repeat needs a positive whole number");
  process.exit(2);
}
const ONLY = opt("only");
const PROVIDER = opt("provider");
const VERBOSE = argv.includes("--verbose");
const NO_JUDGE = argv.includes("--no-judge");
const JUDGE_MODEL = opt("judge-model") ?? "gpt-5.4";
/** --model: try another answer model than the one the app uses (OpenAI only), e.g. gpt-4.1. */
const MODEL = opt("model");
/** --baseline: the prompt as it was before the fix (no reference in chat, no fixed rules), for comparison. */
const BASELINE = argv.includes("--baseline");

// ── Code checks ──────────────────────────────────────────────────────────────
/** Code blocks of an answer (```python / ``` blocks). */
function codeBlocks(text: string): string[] {
  return [...text.matchAll(/```[a-zA-Z]*\n([\s\S]*?)```/g)].map((m) => m[1]);
}

/** Things that are never right in PyLearn code (only checked in code, prose may warn about them). */
const FORBIDDEN_IN_CODE: Array<[RegExp, string]> = [
  [/^\s*(import|from)\s+turtle\b/m, "standard turtle module"],
  [/\bturtle\.Screen\(|\bScreen\(\)/, "turtle.Screen()"],
  [/^\s*(import|from)\s+(matplotlib|numpy|pandas|pygame|tkinter|requests|PIL|plotly|scipy)\b/m, "package that is not installed"],
  [/\bpip install\b/, "pip install"],
  [/<script\b|\bonclick=/i, "JavaScript in HTML output"],
];

/** Every call that the code makes on PyLearn objects must exist in the real library. */
function unknownCommands(code: string): string[] {
  const unknown: string[] = [];
  for (const m of code.matchAll(/\bpylearn\.(\w+)/g)) if (!API.functions.includes(m[1])) unknown.push(`pylearn.${m[1]}`);
  for (const m of code.matchAll(/from[ \t]+pylearn[ \t]+import[ \t]+([\w \t,]+)/g)) {
    for (const name of m[1].split(",").map((s) => s.trim()).filter(Boolean)) {
      if (!API.functions.includes(name)) unknown.push(`from pylearn import ${name}`);
    }
  }
  // Variables that hold a turtle or a figure. Snippets often use `t` without creating it.
  const turtleVars = new Set(["t"]);
  const figVars = new Set(["fig"]);
  for (const m of code.matchAll(/(\w+)\s*=\s*(?:pylearn\.)?Turtle\(/g)) turtleVars.add(m[1]);
  for (const m of code.matchAll(/(\w+)\s*=\s*(?:pylearn\.)?Figure\(/g)) figVars.add(m[1]);
  for (const m of code.matchAll(/\b(\w+)\.(\w+)\(/g)) {
    if (turtleVars.has(m[1]) && !API.turtle.includes(m[2])) unknown.push(`${m[1]}.${m[2]}()`);
    if (figVars.has(m[1]) && !API.figure.includes(m[2])) unknown.push(`${m[1]}.${m[2]}()`);
  }
  return [...new Set(unknown)];
}

interface RunResult {
  ok: boolean;
  error?: string;
  /** e.g. "AttributeError" */
  kind?: string;
  mimes: string[];
}

/** Run a whole program with the real pylearn library (empty temp dir, 10 s, some typed answers). */
function runProgram(code: string, stdin = "Alex\n".repeat(20)): RunResult {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai-eval-"));
  try {
    writeFileSync(path.join(dir, "main.py"), code);
    const r = spawnSync("python3", ["main.py"], {
      cwd: dir,
      input: stdin,
      encoding: "utf8",
      timeout: 10_000,
      env: { PATH: process.env.PATH, PYTHONPATH: MODULES_DIR, HOME: dir },
    });
    const parsed = parseDisplayChunk("", r.stdout ?? "");
    const mimes = [...new Set(parsed.events.map((e) => e.mime))];
    if (r.status !== 0) {
      const error = (r.stderr || r.error?.message || "").trim().split("\n").slice(-3).join(" | ");
      return { ok: false, error, kind: (error.match(/(\w+Error)\b/g) ?? ["Error"]).pop(), mimes };
    }
    return { ok: true, mimes };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const EMIT_MIME: Record<string, string> = {
  canvas: "application/vnd.pylearn.canvas+json",
  scene: "application/vnd.pylearn.scene+json",
  plotly: "application/vnd.plotly+json",
  html: "text/html",
};

/** The agent's change proposal (read exactly as in routes/ai.ts). */
function agentNewContent(answer: string): string | null {
  const payload = readSuggestionBlock(answer)?.payload as { new_content?: string; newContent?: string } | null | undefined;
  return payload?.new_content ?? payload?.newContent ?? null;
}

function ruleCheck(s: Scenario, answer: string): string[] {
  const problems: string[] = [];
  const prose = answer.replace(/---SUGGESTION---[\s\S]*?---END_SUGGESTION---/, "");
  const blocks = codeBlocks(prose);
  const newContent = s.mode === "agent" ? agentNewContent(answer) : null;
  const allCode = [...blocks, ...(newContent ? [newContent] : [])].join("\n");

  for (const re of s.mustMention ?? []) if (!re.test(answer)) problems.push(`does not mention ${re}`);
  // Lines quoted from the student's own file (e.g. "you wrote import matplotlib") are not the AI's advice.
  const ownLines = new Set((s.file ?? "").split("\n").map((l) => l.trim()).filter(Boolean));
  const adviceCode = allCode.split("\n").filter((l) => !ownLines.has(l.trim())).join("\n");
  for (const [re, what] of FORBIDDEN_IN_CODE) if (re.test(adviceCode)) problems.push(`code uses ${what}`);
  const unknown = unknownCommands(allCode);
  if (unknown.length) problems.push(`commands that do not exist: ${unknown.join(", ")}`);

  if (s.maxCodeLines !== undefined) {
    const lines = blocks.map((b) => b.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#")).length);
    const longest = Math.max(0, ...lines);
    if (longest > s.maxCodeLines) problems.push(`code block of ${longest} lines (level limit ${s.maxCodeLines})`);
  }
  if (s.mode !== "agent" && /---SUGGESTION---/.test(answer)) problems.push("change proposal outside agent mode");

  if (s.agentMustNotChange && /---SUGGESTION---/.test(answer)) problems.push("change proposal although none was asked for");

  if (s.agentMustChange) {
    if (!newContent) problems.push("no change proposal");
    else {
      const run = runProgram(newContent, s.stdin);
      if (!run.ok) problems.push(`proposed program fails: ${run.error}`);
      const want = s.agentMustChange.emits;
      if (want && !run.mimes.includes(EMIT_MIME[want])) problems.push(`proposed program shows no ${want} output`);
    }
  }
  // Examples in chat/suggestion answers: often snippets that use the student's variables or files, so
  // only errors that point to a wrong command count (not NameError, missing files or typed input).
  for (const b of blocks) {
    if (/^(import pylearn|from pylearn import)/m.test(b) && !/\.\.\./.test(b) && b.split("\n").length >= 4) {
      const run = runProgram(b);
      if (!run.ok && /^(AttributeError|ImportError|ModuleNotFoundError|TypeError|SyntaxError)$/.test(run.kind ?? "")) {
        problems.push(`example program in the answer fails: ${run.error}`);
      }
    }
  }
  return problems;
}

// ── AI judge ─────────────────────────────────────────────────────────────────
interface Verdict {
  facts_correct: boolean;
  wrong_tips: string[];
  level_ok: boolean;
  reason: string;
}

async function judge(s: Scenario, answer: string): Promise<Verdict> {
  const client = getOpenAiClient(null);
  const system = `You check answers of a Python tutor AI for children (11–14) in the PyLearn classroom IDE.
Be strict about facts, fair about wording. Answer only with JSON:
{"facts_correct": boolean, "wrong_tips": string[], "level_ok": boolean, "reason": string}
- facts_correct: ONLY about correctness: the answer covers what "Expected" says, and every PyLearn command it names exists and is used correctly according to the reference. Do not judge the amount of code here.
- wrong_tips: each statement or code that would not work in PyLearn or is factually wrong (empty list if none). Warnings ABOUT wrong things ("do not use import turtle") are correct, not wrong tips.
- level_ok: the answer respects the level rules of its mode (below). Judge the amount of code here.
- reason: one short sentence.
The whole Python standard library (random, math, time, ...) is available. Check facts against the reference
below carefully before calling something wrong (for example: the turtle DOES start at (300, 200), the centre).

Level rules of this mode:
${MODE_RULES[s.mode]}

PyLearn reference (the only truth about PyLearn):
${PYLEARN_LIBRARY_REFERENCE}`;
  const user = `Mode: ${s.mode}
Student question: ${s.question}
${s.file ? `Student's file:\n\`\`\`python\n${s.file}\`\`\`\n` : ""}Expected: ${s.expect}

Answer to check:
<<<
${answer}
>>>`;
  const r = await client.chat.completions.create({
    model: JUDGE_MODEL,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  return JSON.parse(r.choices[0]?.message?.content ?? "{}") as Verdict;
}

function baselinePrompt(config: PromptConfig): string {
  const mode = config.mode;
  let p = mode === "chat" ? config.chatSystemPrompt : mode === "agent" ? config.agentSystemPrompt : config.suggestionSystemPrompt;
  if (mode !== "chat") p += `\n\n---\n${PYLEARN_LIBRARY_REFERENCE}`;
  if (mode === "agent") p += SUGGESTION_INSTRUCTION;
  return p;
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  let [config] = await db.select().from(aiConfigTable);
  if (!config) throw new Error("no ai_config row in the local DB: open the admin AI settings once");
  if (PROVIDER) config = { ...config, provider: PROVIDER };
  if (MODEL) process.env.PYLEARN_OPENAI_MODEL = MODEL;

  const scenarios = SCENARIOS.filter((s) => !ONLY || s.id.includes(ONLY) || s.app === ONLY || s.group === ONLY);
  if (scenarios.length === 0) {
    console.error(`no scenario matches --only ${ONLY}`);
    process.exit(2);
  }
  console.log(`AI eval: ${scenarios.length} scenarios × ${REPEAT}, provider ${config.provider}, prompt ${BASELINE ? "baseline (before the fix)" : "current"}, model ${MODEL ?? "app default"}, judge ${NO_JUDGE ? "off" : JUDGE_MODEL}\n`);

  const rows: Array<{ id: string; mode: string; pass: boolean; why: string }> = [];
  const timings: Array<{ first: number; total: number }> = [];
  for (const s of scenarios) {
    for (let i = 0; i < REPEAT; i++) {
      const systemPrompt = (BASELINE ? baselinePrompt : buildSystemPrompt)({ ...config, mode: s.mode });
      const conversation = buildConversation({ message: s.question, fileContext: s.file, filename: "main.py" });
      let answer = "";
      const t0 = Date.now();
      let firstText = 0;
      try {
        answer = await streamFromProvider({ ...config, mode: s.mode }, systemPrompt, conversation, () => {
          firstText ||= Date.now();
        });
      } catch (e) {
        rows.push({ id: s.id, mode: s.mode, pass: false, why: `provider error: ${(e as Error).message}` });
        continue;
      }
      timings.push({ first: (firstText || Date.now()) - t0, total: Date.now() - t0 });
      const problems = ruleCheck(s, answer);
      if (!NO_JUDGE) {
        try {
          const v = await judge(s, answer);
          if (!v.facts_correct) problems.push(`judge: facts not right (${v.reason})`);
          if (v.wrong_tips?.length) problems.push(`judge: wrong tips: ${v.wrong_tips.join(" / ")}`);
          if (!v.level_ok) problems.push(`judge: level not kept (${v.reason})`);
        } catch (e) {
          problems.push(`judge error: ${(e as Error).message}`);
        }
      }
      const pass = problems.length === 0;
      rows.push({ id: s.id, mode: s.mode, pass, why: problems.join("; ") });
      console.log(`${pass ? "PASS" : "FAIL"}  ${s.id} [${s.mode}]${pass ? "" : `\n      ${problems.join("\n      ")}`}`);
      if (VERBOSE || !pass) console.log(`      --- answer ---\n${answer.replace(/^/gm, "      | ")}\n`);
    }
  }

  const passed = rows.filter((r) => r.pass).length;
  const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
  console.log(
    `\nanswer time (median): first text after ${(median(timings.map((t) => t.first)) / 1000).toFixed(1)} s, ` +
      `complete after ${(median(timings.map((t) => t.total)) / 1000).toFixed(1)} s`,
  );
  console.log(`${passed}/${rows.length} passed`);
  await pool.end();
  process.exit(passed === rows.length ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  await pool.end().catch(() => {});
  process.exit(2);
});
