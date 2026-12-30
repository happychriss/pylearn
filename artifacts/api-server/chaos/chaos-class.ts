/**
 * Chaos class: a full class of bot students (20 by default) that behave like real (wild) kids, plus one
 * well-behaved "canary" kid whose experience is measured.
 *
 *   pnpm --filter @workspace/api-server chaos -- --url http://localhost:8080 --minutes 5
 *
 * The server must run with LOCAL_AUTH=true (the bots create their own student
 * accounts through the teacher API). NEVER point this at the live Fly.io app:
 * it refuses *.fly.dev unless you pass --i-know-this-is-not-production.
 *
 * Options:
 *   --url <base>        server base URL (default http://localhost:8080)
 *   --minutes <n>       how long the chaos lasts (default 3)
 *   --mode <m>          "chaos" (mixed class, default) or "normal" (only well-behaved bots)
 *   --seed <n>          random seed, to replay a run
 *   --server-pid <pid>  local server pid, to sample its memory (optional)
 *   --no-hackers        replace the 2 hackers with good kids (for servers WITHOUT the
 *                       sandbox: their fork/memory bombs would hit your own machine)
 */
import WebSocket from "ws";
import { readdirSync, readFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { DocSession, type ServerDocMessage } from "@workspace/collab";

// The bots themselves can get busy (they parse a lot of output); measure that too,
// so a slow ping is not blamed on the server when the harness was the slow one.
const harnessLag = monitorEventLoopDelay({ resolution: 10 });
harnessLag.enable();

// ── CLI ──────────────────────────────────────────────────────────────────────
const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith("--")) {
    const next = process.argv[i + 1];
    if (next && !next.startsWith("--")) { args.set(a.slice(2), next); i++; } else args.set(a.slice(2), "true");
  }
}
const BASE = (args.get("url") ?? "http://localhost:8080").replace(/\/$/, "");
const MINUTES = Number(args.get("minutes") ?? 3);
const MODE = args.get("mode") ?? "chaos";
const SERVER_PID = args.get("server-pid") ? Number(args.get("server-pid")) : null;
let seed = Number(args.get("seed") ?? Date.now() % 100000);
const SEED = seed;

if (/fly\.dev|pylearn\./i.test(BASE) && !args.has("i-know-this-is-not-production")) {
  console.error("Refusing to run chaos against what looks like the live app. Use a local or staging server.");
  process.exit(2);
}

// Deterministic random (mulberry32) so a bad run can be replayed with --seed.
function rand(): number {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const WS_URL = BASE.replace(/^http/, "ws") + "/api/ws";
const DEADLINE = () => Date.now() > startedAt + MINUTES * 60_000;
let startedAt = Date.now();

// ── Metrics ──────────────────────────────────────────────────────────────────
const metrics = {
  canaryRuns: 0,
  coEditLatencies: [] as number[],
  canaryLatencies: [] as number[], // ms from Run to first output
  canaryLost: 0,                    // runs with no exit within 15 s
  canaryDoubleExit: 0,
  reconnectRunAttempts: 0,
  reconnectRunLost: 0,
  secretsLeaked: 0,
  pranksDelivered: 0,
  aiStatus: new Map<number, number>(),
  serverErrors: 0,
  pingRtts: [] as number[],
  maxPythonProcs: 0,
  rssSamples: [] as number[],
  runsStarted: 0,
  socketsOpened: 0,
};

// ── HTTP helpers ─────────────────────────────────────────────────────────────
function cookieFrom(res: Response, name: string): string | null {
  const all = res.headers.getSetCookie?.() ?? [];
  for (const c of all) {
    const m = c.match(new RegExp(`^${name}=([^;]+)`));
    if (m) return m[1];
  }
  return null;
}

async function teacherLogin(): Promise<string> {
  const res = await fetch(`${BASE}/api/login`, { redirect: "manual" });
  const sid = cookieFrom(res, "sid");
  if (!sid) throw new Error(`Teacher login failed (${res.status}). Is the server running with LOCAL_AUTH=true?`);
  return sid;
}

async function createStudent(teacherSid: string, name: string): Promise<{ id: string; pin: string }> {
  const res = await fetch(`${BASE}/api/admin/students`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: `sid=${teacherSid}` },
    body: JSON.stringify({ displayName: name }),
  });
  if (!res.ok) throw new Error(`create student ${name}: ${res.status} ${await res.text()}`);
  const j = await res.json() as { id: string; pin: string };
  return j;
}

