import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { Server, IncomingMessage } from "http";
import { onlineUsers } from "./wsState";
import { getSession } from "./auth";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import cookie from "cookie";
import {
  startPtySession,
  sendPtyInput,
  stopPtySession,
  stopAllPtySessions,
  hasPtySession,
  type DisplayMessage,
} from "./ptyManager";

// ── Limits ───────────────────────────────────────────────────────────────────
// Largest single message a browser may send (a run with all its files). The ws
// default is 100 MiB, which one crafted message could use to exhaust memory.
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
// The teacher workspace holds the whole program library, so this must stay well
// above its size. The total is still capped by MAX_PAYLOAD_BYTES.
const MAX_FILES_PER_RUN = 100;
const MAX_FILE_CHARS = 512 * 1024;
const MAX_INPUT_CHARS = 8 * 1024;
const MAX_HELP_MESSAGE_CHARS = 500;
const HELP_REQUEST_INTERVAL_MS = 5_000;
// Per-socket message budget (token bucket). Normal typing + autosave is far below.
const MSG_BUCKET_SIZE = 200;
const MSG_REFILL_PER_SEC = 100;
// Above this much unsent data on a socket (slow school Wi-Fi), droppable output
// (terminal text, drawings) is skipped instead of piling up in server memory.
const MAX_BUFFERED_BYTES = 1024 * 1024;
const PING_INTERVAL_MS = 30_000;
// When a student's last tab disconnects, their running program keeps going for this
// long (so a refresh or a Wi-Fi blip doesn't kill it), then it is stopped.
const ORPHAN_RUN_GRACE_MS = 90_000;
const orphanTimers = new Map<string, ReturnType<typeof setTimeout>>();

interface WsClient {
  ws: WebSocket;
  userId: string;
  role: string;
  room?: string;
  isAlive: boolean;
  tokens: number;
  lastRefill: number;
  lastHelpAt: number;
  droppedOutput: boolean;
}

const clients = new Map<WebSocket, WsClient>();
// Open sockets per user: a student is online while at least one tab is connected.
const socketCountByUser = new Map<string, number>();

function markOnline(userId: string): boolean {
  const orphan = orphanTimers.get(userId);
  if (orphan) {
    clearTimeout(orphan);
    orphanTimers.delete(userId);
  }
  const n = (socketCountByUser.get(userId) ?? 0) + 1;
  socketCountByUser.set(userId, n);
  onlineUsers.add(userId);
  return n === 1;
}

function markOffline(userId: string): boolean {
  const n = (socketCountByUser.get(userId) ?? 1) - 1;
  if (n <= 0) {
    socketCountByUser.delete(userId);
    onlineUsers.delete(userId);
    if (hasPtySession(userId) && !orphanTimers.has(userId)) {
      const t = setTimeout(() => {
        orphanTimers.delete(userId);
        if (!socketCountByUser.has(userId)) stopPtySession(userId);
      }, ORPHAN_RUN_GRACE_MS);
      t.unref();
      orphanTimers.set(userId, t);
    }
    return true;
  }
  socketCountByUser.set(userId, n);
  return false;
}

/** Send without ever throwing. Droppable messages are skipped on a backed-up socket. */
function safeSend(client: WsClient, payload: string, droppable = false): void {
  const { ws } = client;
  if (ws.readyState !== WebSocket.OPEN) return;
  if (droppable && ws.bufferedAmount > MAX_BUFFERED_BYTES) {
    client.droppedOutput = true;
    return;
  }
  if (droppable && client.droppedOutput && ws.bufferedAmount < MAX_BUFFERED_BYTES / 4) {
    client.droppedOutput = false;
    try {
      ws.send(JSON.stringify({ type: "pty-output", data: "\r\n[Langsame Verbindung: Ein Teil der Ausgabe fehlt.]\r\n" }));
    } catch { /* closing */ }
  }
  try {
    ws.send(payload);
  } catch (err) {
    console.error("[websocket] send failed:", err);
  }
}

/**
 * Notify a student that their session has ended, then close their connections.
 * reason: "paused" | "deleted" | "kicked"
 * The message is delivered best-effort — if the socket is already closed it's a no-op.
 */
