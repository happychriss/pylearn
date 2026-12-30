import * as os from "os";
import * as fs from "fs";
import * as path from "path";
import { spawn as spawnChild, spawnSync } from "child_process";
import * as pty from "node-pty";
import { getUserUploadDir } from "./adventureStorage";
import { runFilenames } from "./safety";
import { parseDisplayChunk, type DisplayMessage } from "./display-protocol";

// Re-exported so existing importers (websocket.ts) keep working unchanged.
export type { DisplayMessage } from "./display-protocol";

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

// ── Per-run limits ───────────────────────────────────────────────────────────
// All limits can be tuned with environment variables (also used by the guard tests).
//
// Idle: no output AND no input for this long. Kept long on purpose: a student reading
// an adventure story or thinking at an input() prompt is "idle" but not stuck.
// The wall-clock cap below bounds the run anyway.
export const IDLE_TIMEOUT_MS = envInt("PYLEARN_IDLE_TIMEOUT_MS", 10 * 60_000);
// Hard CPU-time limit (seconds) enforced via ulimit — kills tight infinite loops.
export const CPU_LIMIT_SECS = envInt("PYLEARN_CPU_LIMIT_SECS", 15);
// Absolute wall-clock cap, independent of output. ulimit -t only counts CPU time,
// so a low-CPU loop (sleep + print) would never trip it. This is the hard ceiling.
export const MAX_WALL_MS = envInt("PYLEARN_MAX_WALL_MS", 30 * 60_000);
// Terminal text forwarded per run, so `while True: print(...)` can't flood the browser.
export const MAX_OUTPUT_BYTES = envInt("PYLEARN_MAX_OUTPUT_BYTES", 2 * 1024 * 1024);
// Rich display output (turtle, charts, scenes, images) per run. Counted separately
// from terminal text because one image is legitimately large.
export const MAX_DISPLAY_BYTES = envInt("PYLEARN_MAX_DISPLAY_BYTES", 20 * 1024 * 1024);
export const MAX_DISPLAY_EVENTS = envInt("PYLEARN_MAX_DISPLAY_EVENTS", 20_000);
// A single display marker may not grow beyond this while waiting for its end byte.
// Stops an unterminated marker from making the server buffer output forever.
export const MAX_DISPLAY_MARKER_BYTES = envInt("PYLEARN_MAX_DISPLAY_MARKER_BYTES", 8 * 1024 * 1024);
// Virtual memory per run (KiB), processes per run, file size written (KiB), open files.
export const MEMORY_LIMIT_KB = envInt("PYLEARN_MEMORY_LIMIT_KB", 400 * 1024);
export const MAX_PROCESSES = envInt("PYLEARN_MAX_PROCESSES", 32);
export const MAX_FILE_KB = envInt("PYLEARN_MAX_FILE_KB", 20 * 1024);
export const MAX_OPEN_FILES = envInt("PYLEARN_MAX_OPEN_FILES", 256);
// Safety ceiling on concurrent interpreters on the single shared machine. A normal
// class is ~20; this only stops a runaway/abusive client from exhausting memory.
export const MAX_CONCURRENT_SESSIONS = envInt("PYLEARN_MAX_CONCURRENT_SESSIONS", 40);
// Minimum gap between two run starts by the same student (button mashing).
export const MIN_RUN_INTERVAL_MS = envInt("PYLEARN_MIN_RUN_INTERVAL_MS", 300);

// ── Sandbox ──────────────────────────────────────────────────────────────────
// When the server runs as root on Linux (the Fly.io container), every run gets its own
// unprivileged uid from a pool. That means:
//   - student code cannot read the server's files, environment or other students' runs,
//   - cannot signal the Node server or other students' programs,
//   - RLIMIT_NPROC (ulimit -u) is per run, so a fork bomb only hurts its own run,
//   - on stop we can kill *everything* that uid started, including escaped children.
// Locally (not root, or macOS) the runs keep the server's uid but still get the
// ulimits, a stripped environment and process-group kill.
const SANDBOX_UID_BASE = envInt("PYLEARN_SANDBOX_UID_BASE", 20000);

function detectSandbox(): boolean {
  if (process.env.PYLEARN_SANDBOX === "off") return false;
  if (process.platform !== "linux") return false;
  if (typeof process.getuid !== "function" || process.getuid() !== 0) return false;
  return ["/usr/bin/setpriv", "/bin/setpriv"].some((p) => fs.existsSync(p));
}
export const SANDBOX_ENABLED = detectSandbox();

