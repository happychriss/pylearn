import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";
import { connectWithRetry } from "./connect-retry";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

// pg's Pool.query() goes through connect(), so retrying here covers every query
// path (drizzle included) without retrying the queries themselves.
class RetryingPool extends Pool {
  connect(): Promise<pg.PoolClient>;
  connect(callback: (err: Error | undefined, client: pg.PoolClient | undefined, done: (release?: unknown) => void) => void): void;
  connect(callback?: (err: Error | undefined, client: pg.PoolClient | undefined, done: (release?: unknown) => void) => void): Promise<pg.PoolClient> | void {
    const attempt = connectWithRetry(() => super.connect(), {
      attempts: Infinity,
      initialDelayMs: 500,
      maxDelayMs: 2_000,
      deadlineMs: 30_000,
      onRetry: (n, err) => console.warn(`[db] connect attempt ${n} failed (${err instanceof Error ? err.message : String(err)}), retrying`),
    });
    if (!callback) return attempt;
    attempt.then(
      (client) => callback(undefined, client, client.release.bind(client)),
      (err: Error) => callback(err, undefined, () => {}),
    );
  }
}

export const pool = new RetryingPool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
});
export const db = drizzle(pool, { schema });

export * from "./schema";
