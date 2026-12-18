---
name: project-setup
description: Working conventions for this project — folder structure, knowledge flow, and development workflow
---

# Project Setup

## 1. Folder Structure

The git repo (`~/Projects/ClaudeCode/junior-uni/src` on donald) is the project root:

```
src/
├── CLAUDE.md        # Session start, environments, standing approvals
├── VISION.md        # What matters and what doesn't
├── requirements.md  # Functional specification and feature status
├── knowledge/       # Curated learned notes: confirmed working config derived from docs + experiment
├── skills/          # Reusable Claude skills (this file lives here)
├── artifacts/       # api-server, pylearn (frontend)
└── lib/             # Shared libraries
```

`external-docs/` (raw reference material, read-only) lives one level up in `junior-uni/`, outside git.

Create any missing folders. Do not create a README in `docs/` or `knowledge/` — the files are self-describing.

---

## 2. Knowledge Flow

This is the rule for where project knowledge lives:

```
external-docs/  →  knowledge/           →  memory.md  +  auto-memory (~/.claude/projects/)
(reference)        (confirmed config)      (thin pointers)  (cross-session facts)
```

### external-docs/
- Drop zone for external material: API docs, reference markdown, vendor docs
- Never edit these files
- When the user adds a file here, analyse it and create or update the corresponding `knowledge/` file

### knowledge/
- Single source of truth for confirmed, component-level facts
- Knowledge learned from working on this project, mistakes made and how they were fixed

### memory.md
- Stays concise: pointers to `knowledge/` files + project-level gotchas
- Never duplicate detail that belongs in `knowledge/`

### auto-memory (`~/.claude/projects/`)
- Managed automatically by Claude's memory system across sessions
- Stores user preferences, feedback, and project context that doesn't belong in the codebase
- Do not duplicate here what already lives in `knowledge/`

---

## 3. Analysing a New Doc

When the user adds a file to `external-docs/`:

1. Read it fully
2. Extract: key concepts, configuration, API details, any quirks or caveats
3. Create `knowledge/<topic>.md` with structured notes
4. Mark unconfirmed values clearly: `# unconfirmed — from docs`
5. Tell the user what was captured and what needs validation

---

## 4. Local Environment (donald)

Development runs natively on donald (Ubuntu, no container). The commands are in `CLAUDE.md` under "Local dev on donald". One-time setup, already done on 2026-12-18:

- Node 22 via nvm, pnpm 10. Run `pnpm install` from the repo root.
- Postgres runs as a system service. Create the local DB as the login user: `createdb pylearn`, then `pnpm --filter @workspace/db run push` with `DATABASE_URL=postgresql:///pylearn?host=/var/run/postgresql`.
- `.env.local` (gitignored, repo root) needs `DATABASE_URL`, `PORT=8080`, `LOCAL_AUTH=true`, plus `FLY_API_TOKEN` and `AI_INTEGRATIONS_OPENAI_API_KEY`. The api-server dev script loads it with `tsx --env-file`.
- Example programs: copied from production `program_templates` into the local DB (read-only on Fly). See `skills/fly-deployment.md`.

---

## 5. Write-Back Rule

At the end of any session where behaviour was confirmed experimentally:
1. Update the relevant `knowledge/` file with the confirmed values
2. Trim any duplicate detail from `memory.md` — keep only the pointer and project-level gotchas
3. Save user preferences and non-code facts to auto-memory (`~/.claude/projects/`) — not to `knowledge/`
