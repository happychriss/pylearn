import { useState, useEffect, useCallback } from 'react';
import { getSessionType, onSessionTypeChange } from '@/lib/session-type';

// Session type getter for WebSocket URL
let _sessionTypeGetter: (() => string) = getSessionType;

export function setWsSessionTypeGetter(getter: () => string) {
  _sessionTypeGetter = getter;
}

type Handler = (data: Record<string, unknown>) => void;
type ConnectCallback = () => void;
export type WebSocketStatus = 'connecting' | 'connected' | 'disconnected';

interface Connection {
  path: string;
  ws: WebSocket | null;
  /** Who the socket was opened as. */
  sessionType: string;
  status: WebSocketStatus;
  handlers: Map<string, Set<Handler>>;
  connectCallbacks: Set<ConnectCallback>;
  statusListeners: Set<(s: WebSocketStatus) => void>;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectDelay: number;
  messageQueue: string[];
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  lastPong: number;
  // When the last unanswered ping was sent (0 = none outstanding).
  pingSentAt: number;
}

const MIN_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 15_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;
// Messages queued while offline. Run/input are never queued (see emit): replaying a
// Run clicked 2 minutes ago, or keystrokes, on reconnect would surprise the student.
const MAX_QUEUED_MESSAGES = 50;
// Shared files do their own catching up after a reconnect (lib/collab).
const NEVER_QUEUE = new Set(['run-code', 'pty-input', 'active-file', 'admin-join-workspace', 'doc-open', 'doc-update', 'doc-save', 'doc-close']);

const connections = new Map<string, Connection>();

// When the session identity changes (admin <-> student — e.g. a teacher opening
// the demo workspace), an already-open socket is still authenticated as the OLD
// identity. Drop it so it reconnects under the new sessionType. Deferred to a
// macrotask because setSessionType is called from component render bodies, and we
// must not mutate socket state during React's render phase.
onSessionTypeChange(() => {
  setTimeout(() => {
    connections.forEach((conn) => {
      if (conn.ws && conn.sessionType !== _sessionTypeGetter()) replaceSocket(conn);
    });
  }, 0);
});

/**
 * Leave this socket behind and open a new one at once. Waiting for the old one to close is no
 * option: on a dead connection the browser may need a long time to notice.
 */
function replaceSocket(conn: Connection) {
  const old = conn.ws;
  conn.ws = null;
  stopHeartbeat(conn);
  try { old?.close(); } catch { /* already gone */ }
  conn.reconnectDelay = MIN_RECONNECT_MS;
  openConnection(conn.path);
}

function getConn(path: string): Connection {
  if (!connections.has(path)) {
    connections.set(path, {
      path,
      ws: null,
      sessionType: '',
      status: 'disconnected',
      handlers: new Map(),
      connectCallbacks: new Set(),
      statusListeners: new Set(),
      reconnectTimer: null,
      reconnectDelay: MIN_RECONNECT_MS,
      messageQueue: [],
      heartbeatTimer: null,
      lastPong: Date.now(),
      pingSentAt: 0,
    });
  }
  return connections.get(path)!;
}

function setConnStatus(conn: Connection, status: WebSocketStatus) {
  conn.status = status;
  conn.statusListeners.forEach((l) => l(status));
}

function stopHeartbeat(conn: Connection) {
  if (conn.heartbeatTimer) {
    clearInterval(conn.heartbeatTimer);
    conn.heartbeatTimer = null;
  }
}

function sendPing(conn: Connection) {
  if (!conn.ws || conn.ws.readyState !== WebSocket.OPEN) return;
  // A ping still unanswered after the timeout means the connection is dead even
  // though the browser has not noticed (typical on school Wi-Fi hand-overs).
  if (conn.pingSentAt && Date.now() - conn.pingSentAt > HEARTBEAT_TIMEOUT_MS) {
    replaceSocket(conn);
    return;
  }
  if (conn.pingSentAt) return; // still waiting for the previous pong
  try {
    conn.ws.send(JSON.stringify({ type: 'ping' }));
    conn.pingSentAt = Date.now();
  } catch {
    conn.ws.close();
  }
}

function startHeartbeat(conn: Connection) {
  stopHeartbeat(conn);
  conn.lastPong = Date.now();
  conn.pingSentAt = 0;
  // Background tabs get their timers throttled (to once a minute or less), so the
  // check is "is the ping I sent still unanswered", never "how long since the last
  // pong" — the latter wrongly killed healthy sockets in background tabs.
  // The check runs every few seconds so a dead socket is noticed within ~15 s.
  conn.heartbeatTimer = setInterval(() => {
    if (!conn.ws || conn.ws.readyState !== WebSocket.OPEN) return;
    if (conn.pingSentAt) {
      sendPing(conn);
    } else if (Date.now() - conn.lastPong >= HEARTBEAT_INTERVAL_MS) {
      sendPing(conn);
    }
  }, 5_000);
}

function flushQueue(conn: Connection) {
  while (conn.messageQueue.length > 0 && conn.ws?.readyState === WebSocket.OPEN) {
    const msg = conn.messageQueue.shift()!;
    conn.ws.send(msg);
  }
}

