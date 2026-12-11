# Quality pass (vvd:ensure-high-quality)

## Asked
Bring autobots up to the owner's checklist: About/build stamp, changelog and status pages, OpenGraph, OpenAPI, quick-start .bat.

## Plan
- [x] Audit: AGENTS.md, handoffs, CI, tests, bilingual READMEs, favicon, health, run.bat already pass
- [x] Build stamp (commit + commit time) in /api/health and Settings > About
- [x] /status/ and /changelog/ pages, /api/changelog
- [x] OpenAPI from the live route table (/api/openapi.json, docs/openapi.json via `npm run openapi`)
- [x] OpenGraph tags, launch.bat

## Decisions
No build step, so the build stamp is the git commit; no counter. OpenAPI is route-level only (no schemas).

## Files touched
src/health.ts, src/openapi.ts, src/server.ts, src/routes/core.ts, ui/views/settings.js, ui/status, ui/changelog, ui/index.html, ui/lib/i18n/{fr,es}.js, scripts/gen-openapi.ts, docs/openapi.json, launch.bat, test/server.test.ts

## Changelog line
Added.

## Retro
Duration: short. Verified: typecheck, server/health/i18n tests, browser (status, changelog, Settings About). Perfect? no. Follow-up: regenerate docs/openapi.json when routes change (`npm run openapi` with the server up); add response schemas.