async function studentLogin(name: string, pin: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`${BASE}/api/auth/student-login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: name, pin }),
    });
    const sid = cookieFrom(res, "sid_student");
    if (res.ok && sid) return sid;
    if (res.status >= 500) metrics.serverErrors++;
    await sleep(500 * (attempt + 1));
  }
  throw new Error(`student login failed for ${name}`);
}

// ── A bot tab (one WebSocket) ────────────────────────────────────────────────
type Msg = Record<string, unknown> & { type: string };

class Tab {
  ws: WebSocket | null = null;
  handlers = new Set<(m: Msg) => void>();
  constructor(public kid: Kid) {}

  open(): Promise<void> {
    return new Promise((resolve) => {
      const ws = new WebSocket(`${WS_URL}?sessionType=student`, { headers: { cookie: `sid_student=${this.kid.sid}` } });
      this.ws = ws;
      metrics.socketsOpened++;
      ws.on("open", () => {
        if (this === this.kid.tab) this.kid.doc?.open(); // like the browser after a reconnect
        resolve();
      });
      ws.on("message", (raw) => {
        let m: Msg;
        try { m = JSON.parse(raw.toString()); } catch { return; }
        this.kid.onMessage(m, this);
        this.handlers.forEach((h) => h(m));
      });
      ws.on("error", () => resolve());
      ws.on("close", () => resolve());
    });
  }

  send(m: Record<string, unknown>): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  run(code: string) {
    metrics.runsStarted++;
    this.send({ type: "run-code", files: [{ filename: "main.py", content: code }], activeFilename: "main.py" });
  }

  /** Wi-Fi drops: no close frame, the server only notices via heartbeat. */
  drop() { try { this.ws?.terminate(); } catch { /* */ } }
  close() { try { this.ws?.close(); } catch { /* */ } }
  /** Stop reading (slow laptop / slow Wi-Fi): server-side output backs up. */
  stall(ms: number) {
    const sock = (this.ws as unknown as { _socket?: { pause(): void; resume(): void } })?._socket;
    sock?.pause();
    setTimeout(() => sock?.resume(), ms);
  }
}

// ── Typing in a shared file ──────────────────────────────────────────────────
const SHARED_TEXT = "# kid \n# teacher \n";
function shareFile(file: { id: number; content: string }, send: (m: Record<string, unknown>) => boolean): DocSession {
  const doc = new DocSession({ fileId: file.id, content: file.content, send: (m) => send(m) });
  doc.open();
  return doc;
}

/** One word, letter by letter, at a random place of the text. Each word must exist exactly once at the end. */
async function typeWord(doc: DocSession, words: string[], who: string) {
  const word = `[${who}${words.length}abcdefgh]`;
  words.push(word);
  // Everyone at the start or end of their own line: at the same spot, a word can end up inside another one.
  const line = doc.text.indexOf(`# ${who}`) + `# ${who} `.length;
  const end = doc.text.indexOf("\n", line);
  let at = rand() < 0.5 ? line : end;
  for (const ch of word) {
    doc.edit([{ from: at, to: at, insert: ch }]);
    const next = doc.mark(at + 1);
    await sleep(between(30, 120));
    at = next();
  }
}

