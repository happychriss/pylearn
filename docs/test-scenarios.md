# Test scenarios: a whole class on PyLearn

PyLearn is used by a whole class at the same time, often on old laptops and weak Wi-Fi (see `VISION.md`: *Reliable* comes first). These scenarios check that on a local dev machine before a change goes to production. Never point any of these tools at the production app.

## How to run

| Tool | What it simulates | Command |
|---|---|---|
| Chaos class | A full class of bot students (20 by default): good kids, loopers, button mashers, bad Wi-Fi, attackers, AI hammering, plus a measured "canary" student | `pnpm --filter @workspace/api-server chaos -- --minutes 3 --server-pid <pid>` (`--mode normal` = only well-behaved bots, `--no-hackers` for a server without the sandbox) |
| Fly-sized server | The small Fly VM: shared CPU and 1 GB RAM | Start the api-server in a CPU/memory-limited systemd scope, e.g. `systemd-run --user --unit=pylearn-throttled -p CPUQuota=12% -p MemoryMax=1G -p AllowedCPUs=0-1 …` (12% ≈ the sustained baseline of a `shared-cpu-2x`, 25% ≈ with burst) |
| Production image + sandbox | The real Docker image running as root, so every run gets its own unprivileged user | `docker build -t pylearn-test .` then `docker run --network host --memory 1g --cpus 0.5 -e PORT=8090 -e LOCAL_AUTH=true -e DATABASE_URL=… pylearn-test` (needs a Postgres role reachable over TCP) |
| Old laptop | Chrome with 6× CPU slowdown, 1.5 Mbit/s, 300 ms latency | `BASE=http://localhost:8090 node artifacts/api-server/e2e/old-laptop.cjs` |
| Deploy during a lesson | The server restarts while a program runs | `CONTAINER=pylearn-test node artifacts/api-server/e2e/server-restart.cjs` |

## Scenarios and expected behaviour

1. **Lesson start, everyone logs in at once.** All students get in, and the first login works even while the database wakes from auto-stop (connect retry).
2. **Everyone presses Run in the same minute.** Each student sees output promptly, and no Run click is lost.
3. **Endless loop** (`while True: pass`). Stop works at once. Without Stop, the CPU limit ends the program with a message that hints at the loop.
4. **Print flood** (`while True: print(i)`). The browser stays responsive and Stop works.
5. **Runtime error** (`1/0`). A readable traceback appears, never a silent failure.
6. **`input()` program.** Typing in the terminal reaches the program.
7. **Turtle drawing.** The canvas appears even on a slow laptop. Huge drawings are capped with a message.
8. **Wi-Fi drop** of a few seconds. The page reconnects by itself, and Run works again.
9. **Server restart (deploy) mid-program.** The page shows the program was stopped, the Run button comes back, and Run works again after a few seconds.
10. **Attack attempts** (reading secrets, other students' files, fork bombs, filling the disk). Nothing leaks, nothing is left running, and the server stays up.
11. **Old laptop on weak Wi-Fi.** The workspace becomes usable within seconds, not minutes.
12. **Example programs.** All programs in `program_templates` run with exit code 0 and render (turtle, charts, HTML, adventure).

## Results (2026-12-19, PRs #5 and #6 combined, dev machine)

| Run | Setup | Result |
|---|---|---|
| Chaos class, chaos mode, 2 min | Dev server, no CPU limit, no sandbox (`--no-hackers`) | 10/10 checks pass. Canary first output p50/p95 10/14 ms. Memory 153→180 MB |
| Chaos class, chaos mode, 3 min | CPU 25%, 1 GB | 10/10 pass. Canary first output p50/p95 104/405 ms. Ping p99 139 ms |
| Chaos class, chaos mode, 3 min | CPU 12%, 1 GB (first run) | **5 checks failed: 75 student processes kept running.** A run stopped right after start (before the child became a process-group leader) was never killed. **Fixed** in #5 |
| Chaos class, chaos mode, 3 min | CPU 12%, 1 GB (after the fix) | 8/10 pass. No lost runs, no leaks after cleanup. Ping p99 1.6 s, and 1 process needed longer than 2 min to be cleaned up. A full class of *misbehaving* students saturates the baseline CPU |
| Chaos class, normal mode, 3 min | CPU 12%, 1 GB | 10/10 pass. Canary first output p50/p95 10/483 ms. Ping p99 279 ms |
| Chaos class with attackers, 3 min | Production Docker image, root sandbox, `--cpus 0.5`, 1 GB | 10/10 pass. No secrets, no pranks, no leftovers. Canary p95 107 ms |
| Old laptop (scenarios 3–8, 11) | Production image, throttled Chrome | All pass. **First load took 38 s with an uncompressed 6 MB bundle.** Gzip was added in #5, and it now takes **13 s** (1.7 MB transferred) |
| Server restart mid-program | Production image | Pass. The Run button is back immediately and Run works again after about 4 s |
| Example programs (10) | Python with the new library | All exit 0, no stderr, all display events valid |

## Open points

- **CPU size on Fly.** On the baseline of a shared CPU, a class where many students run endless loops at once makes everyone's terminal lag (ping p99 of 1.6 s). A well-behaved class is fine. Production now runs on a dedicated CPU (`performance-1x`, 2 GB) to remove this; the throttled runs above describe the old `shared-cpu-2x` size.
- **Bundle size.** 6 MB of JavaScript (Monaco and Plotly) is still heavy for old laptops. Lazy-loading Plotly and Monaco would cut the first load further.
- **Disk quota per run.** Each file is capped, but the number of files is not. A program can still fill `/tmp` until it is stopped. Leftovers are swept after the run.
