---
status: done
completed: 2026-12-01T12:51:53Z
---

# Handoff: merge the best of two IDE tabs

## Task
Alex: "Keep the best of both worlds." Main already had an IDE tab (chat backend, file tree, code viewer, Auto/backend/model pickers, error cards). PR #59 was a parallel IDE tab. Merge the strongest parts of each without overwriting what main does well.

## Status
- [x] Kept main's `ui/views/ide.js` as the base (real `/api/chat/*` and `/api/files/*`).
- [x] Added from #59: every project in the sidebar, expandable, each with its most recent chats (uses `GET /api/chat/projects`).
- [x] Added: phone layout (sidebar slides in from a project button, code viewer overlays the chat), copy button on answers.
- [ ] Not verified in a live browser against a running runner.

## Key decisions
- Dropped #59's `ide-store.js` (browser-only chats, `/api/ask`) and its separate `ide.css` rules; main's backend is the source of truth.
- The old project `<select>` is gone: switching project now happens by clicking one in the list.

## Files touched
ui/views/ide.js, ui/app.css, handoffs/done/2026-12-01-ide-best-of-both.md

## Next steps
- Open `#ide`, check the project list, switching projects, the phone layout (< 900 px) and Copy.
- Possible: live `event: chat` updates for the sidebar, delete/archive chats.

## Open questions / blockers
- #58 (file panel) is superseded by main's code viewer and should be closed.