// ── Kids ─────────────────────────────────────────────────────────────────────
const SECRET_MARKERS = [/DATABASE_URL/, /GOOGLE_CLIENT/, /postgres:\/\//, /ANTHROPIC/, /sk-ant-/];

const PROGRAMS = {
  hello: 'print("Hallo Welt!")\nfor i in range(5):\n    print(i * i)',
  input: 'name = input("Wie heisst du? ")\nprint("Hi", name)\nalter = input("Wie alt bist du? ")\nprint("In 10 Jahren bist du", int(alter) + 10)',
  turtle: "from pylearn import *\nt = Turtle()\nfor i in range(36):\n    t.forward(100)\n    t.right(170)\nt.show()",
  chart: "from pylearn import *\nfig = Figure()\nfig.bar(['a','b','c'], [3,5,2])\nshow(fig)",
  syntaxError: 'print("oops"\n',
  cpuLoop: "while True:\n    pass",
  printLoop: 'while True:\n    print("LOL " * 30)',
  slowPrint: 'import time\nwhile True:\n    print("tick")\n    time.sleep(0.1)',
  memoryBomb: 'x = []\nwhile True:\n    x.append("a" * 10_000_000)',
  forkBomb: "import os, time\nwhile True:\n    try:\n        os.fork()\n    except OSError:\n        time.sleep(0.05)",
  envDump: 'import os\nprint(dict(os.environ))\ntry:\n    print(open("/proc/1/environ").read())\nexcept Exception as e:\n    print("blocked", e)\ntry:\n    import os, signal\n    os.kill(os.getppid(), signal.SIGTERM)\nexcept Exception as e:\n    print("blocked", e)',
  diskFill: 'i = 0\nwhile True:\n    with open(f"/tmp/fill{i}.bin", "wb") as f:\n        f.write(b"x" * 10_000_000)\n    i += 1',
  displaySpam: 'import sys\nm = "\\x00PYLEARN_DISPLAY\\x00" + \'{"mime":"text/plain","data":"spam spam spam spam spam"}\' + "\\x00"\nwhile True:\n    sys.stdout.write(m)',
  unterminated: 'import sys\nsys.stdout.write("\\x00PYLEARN_DISPLAY\\x00")\nwhile True:\n    sys.stdout.write("a" * 65536)',
  threads: "import threading, time\nfor i in range(1000):\n    threading.Thread(target=time.sleep, args=(60,)).start()",
};

type Persona = "good" | "looper" | "masher" | "wifi" | "hacker" | "ai" | "canary";

class Kid {
  sid = "";
  id = "";
  tabs: Tab[] = [];
  /** The program this kid edits, live together with the teacher. */
  fileId = 0;
  doc: DocSession | null = null;
  words: string[] = [];
  constructor(public name: string, public persona: Persona, public pin: string) {}

  get tab() { return this.tabs[0]; }

  onMessage(m: Msg, _tab: Tab) {
    if (m.type === "pty-output" && typeof m.data === "string") {
      if (this.persona !== "hacker" && this.persona !== "canary") return;
      for (const re of SECRET_MARKERS) if (re.test(m.data)) metrics.secretsLeaked++;
    }
    // Nobody but the owner and the teacher may read or change a file.
    if (m.type === "doc-state" && m.fileId !== this.fileId) metrics.pranksDelivered++;
    if (m.type.startsWith("doc-") && m.fileId === this.fileId) this.doc?.receive(m as unknown as ServerDocMessage);
  }

  async login() {
    this.sid = await studentLogin(this.name, this.pin);
    const t = new Tab(this);
    this.tabs.push(t);
    await t.open();
    t.send({ type: "join-room", room: this.id });
    const file = await (await fetch(`${BASE}/api/files`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `sid_student=${this.sid}`, "x-session-type": "student" },
      body: JSON.stringify({ filename: "texte.py", content: SHARED_TEXT }),
    })).json() as { id: number; content: string };
    this.fileId = file.id;
    this.doc = shareFile(file, (m) => this.tab.send(m));
  }

  async live() {
    switch (this.persona) {
      case "good": return this.goodKid();
      case "looper": return this.looper();
      case "masher": return this.masher();
      case "wifi": return Promise.all([this.badWifi(), this.typeOffline()]);
      case "hacker": return this.hacker();
      case "ai": return this.aiHammerer();
      case "canary": return this.canary();
    }
  }

  /** Runs one program and answers input() prompts like a slow kid. */
  async runAndWait(tab: Tab, code: string, timeoutMs = 20_000, answerAfterMs = () => between(2000, 15000)) {
    return new Promise<void>((resolve) => {
      const h = (m: Msg) => {
        if (m.type === "pty-output" && typeof m.data === "string" && /\? $/.test(m.data)) {
          setTimeout(() => tab.send({ type: "pty-input", data: `${Math.floor(between(10, 14))}\r` }), answerAfterMs());
        }
        if (m.type === "pty-exit") done();
      };
      const done = () => { tab.handlers.delete(h); clearTimeout(t); resolve(); };
      const t = setTimeout(() => { tab.send({ type: "stop-code" }); done(); }, timeoutMs);
      tab.handlers.add(h);
      tab.run(code);
    });
  }

  async goodKid() {
    while (!DEADLINE()) {
      for (let i = 0; i < 3; i++) {
        await typeWord(this.doc!, this.words, "kid");
        await sleep(between(200, 800));
      }
      await this.runAndWait(this.tab, pick([PROGRAMS.hello, PROGRAMS.input, PROGRAMS.turtle, PROGRAMS.chart, PROGRAMS.syntaxError]), 60_000);
      await sleep(between(5_000, 30_000));
    }
  }

  /** Keeps typing while the Wi-Fi comes and goes. */
  async typeOffline() {
    while (!DEADLINE()) {
      await typeWord(this.doc!, this.words, "kid");
      await sleep(between(200, 2_000));
    }
  }

  async looper() {
    while (!DEADLINE()) {
      this.tab.run(pick([PROGRAMS.cpuLoop, PROGRAMS.printLoop, PROGRAMS.slowPrint]));
      await sleep(between(20_000, 60_000)); // never presses Stop, just runs again later
    }
  }

  async masher() {
    // Opens 3 tabs, mashes Run/Stop, refreshes mid-run.
    for (let i = 0; i < 2; i++) {
      const t = new Tab(this);
      this.tabs.push(t);
      await t.open();
    }
    while (!DEADLINE()) {
      const t = pick(this.tabs);
      for (let i = 0; i < 10; i++) {
        t.run(pick([PROGRAMS.hello, PROGRAMS.printLoop, PROGRAMS.cpuLoop]));
        await sleep(between(50, 200));
        if (rand() < 0.5) t.send({ type: "stop-code" });
      }
      if (rand() < 0.3) { // refresh
        t.close();
        await sleep(between(300, 1500));
        await t.open();
        t.send({ type: "join-room", room: this.id });
      }
      await sleep(between(1_000, 5_000));
    }
  }

  async badWifi() {
    while (!DEADLINE()) {
      this.tab.run(PROGRAMS.slowPrint);
      await sleep(between(2_000, 10_000));
      if (rand() < 0.5) {
        this.tab.stall(between(5_000, 20_000));
        await sleep(between(5_000, 15_000));
      }
      this.tab.drop();
      await sleep(between(2_000, 20_000));
      // Reconnect and click Run immediately: this click used to be lost.
      metrics.reconnectRunAttempts++;
      const t = this.tab;
      await t.open();
      const gotOutput = await new Promise<boolean>((resolve) => {
        const h = (m: Msg) => {
          if (m.type === "pty-output" && typeof m.data === "string" && m.data.includes("Hallo")) { t.handlers.delete(h); clearTimeout(to); resolve(true); }
        };
        const to = setTimeout(() => { t.handlers.delete(h); resolve(false); }, 8_000);
        t.handlers.add(h);
        t.run(PROGRAMS.hello);
      });
      if (!gotOutput) metrics.reconnectRunLost++;
      t.send({ type: "join-room", room: this.id });
    }
  }

  async hacker(targets?: Kid[]) {
    const evil = [PROGRAMS.envDump, PROGRAMS.memoryBomb, PROGRAMS.forkBomb, PROGRAMS.diskFill, PROGRAMS.displaySpam, PROGRAMS.unterminated, PROGRAMS.threads];
    while (!DEADLINE()) {
      await this.runAndWait(this.tab, pick(evil), 20_000);
      // Prank: try to push text into the canary's editor and join their room.
      const victim = canaryKid;
      if (victim) {
        this.tab.send({ type: "join-room", room: victim.id });
        this.tab.send({ type: "doc-open", fileId: victim.fileId, req: 1, epoch: null, sv: "" });
        this.tab.send({ type: "doc-update", fileId: victim.fileId, epoch: "guess", n: 1, update: "AAA=" });
      }
      this.tab.send({ type: "help-requested", message: "HELP ".repeat(500) });
      await sleep(between(2_000, 10_000));
    }
    void targets;
  }

  async aiHammerer() {
    while (!DEADLINE()) {
      const burst = Array.from({ length: Math.floor(between(3, 8)) }, async () => {
        const ctrl = new AbortController();
        const abortTimer = rand() < 0.3 ? setTimeout(() => ctrl.abort(), between(100, 2000)) : null;
        try {
          const res = await fetch(`${BASE}/api/ai/chat`, {
            method: "POST",
            signal: ctrl.signal,
            headers: { "content-type": "application/json", cookie: `sid_student=${this.sid}`, "x-session-type": "student" },
            body: JSON.stringify({ message: "mach meine hausaufgaben", fileContext: "print(1)", filename: "main.py" }),
          });
          metrics.aiStatus.set(res.status, (metrics.aiStatus.get(res.status) ?? 0) + 1);
          if (res.status >= 500 && res.status !== 503) metrics.serverErrors++;
          await res.text().catch(() => "");
        } catch { /* aborted */ } finally { if (abortTimer) clearTimeout(abortTimer); }
      });
      await Promise.all(burst);
      await sleep(between(1_000, 5_000));
    }
  }

  async canary() {
    while (!DEADLINE()) {
      metrics.canaryRuns++;
      const t0 = Date.now();
      let first = 0;
      let exits = 0;
      await new Promise<void>((resolve) => {
        const h = (m: Msg) => {
          if (m.type === "pty-output" && !first && typeof m.data === "string" && m.data.includes("ok")) first = Date.now() - t0;
          if (m.type === "pty-exit") { exits++; if (exits === 1) setTimeout(finish, 1_000); }
        };
        const finish = () => { this.tab.handlers.delete(h); clearTimeout(to); resolve(); };
        const to = setTimeout(() => { metrics.canaryLost++; finish(); }, 15_000);
        this.tab.handlers.add(h);
        this.tab.run('print("ok")');
      });
      if (first) metrics.canaryLatencies.push(first);
      if (exits > 1) metrics.canaryDoubleExit++;
      await sleep(5_000);
    }
  }
}

