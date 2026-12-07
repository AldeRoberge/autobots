---
status: done
---

# Run autobots

## Task
User asked: "run autobots". Goal: start the autobots app locally (via the `autobots` launch configuration in `.claude/launch.json`, `node src/cli.ts up`, port 4790) and confirm it is serving.

## Status
- Done: inspected project layout, `package.json`, `.claude/launch.json`.
- Done: started the `autobots` preview. Port 4790 was already held by a running autobots instance (up ~1h36m), so the new server exited on the port clash and nothing was started by us.
- Done: pointed the Browser pane at the running instance, http://localhost:4790. The dashboard renders (Overview, project list, "Requiert votre attention" queue).
- Not verified: one console error, "An unknown error occurred when fetching the script." Not investigated.

## Key decisions
- Used the existing `autobots` launch configuration rather than `npm start`, because `npm start` runs `--open` and launches a browser outside the preview pane.
- Did not kill the process on 4790: it is an existing instance, likely the user's, and it is already serving the app.

## Files touched
- `handoffs/2026-12-02-run-autobots.md` (this file, created)

## Next steps
1. Optional: investigate the script-fetch console error on the dashboard.
2. Optional: if a fresh instance is wanted, stop the one on 4790 first, then run `preview_start autobots` again.

## Console error investigation
- The error is "An unknown error occurred when fetching the script": the service worker registration `navigator.serviceWorker.register('sw.js')` in `ui/app.js:14`, which fails with a `.catch(() => {})`, so the dashboard still works.
- Server side is fine: `GET /sw.js` returns 200, `text/javascript`, `no-cache`. A page-level `fetch('sw.js')` (also with the `Service-Worker: script` header) returns 200. The page is a secure context and not in an iframe.
- Not confirmed: whether the in-app Browser pane supports service workers. Claude in Chrome was not connected, so the real-Chrome check was not possible. A headless Edge test was inconclusive: registration stayed pending.
- Side effect to clean up: a test server on port 4810 (node, from `scratchpad/swtest/server.mjs`) may still be running. A broad attempt to kill Edge processes was denied, so nothing was killed beyond this.

## Open questions / blockers
- Is the instance on port 4790 meant to be the one to run? It was already up before this task.