/**
 * Student programs get a network of their own with nothing in it: no internet, no database, no
 * other service on this machine. Needs the right to create one (a Fly machine has it, a plain
 * Docker container does not), so it is tried once at the start.
 */
function detectNetworkIsolation(): boolean {
  if (!SANDBOX_ENABLED) return false;
  const ok = spawnSync("unshare", ["--net", "true"], { stdio: "ignore", timeout: 5_000 }).status === 0;
  if (!ok) console.warn("[ptyManager] cannot cut student programs off the network on this machine");
  return ok;
}
export const NETWORK_ISOLATED = detectNetworkIsolation();

const SWEEP_DIRS = ["/tmp", "/var/tmp", "/dev/shm"];
const usedUids = new Set<number>();
const UID_POOL_SIZE = MAX_CONCURRENT_SESSIONS + 10;
// Round-robin, so a uid that was just released is not handed straight to the next
// student while anything of the previous run could still be around.
let nextUidOffset = 0;
function allocateUid(): number | null {
  for (let i = 0; i < UID_POOL_SIZE; i++) {
    const uid = SANDBOX_UID_BASE + ((nextUidOffset + i) % UID_POOL_SIZE);
    if (!usedUids.has(uid)) {
      usedUids.add(uid);
      nextUidOffset = (uid - SANDBOX_UID_BASE + 1) % UID_POOL_SIZE;
      return uid;
    }
  }
  return null;
}

