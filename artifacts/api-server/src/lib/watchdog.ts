import { Worker } from "worker_threads";

/**
 * Ends the server when its event loop hangs, so that the platform starts it again. Without this
 * an endless loop in the server would leave the whole class without an answer until somebody
 * restarts the machine by hand (a failing Fly check only stops the routing).
 *
 * The main thread raises a counter, and a small thread of its own looks whether it moves. It
 * counts its own ticks instead of looking at the clock, so a machine that was asleep is not
 * taken for one that hangs.
 */
export function startWatchdog(tickMs = 5_000, maxMissed = 6): Worker {
  const shared = new SharedArrayBuffer(4);
  const beat = new Int32Array(shared);
  setInterval(() => Atomics.add(beat, 0, 1), tickMs / 5).unref();
  const worker = new Worker(
    `const { workerData: { shared, tickMs, maxMissed } } = require("worker_threads");
     const beat = new Int32Array(shared);
     let last = -1, missed = 0;
     setInterval(() => {
       const now = Atomics.load(beat, 0);
       missed = now === last ? missed + 1 : 0;
       last = now;
       if (missed >= maxMissed) {
         require("fs").writeSync(2, "[watchdog] the server hangs, ending it\\n");
         process.kill(process.pid, "SIGKILL");
       }
     }, tickMs);`,
    { eval: true, workerData: { shared, tickMs, maxMissed } },
  );
  worker.on("error", (err) => console.error("[watchdog] failed:", err));
  worker.unref();
  return worker;
}
