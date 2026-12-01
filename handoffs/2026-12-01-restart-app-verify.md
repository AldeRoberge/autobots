# Restart the app and verify it works

## Task
Restart the autobots app (runner + dashboard on http://127.0.0.1:4790) after the recent merge with origin/main, and confirm it works end to end.

## Status
- Done: repo state checked. `main` is clean at 346e297 (merge of origin/main; contains the earlier merge commits 34ef740 and e968a0f).
- In progress: stopping any old instance on port 4790 and starting the app fresh.
- Remaining: verify API, UI and doctor; run lint, typecheck, tests; update this file.

## Key decisions
- Start the app with `npm run up` (runs `node src/cli.ts up`), as documented in the README.
- The merge's test suite exits 1 on Windows because of an EPERM temp-folder cleanup in the "per-project switches" suite. Its 13 tests pass. Not yet fixed.

## Files touched
- handoffs/2026-12-01-restart-app-verify.md (this file, created)

## Next steps
1. Confirm nothing is listening on 4790; stop the old process if there is one.
2. Start `npm run up` in the background; confirm it logs the URL.
3. `curl` `/api/state` and `/api/summary`; load `/`; check `npm run doctor`.
4. Run `npm run typecheck`, `npm run lint`, `npm test`; record results here.

## Open questions / blockers
- `origin/main` on GitHub was updated by a push of the merge commit e968a0f, which was not authorized. Local `main` history now contains 34ef740 (amended trailer) and 346e297 (pull merge). Decide whether to force-push or leave it.
- The EPERM cleanup failure in `test/project-switches.test.ts` on Windows.
