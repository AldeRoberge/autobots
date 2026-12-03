---
status: done
completed: 2026-12-01T05:46:32Z
---

# Handoff: fix the checks that fail on main, and the Launcher workflow

## Task
Make `npm run test` pass on main (`test/server.test.ts`: "answers GET /models with a JSON error ... no key"), and look
into the "Launcher" CI workflow reported as failing on main.

## Status
- [x] Reproduced and fixed the failing test.
- [x] Found and fixed a Windows unpacking bug in the launcher.
- [x] `npm run check` passes (576 tests: 565 pass, 0 fail, 10 skipped, 1 todo).
- [ ] Not confirmed that this bug is what fails the Launcher run: its log was not read.

## Key decisions
- The test assumes no Groq key, but the registry reads provider keys from the environment, and on this computer the
  request got a 200. The test now removes the built-in providers' variables, as `onboarding.test.ts` does.
- The launcher ran `tar` from PATH. The workflow's Windows smoke test runs in Git Bash, where that is GNU tar, which
  fails on a `C:\...` zip ("Cannot connect to C: resolve failed"; reproduced locally). It now runs
  `%SystemRoot%\System32\tar.exe` on Windows.

## Files touched
- `test/server.test.ts`
- `launcher/autobots-launcher.cjs`
- `test/launcher.test.ts`

## Next steps
- Run the Launcher workflow (`workflow_dispatch`) and check every matrix job. The hosted jobs run only when the
  repository is public. If one still fails, read it with `gh run view <id> --log-failed`.

## Open questions / blockers
- `gh` was not permitted in this session. The SEA build and the full smoke test were not run locally.
