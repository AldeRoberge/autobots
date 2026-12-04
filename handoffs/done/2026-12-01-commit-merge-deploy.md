---
status: done
completed: 2026-12-01T13:01:56Z
---

# Commit, merge, deploy (2026-12-01)

## Task
User asked: "commit all, merge all, deploy". Interpreted as: commit the working tree on `main`, merge `origin/main` (4 commits ahead of local), push, and deploy the hosted dashboard worker via `scripts/deploy-worker.ps1`. The ~60 stale remote feature branches are NOT merged (no sensible way to merge them all; most are already merged or superseded).

## Status
- [x] Commit working tree (conflict markers had been committed; resolved in follow-up commit)
- [x] Merge origin/main (conflicts in configuration.md, builtin.ts, app.css, ide.js; IDE took local side, duplicate ollama provider removed)
- [x] Typecheck/tests (598 pass)
- [ ] Push
- [ ] Deploy worker

## Key decisions
- "merge all" limited to origin/main; stale branches left alone.

## Files touched
All pending working-tree changes (src/, ui/, docs/, test/, handoffs/).

## Next steps
Update this file with the outcome of each step.

## Open questions / blockers
None yet.
