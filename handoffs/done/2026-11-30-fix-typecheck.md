---
status: done
completed: 2026-12-01T04:56:21Z
---

# Fix typecheck failing on main

- **Task**: make `npm run typecheck` pass on main (TS2362/TS2363 in `ui/views/ide.js`) so autobots can merge verified work.
- **Status**: fix applied; see Verification.
- **Key decisions**: the backend sort in `errorCard` subtracted two booleans. Wrapped each in `Number()`, which keeps the same order. Check scripts and tests are unchanged.
- **Files touched**: `ui/views/ide.js`, this file.
- **Verification**: `npm run typecheck` passes; `npm run lint` has 0 errors (2 trailing-whitespace warnings in `ui/dialogs/connection.js`). `npm test` ran three times: the first exited 1, the next two had 0 failures (558 pass, 10 skipped, 1 todo).
- **Next steps**: if `npm test` fails again, capture the failing test name; it may be flaky.
- **Open questions / blockers**: which test failed on the first run is unknown (the output was truncated).
