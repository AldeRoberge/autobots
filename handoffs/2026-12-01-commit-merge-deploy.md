# Commit, merge, deploy (2026-12-01)

## Task
User asked: "commit all, merge all, deploy". Interpreted as: commit the working tree on `main`, merge `origin/main` (4 commits ahead of local), push, and deploy the hosted dashboard worker via `scripts/deploy-worker.ps1`. The ~60 stale remote feature branches are NOT merged (no sensible way to merge them all; most are already merged or superseded).

## Status
- [ ] Commit working tree
- [ ] Merge origin/main
- [ ] Typecheck/tests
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
