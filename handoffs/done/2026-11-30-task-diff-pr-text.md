---
status: done
completed: 2026-12-01T04:41:21Z
---

# Task diff review and generated PR text

## Task
Add two features for a task's delivered work (a task runs in an isolated branch `autobots/<id>` or the attempt's branch, see `src/merge.ts`, `src/runner.ts`, `src/types.ts`), modelled on T3 Code:
1. Diff review: `GET /api/tasks/:id/diff` returns per-file diff of the task branch against its base (path, status, additions, deletions, size-capped unified patch). Shown inline on the task detail (collapsible per file, +/- colouring).
2. Generated PR text: `POST /api/tasks/:id/pr-text` returns `{title, body}` drafted from the task request, diff stat and truncated diff via the provider Registry (pattern from `src/commitmsg.ts`). Button "Draft PR text" with copy buttons.

No branch/diff must return an empty result, not an error. Tests must not call real providers. Document in `docs/cli-and-api.md`.

## Status
- [x] Read commitmsg.ts, routes/tasks.ts, routes/core.ts, merge.ts, ui/panels/drawer.js (the task detail), types.ts
- [x] src/taskdiff.ts
- [x] src/prtext.ts
- [x] src/routes/tasks.ts endpoints (GET diff, POST pr-text)
- [x] ui/views/task-diff.js + wiring in ui/panels/drawer.js (Changes fold, loads when opened)
- [x] docs/cli-and-api.md
- [x] test/taskdiff.test.ts, test/prtext.test.ts (23 pass with commitmsg tests)
- [x] npm run typecheck: server clean; UI has a pre-existing error in ui/views/providers-overview.js (not touched here)
- [ ] Browser check of the drawer UI not done

## Key decisions
- The task detail is `ui/panels/drawer.js` (`renderDrawer`), not `ui/views/tasks.js` (which only renders the list). The rendering lives in a new `ui/views/task-diff.js`, imported by the drawer.
- Diff uses three-dot `base...branch` with `--no-renames`, read-only (no checkout). Base is `origin/<default>` when the repo has an origin, else the local default branch.
- Diff is fetched only while the "Changes" fold is open, cached per task by `updated`.
- PR body gets the `Autobots-Task: <id>` marker appended if the model omits it, since autobots uses that marker to recognise the task.

## Files touched
- Created: `src/taskdiff.ts`, `src/prtext.ts`, `ui/views/task-diff.js`, `test/taskdiff.test.ts`, `test/prtext.test.ts`, this handoff
- Modified: `src/routes/tasks.ts` (two routes), `ui/panels/drawer.js` (Changes fold), `docs/cli-and-api.md` (two rows)
- Not touched: any other file in the working tree's pre-existing changes

## Next steps
- Finish the items above, then run `npm run typecheck` and `node --test test/taskdiff.test.ts test/prtext.test.ts`.

## Open questions / blockers
- None so far.
