---
status: done
completed: 2026-12-09T16:55:49Z
---

# Add brand page

## Task
Add a /brand page with the logo, colours and typeface. Served at /brand and /brand/ locally and on the hosted Worker. Modelled on the Assembly Point brand page. Open a PR on branch `add-brand-page`; do not merge.

## Checklist
- [x] Read repo rules, UI routing, i18n, and the Assembly Point brand page template
- [x] Page at ui/brand/index.html (mark, wordmark, app icon, colours, typeface, downloads)
- [x] Local server serves folder pages and redirects /brand to /brand/
- [x] Worker serves /brand/index.html and redirects /brand to /brand/
- [x] fr and es catalog entries for the page
- [x] Test for /brand/ and the redirect
- [x] Lint, typecheck, server, i18n and worker tests pass
- [x] Looked at the page in the browser pane (French, dark and light tiles)
- [x] Commit, push branch, open PR (not merged)

## Key decisions
- Logo is the existing robot mark in ui/icon.svg. No wordmark file exists in the repo, so the logotype is the mark plus the word "autobots" set in the UI's system font.
- Colours come from ui/app.css: Night #0D1117, Fog #E6EDF3, Signal blue #2F81F7, Paper #FFFFFF.
- Typeface is the system UI stack the app already uses (no web font).
- Downloads reuse the shipped icon.svg and icon-512.png / icon-192.png. No new binary files.
- Page is static, so no auth change. Relative links need the trailing slash, hence the /brand redirect on both servers.
- No CHANGELOG file exists in this repo, so no changelog line was added.

## Files touched
- `ui/brand/index.html` (new)
- `src/server.ts` (folder index + /brand redirect)
- `worker/src/handler.ts` (folder index + /brand redirect)
- `ui/lib/i18n/fr.js`, `ui/lib/i18n/es.js` (brand strings)
- `test/server.test.ts` (brand route test)
- `handoffs/working/2026-12-09-add-brand-page.md`

## Next steps
- Push `add-brand-page`, open PR against main, do not merge.

## Open questions / blockers
- French wording (Québec) should be checked by a native speaker.