export function closeUserConnections(userId: string, reason = "kicked") {
  stopPtySession(userId);
  const payload = JSON.stringify({ type: "session-terminated", reason });
  clients.forEach((client, ws) => {
    if (client.userId === userId) {
      safeSend(client, payload);
      // Give the browser 150 ms to receive the message before the socket closes
      setTimeout(() => {
        try { ws.close(); } catch { /* already closed */ }
      }, 150);
    }
  });
}

async function authenticateWs(req: IncomingMessage): Promise<{ userId: string; role: string } | null> {
  try {
    const cookies = cookie.parse(req.headers.cookie || "");
    // Check query param for session type (student vs admin)
    const url = new URL(req.url || "", "http://localhost");
    const sessionType = url.searchParams.get("sessionType");
    const sid = sessionType === "student"
      ? (cookies["sid_student"] || cookies["sid"])
      : (cookies["sid"] || cookies["sid_student"]);
    if (!sid) return null;

    const session = await getSession(sid);
    if (!session?.user?.id) return null;

    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, session.user.id));
    if (!user) return null;

    return { userId: user.id, role: user.role };
  } catch (err) {
    console.error("[websocket] auth failed:", err);
    return null;
  }
}

function takeToken(client: WsClient): boolean {
  const now = Date.now();
  const elapsed = (now - client.lastRefill) / 1000;
  client.tokens = Math.min(MSG_BUCKET_SIZE, client.tokens + elapsed * MSG_REFILL_PER_SEC);
  client.lastRefill = now;
  if (client.tokens < 1) return false;
  client.tokens -= 1;
  return true;
}

let wssRef: WebSocketServer | null = null;

export function setupWebSocket(server: Server) {
  const wss = new WebSocketServer({ server, path: "/api/ws", maxPayload: MAX_PAYLOAD_BYTES });
  wssRef = wss;

  wss.on("error", (err) => {
    console.error("[websocket] server error:", err);
  });

  wss.on("connection", (ws, req) => {
    const client: WsClient = {
      ws,
      userId: "",
      role: "",
      isAlive: true,
      tokens: MSG_BUCKET_SIZE,
      lastRefill: Date.now(),
      lastHelpAt: 0,
      droppedOutput: false,
    };
    clients.set(ws, client);

    // Without an error listener, a protocol error (e.g. a message over maxPayload)
    // would be an unhandled 'error' event and crash the whole server.
    ws.on("error", (err) => {
      console.error("[websocket] socket error for user", client.userId || "(unauthenticated)", err.message);
    });

    ws.on("pong", () => { client.isAlive = true; });

    // Attach the message listener BEFORE the async auth. The browser flushes its
    // queued messages (e.g. a Run clicked while reconnecting) the moment the socket
    // opens; before this fix they arrived while auth was pending and were lost.
    let authed = false;
    let closed = false;
    const pending: RawData[] = [];

    const handleRaw = (raw: RawData) => {
      if (!client.userId) return;
      if (!takeToken(client)) return;
      let msg: WsMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch (err) {
        console.error("[websocket] Malformed message from user", client.userId, (err as Error).message);
        return;
      }
      if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;
      try {
        handleMessage(client, msg, ws);
      } catch (err) {
        console.error("[websocket] handler failed for", msg.type, "from", client.userId, err);
      }
    };

    ws.on("message", (raw) => {
      if (!authed) {
        if (pending.length < 50) pending.push(raw);
        return;
      }
      handleRaw(raw);
    });

    ws.on("close", () => {
      closed = true;
      if (client.userId && markOffline(client.userId)) {
        broadcastToAdmins({ type: "user-offline", userId: client.userId });
      }
      clients.delete(ws);
    });

    authenticateWs(req).then((auth) => {
      if (closed) return;
      if (auth) {
        client.userId = auth.userId;
        client.role = auth.role;
        if (markOnline(auth.userId)) {
          broadcastToAdmins({ type: "user-online", userId: auth.userId });
        }
      }
      authed = true;
      const queued = pending.splice(0);
      // A Run click that arrived while auth was pending has not started yet: reporting
      // running=false for it would flip the student's button back to "Run" mid-start.
      const queuedRun = queued.some((r) => {
        try { return (JSON.parse(r.toString()) as { type?: unknown }).type === "run-code"; } catch { return false; }
      });
      for (const raw of queued) handleRaw(raw);
      if (auth && !queuedRun) {
        // Tell the (re)connected tab whether a program is still running, so a run
        // that ended while the Wi-Fi was down does not leave the Run button stuck.
        safeSend(client, JSON.stringify({ type: "run-state", running: hasPtySession(auth.userId) }));
      }
    }).catch((err) => {
      console.error("[websocket] connection setup failed:", err);
      authed = true;
    });
  });

  // Server-side heartbeat: a socket that missed a whole ping interval is dead
  // (laptop lid closed, Wi-Fi gone) and is terminated so it stops counting as online.
  const heartbeat = setInterval(() => {
    clients.forEach((client, ws) => {
      if (!client.isAlive) {
        try { ws.terminate(); } catch { /* gone */ }
        return;
      }
      client.isAlive = false;
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.ping(); } catch { /* closing */ }
      }
    });
  }, PING_INTERVAL_MS);
  heartbeat.unref();
  wss.on("close", () => clearInterval(heartbeat));
}

