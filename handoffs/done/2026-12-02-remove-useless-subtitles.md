---
status: done
completed: 2026-12-02T23:38:51Z
---

# Remove useless UI subtitles

**Task**: Alexandre asked to remove low-value helper subtitles such as the commit dialog's "Check the rows first for files you do not want in the commit. Nothing is pushed." and to audit the UI for similar filler.

**Status**: Done. PR open on `claude/project-thread-dbtu9p`, to merge once checks pass.

**Removed (EN source + fr/es keys)**
- Commit dialog footnote "Check the rows first… Nothing is pushed." (`ui/views/projects/bulk.js`)
- Commit dialog body: dropped trailing "Edit any message, or write it again to replace it." (fr/es keys updated)
- Heading taglines: Engines "who can do the work", Model providers "measured, not assumed" (`providers.js`), Delivered "what changed while you were away" (`home.js`), Claude subscriptions "weekly allowance left, pace, and when each runs out" (`usage.js`, no translation existed), project Activity "this project's tasks" (`branches.js`)
- Ask panel "Enter to send · Shift+Enter for a new line" (`panels/ask.js`); kept an empty `.grow` spacer for layout

**Key decisions (kept on purpose)**: destructive/confirmation notes (pull/push/sync, cancel, stop tracking), subtitles with non-obvious facts (stats ranking method, branch "merged counts rebased copies", account pauses at 100%, providers overview window), Shift-click range hint, IDE "Esc to stop", connection setup steps.

**Next steps / open questions**: none. If Alexandre wants a stricter pass, candidates are empty-state second lines in `ideas.js` and the IDE keyboard hint.
