---
status: done
completed: 2026-12-01T04:41:22Z
---

# Toast icons and Undo buttons

- **Task**: Add icons and buttons (Undo where it makes sense) to toasts.
- **Status**: Done, not browser-verified.
- **Key decisions**: Every toast gets a status icon (check / failed) and a Dismiss button; `toast(msg, err, action)` already supported one action button. Undo added where a change is cheap to reverse: project switches, project order, provider model.
- **Files touched**: ui/lib/dialog.js, ui/app.css, ui/views/projects/switches.js, ui/views/projects/order.js, ui/views/providers.js
- **Next steps**: Check in browser; consider Undo for account removal (needs re-add API, so skipped).
- **Open questions**: none.
