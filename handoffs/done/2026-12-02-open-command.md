---
status: done
completed: 2026-12-02T19:29:49Z
---

# `autobots open` command

## Task
Add a quick `open` CLI subcommand in `src/cli.ts` that reads the configured dashboard port (default 4790), builds
`http://127.0.0.1:<port>`, opens it in the default browser, and prints a friendly message. It must work on Windows,
macOS and Linux without extra flags.

## Status
- Done: `open` case in `main()` of `src/cli.ts`, help line added to `HELP`.
- Checks: `npm run check` passed (lint 0 errors; typecheck ok; tests 631, 620 pass, 0 fail, 10 skipped, 1 todo).
- Not done: the command was not run live, because that would open a real browser window. Only the code path was
  checked by reading it.

## Key decisions
- Reuse the existing `openBrowser()` helper in `src/cli.ts` (`cmd /c start` on Windows, `open` on macOS, `xdg-open`
  on Linux, no shell string) instead of adding a `child_process.exec` call. It already covers all three platforms.
- Honour `--port` and `--home` like the other commands, through `loadConfig`.

## Files touched
- `handoffs/done/2026-12-02-open-command.md` (this file)
- `src/cli.ts`

- `open` always opens the URL. If nothing answers on that port, it still opens and prints a hint to run `npm start`.

## Next steps
- Optional: run `node src/cli.ts open` by hand with the dashboard running, to see the browser open.

## Open questions / blockers
- None.
