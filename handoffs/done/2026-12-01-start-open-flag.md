---
status: done
completed: 2026-12-01T15:39:52Z
---

# `--open` / `-o` flag for the start command

## Task
Add an optional `--open` (`-o`) flag to `autobots start` that opens the dashboard in the default browser after the
server starts, pass it from the `npm start` script, and document it in the CLI help.

## Status
Done. `npm run check`: lint 0 errors (2 trailing-whitespace warnings in `ui/dialogs/connection.js`, not touched here),
typecheck passed, tests 628 total, 617 passed, 0 failed, 10 skipped. The CLI was not launched by hand (the command
needed approval), so the help text and the browser opening were not checked live.

## Key decisions
- `start` already opened the browser by default (`--no-open` turns it off). That default is kept: the launcher
  (`launcher/autobots-launcher.cjs`) and the docs rely on it. So `--open` / `-o` states the default explicitly.
- `--no-open` wins over `--open`, so `npm start -- --no-open` still works now that the script passes `--open`.
- Reused the existing `openBrowser()` (`cmd /c start`, `open`, `xdg-open`, no shell string) instead of adding a
  `child_process.exec` call.

## Files touched
- `src/cli.ts`
- `package.json`
- `docs/cli-and-api.md`

## Next steps
None.

## Open questions / blockers
None.
