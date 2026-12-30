# PyLearn — Architecture Reference

## What It Is
Classroom Python learning platform for 11–14-year-olds. Students write Python in a browser IDE, run it, and see output (terminal, charts, drawings, adventure scenes) in real time. Teachers manage accounts and monitor progress. Deployed on Fly.io (single machine, auto-stop when idle).

---

## Monorepo Layout (repo root)

```
artifacts/
  api-server/     Express 5 + WebSocket + node-pty backend; builds to dist/index.cjs
  pylearn/        React 19 + Vite frontend; served as static files by api-server
lib/
  api-spec/       openapi.yaml — source of truth for the API contract
  api-zod/        Zod schemas generated from api-spec (used by server)
  api-client-react/ TanStack Query hooks generated from api-spec (used by frontend)
  collab/         Shared editing of files: message types, browser session (DocSession), text merge (used by server and frontend)
  auth-web/       Auth utilities shared between server and frontend
  db/             Drizzle ORM schema + client (PostgreSQL)
  integrations/
    integrations-openai-ai-server/  AI provider abstraction (Anthropic + Google GenAI)
scripts/          fly-server.sh, local-server.sh, post-merge.sh
```

Build: `pnpm -r run build` — compiles all libs then artifacts. `api-server` bundles pylearn's Vite output into its dist and serves it.

---

## Backend (`artifacts/api-server/src/`)

**Entry:** `index.ts` → `app.ts` (Express app + route mounting)

**Routes:** `health`, `auth`, `users`, `files`, `ai`, `help`, `admin`, `adventure`, `programs`, `prompts`, `cheatsheets`

> The standalone `POST /api/execute` route (synchronous `python3 -c`, no resource limits) was **removed** — it was unused by the UI and a weaker parallel sandbox. All code execution goes through the WebSocket PTY path.

**Key lib files:**

| File | Role |
|------|------|
| `ptyManager.ts` | Spawns Python via node-pty inside a sandbox (see Security Notes → Python sandbox); strips `\x00PYLEARN_DISPLAY\x00` markers, emits `display-event`. Guarantees **exactly one** exit event per run and waits briefly after exit so the last output (tracebacks) is not lost. All limits are env-tunable (`PYLEARN_*`) |
| `display-protocol.ts` | Pure parser for the `\x00PYLEARN_DISPLAY\x00{json}\x00` marker stream (handles markers split across PTY chunks). Extracted from ptyManager so it is unit-tested |
| `websocket.ts` | WebSocket server; relays terminal I/O and display events browser ↔ PTY. Per-student output/display/exit events go **only to admins viewing that student's room** (`broadcastToAdminsViewing`). The message listener is attached **before** async auth (messages are buffered), so a Run clicked while reconnecting is not lost. Sends `run-state` on connect and `server-restarting` on shutdown. Limits: 2 MB `maxPayload`, per-socket message rate, students may only use their own room, output skipped when a socket's `bufferedAmount` > 1 MB, dead sockets terminated by a ping/pong check, a student's program is stopped 90 s after their last tab disconnects. See "Runs" below |
| `collab-hub.ts` / `collab.ts` | The shared text of every open file, see "Shared Editing". The hub has no DB or WebSocket code, so it is unit-tested; `collab.ts` connects it to the database |
| `wsState.ts` | In-memory map of active WebSocket connections per user |
| `auth.ts` | Session auth (DB-backed in `sessionsTable`) + Google OAuth (openid-client) + `LOCAL_AUTH` mode; `cleanupExpiredSessions()` runs hourly |
| `watchdog.ts` | Production only: a worker thread kills the server when its event loop has been stuck for about 30 s, so that Fly starts it again. Fly's health check alone never restarts a machine |
| `compressed-assets.ts` | Serves the built frontend gzipped, compressed once and kept in memory. Static files come before the session check, so the page loads without the database |
| `ai-config.ts` | Reads the one AI settings row (always id 1) |
| `safety.ts` | Pure input-sanitization helpers (`safeScriptFilename`, `isUnsafePathSegment`, `getSafeReturnTo`); unit-tested |
| `suggestion-apply.ts` | Pure AI-suggestion apply logic (`findMatch`, `applyChanges`); extracted from `routes/ai.ts` for testing |
| `adventureStorage.ts` | Adventure image assets stored on a Fly.io persistent volume at `/data/uploads` |
| `imageProcessing.ts` | Checks every uploaded picture and rewrites it as a small WebP (see File uploads below) |
| `middlewares/requireAdmin.ts` | Shared guard function used by all admin-only routes; returns 401/403 and false if not admin |