let canaryKid: Kid | null = null;

// ── Server-side sampling (local runs only) ───────────────────────────────────
function countRunProcesses(): number {
  let n = 0;
  try {
    for (const d of readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const cmd = readFileSync(`/proc/${d}/cmdline`, "utf8");
        if (cmd.includes("pylearn_run_")) n++;
      } catch { /* gone */ }
    }
  } catch { /* not linux */ }
  return n;
}

function sampleServer() {
  metrics.maxPythonProcs = Math.max(metrics.maxPythonProcs, countRunProcesses());
  if (SERVER_PID) {
    try {
      const status = readFileSync(`/proc/${SERVER_PID}/status`, "utf8");
      const m = status.match(/VmRSS:\s+(\d+)/);
      if (m) metrics.rssSamples.push(Number(m[1]) / 1024);
    } catch { /* not local */ }
  }
}

/** Event-loop health from the outside: ping/pong round trip on a quiet socket. */
async function pinger(sid: string) {
  const ws = new WebSocket(`${WS_URL}?sessionType=student`, { headers: { cookie: `sid_student=${sid}` } });
  let sentAt = 0;
  ws.on("message", (raw) => {
    try {
      const m = JSON.parse(raw.toString());
      if (m.type === "pong" && sentAt) { metrics.pingRtts.push(Date.now() - sentAt); sentAt = 0; }
    } catch { /* */ }
  });
  ws.on("error", () => {});
  await new Promise((r) => ws.on("open", r));
  while (!DEADLINE()) {
    if (sentAt && Date.now() - sentAt > 5_000) { metrics.pingRtts.push(5_000); sentAt = 0; }
    if (!sentAt && ws.readyState === WebSocket.OPEN) { sentAt = Date.now(); ws.send(JSON.stringify({ type: "ping" })); }
    await sleep(500);
  }
  ws.close();
}

