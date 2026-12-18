# PyLearn: working on this repo

PyLearn is a classroom Python IDE for kids aged 11 to 14. Development runs **natively on a Linux dev machine** (no dev container, nothing under `/workspace`).

## Session start

1. Read `requirements.md` (what is being built and its status).
2. Read `knowledge/architecture.md` and `knowledge/pylearn-library.md`.
3. Skim `skills/` for the task at hand (deploys: `skills/fly-deployment.md`).

## Environments

| | Where | Purpose |
|---|---|---|
| **Test** | the local dev machine (a checkout of this repo) | Develop and test locally |
| **Production** | Fly.io app `pylearn` (`https://pylearn.fly.dev`) | Used in class |

- **A push to `main` deploys to Fly.io immediately** (GitHub Actions `deploy.yml`). Always work on a branch and open a PR. Merging the PR is the deploy.
- Testing on Fly.io before a lesson is fine. Students only use the app during lessons.
- There is no separate staging server.

## Local development

```bash
pnpm install                                  # pnpm only, never npm/yarn
pnpm --filter @workspace/api-server dev       # API + WebSocket on :8080, reads .env.local
pnpm --filter @workspace/pylearn dev          # Vite on :5173, proxies /api to :8080
```

- Open `http://localhost:5173/api/login` to sign in as the local teacher (`LOCAL_AUTH=true`, no password).
- Local DB: a `pylearn` database on the dev machine's Postgres (unix socket, your login user). `.env.local` (gitignored) holds `DATABASE_URL`, `PORT`, `LOCAL_AUTH`, `FLY_API_TOKEN`.
- Schema changes: edit `lib/db/src/schema`, then `pnpm --filter @workspace/db run push` (never `push-force`).
- API contract: edit `lib/api-spec/openapi.yaml`, then `pnpm --filter @workspace/api-spec codegen`. Never hand-edit generated files.
- Fly CLI: `~/.fly/bin/flyctl` with `FLY_API_TOKEN` from `.env.local`.

## Before every PR

```bash
pnpm run typecheck
pnpm --filter @workspace/api-server test
```

For changes to running code, terminals, WebSockets or AI: also start the app locally and try it in the browser, and run the relevant scenarios from `docs/test-scenarios.md` (chaos class, old laptop, server restart).

## Standing approvals (auto mode)

Claude may do these without asking first:

- Create branches, commit, push **feature branches**, open PRs and update them.
- Run typecheck, tests, builds, and the local dev servers. Install dependencies with pnpm.
- Read and write the **local** database and push the schema to it.
- Read-only access to production on Fly.io: `fly logs`, `fly status`, and `SELECT` queries on `pylearn-db`.
- Edit `knowledge/`, `skills/`, `requirements.md` and this file to keep them current.
- **Merge a PR** (= deploy) when typecheck, tests, a code review and the functional tests in `docs/test-scenarios.md` are green, and no lesson is running. Watch the deploy afterwards and check that the app answers.

Claude asks the maintainer first for:

- Merging anything that is not fully green, or anything that costs money (for example a bigger Fly VM).
- Any write to production: `fly deploy`, `fly secrets`, `fly machine` changes, or any DB change on Fly.io.
- Deleting data or files outside the repo.

Never: push to `main`, force-push, `git reset --hard`, or `drizzle-kit push --force`. `.claude/settings.json` enforces most of this, and GitHub branch protection does the rest.

## Teaching rules

- Students never start from a blank editor.
- The AI explains rather than solves.
- Robustness beats features: a whole class uses it at once, so favor error handling, reconnects and resource limits.

## GitNexus

The section below applies when the GitNexus MCP tools are available. If they are not, fall back to grep and reading the code, and state the blast radius yourself before editing shared code.

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **pylearn** (2074 symbols, 3369 relationships, 101 execution flows). Use the GitNexus MCP tools to understand code, assess impact, and navigate safely.

> If any GitNexus tool warns the index is stale, run `npx gitnexus analyze` in terminal first.

## Always Do

- **MUST run impact analysis before editing any symbol.** Before modifying a function, class, or method, run `gitnexus_impact({target: "symbolName", direction: "upstream"})` and report the blast radius (direct callers, affected processes, risk level) to the user.
- **MUST run `gitnexus_detect_changes()` before committing** to verify your changes only affect expected symbols and execution flows.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk before proceeding with edits.
- When exploring unfamiliar code, use `gitnexus_query({query: "concept"})` to find execution flows instead of grepping. It returns process-grouped results ranked by relevance.
- When you need full context on a specific symbol — callers, callees, which execution flows it participates in — use `gitnexus_context({name: "symbolName"})`.

## Never Do

- NEVER edit a function, class, or method without first running `gitnexus_impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis.
- NEVER rename symbols with find-and-replace — use `gitnexus_rename` which understands the call graph.
- NEVER commit changes without running `gitnexus_detect_changes()` to check affected scope.

## Resources

| Resource | Use for |
|----------|---------|
| `gitnexus://repo/pylearn/context` | Codebase overview, check index freshness |
| `gitnexus://repo/pylearn/clusters` | All functional areas |
| `gitnexus://repo/pylearn/processes` | All execution flows |
| `gitnexus://repo/pylearn/process/{name}` | Step-by-step execution trace |

## CLI

| Task | Read this skill file |
|------|---------------------|
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->
