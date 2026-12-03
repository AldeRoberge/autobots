---
status: pending
---

# Backlog: small, valuable features

## Task
A list of small features, each independent and sized for one agent. Several close gaps with T3 Code (see `handoffs/done/2026-11-30-compare-t3-code.md`). Diff review and PR text were done separately (`handoffs/done/2026-11-30-diff-review-pr-generation.md`).

## Status
Audited against main on 2026-12-03: most items have shipped since this list was written.

## Checklist
- [x] 1. PWA: `ui/manifest.webmanifest`, `ui/sw.js`
- [x] 2. Notifications: `ui/lib/task-notify.js`
- [x] 3. One-click "Open PR": `gh pr create` from `src/routes/tasks.ts`
- [x] 4. Task templates: `ui/lib/templates.js`, picked in settings
- [x] 5. Retry with a different engine: "Retry with <engine>" in `ui/panels/drawer.js`
- [x] 6. Command palette: `ui/shell/palette.js`
- [x] 7. Export / import settings: `exportAll` in `ui/views/settings.js`
- [ ] 8. Task cost summary: the drawer lists tokens per attempt, but no money-saved figure per task yet
- [x] 9. Remote access guide: `docs/remote-access.md`

## Features
1. **PWA / phone-friendly UI**: web manifest + service worker + responsive pass on `ui/index.html` and `ui/app.css`, so the dashboard installs on a phone. Cheapest answer to T3's mobile apps.
2. **Notifications**: browser Notification API (and optional webhook URL in settings) when a task finishes, fails or needs input.
3. **One-click "Open PR"**: after PR text is drafted, run `gh pr create` if `gh` is installed; otherwise just copy.
4. **Task templates / saved prompts**: a list of reusable task prompts in settings, picked from the new-task box.
5. **Retry with a different engine**: button on a failed task to rerun with another engine/provider.
6. **Keyboard shortcuts + command palette**: `ui/shell/command.js` already exists; add a "go to project / task" palette.
7. **Export / import settings**: single JSON of config minus secrets.
8. **Task cost summary**: per-task tokens and money saved, extending the providers money-saved view.
9. **Remote access guide**: docs for Tailscale and a `--host` flag walkthrough (docs only).

## Key decisions
- Order by value over effort: 2, 1, 5, 3, 4, then the rest.
- No feature may weaken the local-only default binding (`127.0.0.1`).

## Next steps
Pick one item; read the relevant `ui/` and `src/routes/` files; implement with tests; add a handoff update.

## Open questions
- Notification delivery for a phone: web push needs HTTPS; decide whether to document Tailscale HTTPS.
