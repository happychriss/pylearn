/**
 * Guard tests: run real Python programs that misbehave the way students do and
 * check that the run is stopped, exactly one exit arrives, and nothing leaks.
 *
 * Limits are lowered via env vars (read when ptyManager loads) so this stays fast.
 * Sandbox-only checks (per-run uid, fork bomb) run only when the tests run as root on
 * Linux, like the Fly.io container.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

process.env.PYLEARN_CPU_LIMIT_SECS = "2";
process.env.PYLEARN_MAX_OUTPUT_BYTES = String(64 * 1024);
process.env.PYLEARN_MAX_DISPLAY_BYTES = String(256 * 1024);
process.env.PYLEARN_MAX_DISPLAY_MARKER_BYTES = String(128 * 1024);
process.env.PYLEARN_MAX_FILE_KB = "1024";
process.env.PYLEARN_MEMORY_LIMIT_KB = String(200 * 1024);
process.env.PYLEARN_MIN_RUN_INTERVAL_MS = "1";
process.env.PYLEARN_TEST_SECRET = "s3cr3t-db-password";
// Separate uid range so tests never touch a dev server running on the same machine.
process.env.PYLEARN_SANDBOX_UID_BASE = "30000";

type Pty = typeof import("./ptyManager");
let pm: Pty;

before(async () => {
  pm = await import("./ptyManager");
});

let counter = 0;
interface RunResult {
  output: string;
  exits: number[];
  displayEvents: number;
}

function run(code: string, opts: { timeoutMs?: number; userId?: string; afterStart?: (userId: string) => void } = {}): Promise<RunResult> {
  const userId = opts.userId ?? `guard-${process.pid}-${++counter}`;
  const result: RunResult = { output: "", exits: [], displayEvents: 0 };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pm.stopPtySession(userId);
      reject(new Error(`run did not finish in time. Output so far:\n${result.output.slice(-2000)}`));
    }, opts.timeoutMs ?? 15_000);
    pm.startPtySession(
      userId,
      [{ filename: "main.py", content: code }],
      "main.py",
      (d) => { result.output += d; },
      (c) => {
        result.exits.push(c);
        clearTimeout(timer);
        // Give a duplicate exit (the bug we guard against) a chance to show up.
        setTimeout(() => resolve(result), 300);
      },
      () => { result.displayEvents++; },
    );
    opts.afterStart?.(userId);
  });
}

/** Running = exists and is not a zombie waiting for init to reap it. */
function isAlive(pid: number): boolean {
  try {
    const stat = execFileSync("cat", [`/proc/${pid}/stat`], { encoding: "utf8" });
    const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
    return state !== "Z" && state !== "X";
  } catch {
    return false;
  }
}

