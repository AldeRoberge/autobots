---
status: done
---

# UX review picks (1, 3, 4, 5, 8, 9, 10)
- **Agent:** claude (Sonnet 5.5)
- **Asked at:** 2026-12-10 15:30 (local)
- **Finished at:** 15:55

## Asked
Build picks from `handoffs/2026-12-10-ux-review.html`: 1 group blocked tasks, 3 French, 4 counts + bigger text, 5 unknown routes, 8 providers (less verbose), 9 task box, 10 retry confirm with icons before labels. Rework mocks 2, 6, 7 (not built).

## Plan
- [x] 1 group blocked tasks by cause (home.js)
- [x] 10 confirm retry, icons before labels
- [x] 4 tasks badge/default filter, bigger text
- [x] 5 "Page not found" view
- [x] 3 French catalog entries
- [x] 8 providers copy, 9 task box
- [x] mocks 2, 6, 7 reworked in the HTML
- [x] changelog, checks, look in browser

## Decisions
- Agents page exists at `#team`; my `#agents` URL was wrong, so pick 5 is only about unknown links.
- Group key is `task.ask.to`; one-off causes share a single "one-off" group.

## Files touched
`ui/views/home.js`, `ui/components.js`, `ui/shell/render.js`, `ui/shell/command.js`, `ui/views/tasks.js`, `ui/views/notfound.js` (new), `ui/panels/drawer.js`, `ui/lib/dialog.js`, `ui/app.css`, `ui/lib/i18n/fr.js`, `ui/lib/i18n/es.js`, `handoffs/2026-12-10-ux-review.html`

## Changelog line
15:55

## Retro
- **Verified how:** typecheck, lint, test/handoffs; French UI looked at in the browser pane (Overview groups, retry dialog, #bogus, Tasks default). No changelog file exists in this repo.
- **Perfect?** no: 3 gemini key tests fail from env (not mine); some server-written reasons stay English; es not looked at.
