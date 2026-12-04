---
status: done
completed: 2026-12-01T04:41:22Z
---

# Command box: auto task/question

- **Task**: remove placeholder, auto-detect Task vs Question (button reads "Queue task"/"Ask question"), hide "Enter to send" hint.
- **Status**: done in `ui/shell/command.js` (toggle, placeholder, hint removed; `detectMode` heuristic: trailing "?" or question-word opening). Unverified in browser.
- **Key decisions**: manual toggle removed (heuristic only); empty box shows "Send"; "All projects" still shows "Plan it".
- **Files touched**: ui/shell/command.js (CSS `.cmd-mode`/`.cmd-hint` now unused in ui/app.css).
- **Next steps**: eyeball in UI; optionally delete dead CSS.