**Auth modes:**
- Production: Google OAuth (`GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` required), first user auto-promoted to admin/teacher. Once there is an admin, only admins and the addresses in `PYLEARN_TEACHER_EMAILS` (comma-separated) can sign in with Google.
- Sessions last 10.5 days. If the database cannot be asked, the API answers 503 and the browser tries again: that is never a logout. The Google token is refreshed in the background, and only `invalid_grant` ends the session.
- Dev: `LOCAL_AUTH=true` — auto-creates a local teacher account; visiting `/api/login` sets a session cookie. No credentials needed.

**Runs:** the browser gives every run an id, and all output, drawings and the exit carry it, so late messages of an older run are ignored. The server keeps a bounded history of the current run and replays it to a teacher who joins later. A second Run within 300 ms is ignored and the first one goes on. Drawings with the same id are merged when a connection is slow.

---

## Frontend (`artifacts/pylearn/src/`)

**Stack:** React 19, Vite, Monaco Editor, xterm.js, Tailwind CSS v4, Radix UI, TanStack Query, Zustand, Wouter

**Network/browser robustness:** Monaco is bundled locally (`src/lib/monaco-setup.ts`, core editor + Python only) instead of loading from cdn.jsdelivr.net, which school networks may block. `use-websocket.ts` reconnects with jitter, immediately on `online`/tab-visible, detects dead sockets by an unanswered ping (safe in throttled background tabs), and never queues `run-code`/`pty-input` while offline (the student gets a "no connection" message instead). `index.html` shows a German/English banner on browsers too old for Tailwind v4 (needs ~Chrome 111, Safari 16.4, Firefox 128).

**Small laptop screens:** the view adapts by itself, so nobody has to zoom out in the browser. (1) `index.css` scales the root font size with the window width (87.5% at 1280px, 100% from 1680px), and with it everything sized in rem. (2) `lib/fit-font.ts` picks the font size of the code editor (14 to 11px) and of the console (13 to 11px) so that the longest line fits its panel. (3) Code lines that are still too long wrap with a deep indent. While a student types, the editor font only shrinks, after a short pause; it grows again when another file is opened or the panel gets wider. Use rem, not px, for new UI sizes.

**Key areas:**
- `pages/StudentWorkspace.tsx` — main student view (editor + terminal + output panel); accepts optional `isTeacherDemo` prop which shows a "← Dashboard" back button
- `pages/AdminWorkspaceView.tsx` — teacher view of a student's workspace (read-only / co-edit). Layout mirrors `StudentWorkspace` (Files | Code | Output with collapsible console) so the teacher's "joint workspace" looks identical to what the student sees
- `pages/TeacherDemoWorkspace.tsx` — teacher's own coding workspace (see below)
- `components/workspace/OutputPanel.tsx` — universal output panel (see below)
- `hooks/use-display-events.ts` — subscribes to `display-event` WebSocket messages

---

## Shared Editing (co-edit)

