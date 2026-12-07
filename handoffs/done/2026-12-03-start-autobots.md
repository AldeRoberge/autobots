---
status: done
---

# Start autobots

## Task
User asked: "start autobots". Goal: start the autobots app locally using the `autobots` launch configuration (`node src/cli.ts up`, port 4790) and confirm it is serving.

## Status
- Done: checked `package.json` and `.claude/launch.json`. Port 4790 was free.
- Done: ran `node scripts/check-node.mjs`, then `node src/cli.ts up` in the background.
- Done: verified `GET http://localhost:4790/` returns 200. Server log: "autobots · EQ2950 · http://127.0.0.1:4790".
- Not done: no browser preview opened; no code changed.

## Key decisions
- Used `node src/cli.ts up` (the launch config) instead of `npm start`, because `npm start` passes `--open` and launches an external browser.

## Files touched
- `handoffs/2026-12-03-start-autobots.md` (this file, created)

## Next steps
1. Open http://localhost:4790 to view the dashboard (Setup tab on first run, per the server log).
2. To stop: Ctrl+C in the background task, or stop the process that holds port 4790.

## Open questions / blockers
- None. The server was started by this session, so it stops when the session's background task stops.
