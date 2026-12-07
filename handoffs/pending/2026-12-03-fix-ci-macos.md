---
status: pending
---

# Fix the failing CI on main (macOS job)

## Task

Fix the cause of the failing "CI" workflow on `main`.
Failed run: https://github.com/AldeRoberge/autobots/actions/runs/47006461418
Failing job: `lint, typecheck, test (macos-latest, node 22)`. The log tail shows `# tests 671`, `# pass 669`,
`# fail 1`, `# todo 1`, and exit code 1 from `npm test`. Only the macOS job is named in the tail; the Ubuntu and
Windows jobs are not mentioned.

## Status

- **Done:** read the workflow (`.github/workflows/ci.yml`), the run's log tail, and the last recent test changes
  (commits `759c546`, `808252e`, `541e152`, `5a24f3b`, `dd9f9a8`).
- **Done:** ran `npm test` locally on Linux: `# pass 670`, `# fail 0`, `# todo 1` (671 tests total, same count as CI).
  So the failure is platform-specific, not a plain logic error visible on Linux.
- **Blocked:** the failing test's name. `gh run view 47006461418 --log-failed` was refused by the permission gate
  ("requires approval"), so the full macOS log is not readable from this session.
- **Not started:** no source or test edit has been made. No fix applied yet.

## Key decisions

- Did not guess at a fix. The tail does not name the failing test, and the local run is fully green, so any
  edit now would be speculation.
- Candidates ruled out or left unlikely from reading code:
  - `test/subscriptions.test.ts` and `test/server.test.ts` (changed in `759c546`): dates use local-time
    constructors consistently with `NOW`; the expected values look platform-neutral.
  - `test/coauthor.test.ts`: depends on git 2.56 trailer formatting (`%(trailers:...)`). The macOS runner has
    git 2.56.1 from Homebrew, so this is worth checking if the log names it.

## Candidates to check first (ordered by suspicion, unverified)

1. `test/providers.test.ts` "a call that hangs stays listed until it is aborted": uses a fixed
   `setTimeout(50)` before asserting the Activity list. The op is registered synchronously in
   `src/providers/registry.ts` `chat()`, so this is probably fine, but it is timing-based.
2. `test/ops.test.ts` "lists a running task ...": snapshots the live list on `change` events and depends on the
   fake engine's step timing.
3. `test/coauthor.test.ts` "produces a trailer git reads back": depends on git trailer formatting.
4. `test/accounts.test.ts` "signing in from the dashboard": uses a real localhost callback via `fetch`.

## Files touched

- `handoffs/2026-12-03-fix-ci-macos.md` (this file, new)

## Next steps

1. Get the failing test name: read the macOS job's log for run 47006461418 (`gh run view ... --log-failed`,
   which needs approval). Search it for `not ok` and the `failureType` / `error` lines.
2. Reproduce the test, or read it against macOS behaviour. Make the minimal fix in the test or the source, whichever
   the failure points at.
3. Run `npm run lint`, `npm run typecheck` and `npm test`. Confirm the failing test passes.

## Open questions / blockers

- Permission to run `gh run view 47006461418 --repo AldeRoberge/autobots --log-failed` is needed to name the
  failing test. Without it, no fix can be verified.
