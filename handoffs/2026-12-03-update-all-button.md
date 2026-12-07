# Update all button (fetch, pull, fix conflicts, commit, push)

## Task
One "Update all" button in the Projects table that, for every project shown, does: commit local work, fetch, pull (rebase onto upstream), fix conflicts, push.

## Status
- In progress: new git op `all` (`updateAll` in `src/projectsync.ts`), wired through `src/projectstatus.ts`, then the UI button in `ui/views/projects/table.js` and `bulk.js`.

## Key decisions
- Local work is committed first (secret scan, same as the merge flow) so the rebase has a clean tree; the user's order was fetch/pull/fix/commit/push but a dirty tree blocks a rebase.
- Conflicts: local commits are saved on an `autobots/saved-*` branch, the branch is reset to the remote, and a task is queued to reapply them (existing `fix` path). `all` always uses it, regardless of the "fix conflicts" checkbox, because the button promises to fix conflicts.
- Never forces a push. The old "Update all" (switch to main) stays available as "Update to main" on ticked rows.

## Files touched
- src/projectsync.ts, src/projectstatus.ts, ui/views/projects/table.js, ui/views/projects/bulk.js, test/project-sync.test.ts

## Next steps
- Run `npm test`, `npm run typecheck`.

## Open questions / blockers
- None.
