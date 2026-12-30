# Test scenarios: a whole class on PyLearn

PyLearn is used by a whole class at the same time, often on old laptops and weak Wi-Fi (see `VISION.md`: *Reliable* comes first). These scenarios check that on a local dev machine before a change goes to production. Never point any of these tools at the production app.

## How to run

| Tool | What it simulates | Command |
|---|---|---|
| Chaos class | A full class of bot students (20 by default): good kids, loopers, button mashers, bad Wi-Fi, attackers, AI hammering, plus a measured "canary" student | `pnpm --filter @workspace/api-server chaos -- --minutes 3 --server-pid <pid>` (`--mode normal` = only well-behaved bots, `--no-hackers` for a server without the sandbox) |
| Fly-sized server | The small Fly VM: shared CPU and 1 GB RAM | Start the api-server in a CPU/memory-limited systemd scope, e.g. `systemd-run --user --unit=pylearn-throttled -p CPUQuota=12% -p MemoryMax=1G -p AllowedCPUs=0-1 …` (12% ≈ the sustained baseline of a `shared-cpu-2x`, 25% ≈ with burst) |
| Production image + sandbox | The real Docker image running as root, so every run gets its own unprivileged user | `docker build -t pylearn-test .` then `docker run --network host --memory 1g --cpus 0.5 -e PORT=8090 -e LOCAL_AUTH=true -e DATABASE_URL=… pylearn-test` (needs a Postgres role reachable over TCP) |
| Old laptop | Chrome with 6× CPU slowdown, 1.5 Mbit/s, 300 ms latency | `BASE=http://localhost:8090 node artifacts/api-server/e2e/old-laptop.cjs` |
| Deploy during a lesson | The server restarts while a program runs | `CONTAINER=pylearn-test node artifacts/api-server/e2e/server-restart.cjs` (without Docker: `RESTART='<command that restarts the server>'`) |
| Co-editing | Teacher and student edit the same programs in real browsers, too fast on purpose, each on its own slow network that can be cut. The script starts, restarts and kills its own server | Build pylearn and api-server, then `DATABASE_URL=… node artifacts/api-server/e2e/co-edit.cjs [scenario]` (about 1 minute, local test database only) |
| Odd clicks | One student and one teacher in real browsers: wrong PIN, double clicks, Stop and Run, paste, strange programs, help, AI answers that make no sense (a fake AI, no cost), the database away while the class logs in, logout with unsaved typing. The script starts its own server | Build pylearn and api-server, then `DATABASE_URL=… node artifacts/api-server/e2e/lesson-clicks.cjs` (about 1 minute, local test database only) |
| Picture upload | A student uploads huge, animated, wrongly named and broken pictures in a real browser and uses them in an adventure. The script starts its own server | Build pylearn and api-server, then `DATABASE_URL=… node artifacts/api-server/e2e/image-upload.cjs` (about 15 seconds, local test database only) |
| AI tutor | Students ask the real AI questions in all three AI modes | `pnpm --filter @workspace/api-server ai-eval -- --repeat 3` (uses the teacher prompts in the local DB and the API key in `.env.local`; a few cents per run). `--baseline` = the prompt before the fix, `--model <id>` = try another OpenAI model, `--only <id or app>` |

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
13. **The AI knows PyLearn, per app.** For turtle, adventure, charts, HTML, images and the terminal, a student question gets the right PyLearn commands and no wrong tips (`artifacts/api-server/ai-eval/scenarios.ts`, group `app`).
14. **The AI answers at the right level.** The same kind of request in each mode: chat explains and writes no program, suggestion gives a hint or a short snippet but never the whole solution, agent proposes a change and explains it (group `level`).
15. **Editing together.** Teacher and student type at the same time, in the same line, while switching files quickly, during Wi-Fi drops, reloads, a server restart and a crash. Both screens and the database end up with the same text, and no letter is lost or doubled (`e2e/co-edit.cjs`, 23 scenarios). An accepted AI suggestion goes into the file the question was about, and Undo takes it back. Nothing stays in the browser after logout. In the chaos class every student and the teacher type into shared programs too.
16. **Any picture from the internet.** Huge photos, GIFs, sideways phone photos, wrong extensions and umlauts in the name end up as small pictures that show in the scene, also when uploaded while the scene is open. Web pages saved as pictures, half downloads, SVG and files above 25 MB are refused with a reason, and the old picture stays (`e2e/image-upload.cjs`, `imageProcessing.test.ts`).
17. **Pictures for everyone.** The teacher uploads several pictures at once in the teacher workspace. Every student sees them without a reload and uses them by name, an own picture with the same name wins, and students cannot change or delete them (`e2e/image-upload.cjs`).