function processesOfUidRange(base: number, count: number): number {
  try {
    const out = execFileSync("bash", ["-c", "for d in /proc/[0-9]*; do awk '/^State:/{s=$2} /^Uid:/{if (s != \"Z\") print $2}' $d/status 2>/dev/null; done"], { encoding: "utf8" });
    return out.split("\n").filter((l) => {
      const u = Number(l);
      return u >= base && u < base + count;
    }).length;
  } catch {
    return 0;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("normal program prints and exits once with code 0", async () => {
  const r = await run('print("hello class")');
  assert.match(r.output, /hello class/);
  assert.deepEqual(r.exits, [0]);
});

test("error messages and tracebacks reach the student", async () => {
  const r = await run('print("before")\nraise ValueError("boom")');
  assert.match(r.output, /before/);
  assert.match(r.output, /Traceback/);
  assert.match(r.output, /ValueError/);
  assert.deepEqual(r.exits, [1]);
});

test("the last line of a fast program is not lost", async () => {
  for (let i = 0; i < 5; i++) {
    const r = await run('import sys\nfor i in range(200):\n    print(i)\nsys.stderr.write("LAST LINE\\n")');
    assert.match(r.output, /LAST LINE/);
  }
});

test("server secrets are not visible to student code", async () => {
  const r = await run('import os\nprint(sorted(os.environ.keys()))\nprint(os.environ.get("PYLEARN_TEST_SECRET"))\nprint(os.environ.get("DATABASE_URL"))');
  assert.doesNotMatch(r.output, /s3cr3t-db-password/);
  assert.doesNotMatch(r.output, /DATABASE_URL/);
  assert.match(r.output, /None/);
});

test("infinite CPU loop is stopped by the CPU limit", async () => {
  const start = Date.now();
  const r = await run("while True:\n    pass", { timeoutMs: 20_000 });
  assert.equal(r.exits.length, 1);
  assert.ok(Date.now() - start < 15_000, "CPU limit should stop the loop quickly");
  assert.match(r.output, /zu lange gerechnet/);
});

test("memory bomb fails inside the run, not the server", async () => {
  const r = await run('x = "a" * (2 * 1024**3)\nprint("survived")');
  assert.equal(r.exits.length, 1);
  assert.doesNotMatch(r.output, /survived/);
  assert.match(r.output, /MemoryError|Programm gestoppt/);
});

test("print flood hits the output cap and stops", async () => {
  const r = await run('while True:\n    print("lol " * 20)');
  assert.deepEqual(r.exits, [-1]);
  assert.match(r.output, /zu viel Text ausgegeben/);
  assert.ok(r.output.length < 64 * 1024 + 4096, `output ${r.output.length} should be capped`);
});

test("display-event flood hits the drawing cap", async () => {
  const r = await run(
    'import sys\nm = "\\x00PYLEARN_DISPLAY\\x00" + \'{"mime":"text/plain","data":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}\' + "\\x00"\nwhile True:\n    sys.stdout.write(m)\n    sys.stdout.flush()',
  );
  assert.deepEqual(r.exits, [-1]);
  assert.match(r.output, /zu viel gezeichnet/);
  assert.ok(r.displayEvents > 0);
});

test("unterminated display marker cannot make the server buffer forever", async () => {
  const r = await run('import sys\nsys.stdout.write("\\x00PYLEARN_DISPLAY\\x00")\nwhile True:\n    sys.stdout.write("a" * 4096)\n    sys.stdout.flush()');
  assert.deepEqual(r.exits, [-1]);
  assert.match(r.output, /zu groß|zu viel gezeichnet/);
});

test("writing a huge file is stopped by the file-size limit", async () => {
  const r = await run('with open("big.txt", "w") as f:\n    while True:\n        f.write("x" * 65536)\nprint("wrote it all")');
  assert.equal(r.exits.length, 1);
  assert.doesNotMatch(r.output, /wrote it all/);
});

test("Stop kills background child processes too", async () => {
  const userId = `guard-stop-${process.pid}`;
  let childPid = 0;
  const p = run(
    'import subprocess, time\np = subprocess.Popen(["sleep", "300"])\nprint("CHILD", p.pid, flush=True)\ntime.sleep(300)',
    { userId, timeoutMs: 20_000 },
  ).catch(() => null);
  await sleep(1500);
  const out = execFileSync("bash", ["-c", "pgrep -f '^sleep 300$' || true"], { encoding: "utf8" }).trim();
  childPid = Number(out.split("\n")[0]);
  assert.ok(childPid > 0, "child sleep process should be running");
  pm.stopPtySession(userId);
  await sleep(500);
  assert.equal(isAlive(childPid), false, "background child should be killed on Stop");
  await Promise.race([p, sleep(100)]);
});

test("a run cannot see other students' terminals (no inherited file descriptors)", async () => {
  const other = `guard-other-${process.pid}`;
  const bg = run("import time\ntime.sleep(30)", { userId: other, timeoutMs: 40_000 }).catch(() => null);
  await sleep(500);
  const r = await run('import os\nprint("FDS", sorted(int(x) for x in os.listdir("/proc/self/fd")))');
  pm.stopPtySession(other);
  await Promise.race([bg, sleep(100)]);
  assert.match(r.output, /FDS \[0, 1, 2(, 3)?\]/);
});

test("exactly one exit per run when Run is mashed", async () => {
  const userId = `guard-mash-${process.pid}`;
  const exits: number[] = [];
  for (let i = 0; i < 10; i++) {
    pm.startPtySession(userId, [{ filename: "main.py", content: "import time\ntime.sleep(0.2)\nprint('done')" }], "main.py", () => {}, (c) => exits.push(c));
    await sleep(20);
  }
  await sleep(2000);
  assert.equal(exits.length, 1, `expected exactly one exit, got ${JSON.stringify(exits)}`);
  assert.equal(pm.hasPtySession(userId), false);
});

test("sandbox: student code cannot signal the server", { skip: !process.getuid || process.getuid() !== 0 }, async () => {
  const r = await run("import os, signal\ntry:\n    os.kill(os.getppid(), signal.SIGTERM)\n    print('KILLED SERVER')\nexcept PermissionError:\n    print('blocked')");
  assert.match(r.output, /blocked/);
  assert.doesNotMatch(r.output, /KILLED SERVER/);
});

test("sandbox: student code cannot read the server's files", { skip: !process.getuid || process.getuid() !== 0 }, async () => {
  const r = await run("try:\n    print(open('/proc/1/environ').read()[:20])\n    print('READ OK')\nexcept Exception as e:\n    print('blocked', type(e).__name__)");
  assert.match(r.output, /blocked/);
});

test("sandbox: fork bomb is contained and fully cleaned up on Stop", { skip: !process.getuid || process.getuid() !== 0 }, async () => {
  const userId = `guard-fork-${process.pid}`;
  const p = run("import os, time\nwhile True:\n    try:\n        os.fork()\n    except OSError:\n        time.sleep(0.05)", { userId, timeoutMs: 30_000 }).catch(() => null);
  await sleep(2000);
  const during = processesOfUidRange(30000, 60);
  assert.ok(during > 1 && during <= 33, `fork bomb should be capped near 32 processes, saw ${during}`);
  pm.stopPtySession(userId);
  await sleep(1500);
  assert.equal(processesOfUidRange(30000, 60), 0, "no sandbox processes should remain");
  await Promise.race([p, sleep(100)]);
});

test("signal messages: Ctrl-C and file-size limit are not reported as memory problems", async () => {
  const { signalMessage } = await import("./ptyManager");
  assert.match(signalMessage(2) ?? "", /abgebrochen/);
  assert.match(signalMessage(25) ?? "", /Datei/);
  assert.match(signalMessage(24) ?? "", /Schleife/);
  assert.match(signalMessage(9) ?? "", /Speicher/);
});
