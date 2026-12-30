import { test } from "node:test";
import assert from "node:assert/strict";
import { connectWithRetry, isTransientConnectError } from "@workspace/db/connect-retry";

const noSleep = async () => {};

test("db connect retry: succeeds after the database wakes up", async () => {
  let calls = 0;
  const result = await connectWithRetry(async () => {
    calls++;
    if (calls < 3) throw new Error("Connection terminated due to connection timeout");
    return "client";
  }, { attempts: 5, initialDelayMs: 1, sleep: noSleep });
  assert.equal(result, "client");
  assert.equal(calls, 3);
});

test("db connect retry: gives up after the configured attempts", async () => {
  let calls = 0;
  await assert.rejects(
    connectWithRetry(async () => { calls++; throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); },
      { attempts: 3, initialDelayMs: 1, sleep: noSleep }),
    /ECONNREFUSED/,
  );
  assert.equal(calls, 3);
});

test("db connect retry: does not retry non-transient errors", async () => {
  let calls = 0;
  await assert.rejects(
    connectWithRetry(async () => { calls++; throw new Error('password authentication failed for user "x"'); },
      { attempts: 5, initialDelayMs: 1, sleep: noSleep }),
  );
  assert.equal(calls, 1);
});

test("db connect retry: waiting for a free connection goes on, wake-up errors are transient", () => {
  assert.equal(isTransientConnectError(new Error("timeout exceeded when trying to connect")), true);
  assert.equal(isTransientConnectError(Object.assign(new Error("starting"), { code: "57P03" })), true);
});

test("db connect retry: backoff doubles", async () => {
  const delays: number[] = [];
  await assert.rejects(connectWithRetry(async () => { throw new Error("Connection terminated unexpectedly"); },
    { attempts: 4, initialDelayMs: 500, sleep: async (ms) => { delays.push(ms); } }));
  assert.deepEqual(delays, [500, 1000, 2000]);
});

test("db connect retry: the delay is capped and the deadline ends it", async () => {
  const delays: number[] = [];
  await assert.rejects(connectWithRetry(async () => { throw new Error("Connection terminated unexpectedly"); },
    { attempts: 6, initialDelayMs: 500, maxDelayMs: 2000, sleep: async (ms) => { delays.push(ms); } }));
  assert.deepEqual(delays, [500, 1000, 2000, 2000, 2000]);

  let calls = 0;
  await assert.rejects(connectWithRetry(async () => { calls++; throw new Error("Connection terminated unexpectedly"); },
    { attempts: Infinity, initialDelayMs: 20, maxDelayMs: 20, deadlineMs: 50 }));
  assert.ok(calls >= 2 && calls <= 5, `calls: ${calls}`);
});
