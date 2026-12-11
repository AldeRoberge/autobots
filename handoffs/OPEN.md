# Open follow-ups

One line each: `YYYY-MM-DD <agent>: what is left, and the exact command or decision that finishes it.`
Delete a line when it is done. Ideas outside a task's scope go here too, with their evidence.

2026-12-09 claude: item 7 (build version, build time, SHA in Settings > About): none exists; `src/cli.ts:36` reads the version only. Decide where the build time comes from (git commit time at start, or a generated file), then add the About section in `ui/views/settings.js`.
2026-12-09 claude: item 8 and 9 (new-version banner polling `/api/health`, What's new): not started. Needs item 7 first.
2026-12-09 claude: item 14 (port): `src/config.ts:137` hard-codes `port: 4790` with no env var. Add `AUTOBOTS_PORT`, and fail fast naming the process holding the port.
2026-12-09 claude: item 17 (server log): no rotating `logs/app.log`, no ring buffer, no `GET /api/logs`. New module `src/log.ts`, wired into `src/server.ts`.
2026-12-09 claude: item 18 (browser console): no fetch or XHR wrapper, no `window.onerror` capture in `ui/`. Add `ui/lib/net-log.js`, imported first by `ui/app.js`.
2026-12-09 claude: item 19 (crash report): no pid file or previous-run detection. Write `data/app.pid` at start, remove on exit, log a note when a stale one is found.
2026-12-09 claude: item 23 (URL state): only `ui/panels/drawer.js` and `ui/views/branches.js` call `pushState`. Extend to tab, filter, sort and menu in `ui/app.js` and `ui/state.js`, then reload-test each view.
2026-12-09 claude: item 25 (favicon): `favicon.svg` and the apple-touch PNG exist, `/favicon.ico` does not. Add an `.ico` built from `ui/favicon.svg`.
2026-12-09 claude: item 29 (smoke tests): none. Add a Playwright script `npm run smoke` covering each page, console errors and 404s.
2026-12-09 claude: items 30, 31, 32 (`/brand`, `/changelog`, `/tests`): none exist. `/changelog` can render `CHANGELOG.md`; `/tests` can read a JSON report written by `npm test`.
2026-12-09 claude: item 34 (CI data stamped into the build): `.github/workflows/ci.yml` runs check only. Add the run number and SHA to the build info once item 7 exists.
2026-12-09 claude: item 36 (OpenAPI and `/docs`): none. Generate the spec from the route table and serve it with Scalar.
2026-12-09 claude: item 12 (launch): `run.bat` and `setup.bat` exist, but the `-ExecutionPolicy Bypass` call and the pause-on-error guard were not checked. Read both and confirm.
2026-12-09 claude: table rules (design skill section 12): `ui/views/projects/table.js` not checked for icons, sort, search and editable columns. Check with `grep -n "sort\|search\|hide" ui/views/projects/table.js`.

2026-12-11 claude: disk load is not read by the local gate (memory is the proxy). Add a Windows disk-queue reading (typeperf) to src/machine.ts and feed it to loadOf in src/providers/localgate.ts.