/**
 * Graceful shutdown (deploy or restart): tell every browser, stop all programs
 * with a clear message, and close sockets so clients reconnect to the new server.
 */
export function shutdownWebSocket(): void {
  stopAllPtySessions("\r\n[Der Server startet neu, dein Programm wurde gestoppt. Führe es in ein paar Sekunden noch einmal aus.]\r\n");
  const payload = JSON.stringify({ type: "server-restarting" });
  clients.forEach((client) => safeSend(client, payload));
  clients.forEach((_client, ws) => {
    try { ws.close(1012, "server restarting"); } catch { /* gone */ }
  });
  wssRef?.close();
}

function broadcastToUser(userId: string, data: Record<string, unknown>, droppable = false) {
  const payload = JSON.stringify(data);
  clients.forEach((client) => {
    if (client.userId === userId) safeSend(client, payload, droppable);
  });
}

interface WsMessage {
  type: string;
  room?: unknown;
  message?: unknown;
  helpId?: unknown;
  studentId?: unknown;
  content?: unknown;
  filename?: unknown;
  fileId?: unknown;
  data?: unknown;
  code?: unknown;
  files?: unknown;
  activeFilename?: unknown;
}

const str = (v: unknown, max: number): string | undefined =>
  typeof v === "string" ? v.slice(0, max) : undefined;

function parseRunFiles(msg: WsMessage): { filename: string; content: string }[] | null {
  if (Array.isArray(msg.files)) {
    if (msg.files.length === 0 || msg.files.length > MAX_FILES_PER_RUN) return null;
    const files: { filename: string; content: string }[] = [];
    for (const f of msg.files as unknown[]) {
      if (!f || typeof f !== "object") return null;
      const { filename, content } = f as { filename?: unknown; content?: unknown };
      if (typeof filename !== "string" || typeof content !== "string") return null;
      if (content.length > MAX_FILE_CHARS) return null;
      files.push({ filename, content });
    }
    return files;
  }
  if (typeof msg.code === "string" && msg.code.length <= MAX_FILE_CHARS) {
    return [{ filename: "script.py", content: msg.code }];
  }
  return null;
}

/** Students may only talk in their own workspace room; admins may join any. */
function roomFor(client: WsClient, requested: unknown): string {
  if (client.role === "admin") {
    return typeof requested === "string" && requested ? requested : client.room || "";
  }
  return client.userId;
}

