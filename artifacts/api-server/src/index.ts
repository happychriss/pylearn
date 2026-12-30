import { createServer } from "http";
import { writeFileSync } from "fs";
import { monitorEventLoopDelay } from "perf_hooks";
import app from "./app";
import { setupWebSocket, shutdownWebSocket } from "./lib/websocket";
import { collab } from "./lib/collab";
import { cleanupExpiredSessions } from "./lib/auth";
import { startWatchdog } from "./lib/watchdog";
import { prepareSandboxFilesystem, SANDBOX_ENABLED, activePtySessionCount } from "./lib/ptyManager";
import { UPLOAD_BASE } from "./lib/adventureStorage";

// Fail fast if critical environment variables are missing.
// Google OAuth credentials are only required when not in local-auth dev mode.
const missingVars = [
  ...["PORT", "DATABASE_URL"].filter((v) => !process.env[v]),
  ...(process.env.LOCAL_AUTH !== "true"
    ? ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"].filter((v) => !process.env[v])
    : []),
];
if (missingVars.length > 0) {
  console.error(`Missing required environment variables: ${missingVars.join(", ")}`);
  process.exit(1);
}

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// In a classroom one bad request must never take the server down for the whole class.
// Log loudly instead of crashing; the watchdog below ends us if we are truly stuck.
process.on("unhandledRejection", (reason) => {
  console.error("[process] unhandled promise rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[process] uncaught exception:", err);
});

// Prefer the server over student programs if memory runs out (best-effort, needs root).
try {
  writeFileSync("/proc/self/oom_score_adj", "-500");
} catch { /* not root or not Linux */ }

prepareSandboxFilesystem(UPLOAD_BASE);
if (process.env.NODE_ENV === "production") startWatchdog();

// Log when the server gets sluggish (every terminal in class lags with it), so
// `fly logs` after a lesson shows whether the machine was too small.
const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
setInterval(() => {
  const p99 = loopDelay.percentile(99) / 1e6;
  if (p99 > Number(process.env.PYLEARN_LAG_WARN_MS ?? 200)) {
    const rss = Math.round(process.memoryUsage().rss / 1024 / 1024);
    console.warn(`[health] event loop lag p99=${Math.round(p99)}ms max=${Math.round(loopDelay.max / 1e6)}ms rss=${rss}MB runs=${activePtySessionCount()}`);
  }
  loopDelay.reset();
}, Number(process.env.PYLEARN_LAG_INTERVAL_MS ?? 60_000)).unref();
console.log(`[ptyManager] student code sandbox: ${SANDBOX_ENABLED ? "per-run user (root mode)" : "limits only (not root)"}`);

const server = createServer(app);
setupWebSocket(server);

// A listen error (e.g. port already in use) is fatal: exit so the platform or the
// dev script restarts cleanly instead of leaving a process that serves nothing.
server.on("error", (err) => {
  console.error("[server] fatal server error:", err);
  process.exit(1);
});

server.listen(port, () => {
  console.log(`Server listening on port ${port}`);
});

// Graceful shutdown on deploy/restart: tell every browser, stop programs cleanly,
// then exit. Fly sends SIGTERM (see kill_signal in fly.toml); Ctrl-C sends SIGINT.
let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received, shutting down`);
  try { shutdownWebSocket(); } catch (err) { console.error("[server] websocket shutdown failed:", err); }
  // Don't wait forever for keep-alive HTTP connections or a database that hangs.
  setTimeout(() => process.exit(0), 5_000).unref();
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  try { await collab.flush(); } catch (err) { console.error("[server] saving open files failed:", err); }
  // Give keep-alive connections a moment, but never longer than needed.
  await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 2_000))]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

// Purge expired sessions now and every hour. Best-effort; errors are logged. The first one also
// wakes the database as soon as somebody opens the page, before the class logs in.
const purgeSessions = () => {
  cleanupExpiredSessions().catch((e) => console.error("[sessions] cleanup failed:", e));
};
purgeSessions();
setInterval(purgeSessions, 60 * 60 * 1000).unref();
