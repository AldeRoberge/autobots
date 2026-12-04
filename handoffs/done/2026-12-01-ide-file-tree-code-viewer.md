---
status: done
completed: 2026-12-02T12:30:12Z
---

# IDE file tree, code viewer and diff view (PR #58)

## Task
Alex wanted an IDE like Cursor/Codex in autobots. This thread owns the work surface: file tree, code viewer with syntax highlighting, and a diff of what the agent changed. Later: "keep the best of both" after the layout thread's IDE tab landed with its own tree and viewer.

## Status
Done. main's IDE tab (`ui/views/ide.js`) keeps its tree/read API and layout; this PR adds a Changes list and diff view to it, and syntax highlighting to the code viewer.

## Key decisions
- Kept main's `src/files.ts` (`/api/files/tree|read`); dropped my duplicate. Added `src/changes.ts` for `/api/files/changes|diff`, which accept `task=` to use a task's worktree.
- Dropped my standalone `mountWorkspace` panel: the IDE tab replaced it.
- Diffs are against the merge-base with the default branch, plus untracked files.

## Files touched
`src/changes.ts`, `src/routes/files.ts`, `ui/views/ide.js`, `ui/lib/syntax.js`, `ui/app.css`, `test/changes.test.ts`, `docs/chat-api.md`.

## Next steps
Optional: diff a task's worktree from the task drawer (the API already takes `task=`); line-level comments.

## Open questions
None.