function handleMessage(client: WsClient, msg: WsMessage, ws: WebSocket) {
  switch (msg.type) {
    case "ping": {
      safeSend(client, JSON.stringify({ type: "pong" }));
      break;
    }

    case "join-room": {
      // A student joining another student's room could receive (and push) their edits.
      client.room = client.role === "admin" ? str(msg.room, 200) : client.userId;
      break;
    }

    case "leave-room": {
      client.room = undefined;
      break;
    }

    case "help-requested": {
      const now = Date.now();
      if (now - client.lastHelpAt < HELP_REQUEST_INTERVAL_MS) return;
      client.lastHelpAt = now;
      broadcastToAdmins({
        type: "help-requested",
        userId: client.userId,
        message: str(msg.message, MAX_HELP_MESSAGE_CHARS) || "I need help",
      });
      break;
    }

    case "help-dismissed": {
      // Only the teacher may clear help requests from the dashboard.
      const helpId = Number(msg.helpId);
      if (client.role !== "admin" || !Number.isInteger(helpId)) return;
      broadcastToAdmins({ type: "help-dismissed", helpId });
      break;
    }

    case "admin-join-workspace": {
      const studentId = str(msg.studentId, 200);
      if (client.role !== "admin" || !studentId) return;
      client.room = studentId;
      broadcastToRoom(studentId, {
        type: "admin-joined",
      }, ws);
      break;
    }

    case "admin-leave-workspace": {
      if (client.role !== "admin") return;
      broadcastToRoom(client.room || "", {
        type: "admin-left",
      }, ws);
      client.room = undefined;
      break;
    }

    case "co-edit-delta": {
      if (client.role !== "admin") return;
      broadcastToRoom(roomFor(client, msg.room), {
        type: "co-edit-delta",
        content: str(msg.content, MAX_FILE_CHARS),
        filename: str(msg.filename, 200),
        fileId: msg.fileId,
        userId: client.userId,
      }, ws);
      break;
    }

    case "file-changed": {
      broadcastToRoom(roomFor(client, msg.room), {
        type: "file-changed",
        content: str(msg.content, MAX_FILE_CHARS),
        filename: str(msg.filename, 200),
        fileId: msg.fileId,
        userId: client.userId,
      }, ws);
      break;
    }

    case "run-code": {
      const userId = client.userId;
      const files = parseRunFiles(msg);
      if (!files) {
        safeSend(client, JSON.stringify({ type: "pty-output", data: "\r\n[Dein Programm ist zu groß zum Ausführen.]\r\n" }));
        safeSend(client, JSON.stringify({ type: "pty-exit", exitCode: 1 }));
        return;
      }
      const activeFilename = str(msg.activeFilename, 200) ?? files[0].filename;

      startPtySession(
        userId,
        files,
        activeFilename,
        (data) => {
          broadcastToUser(userId, { type: "pty-output", data }, true);
          broadcastToAdminsViewing(userId, { type: "pty-output", userId, data }, true);
        },
        (exitCode) => {
          broadcastToUser(userId, { type: "pty-exit", exitCode });
          broadcastToAdminsViewing(userId, { type: "pty-exit", userId, exitCode });
        },
        (displayMsg: DisplayMessage) => {
          const payload = { type: "display-event", userId, event: displayMsg };
          broadcastToUser(userId, payload, true);
          broadcastToAdminsViewing(userId, payload, true);
        }
      );
      break;
    }

    case "pty-input": {
      const data = str(msg.data, MAX_INPUT_CHARS);
      if (data) sendPtyInput(client.userId, data);
      break;
    }

    case "stop-code": {
      const wasRunning = hasPtySession(client.userId);
      stopPtySession(client.userId);
      // Every tab of this student (and a watching teacher) leaves the running state.
      broadcastToUser(client.userId, { type: "pty-exit", exitCode: -1 });
      if (wasRunning) {
        broadcastToAdminsViewing(client.userId, { type: "pty-exit", userId: client.userId, exitCode: -1 });
      }
      break;
    }
  }
}

function broadcastToAdmins(msg: Record<string, unknown>, excludeUserId?: string) {
  const payload = JSON.stringify(msg);
  clients.forEach((client) => {
    if (client.role === "admin" && client.userId !== excludeUserId) {
      safeSend(client, payload);
    }
  });
}

/**
 * Send high-volume per-student events (terminal output, display events, exit)
 * ONLY to admins currently viewing that student's workspace — i.e. who joined
 * the room via "admin-join-workspace". Without this, every admin socket received
 * every student's output firehose even when not watching them.
 */
function broadcastToAdminsViewing(studentId: string, msg: Record<string, unknown>, droppable = false) {
  const payload = JSON.stringify(msg);
  clients.forEach((client) => {
    if (
      client.role === "admin" &&
      client.room === studentId &&
      client.userId !== studentId
    ) {
      safeSend(client, payload, droppable);
    }
  });
}

export function broadcastToStudents(msg: Record<string, unknown>) {
  const payload = JSON.stringify(msg);
  clients.forEach((client) => {
    if (client.role !== "admin") safeSend(client, payload);
  });
}

function broadcastToRoom(room: string, msg: Record<string, unknown>, exclude?: WebSocket) {
  if (!room) return;
  const payload = JSON.stringify(msg);
  clients.forEach((client) => {
    if (client.ws !== exclude && (client.room === room || client.userId === room)) {
      safeSend(client, payload);
    }
  });
}