Student and teacher edit **the same document**, not copies of it. Every open file is a [Yjs](https://docs.yjs.dev) document: each browser sends only its edits, edits from both sides are merged character by character, and nobody's typing is overwritten.

| Piece | Where |
|---|---|
| `CollabHub`: one document per open file, merges, forwards edits, saves (0.8 s after the last edit, at least every 2.5 s) | `api-server/src/lib/collab-hub.ts` |
| `DocSession`: one file in one browser, works offline, resends until confirmed | `lib/collab/src/session.ts` |
| `SharedFile`: binds a session to a Monaco model, keeps the cursor in place, stores a draft in `localStorage` until the edits are in the database | `pylearn/src/lib/shared-files.ts` |
| Message types (`doc-open`, `doc-state`, `doc-update`, `doc-ack`, `doc-saved`, `doc-error`, ...) | `lib/collab/src/protocol.ts` |

**Rules when changing code here:**

- **The server saves, browsers do not.** Never write `project_files.content` past the hub. Use `collab.write()` (reset and `PATCH /files/:id` do). Code that has to change the table directly calls `collab.flush(userId)` before and `collab.refresh(userId)` after, like `syncTeacherLibrary()`. After deleting a file call `collab.remove()`.
- **Reading:** the hub can be a moment ahead of the database. API answers use `withLiveText()`; the frontend uses `liveText[file.id] ?? file.content`.
- **One Monaco model per file**, owned by `SharedFile`. Do not pass `value` or `path` to `<Editor>`: replacing the whole text is what lost typing before.
- **Undo** is the session's own (`undoInActiveFile`), so it takes back only what this person typed. Monaco's undo would undo the other person's edits too.
- **An edit is safe only once it is in the database.** The server confirms edits before it saves them, and tells each browser in `doc-saved` which of its edits are saved (`n`). Until then the browser keeps a draft. Drafts expire (10 h) before the history does (12 h), because older ones could come back as new text. `forgetDrafts()` on logout deletes them.
- Monaco's `pasteAs` stays off: it cancels a paste when the text changes meanwhile, for example because the other person types.

**Reconnects and restarts:** on every connect the browser sends which edits it has (`doc-open`), gets the missing ones and sends its own. The document with its history is saved together with the text (table `file_sync_state`, created on first use), so after a deploy or a crash the same document goes on. The history is dropped after 12 hours. If a browser returns even later, texts are merged with `merge3()` instead.

**Teacher view:** it opens the file the student has in front of them (`active-file`, `student-file`) and follows it until the teacher picks another file or turns co-edit on. A dot in the file list marks the student's file. The "teacher is watching" notice comes from the number of connected teachers, so it also goes away when the teacher's tab closes.

---

## Teacher Workspace

The highlighted **"Teacher Workspace"** button at the end of the admin menu bar opens a full student coding experience for the teacher. It is a link to another page, not a tab.

**Flow:**
1. The button navigates to `/admin/demo-workspace` → `TeacherDemoWorkspace` page
2. The page calls `POST /api/admin/demo-workspace/setup` (admin session) — idempotent: creates the `teacher-demo` student account once, then issues a fresh `sid_student` session cookie on every call
3. After setup completes, renders `StudentWorkspace` with `isTeacherDemo=true` — full student UI, identical to what kids see
4. "← Dashboard" button in the header navigates back to `/admin`

**The `teacher-demo` account:**
- Fixed id: `teacher-demo`, display name: `Teacher`, role: `student`
- 999 AI credits (effectively unlimited for demos)
- Appears in the Students tab, but not in the assign menu (it gets the library by itself)
- Starter file: `demo.py`, only if the library is empty

**Library in the teacher workspace:** every setup call runs `syncTeacherLibrary()` (`lib/teacher-library.ts`, rules in `lib/library-sync.ts`), which copies all library programs and prompts into the account's files. The table `teacher_library_copies` remembers the library text each copy came from. Copies that still have that text follow library updates and deletions; copies the teacher edited or renamed and files the teacher created are never changed. A failed sync is logged and the workspace opens anyway. The sidebar groups the files (own, to show, library; "to show" means `teacher_only` library programs and files with a `zeigen_`/`show_` prefix that are not in the library), has a search field for file names (all typed words must occur; case, umlauts and `_` do not matter) and offers "reset to the original" for changed library files (`/teacher-workspace/*` endpoints, only for the `teacher-demo` account).

**Hiding the file list:** a header button removes the sidebar (files, prompts, images) while the teacher shares the screen. The setting and the last open file are kept in `localStorage`, so a reload neither shows the list nor opens another program. Students do not have the button.

**Session type switching:** `TeacherDemoWorkspace` calls `setSessionType('admin')` for the setup fetch, then `StudentWorkspace` calls `setSessionType('student')` — all subsequent API calls use the `sid_student` cookie and operate as the `teacher-demo` user. `setSessionType` now also notifies the WebSocket layer (`onSessionTypeChange`), which drops and reopens the socket so it **re-authenticates as the new identity** (the socket previously stayed authenticated as the original `admin` connection). The drop is deferred to a macrotask so it never runs during React render.

**Source:** `pages/TeacherDemoWorkspace.tsx`, `routes/admin.ts` (`POST /admin/demo-workspace/setup`)

---

## Display Protocol (stdout → browser)

Python code emits rich output by printing a null-byte-delimited marker:

```
\x00PYLEARN_DISPLAY\x00{"mime":"...","data":...}\x00
```

**Flow:**
1. Python writes marker to stdout
2. `ptyManager.ts` runs the chunk through `display-protocol.ts` (`parseDisplayChunk`), which strips the marker from terminal output and parses the JSON
3. Server emits `{ type: 'display-event', userId, event: DisplayMessage }` over WebSocket
4. `use-display-events` hook receives it
5. `OutputPanel` dispatches to the correct renderer by MIME type

**Latency budget per display event:**
Local: ~20 ms overhead (PTY + WebSocket + React + rAF). Cloud (Fly.io): +50–150 ms network.
This is fine for discrete story-beat transitions. It makes rapid animation loops (`move_sprite` in a tight loop) visually jumpy, especially on cloud. The planned `animation` MIME type will solve this by running the animation entirely client-side from a single event.

**MIME types → renderers (all in `OutputPanel.tsx`):**

| MIME | Renderer | Notes |
|------|----------|-------|
| `application/vnd.plotly+json` | `PlotlyRenderer` | Uses `plotly.js-basic-dist-min` |
| `application/vnd.pylearn.canvas+json` | `CanvasRenderer` | Turtle drawing via command list |
| `application/vnd.pylearn.scene+json` | `SceneRenderer` | Adventure visual-novel scenes; virtual 500×500 coordinate space scaled to panel |
| `application/vnd.pylearn.animation+json` | *(planned)* | Client-side animation loop — send full path once, animate locally without per-frame WebSocket round-trips |
| `image/png` / `image/jpeg` / etc. | inline `<img>` | base64-encoded |
| `text/html` | `<iframe srcDoc sandbox="">` | Opaque origin, scripts disabled — student-emitted HTML is untrusted (also renders in the teacher's monitor view) |
| `text/plain` | `<pre>` | fallback |

---

## Python Library (`artifacts/api-server/src/python-modules/pylearn.py`)

Single file on PYTHONPATH. No dependencies beyond stdlib. `show()` renders any object with a `to_plotly_json()` method (duck-typing) — the built-in `pylearn.Figure` chart builder implements this, so charts need no third-party package. (Real Plotly/Pandas objects would also work via the same hook, but those packages are **not** installed.)

Full API reference: **`knowledge/pylearn-library.md`**.

`api-server/src/lib/pylearn-ref.ts` is the machine-readable version — auto-injected into the AI prompt of every mode (chat, suggestion, agent) and shown in the admin Library tab. Keep it in sync with `pylearn.py` whenever functions are added or changed: `pylearn-ref.test.ts` fails when a public command is missing from it or when it shows a command that does not exist.

---

## AI Assistant (`routes/ai.ts`)

Three modes (levels), configured by teacher in Admin → AI Settings. The prompt is built in `lib/ai-prompt.ts`:
teacher prompt (editable) + PyLearn reference + fixed ground rules + fixed level rules (+ change format in agent mode).
The provider call lives in `lib/ai-provider.ts`. OpenAI model: `gpt-5.4-mini` (`MODELS` in `ai-provider.ts`, override with `PYLEARN_OPENAI_MODEL`).

| Mode | Level rule (fixed) | Code changes | Credits |
|------|-------------|-------------|---------|
| `chat` | Explains commands, at most 1–2 single lines of code, never a program; honest that an AI is not a program | None | Yes (students) |
| `suggestion` | Hints, one snippet of up to 5 lines, never the whole program | None (hints only) | Yes (students) |
| `agent` | Proposes a change to the file and explains it | Yes — diff UI | Yes (students) |

The current file is sent inside the last user message (not as an extra system message, which Anthropic and Gemini dropped).
`pnpm --filter @workspace/api-server ai-eval` checks the real AI against 18 classroom scenarios (see `docs/test-scenarios.md`).

**Daily privacy check:** before a student's first AI contact of the day, `StudentWorkspace` shows the `AiPrivacyCheck` window over the still visible workspace (three rules plus an optional three-card quiz). It appears when the teacher switches from off to an AI mode, or when a workspace opens with an AI mode already set. It never appears while the mode is `off`. When due, it replaces the "AI mode changed" notice. `use-daily-ai-privacy-check.ts` stores the day per user in `localStorage`, so another browser shows it again.

**Agent diff pipeline:**
1. AI returns `---SUGGESTION---` JSON block with a `changes` array of `{old_text, new_text}` pairs
2. Server runs `applyChanges()`: each `old_text` must match **exactly once** in the current file — missing or ambiguous = error shown in chat, no apply button
3. Resulting full `newContent` sent to client as a `suggestion` SSE event
4. `DiffView` computes LCS diff (old file vs new file), collapses unchanged runs to `··· N lines ···`
5. Student accepts → `AiPanel` merges the change into the file the question was about (`merge3()`, so typing since then stays) and applies it like own typing: everyone sees it, and Undo takes it back

**Fallback chain** (in order of safety):
1. `---SUGGESTION---` with `changes` array → validated (preferred)
2. `---SUGGESTION---` with `newContent` (full file) → no validation, accepted as-is
3. Single ` ```suggestion ``` ` fence → same parsing as above

A plain ` ```python ``` ` block is only an example and never offered as a change. An empty `old_text` is refused, and an answer that hit the length limit is reported as an error instead of being used.

**History sanitization:** `---SUGGESTION---` markers are stripped from conversation history server-side before each AI call to prevent format confusion across turns.

Key files: `routes/ai.ts`, `components/workspace/AiPanel.tsx`, `hooks/use-chat-stream.ts`, `components/ui/diff-view.tsx`.

---

## Internationalisation (i18n)

**Source:** `artifacts/pylearn/src/lib/i18n.ts`

A zero-dependency, lightweight i18n layer — no external library.

**Language:** German for everyone, whatever the browser is set to. A build with `VITE_PYLEARN_LANG=en` is English.

**API:** `useTranslation()` returns `{ t, lang }`; `t` can also be imported directly in hooks and socket handlers. `timeAgo(date)` gives localized relative times.
- `t(key, vars?)` — resolves dot-notation keys (e.g. `'landing.badge'`, `'common.cancel'`), interpolates `{{var}}` placeholders, falls back to English if a German key is missing.
- `lang` — `'en'` | `'de'`, useful for conditional rendering.

**Translation key sections:** `common`, `landing`, `admin`, `workspace`, `admin_workspace`, `ai_panel`, `ai_chat`, `sidebar`, `not_found`.

**Covered pages/components:** Landing, AdminDashboard, StudentWorkspace, AdminWorkspaceView, AiPanel, AiChatPanel, Sidebar, NotFound.

**Not translated (intentional):** cheat-sheet content, prompt templates, student program content — these are teacher-authored materials, not UI strings.

---

## Student Groups & Login Cards

`POST /api/admin/student-groups` (`name`, `count` 1–40, `aiCredits` 0–100, default 10) creates all accounts of a group in one transaction, with generated login names (`lib/login-names.ts`: simple lowercase German nouns, one syllable first, no umlauts, unique across all accounts) and PINs. An advisory lock plus a case-insensitive name check (409) keeps a double click from creating the group twice.

A group is only the nullable column `student_accounts.group_name`; there is no group table. Accounts created one by one have `null` and appear under "Without a group".

The PDF is built in the browser (`pylearn/src/lib/login-cards-pdf.ts`, `pdf-lib`, loaded on demand): 15 cards per A4 page with address, name and PIN, then the teacher's list with an empty column for the real name. **Real names are written on paper only and never stored.** The address on the cards is the host the teacher has open (`window.location.host`), so print them from the production site. The German UI and the cards call the PIN "Geheimcode".

Programs and prompts are assigned through the same `components/admin/AssignMenu.tsx`: whole class, one group or one student. Prompts are stored as `.prompt` files; they never open in the editor and do not count as a student's first program.

**AI credits for many accounts:** `PATCH /api/admin/student-credits` (`scope` `group` or `all`, `aiCredits` 0–100) sets the same number for a whole group or the whole class in one statement, never for the `teacher-demo` account. It sets, it does not add, so repeated clicks cannot pile up credits. The 0–100 range also applies to the single-student endpoint. Both send `credits-changed` over the WebSocket, so a chat input that was locked at 0 credits opens again without a reload.

---

## Program Templates & Assignment

Teachers manage reusable starter programs in the admin **Programs** menu. These are rows in `programTemplatesTable` (`lib/db/src/schema/programs.ts`), CRUD'd via `routes/programs.ts` (`GET/POST/PUT/DELETE /api/admin/programs`). A program with `teacher_only` set is for the teacher to show: it appears under "To show" in the teacher workspace, the assign endpoint refuses it with 403, and it is never used as a starter program. Setting the mark does not take away copies students already have.

**Assignment is a snapshot copy, not a live link.** When a program is given to a student, its `content` is copied **by value** into a new `filesTable` row for that student. There is **no foreign key** from the student's file back to the template — once copied, the two are fully independent:

- Editing a template later in the Programs library does **not** change any already-assigned student file.
- A student editing their copy does **not** affect the template or any other student's copy.
- Re-assigning a program is safe: a student who already has a file with that name is skipped (`assignFileOnce`), so their edits are never overwritten and no duplicate appears.

This is intentional/confirmed behaviour (verified 2026-06-13), not an oversight. A "live template" model (resolve content by template id at read-time, copy-on-write on edit) would be a larger change — not currently implemented.

**Two ways content reaches a student:**

1. **Explicit assign** — `POST /api/admin/programs/:id/assign`, one request per student. In `AssignMenu.tsx` the teacher picks the whole class, a group or one student. A student who already has a file with that name keeps their own version. Inserts a `filesTable` row with the template's `filename` + `content`.
2. **Default program on first login** — handled in `routes/auth.ts`:
   - On **teacher/admin login** (`upsertUser`, the shared chokepoint for local + Google OAuth + mobile auth), `ensureDefaultProgram()` seeds `hello_world.py` only if the Programs library is **empty**. A library with its own programs is left alone.
   - On a **student's first login** (`/auth/student-login`, when the student has zero files), `findStarterProgram()` picks their first file: `hello_world.py` if the library has it, otherwise the first program by filename (so `01_...py` in a numbered course).
   - Constants `DEFAULT_PROGRAM_FILENAME` / `DEFAULT_PROGRAM_CONTENT` in `auth.ts` define the default. (This replaced an older hardcoded `my_adventure.py` adventure-script starter.)

There is also a separate teacher-authored `demo_adventure.py` template that ships as sample content — unrelated to the default-program logic above.

---

## Database

Drizzle ORM + PostgreSQL. Schema in `lib/db/src/`. Push schema: `pnpm --filter @workspace/db run push`.

---

## Testing

Unit tests use Node's built-in test runner via the existing `tsx` dep — **no vitest/jest**.

```bash
pnpm --filter @workspace/api-server test   # node --import tsx --test src/lib/*.test.ts
```

Pure logic is deliberately factored into dependency-free modules so tests need no DB/SDK/native deps:
- `lib/safety.ts` → `safety.test.ts` (filename / path-segment / redirect sanitization)
- `lib/display-protocol.ts` → `display-protocol.test.ts` (marker parsing, incl. split-across-chunks + malformed JSON)
- `lib/suggestion-apply.ts` → `suggestion-apply.test.ts` (AI suggestion match/apply)
- `lib/ai-prompt.ts` → `ai-prompt.test.ts` (every mode gets the reference, the ground rules and only its own level)
- `lib/collab-hub.ts` and `lib/collab` → `collab-hub.test.ts` — three people type while connections drop, pages reload and the server restarts or crashes, with random timing. Every word must exist exactly once everywhere. `PYLEARN_FUZZ=1000` runs more rounds (default 40)
- `lib/pylearn-ref.ts` → `pylearn-ref.test.ts` (reference and `pylearn.py` in step, examples run)
- `lib/ptyManager.ts` → `ptyManager.guard.test.ts` — runs **real Python** misbehaving like students (infinite loop, memory/fork bomb, print/display flood, unterminated marker, disk fill, secrets, background children, Run mashing, fd leak). Needs `python3`; sandbox-only cases run when tests run as root.

**A lesson's odd clicks in a real browser:** `artifacts/api-server/e2e/lesson-clicks.cjs`, see `docs/test-scenarios.md`. Run it after changes to login, Run/Stop, the console, help or the AI panel.

**Co-editing in real browsers:** `artifacts/api-server/e2e/co-edit.cjs`, see `docs/test-scenarios.md`. Run it after every change to the editor, the WebSocket or how files are saved.

**Chaos class (load test):** `pnpm --filter @workspace/api-server chaos -- --minutes 5 --server-pid <pid>` runs a full class of bot students (20 by default: good kids, loopers, button mashers, bad Wi-Fi, hackers, AI hammerer) plus a measured canary against a server started with `LOCAL_AUTH=true`, and prints a pass/fail table. It refuses `*.fly.dev`. Use `--no-hackers` against a server without the sandbox. 2026-12-15 result on a 4-core box: new code 10/10 pass; previous `main` had canary Run p95 3.5 s and lost 6 of 8 Run clicks after reconnect.

> The repo-wide `tsc` typecheck currently has **pre-existing** errors unrelated to these (missing `cheatSheetsTable` export, the `integrations-openai` lib, Express handler `any`s). The real compile gates are the esbuild (api-server) and Vite (pylearn) builds run by `scripts/local-server.sh`.

---

## Security Notes

- **CORS:** locked to `APP_URL` env var (`http://localhost:8080` fallback in dev). Set `APP_URL=https://your-app.fly.dev` in Fly secrets.
- **Python sandbox (`ptyManager.ts`):**
  - When the server runs as root on Linux (the Fly container), each run gets its **own unprivileged uid** from a pool (20000+) via `setpriv --clear-groups --no-new-privs`. Student code cannot read server files or `/proc/1/environ`, cannot signal Node or classmates' programs, and on stop/exit **everything the uid started is killed** (`kill -9 -1` run as that uid). Locally (not root / macOS) runs keep the dev's uid but get all other limits.
  - Environment is an **allowlist** (PATH, HOME, LANG, TERM, PYTHON*): server secrets are never visible to `os.environ`.
  - Programs have no network (`unshare --net`) where the kernel allows it. The server checks that once at start.
  - Inherited file descriptors above 2 are closed before `exec`: node-pty otherwise leaks other students' pty masters into the child. (No redirection on that bash loop, or stderr/tracebacks get lost.)
  - ulimits: CPU 15 s (soft limit, hard limit 2 s later: with equal limits the kernel sends SIGKILL and the student reads the memory message), virtual memory 400 MB, file size 20 MB, 256 open files, 32 processes (per-run uid only), no core files; `oom_score_adj=1000` for Python, `-500` for Node; `nice -n 10`.
  - Run limits: idle 10 min (long on purpose: `input()` / adventure reading), wall clock 30 min, terminal output 2 MB, display output 20 MB / 20,000 events, single unterminated marker 8 MB, 40 concurrent runs, Run ignored within 300 ms of the previous one.
  - A sweep every 60 s deletes files sandbox uids left in /tmp, /var/tmp, /dev/shm. `UPLOAD_BASE` is chmod 700. Run-code filenames are sanitized (`safeScriptFilename`).
- **File uploads:** pictures for adventures may have up to 25 MB and wait in a private temp folder until `imageProcessing.ts` has converted them. The file's content decides, never its extension. Everything is decoded and stored as WebP: stills at most 1920x1080, animations at most 640 px, 150 frames and about 3 MB. Orientation is applied, EXIF (location) is dropped. Not a picture, SVG/HEIC/BMP/TIFF, damaged files and pictures above 110 megapixels are refused with a `code` the browser translates.
  - One picture is converted at a time for the whole server: decoding costs memory and CPU that student programs share. In parallel, a class uploading 256-megapixel PNGs took the server to 840 MB; now it stays around 200 to 250 MB.
  - At most 30 pictures per account. The same name replaces the old picture. Names become code-friendly (`Süßer Drache (1).png` is `Suesser_Drache_1`), and `scene()` / `show_sprite()` apply the same rule (`imageCodeName`, in `imageProcessing.ts` and the frontend's `lib/image-names.ts`), so the original name works too.
  - **Shared pictures** ("Bilder für alle", at most 100) are in `UPLOAD_BASE/_shared`. Only admins upload and delete (`/api/adventure/shared-images`, from the teacher workspace, several files at once). `GET /api/adventure/images` returns the account's own pictures first and then the shared ones (`shared: true`), and `findImage` takes the first match: a program uses shared pictures by name without copying, and an own picture with the same name wins. A change sends `images-changed` to all students. Shared pictures are not copied into the folder of a running program.
  - Deleting a student deletes the pictures. `userId` path segments are validated (`isUnsafePathSegment`) on image fetch routes.
- **Untrusted student output:** students can emit display events by printing the marker; the `text/html` renderer uses `srcDoc` + empty `sandbox` (no scripts, opaque origin).
- **AI keys:** a key belongs to one provider. A key typed into the dashboard lives in the memory of the server and is gone after a restart (the settings then show it as missing). Keys that must last belong into the Fly secrets.
- **AI credits:** decremented atomically (`ai_credits - 1` guarded by `> 0`), not charged when the provider key is missing, refunded on failure, and streaming stops if the student disconnects.
- **Startup validation:** server exits immediately if `DATABASE_URL`, `GOOGLE_CLIENT_ID`, or `GOOGLE_CLIENT_SECRET` are missing (Google vars skipped when `LOCAL_AUTH=true`).
- **Admin guard:** all admin routes go through `requireAdmin()` in `middlewares/requireAdmin.ts`.
- **Student PINs:** stored in **two** columns — `studentAccountsTable.pinHash` (bcrypt, used by `student-login` for verification) and `studentAccountsTable.pinPlain` (plaintext, intentional — so the teacher can hand out / recover PINs). The plaintext PIN is returned in the student list and creation responses but **not** in update/patch responses. (Login verifies against `pinHash`, not `pinPlain`.)

---

## Deployment (Fly.io)

- App: `fly deploy` from `src/` (uses `src/Dockerfile` + `src/fly.toml`)
- DB: Fly Postgres (`pylearn-db`, machine `286d552a530328`) attached via `DATABASE_URL`; configured with **autostart=true / autostop=true** — wakes automatically when the app receives traffic, sleeps when idle. No manual DB start needed before deploys.
- Volume: `pylearn_data` mounted at `/data` for adventure image uploads
- VM: `performance-1x` (dedicated CPU), 2 GB, 512 MB swap. Shared CPUs get only 6.25% per vCPU baseline and ~5 s burst after scale-to-zero, which a full class running loops can exhaust. The machine stops when idle, so it is billed mainly during lessons.
- `kill_signal = SIGTERM` (10 s): the server tells browsers "restarting" and stops programs cleanly. Health check on `/api/healthz`. `tini` is PID 1 in the image to reap zombie processes.
- `fly logs` shows `[health] event loop lag ...` lines when the server gets sluggish (p99 > 200 ms per minute).
- Secrets: `SESSION_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_URL`
- Local dev: see "Local development" in `CLAUDE.md` (`pnpm --filter @workspace/api-server dev` plus `pnpm --filter @workspace/pylearn dev`, with Vite proxying `/api`)