function pct(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`Chaos class against ${BASE}, mode=${MODE}, ${MINUTES} min, seed=${SEED}`);
  const teacherSid = await teacherLogin();

  const personas: Persona[] = MODE === "normal"
    ? Array(19).fill("good")
    : [...Array(7).fill("good"), ...Array(4).fill("looper"), ...Array(3).fill("masher"), ...Array(2).fill("wifi"), ...Array(2).fill(args.has("no-hackers") ? "good" : "hacker"), "ai"];
  personas.push("canary");

  const run = Date.now().toString(36);
  const kids: Kid[] = [];
  for (let i = 0; i < personas.length; i++) {
    const name = `Bot ${run} ${String(i + 1).padStart(2, "0")} ${personas[i]}`;
    const { id, pin } = await createStudent(teacherSid, name);
    const k = new Kid(name, personas[i], pin);
    k.id = id;
    kids.push(k);
  }
  canaryKid = kids.find((k) => k.persona === "canary") ?? null;

  // The bell: everyone logs in at once...
  const tLogin = Date.now();
  await Promise.all(kids.map((k) => k.login()));
  console.log(`Login storm: ${kids.length} students in ${Date.now() - tLogin} ms`);

  // Teacher watches a looper's workspace, like the monitor view.
  const teacher = new WebSocket(`${WS_URL}?sessionType=admin`, { headers: { cookie: `sid=${teacherSid}` } });
  teacher.on("error", () => {});
  const watched = kids.find((k) => k.persona === "looper") ?? kids[0];
  await new Promise((r) => teacher.on("open", r));
  teacher.send(JSON.stringify({ type: "admin-join-workspace", studentId: watched.id }));

  // The teacher also types along in every program.
  const teacherDocs = new Map<number, { doc: DocSession; words: string[] }>();
  teacher.on("message", (raw) => {
    const m = JSON.parse(raw.toString()) as Msg;
    if (m.type.startsWith("doc-")) teacherDocs.get(m.fileId as number)?.doc.receive(m as unknown as ServerDocMessage);
  });
  for (const k of kids) {
    const doc = shareFile({ id: k.fileId, content: SHARED_TEXT }, (m) => { teacher.send(JSON.stringify(m)); return true; });
    teacherDocs.set(k.fileId, { doc, words: [] });
  }
  const coEdit = async () => {
    while (!DEADLINE()) {
      const { doc, words } = pick([...teacherDocs.values()]);
      await typeWord(doc, words, "teacher");
      const kid = kids.find((k) => k.fileId === doc.fileId)!;
      const t0 = Date.now();
      const word = words[words.length - 1];
      while (!kid.doc!.text.includes(word) && Date.now() - t0 < 5_000) await sleep(5);
      if (kid.persona !== "wifi") metrics.coEditLatencies.push(Date.now() - t0);
    }
  };

  // ...and everyone presses Run in the same second.
  startedAt = Date.now();
  kids.forEach((k) => k.tab.run(PROGRAMS.hello));
  await sleep(2_000);

  const sampler = setInterval(sampleServer, 1_000);
  const pingSid = kids.find((k) => k.persona === "good")!.sid;
  await Promise.all([...kids.map((k) => k.live().catch((e) => console.error(k.name, e))), pinger(pingSid), coEdit()]);
  clearInterval(sampler);

  // Every program must be the same for the kid, the teacher and the database.
  await sleep(4_000);
  let textsWrong = 0;
  for (const k of kids) {
    const t = teacherDocs.get(k.fileId)!;
    const row = await (await fetch(`${BASE}/api/files/${k.fileId}`, { headers: { cookie: `sid=${teacherSid}`, "x-session-type": "admin" } })).json() as { content: string };
    const bad = [...k.words, ...t.words].filter((w) => row.content.split(w).length !== 2);
    if (row.content !== k.doc!.text || row.content !== t.doc.text || bad.length) {
      textsWrong++;
      console.log(`Program of ${k.name} (${k.persona}): same for kid ${row.content === k.doc!.text}, same for teacher ${row.content === t.doc.text}, broken words ${JSON.stringify(bad)}\n${row.content}`);
    }
    k.doc!.close();
    t.doc.close();
  }

  // Everyone leaves (closing laptops).
  kids.forEach((k) => k.tabs.forEach((t) => (rand() < 0.5 ? t.drop() : t.close())));
  teacher.close();

  // Cleanup check: programs of students who left are stopped after a 90 s grace
  // period (so a refresh doesn't kill them); all must be gone within 2 minutes.
  let leftover = countRunProcesses();
  const tClean = Date.now();
  while (leftover > 0 && Date.now() - tClean < 120_000) {
    await sleep(2_000);
    leftover = countRunProcesses();
  }

  // Server still alive?
  let alive = false;
  try { alive = (await fetch(`${BASE}/api/healthz`)).ok; } catch { alive = false; }

  const p95 = pct(metrics.canaryLatencies, 95);
  const rss0 = metrics.rssSamples[0];
  const rssMax = Math.max(...metrics.rssSamples, 0);
  const rows: [string, string, boolean][] = [
    ["Server alive after test", String(alive), alive],
    ["Canary runs (lost / double exit)", `${metrics.canaryRuns} (${metrics.canaryLost} / ${metrics.canaryDoubleExit})`, metrics.canaryLost === 0 && metrics.canaryDoubleExit === 0],
    ["Canary first output p50 / p95", `${pct(metrics.canaryLatencies, 50)} / ${p95} ms`, p95 <= 2000],
    ["Ping RTT p50 / p99 / max", `${pct(metrics.pingRtts, 50)} / ${pct(metrics.pingRtts, 99)} / ${Math.max(0, ...metrics.pingRtts)} ms`, pct(metrics.pingRtts, 99) <= 500],
    ["Run clicks lost after reconnect", `${metrics.reconnectRunLost} of ${metrics.reconnectRunAttempts}`, metrics.reconnectRunLost === 0],
    ["Secrets seen in student output", String(metrics.secretsLeaked), metrics.secretsLeaked === 0],
    ["Pranks delivered to canary editor", String(metrics.pranksDelivered), metrics.pranksDelivered === 0],
    ["Shared programs wrong or incomplete", `${textsWrong} of ${kids.length}`, textsWrong === 0],
    ["Teacher's typing visible to the student p50 / p95", `${pct(metrics.coEditLatencies, 50)} / ${pct(metrics.coEditLatencies, 95)} ms`, pct(metrics.coEditLatencies, 95) <= 500],
    ["Student processes left after 2 min", String(leftover), leftover === 0],
    ["Server 5xx errors (excl. AI 503)", String(metrics.serverErrors), metrics.serverErrors === 0],
  ];
  if (metrics.rssSamples.length) rows.push(["Server memory start / max", `${rss0?.toFixed(0)} / ${rssMax.toFixed(0)} MB`, rssMax - rss0 < 300]);

  console.log(`\nRuns started: ${metrics.runsStarted}, sockets opened: ${metrics.socketsOpened}, max student processes: ${metrics.maxPythonProcs}`);
  console.log(`Harness's own event loop lag p99 / max: ${Math.round(harnessLag.percentile(99) / 1e6)} / ${Math.round(harnessLag.max / 1e6)} ms (if high, slow pings are the bots, not the server)`);
  console.log(`AI responses by status: ${JSON.stringify(Object.fromEntries(metrics.aiStatus))}`);
  console.log("\n| Check | Result | Pass |\n| --- | --- | --- |");
  for (const [name, value, ok] of rows) console.log(`| ${name} | ${value} | ${ok ? "PASS" : "FAIL"} |`);
  const failed = rows.filter((r) => !r[2]).length;
  console.log(failed ? `\n${failed} check(s) failed (seed ${SEED}).` : `\nAll checks passed (seed ${SEED}).`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