function openConnection(path: string) {
  const conn = getConn(path);

  if (conn.ws && (conn.ws.readyState === WebSocket.CONNECTING || conn.ws.readyState === WebSocket.OPEN)) {
    return;
  }

  if (conn.reconnectTimer) {
    clearTimeout(conn.reconnectTimer);
    conn.reconnectTimer = null;
  }

  setConnStatus(conn, 'connecting');

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Include session type as query param for dual-session support
  const sessionType = _sessionTypeGetter ? _sessionTypeGetter() : 'admin';
  conn.sessionType = sessionType;
  const separator = path.includes('?') ? '&' : '?';
  const url = `${protocol}//${window.location.host}${path}${separator}sessionType=${sessionType}`;

  let ws: WebSocket;
  try {
    ws = new WebSocket(url);
  } catch {
    scheduleReconnect(conn, path);
    return;
  }
  conn.ws = ws;

  // Handlers ignore events from a socket that has already been replaced (e.g. an old
  // socket still CLOSING after a lost ping when reconnectNow opened a new one).
  ws.onopen = () => {
    if (conn.ws !== ws) return;
    conn.reconnectDelay = MIN_RECONNECT_MS;
    setConnStatus(conn, 'connected');
    startHeartbeat(conn);
    flushQueue(conn);
    conn.connectCallbacks.forEach((cb) => cb());
  };

  ws.onclose = () => {
    if (conn.ws !== ws) return;
    stopHeartbeat(conn);
    setConnStatus(conn, 'disconnected');
    scheduleReconnect(conn, path);
  };

  ws.onerror = () => {
    ws.close();
  };

  ws.onmessage = (event) => {
    if (conn.ws !== ws) return;
    try {
      const msg = JSON.parse(event.data) as Record<string, unknown>;
      // Any message proves the connection is alive. On slow Wi-Fi the pong itself can wait
      // behind a lot of program output.
      conn.lastPong = Date.now();
      conn.pingSentAt = 0;
      if (msg.type === 'pong') return;
      const handlers = conn.handlers.get(msg.type as string);
      if (handlers) {
        handlers.forEach((h) => h(msg));
      }
    } catch {
    }
  };
}

function scheduleReconnect(conn: Connection, path: string) {
  if (conn.reconnectTimer) return;
  // Jitter: after a server restart 20 laptops must not all reconnect in the same instant.
  const delay = Math.round(conn.reconnectDelay * (0.5 + Math.random()));
  conn.reconnectTimer = setTimeout(() => {
    conn.reconnectTimer = null;
    conn.reconnectDelay = Math.min(conn.reconnectDelay * 2, MAX_RECONNECT_MS);
    openConnection(path);
  }, delay);
}

/** Reconnect right away (skipping the backoff) when the network or the tab comes back. */
function reconnectNow() {
  connections.forEach((conn, path) => {
    const state = conn.ws?.readyState;
    if (state === WebSocket.OPEN) {
      // Tab woke up: verify the socket is really alive.
      if (!conn.pingSentAt) sendPing(conn);
      return;
    }
    if (state === WebSocket.CONNECTING) return;
    if (conn.reconnectTimer) {
      clearTimeout(conn.reconnectTimer);
      conn.reconnectTimer = null;
    }
    conn.reconnectDelay = MIN_RECONNECT_MS;
    openConnection(path);
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', reconnectNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') reconnectNow();
  });
}

export function useWebSocket(path: string = '/api/ws') {
  const conn = getConn(path);
  const [status, setLocalStatus] = useState<WebSocketStatus>(conn.status);

  useEffect(() => {
    conn.statusListeners.add(setLocalStatus);
    openConnection(path);
    return () => {
      conn.statusListeners.delete(setLocalStatus);
    };
  }, [path, conn]);

  const emit = useCallback(
    (type: string, data?: Record<string, unknown>): boolean => {
      const c = getConn(path);
      const payload = JSON.stringify({ type, ...data });
      if (c.ws?.readyState === WebSocket.OPEN) {
        try {
          c.ws.send(payload);
          return true;
        } catch {
          // fall through to the offline handling below
        }
      }
      if (NEVER_QUEUE.has(type)) return false;
      if (c.messageQueue.length >= MAX_QUEUED_MESSAGES) c.messageQueue.shift();
      c.messageQueue.push(payload);
      return true;
    },
    [path],
  );

  const on = useCallback(
    (type: string, handler: Handler): (() => void) => {
      const c = getConn(path);
      if (!c.handlers.has(type)) {
        c.handlers.set(type, new Set());
      }
      c.handlers.get(type)!.add(handler);
      return () => {
        c.handlers.get(type)?.delete(handler);
      };
    },
    [path],
  );

  const off = useCallback(
    (type: string) => {
      getConn(path).handlers.delete(type);
    },
    [path],
  );

  const onConnect = useCallback(
    (cb: ConnectCallback) => {
      getConn(path).connectCallbacks.add(cb);
      return () => getConn(path).connectCallbacks.delete(cb);
    },
    [path],
  );

  return { emit, on, off, onConnect, status };
}
