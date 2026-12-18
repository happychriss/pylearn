# PyLearn: vision (draft, needs Chriss's approval)

## What PyLearn is for

Kids aged 11 to 14 learn Python in class, in the browser, without installing anything. A teacher runs the lesson and sees every student's workspace.

## Rules that are never broken

1. **No blank editor.** Every student starts from a template, an example or a task, never from an empty file.
2. **The AI explains; it does not solve.** It asks questions, points at the problem and explains concepts. It does not hand over finished solutions.
3. **Student code is never lost.** Saving, reconnecting and restarting a machine must not destroy work.

## What "good" means here

- **Robust for a whole class:** 15 to 20 students at the same time, all pressing Run in the same minute. Stability, error handling, reconnects and resource limits come before new features.
- **No runaway programs:** infinite loops, huge outputs and forgotten programs are stopped by CPU and time limits and cleaned up.
- **Fast enough at the start of a lesson:** the first login after idle time must work, even while the database is waking up.
- **Simple for the teacher:** create accounts, watch workspaces, help, without a manual.

## Not a goal

- No general-purpose IDE, no multi-language support, no app store.
- No complex infrastructure: one Fly.io app, one database, one development machine (donald).

## Environments

- **donald** is the test environment, **Fly.io** is production.
- Testing on Fly.io before a lesson is fine, because students only use the app during lessons.
- Merging to `main` deploys immediately, so every change goes through a PR.