How the AI scenarios are checked: rules without AI (required commands are named; code only uses PyLearn commands that exist in `pylearn.py` and no missing packages; code-length limit per level; in agent mode the proposed program runs with the real library and shows the expected output) plus an AI judge (`gpt-5.4`) that gets the PyLearn reference and the level rules and reports wrong facts, wrong tips and level breaks.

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

### Editing together (2026-12-30, Linux container with 4 cores)

| Run | Before (whole file sent on every change) | Shared documents |
|---|---|---|
| Co-editing in browsers, 60 ms latency each way | 0 of the 15 scenarios that existed then | 23/23 |
| Random typing with drops, reloads, restarts and crashes | not available | 2 x 1500 rounds without a lost or doubled letter |
| Chaos class, normal mode, 1 min | not available | All pass. 20 shared programs complete, teacher's typing arrives in 11 ms (p95) |
| Chaos class with attackers, 1 min, sandbox | not available | All pass. 20 shared programs complete, teacher's typing arrives in 16 ms (p95) |

### After the full review (2026-12-30, Linux container with 4 cores)

- Odd clicks 36/36, co-editing 23/23, picture upload, old laptop 8/8 and server restart: all passed.
- Chaos class (1 minute, 483 runs): 12/12. Canary first output p95 161 ms, ping p99 13 ms, server memory at most 423 MB.
- Not tested: the Docker image, Google sign-in, real AI providers, Safari and Firefox.

### AI tutor (2026-12-19, 18 scenarios × 3 runs, production teacher prompts)

The same scenarios asked in German gave the same picture (14/54 before, 52/54 after).

| Setup | Passed | Typical failures |
|---|---|---|
| Before the fix (no PyLearn reference in chat mode, `gpt-4o`) | 17/54 | Chat mode does not know PyLearn: standard-turtle and matplotlib code, a clicking HTML button that cannot work, full programs in chat mode |
| New prompt, still `gpt-4o` (German run) | 29/54 | Facts mostly right, but often too much code for the level, broken agent programs |
| New prompt, `gpt-5.4-mini` (now the default) | **52/54** | Two answers were incomplete or misleading (adventure scenes suggested for clicking, `print()` mentioned for coloured output); no command that does not exist, no missing package. Median answer complete after 1.3 s |

`gpt-5.4` scored the same as `gpt-5.4-mini` (16/18 in a single run) but took 4.1 s per answer and costs more.

## Open points

- **CPU size on Fly.** On the baseline of a shared CPU, a class where many students run endless loops at once makes everyone's terminal lag (ping p99 of 1.6 s). A well-behaved class is fine. Production now runs on a dedicated CPU (`performance-1x`, 2 GB) to remove this; the throttled runs above describe the old `shared-cpu-2x` size.
- **Bundle size.** 6 MB of JavaScript (Monaco and Plotly) is still heavy for old laptops. Lazy-loading Plotly and Monaco would cut the first load further.
- **Disk quota per run.** Each file is capped, but the number of files is not. A program can still fill `/tmp` until it is stopped. Leftovers are swept after the run.
