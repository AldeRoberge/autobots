---
status: done
completed: 2026-12-01T04:06:12Z
---

# Trim long UI subtitles

- **Task**: remove huge blobs of explanatory subtitle text in the dashboard (starting with the Projects subtitle).
- **Status**: done. User then said UI should be self-explanatory with no subtitles, so all static subtitles were removed (Projects, Ask, Settings x2, Setup, token prompt); team.js footer reduced to a link.
- **Key decisions**: kept conditional status notices (lost connection, ideas off, reorder off, read-at); left hover tooltips alone.
- **Files touched**: `ui/views/projects/table.js`, `ui/panels/ask.js`, `ui/views/setup.js`, `ui/views/settings.js`, `ui/lib/api.js`, `ui/views/team.js`.
- **Next steps**: eyeball the dashboard; trim any other blobs found (a grep for 220+ char strings in `ui/` only found the tooltip).
- **Open questions**: should long hover tooltips be shortened too?
