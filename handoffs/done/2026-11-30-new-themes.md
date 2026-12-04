---
status: done
completed: 2026-12-01T04:06:12Z
---

# Replace Pea Soup Handheld with Aero, Solarpunk, Year 3000 themes

## Task
Remove the `pea-soup-handheld` theme; add three new themes: `aero`, `solarpunk`, `year-3000`.

## Status
Implementing (CSS vars in ui/app.css, registry in ui/views/settings.js).

## Key decisions
- Themes are CSS-variable sets keyed by `data-theme`; registry is `THEMES` in settings.js.
- year-3000 is dark, so it is excluded from the light-step series colours rule (app.css `--s1..s6`).
- Users with the removed theme stored in localStorage fall back to `system`.

## Files touched
- ui/app.css
- ui/views/settings.js

## Next steps
Eyeball each theme in Settings > Theme.

## Open questions
None.
