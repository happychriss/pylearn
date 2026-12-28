/**
 * Behaviour tests for the student-facing Python library (python-modules/pylearn.py).
 * Runs small student-style programs with python3 and checks the display events.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDisplayChunk, type DisplayMessage } from "./display-protocol";

const here = path.dirname(fileURLToPath(import.meta.url));
const MODULES_DIR = path.join(here, "..", "python-modules");

function run(code: string, stdin = ""): { output: string; events: DisplayMessage[] } {
  const r = spawnSync("python3", ["-c", code], {
    input: stdin,
    encoding: "utf8",
    env: { ...process.env, PYTHONPATH: MODULES_DIR },
  });
  assert.equal(r.status, 0, `python failed:\n${r.stderr}`);
  const parsed = parseDisplayChunk("", r.stdout);
  return { output: parsed.output, events: parsed.events };
}

type Cmd = Record<string, unknown>;
const canvasCommands = (events: DisplayMessage[]): Cmd[] => {
  const canvases = events.filter((e) => e.mime === "application/vnd.pylearn.canvas+json");
  assert.ok(canvases.length > 0, "expected a turtle canvas");
  return (canvases[canvases.length - 1].data as { commands: Cmd[] }).commands;
};

test("circle(r) is drawn above a right-facing turtle (centre on its left, like standard turtle)", () => {
  const { events } = run(
    "import pylearn\nt=pylearn.Turtle()\nt.penup(); t.goto(300,250); t.pendown()\nt.circle(80)\nt.done()",
  );
  const path = canvasCommands(events).find((c) => c.cmd === "path")!;
  const ys = (path.points as number[][]).map((p) => p[1]);
  assert.ok(Math.min(...ys) >= 89 && Math.min(...ys) <= 91, `top ~90, got ${Math.min(...ys)}`);
  assert.ok(Math.max(...ys) <= 250.01, `never below start, got ${Math.max(...ys)}`);
});

test("forgetting t.done() still shows the drawing at program exit", () => {
  const { events } = run("import pylearn\nt=pylearn.Turtle()\nt.forward(100)");
  assert.equal(canvasCommands(events).length, 1);
});

test("two turtles share one canvas, and repeated done() updates it in place", () => {
  const { events } = run(
    "import pylearn\na=pylearn.Turtle()\nb=pylearn.Turtle()\na.fd(50)\nb.color('red'); b.fd(-50)\na.done()\nb.done()",
  );
  const canvases = events.filter((e) => e.mime === "application/vnd.pylearn.canvas+json");
  assert.equal(canvases.length, 2);
  assert.ok(canvases.every((c) => c.id === "pylearn-turtle"));
  assert.equal(canvasCommands(events).length, 2);
});

test("common tutorial calls don't crash", () => {
  const { events } = run(
    [
      "import pylearn",
      "t=pylearn.Turtle()",
      "t.speed(0); t.hideturtle(); t.shape('turtle'); t.width(3)",
      "t.pencolor(255, 0, 0); t.fillcolor((0.0, 0.5, 1.0)); t.color('light blue')",
      "t.up(); t.setpos(10, 10); t.down(); t.setx(50); t.sety(60); t.home()",
      "t.write('Hi', align='center', font=('Arial', 24, 'bold'))",
      "assert round(t.xcor()) == 300 and round(t.ycor()) == 200",
      "t.done()",
    ].join("\n"),
  );
  const text = canvasCommands(events).find((c) => c.cmd === "text")!;
  assert.equal(text.size, 24);
  assert.equal(text.align, "center");
  assert.equal(text.color, "lightblue");
});

test("a runaway loop is capped instead of sending megabytes", () => {
  const { output, events } = run(
    "import pylearn\nt=pylearn.Turtle()\nfor i in range(100000):\n  t.fd(1); t.rt(1)\nt.done()",
  );
  assert.match(output, /drawing is very big/);
  const points = canvasCommands(events).reduce((n, c) => n + ((c.points as unknown[]) ?? []).length, 0);
  assert.ok(points <= 20000);
});

test("NaN / infinity in a chart becomes a gap instead of dropping the chart", () => {
  const { events } = run(
    "import pylearn, math\nf=pylearn.Figure(title='T')\nf.line([0,1,2],[1, math.inf, float('nan')])\npylearn.show(f)",
  );
  assert.equal(events.length, 1);
  const fig = events[0].data as { data: { y: unknown[] }[]; layout: { title: unknown } };
  assert.deepEqual(fig.data[0].y, [1, null, null]);
  assert.deepEqual(fig.layout.title, { text: "T" });
});

test("ask() hides the question box once answered", () => {
  const { events } = run("from pylearn import ask, say\na=ask('Name?')\nsay('hi '+a)", "Bob\n");
  const types = events.map((e) => (e.data as { type: string }).type);
  assert.deepEqual(types, ["ask", "ask_done", "say"]);
  assert.equal((events[2].data as { text: string }).text, "hi Bob");
});

test("a pen-up move starts a new path (no stray connecting line)", () => {
  const { events } = run(
    "import pylearn\nt=pylearn.Turtle()\nt.fd(50); t.penup(); t.goto(100,100); t.pendown(); t.fd(50)\nt.done()",
  );
  const paths = canvasCommands(events).filter((c) => c.cmd === "path");
  assert.equal(paths.length, 2);
  assert.deepEqual((paths[1].points as number[][])[0], [100, 100]);
});

test("fill stays under its outline even if another turtle clears meanwhile", () => {
  const { events } = run(
    "import pylearn\na=pylearn.Turtle(); b=pylearn.Turtle()\nfor _ in range(10):\n  a.fd(5); a.left(36)\n" +
      "b.penup(); b.goto(10,10); b.pendown(); b.begin_fill()\nfor _ in range(4):\n  b.fd(20); b.right(90)\na.clear(); b.end_fill()\nb.done()",
  );
  const cmds = canvasCommands(events).map((c) => c.cmd);
  const i = cmds.indexOf("polygon");
  assert.ok(i >= 0 && cmds[i + 1] === "path", cmds.join(","));
});

test("clear() frees the drawing budget; color(r,g,b) and write(text, size) work", () => {
  const { output, events } = run(
    "import pylearn\nt=pylearn.Turtle()\nfor i in range(50):\n  t.clear()\n  for _ in range(500): t.fd(0.1)\n" +
      "t.color(255,0,0)\nt.write('Score', 32)\nt.done()",
  );
  assert.ok(!output.includes("very big"), output);
  const text = canvasCommands(events).find((c) => c.cmd === "text")!;
  assert.equal(text.size, 32);
});

test("grid() draws numbered lines under the picture, survives clear(), and is off by default", () => {
  const plain = canvasCommands(run("import pylearn\nt=pylearn.Turtle()\nt.forward(100)\nt.done()").events);
  assert.equal(plain.length, 1);

  const cmds = canvasCommands(
    run("import pylearn\nt=pylearn.Turtle()\nt.fd(10)\nt.clear()\nt.bgcolor('white')\nt.goto(400,150)\nt.grid()\nt.done()").events,
  );
  assert.equal(cmds[0].cmd, "bgcolor");
  assert.deepEqual((cmds[cmds.length - 1].points as number[][])[1], [400, 150], "the drawing is on top of the grid");
  const labels = cmds.filter((c) => c.cmd === "text").map((c) => c.text);
  for (const n of ["0", "100", "500", "x", "y"]) assert.ok(labels.includes(n), `label ${n}`);

  const huge = canvasCommands(run("import pylearn\nt=pylearn.Turtle(100000, 100000)\nt.grid()\nt.done()").events);
  assert.ok(huge.length < 200, `a huge canvas keeps the grid small, got ${huge.length} commands`);
});
