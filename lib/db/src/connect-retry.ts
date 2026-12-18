// Retry for opening a database connection.
//
// On Fly.io the Postgres machine stops itself when idle and is woken by the first
// incoming connection. While it boots, connections are dropped or time out, so the
// first login at the start of a lesson failed. Retrying the *connect* step (never a
// query) with a short backoff bridges the few seconds the database needs to start.

/** Errors that mean "the database is not reachable yet", worth another attempt. */
export function isTransientConnectError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" && ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND", "57P03"].includes(code)) {
    return true;
  }
  // "timeout exceeded when trying to connect" means the pool itself is full: retrying
  // would only add load, so it is deliberately not matched here.
  return /Connection terminated|connection timeout|the database system is starting up|ECONNREFUSED|ECONNRESET/i.test(err.message);
}

export interface RetryOptions {
  /** Total attempts, including the first one. */
  attempts: number;
  /** Delay before the second attempt; doubles each time. */
  initialDelayMs: number;
  onRetry?: (attempt: number, err: unknown) => void;
  sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_CONNECT_RETRY: RetryOptions = { attempts: 5, initialDelayMs: 500 };

export async function connectWithRetry<T>(connect: () => Promise<T>, opts: RetryOptions = DEFAULT_CONNECT_RETRY): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let delay = opts.initialDelayMs;
  for (let attempt = 1; ; attempt++) {
    try {
      return await connect();
    } catch (err) {
      if (attempt >= opts.attempts || !isTransientConnectError(err)) throw err;
      opts.onRetry?.(attempt, err);
      await sleep(delay);
      delay *= 2;
    }
  }
}