/** Delete the run folder and everything the uid left in /tmp, /var/tmp and /dev/shm. */
async function cleanUpUidFiles(uid: number, tmpDir: string): Promise<void> {
  await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  for (const dir of SWEEP_DIRS) {
    const entries = await fs.promises.readdir(dir).catch(() => [] as string[]);
    for (const name of entries) {
      const full = path.join(dir, name);
      const st = await fs.promises.lstat(full).catch(() => null);
      if (st && st.uid === uid) await fs.promises.rm(full, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/**
 * Kill every process owned by a sandbox uid, delete its files, then free the uid.
 * `kill -9 -1` run *as that uid* signals all of its processes atomically in the
 * kernel (except the killer itself), which also catches forked children that left
 * the process group. The uid is only handed out again once nothing of the old run
 * is left, so one student can never read another student's leftovers.
 * Done async so the event loop never blocks.
 */
function killUidAndRelease(uid: number, tmpDir: string) {
  let started = false;
  const cleanThenRelease = () => {
    if (started) return;
    started = true;
    cleanUpUidFiles(uid, tmpDir)
      .catch((err) => console.error(`[ptyManager] cleanup for uid ${uid} failed:`, err))
      .finally(() => usedUids.delete(uid));
  };
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const quarantine = () => {
    clearTimeout(fallback);
    setTimeout(cleanThenRelease, 60_000).unref();
  };
  try {
    const killer = spawnChild(
      "setpriv",
      [`--reuid=${uid}`, `--regid=${uid}`, "--clear-groups", "bash", "-c", "kill -9 -1 2>/dev/null; exit 0"],
      { stdio: "ignore" },
    );
    killer.on("error", (err) => {
      console.error(`[ptyManager] kill-by-uid failed for ${uid}:`, err);
      // Keep the uid quarantined for a while rather than handing it out dirty.
      quarantine();
    });
    killer.on("exit", cleanThenRelease);
    // Files are only deleted once the processes are dead (a program still running could swap a
    // folder for a link while root deletes), so give a very busy machine enough time.
    fallback = setTimeout(cleanThenRelease, 30_000);
    fallback.unref();
  } catch (err) {
    console.error(`[ptyManager] kill-by-uid spawn failed for ${uid}:`, err);
    quarantine();
  }
}

/**
 * Student code can still write into world-writable folders outside its own run
 * folder (/tmp, /var/tmp, /dev/shm — the last one is RAM). Each file is capped by
 * ulimit -f, so sweep anything a sandbox uid left there once its run is over.
 */
function sweepSandboxLeftovers() {
  const lo = SANDBOX_UID_BASE;
  const hi = SANDBOX_UID_BASE + UID_POOL_SIZE;
  for (const dir of SWEEP_DIRS) {
    fs.readdir(dir, (err, entries) => {
      if (err) return;
      for (const name of entries) {
        const full = path.join(dir, name);
        fs.lstat(full, (e, st) => {
          if (e || st.uid < lo || st.uid >= hi || usedUids.has(st.uid)) return;
          fs.rm(full, { recursive: true, force: true }, () => {});
        });
      }
    });
  }
}

/**
 * Lock the uploads folder so sandboxed runs can't browse other students' images.
 * Uploads are copied into each run's private temp dir by the server instead.
 */
export function prepareSandboxFilesystem(uploadBase: string) {
  if (!SANDBOX_ENABLED) return;
  try {
    fs.mkdirSync(uploadBase, { recursive: true });
    fs.chmodSync(uploadBase, 0o700);
  } catch (err) {
    console.error("[ptyManager] could not lock upload dir:", err);
  }
  setInterval(sweepSandboxLeftovers, 60_000).unref();
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Build the bash command line that applies limits and starts Python. */
export function buildLaunchCommand(scriptPath: string, uid: number | null): string {
  const limits = [
    // Highest OOM score: if memory runs out, the kernel kills student code, not Node.
    "echo 1000 > /proc/self/oom_score_adj 2>/dev/null",
    // Soft limit first (SIGXCPU: the student reads that a loop never ends). With equal
    // limits the kernel sends SIGKILL, which looks like a memory problem.
    `ulimit -S -t ${CPU_LIMIT_SECS} 2>/dev/null; ulimit -H -t ${CPU_LIMIT_SECS + 2} 2>/dev/null`,
    `ulimit -v ${MEMORY_LIMIT_KB} 2>/dev/null`,
    `ulimit -f ${MAX_FILE_KB} 2>/dev/null`,
    `ulimit -n ${MAX_OPEN_FILES} 2>/dev/null`,
    `ulimit -c 0 2>/dev/null`,
  ];
  // RLIMIT_NPROC counts every process of the uid, so it is only meaningful with a
  // per-run uid. For the shared local uid it would break the dev's own machine.
  if (uid !== null) limits.push(`ulimit -u ${MAX_PROCESSES} 2>/dev/null`);

  // Close every inherited file descriptor above stderr. node-pty leaves the master
  // side of OTHER students' terminals open in the child, which would let one
  // student's program read or type into a classmate's running program.
  // (No redirections on this loop: bash would restore stderr from a saved copy that
  // the loop itself just closed, silently losing every error message and traceback.)
  limits.push(`for f in /proc/$$/fd/*; do n=\${f##*/}; case $n in 0|1|2) ;; *) eval "exec $n>&-" ;; esac; done`);

  const python = `python3 -u ${shellQuote(scriptPath)}`;
  // nice: student code always yields the CPU to the Node server (terminals, sockets).
  const exec = uid !== null
    ? `exec nice -n 10 ${NETWORK_ISOLATED ? "unshare --net " : ""}setpriv --reuid=${uid} --regid=${uid} --clear-groups --no-new-privs ${python}`
    : `exec nice -n 10 ${python}`;
  return `${limits.join("; ")}; ${exec}`;
}

/** Minimal environment for student code: never the server's secrets. */
export function buildSandboxEnv(tmpDir: string, pythonPath: string): Record<string, string> {
  return {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: tmpDir,
    TMPDIR: tmpDir,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TERM: "xterm-256color",
    PYTHONUNBUFFERED: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONIOENCODING: "utf-8",
    PYTHONPATH: pythonPath,
  };
}

/**
 * Folder holding pylearn.py. In the esbuild CJS bundle __dirname is dist/, so the
 * modules sit next to it; under tsx (ESM, dev and tests) __dirname does not exist.
 */
let cachedModulesDir: string | null = null;
function resolveModulesDir(): string {
  if (cachedModulesDir) return cachedModulesDir;
  const candidates: string[] = [];
  if (process.env.PYLEARN_MODULES_DIR) candidates.push(process.env.PYLEARN_MODULES_DIR);
  if (typeof __dirname !== "undefined") {
    candidates.push(path.join(__dirname, "..", "python-modules"));
    candidates.push(path.join(__dirname, "python-modules"));
  }
  candidates.push(path.resolve(process.cwd(), "src", "python-modules"));
  candidates.push(path.resolve(process.cwd(), "artifacts", "api-server", "src", "python-modules"));
  cachedModulesDir = candidates.find((c) => fs.existsSync(path.join(c, "pylearn.py"))) ?? candidates[0];
  return cachedModulesDir;
}

// Display-protocol parsing lives in ./display-protocol (pure + unit-tested).

interface PtySession {
  process: pty.IPty;
  tmpFile: string;
  tmpDir: string;
  uid: number | null;
  /** Ran under its own uid: its folder is deleted by killUidAndRelease, after the processes are dead. */
  sandboxed: boolean;
  idleTimer: ReturnType<typeof setTimeout>;
  hardTimer: ReturnType<typeof setTimeout>;
  onOutput: (data: string) => void;
  onExit: (code: number) => void;
  onDisplayEvent?: (event: DisplayMessage) => void;
  displayBuffer: string;
  bytesSent: number;
  displayBytes: number;
  displayEvents: number;
  // Set once the run is over (user "Stop", a limit, or a normal exit) so the
  // async process onExit / buffered onData never emit a second, duplicate pty-exit.
  stopped: boolean;
  // True once the pty-exit event has been delivered for this run.
  exitSent: boolean;
  treeKilled: boolean;
  // node-pty has reported the exit, i.e. the leader was reaped and its pid may be reused.
  exited: boolean;
  // Set after the process exited: called on each late output chunk to postpone the end.
  drain?: () => void;
  drainTimer?: ReturnType<typeof setTimeout>;
}

const sessions = new Map<string, PtySession>();
const lastRunStart = new Map<string, number>();

function killProcessTree(session: PtySession) {
  if (session.treeKilled) return;
  session.treeKilled = true;
  const pid = session.process.pid;
  // node-pty makes the child a session (and process-group) leader, so -pid hits
  // Python and every child it forked that stayed in the group.
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // No such group: either the program has not called setsid() yet (killed right
    // after start on a busy machine) or it is gone. Kill the leader directly, but
    // only while node-pty has not reaped it: after that its pid may belong to
    // another process.
    if (!session.exited) {
      try { session.process.kill("SIGKILL"); } catch { /* already dead */ }
    }
  }
  if (session.uid !== null) {
    const uid = session.uid;
    session.uid = null;
    killUidAndRelease(uid, session.tmpDir);
  }
}

/** What a student sees when the program was killed by a signal. Exported for tests. */
export function signalMessage(signal: number): string | null {
  switch (signal) {
    case 2: // SIGINT: Ctrl-C, Python exits with KeyboardInterrupt
      return "\r\n[Programm abgebrochen (Strg+C).]\r\n";
    case 24: // SIGXCPU: CPU-time limit
      return "\r\n[Programm gestoppt: Es hat zu lange gerechnet. Gibt es eine Schleife, die nie aufhört?]\r\n";
    case 25: // SIGXFSZ: file-size limit
      return "\r\n[Programm gestoppt: Es wollte eine zu große Datei schreiben.]\r\n";
    case 9: // SIGKILL: usually the memory limit
      return "\r\n[Programm gestoppt: Es hat zu viel Speicher gebraucht.]\r\n";
    default:
      return `\r\n[Programm vom System gestoppt (Signal ${signal}).]\r\n`;
  }
}

function removeTmpDir(dir: string, userId: string) {
  // Async so a big temp dir (student wrote files) never blocks the event loop.
  fs.rm(dir, { recursive: true, force: true }, (err) => {
    if (err) console.error(`[ptyManager] Failed to clean up tmp dir for user ${userId}:`, err);
  });
}

/** End a run: kill everything, clean up, and emit exactly one exit event. */
function endSession(userId: string, session: PtySession, exitCode: number | null) {
  if (sessions.get(userId) === session) sessions.delete(userId);
  clearTimeout(session.idleTimer);
  clearTimeout(session.hardTimer);
  clearTimeout(session.drainTimer);
  session.stopped = true;
  session.displayBuffer = "";
  killProcessTree(session);
  if (!session.sandboxed) removeTmpDir(session.tmpDir, userId);
  if (exitCode !== null && !session.exitSent) {
    session.exitSent = true;
    try { session.onExit(exitCode); } catch (err) {
      console.error("[ptyManager] onExit handler failed:", err);
    }
  }
}

function limitHit(userId: string, session: PtySession, message: string) {
  if (session.stopped) return;
  try { session.onOutput(message); } catch { /* socket gone */ }
  endSession(userId, session, -1);
}

function resetIdleTimer(userId: string, session: PtySession) {
  clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => {
    limitHit(userId, session, `\r\n[Programm gestoppt: ${Math.round(IDLE_TIMEOUT_MS / 60_000)} Minuten lang ist nichts passiert.]\r\n`);
  }, IDLE_TIMEOUT_MS);
}

/**
 * Run one PTY chunk through the display-protocol parser, updating the session's
 * carry-over buffer and dispatching any complete display events. Returns the
 * terminal text with markers stripped, or null if a display limit stopped the run.
 */
function processOutput(userId: string, session: PtySession, data: string): string | null {
  const { output, buffer, events } = parseDisplayChunk(session.displayBuffer, data);
  session.displayBuffer = buffer;

  if (buffer.length > MAX_DISPLAY_MARKER_BYTES) {
    limitHit(userId, session, "\r\n[Programm gestoppt: Ein Bild oder eine Zeichnung war zu groß.]\r\n");
    return null;
  }

  // Bytes that were display markers (complete or still buffered) count toward the display cap.
  const markerBytes = Math.max(0, data.length - output.length);
  session.displayBytes += markerBytes;
  session.displayEvents += events.length;
  if (session.displayBytes > MAX_DISPLAY_BYTES || session.displayEvents > MAX_DISPLAY_EVENTS) {
    limitHit(userId, session, "\r\n[Programm gestoppt: Es hat zu viel gezeichnet. Gibt es eine Schleife, die nie aufhört?]\r\n");
    return null;
  }

  for (const ev of events) {
    try { session.onDisplayEvent?.(ev); } catch (err) {
      console.error("[ptyManager] display handler failed:", err);
    }
  }
  return output;
}

function copyUserUploads(userId: string, tmpDir: string, uid: number | null) {
  try {
    const uploadDir = getUserUploadDir(userId);
    if (fs.existsSync(uploadDir)) {
      const files = fs.readdirSync(uploadDir);
      for (const file of files) {
        if (file.startsWith(".")) continue; // half-written upload
        const src = path.join(uploadDir, file);
        if (!fs.statSync(src).isFile()) continue;
        const dest = path.join(tmpDir, file);
        fs.copyFileSync(src, dest);
        if (uid !== null) fs.chownSync(dest, uid, uid);
      }
    }
  } catch (err) {
    console.error("[ptyManager] Failed to copy user uploads:", err);
  }
}

/** Button mashing: a second Run right after the first one is ignored, the first goes on. */
export function isRunTooSoon(userId: string): boolean {
  return sessions.has(userId) && Date.now() - (lastRunStart.get(userId) ?? 0) < MIN_RUN_INTERVAL_MS;
}

export function startPtySession(
  userId: string,
  files: { filename: string; content: string }[],
  activeFilename: string,
  onOutput: (data: string) => void,
  onExit: (code: number) => void,
  onDisplayEvent?: (event: DisplayMessage) => void
) {
  if (isRunTooSoon(userId)) return;
  lastRunStart.set(userId, Date.now());

  const previous = sessions.get(userId);
  if (previous) {
    // The previous run's exit must not reach the new run's UI.
    previous.exitSent = true;
    endSession(userId, previous, null);
  }

  // Capacity guard: a normal class is well under this. Prevents a single runaway
  // or abusive client from spawning unbounded interpreters on the shared machine.
  if (sessions.size >= MAX_CONCURRENT_SESSIONS) {
    onOutput("\r\n[Gerade laufen zu viele Programme. Versuch es gleich noch einmal.]\r\n");
    onExit(1);
    return;
  }

  let uid: number | null = null;
  if (SANDBOX_ENABLED) {
    uid = allocateUid();
    if (uid === null) {
      onOutput("\r\n[Gerade laufen zu viele Programme. Versuch es gleich noch einmal.]\r\n");
      onExit(1);
      return;
    }
  }

  let tmpDir = "";
  let tmpFile = "";
  let shell: pty.IPty;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pylearn_run_"));
    copyUserUploads(userId, tmpDir, uid);

    // Filenames come straight off the WebSocket message — sanitize so a crafted
    // "../../x" can't write outside the per-run temp dir or be executed.
    const { names, activeIndex } = runFilenames(files.map((f) => f.filename), activeFilename);
    for (const [i, f] of files.entries()) {
      const dest = path.join(tmpDir, names[i]);
      fs.writeFileSync(dest, typeof f.content === "string" ? f.content : "", "utf8");
      if (uid !== null) fs.chownSync(dest, uid, uid);
    }
    if (uid !== null) {
      fs.chownSync(tmpDir, uid, uid);
      fs.chmodSync(tmpDir, 0o700);
    }
    tmpFile = path.join(tmpDir, names[Math.max(activeIndex, 0)]);

    const modulesDir = resolveModulesDir();

    shell = pty.spawn("bash", ["-c", buildLaunchCommand(tmpFile, uid)], {
      name: "xterm-256color",
      cols: 120,
      rows: 30,
      cwd: tmpDir,
      env: buildSandboxEnv(tmpDir, modulesDir),
    });
  } catch (err) {
    console.error(`[ptyManager] Failed to start run for user ${userId}:`, err);
    if (uid !== null) killUidAndRelease(uid, tmpDir);
    else if (tmpDir) removeTmpDir(tmpDir, userId);
    onOutput("\r\n[Dein Programm konnte nicht starten. Versuch es noch einmal.]\r\n");
    onExit(1);
    return;
  }

  const session: PtySession = {
    process: shell,
    tmpFile,
    tmpDir,
    uid,
    sandboxed: uid !== null,
    idleTimer: setTimeout(() => {}, 0),
    hardTimer: setTimeout(() => {}, 0),
    onOutput,
    onExit,
    onDisplayEvent,
    displayBuffer: "",
    bytesSent: 0,
    displayBytes: 0,
    displayEvents: 0,
    stopped: false,
    exitSent: false,
    treeKilled: false,
    exited: false,
  };
  sessions.set(userId, session);
  resetIdleTimer(userId, session);

  // Absolute ceiling: kills the run after MAX_WALL_MS regardless of activity.
  session.hardTimer = setTimeout(() => {
    limitHit(userId, session, "\r\n[Programm gestoppt: Es lief zu lange.]\r\n");
  }, MAX_WALL_MS);

  shell.onData((data) => {
    // Once stopped (or capped) ignore any buffered tail.
    if (session.stopped) return;
    if (session.drain) session.drain();
    else resetIdleTimer(userId, session);
    const filtered = processOutput(userId, session, data);
    if (!filtered) return;

    session.bytesSent += filtered.length;
    if (session.bytesSent > MAX_OUTPUT_BYTES) {
      limitHit(userId, session, "\r\n[Programm gestoppt: Es hat zu viel Text ausgegeben. Gibt es eine Schleife, die nie aufhört?]\r\n");
      return;
    }
    try { onOutput(filtered); } catch (err) {
      console.error("[ptyManager] onOutput handler failed:", err);
    }
  });

  shell.onExit(({ exitCode, signal }) => {
    session.exited = true;
    if (session.stopped) {
      endSession(userId, session, null);
      return;
    }
    // Normal end of the program: kill leftovers (background children) and free the uid
    // right away, but node-pty often reports the exit before the last output chunk
    // (e.g. a traceback) has been read. Wait until the output has been quiet briefly.
    killProcessTree(session);
    const deadline = Date.now() + 500;
    const finish = () => {
      if (session.stopped) return; // a limit was hit while draining
      const msg = signal ? signalMessage(signal) : null;
      if (msg) {
        try { onOutput(msg); } catch { /* gone */ }
      }
      // node-pty reports exitCode 0 for a program killed by a signal: report the
      // shell convention (128 + signal) instead, so the student never sees a green
      // "[Exited with code 0]" after a crash.
      endSession(userId, session, signal ? 128 + signal : (exitCode ?? 0));
    };
    session.drain = () => {
      clearTimeout(session.drainTimer);
      session.drainTimer = setTimeout(finish, Math.max(0, Math.min(40, deadline - Date.now())));
    };
    session.drain();
  });
}

export function sendPtyInput(userId: string, data: string): boolean {
  const session = sessions.get(userId);
  if (!session || session.stopped) return false;
  resetIdleTimer(userId, session);
  try {
    session.process.write(data);
  } catch {
    return false;
  }
  return true;
}

export function stopPtySession(userId: string) {
  const session = sessions.get(userId);
  if (!session) return;
  // The caller sends its own "[Stopped]" (-1) exit; suppress ours.
  session.exitSent = true;
  endSession(userId, session, null);
}

export function hasPtySession(userId: string): boolean {
  return sessions.has(userId);
}

/** Number of running student programs (for health/metrics). */
export function activePtySessionCount(): number {
  return sessions.size;
}

/** Kill every running program (graceful shutdown). */
export function stopAllPtySessions(message?: string) {
  for (const [userId, session] of [...sessions]) {
    if (message) {
      try { session.onOutput(message); } catch { /* gone */ }
    }
    endSession(userId, session, -1);
  }
}
