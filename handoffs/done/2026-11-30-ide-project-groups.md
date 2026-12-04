---
status: done
completed: 2026-12-01T04:41:22Z
---

# IDE project dropdown -> Claude-style groups

## Task
User dislikes the `<select>` project dropdown in the IDE tab sidebar; wants it to work like Claude desktop's sidebar (project name + chevron header, "+" at right, chats listed under it, other projects as collapsed headers).

## Status
Done: replaced select with collapsible project groups. Not yet visually verified in a browser.

## Key decisions
- Each project is a header row (name + chevron, `+` on the right). Active project is expanded and shows chats; clicking its name folds/unfolds. Clicking another project selects it (resets chat/file state, as the old dropdown did).
- `+` on a project starts a new chat there (switching to it first if needed).

## Files touched
- `ui/views/ide.js` (selectRepo / newChat / paintSide replace picker + newBtn)
- `ui/app.css` (.ide-pn, .ide-group; removed .ide-proj select rule)

## Next steps
- Eyeball in the IDE tab with 2+ projects; check narrow (<900px) layout.

## Open questions
None.

## Follow-up: chats from other tools
Added `src/externalchats.ts` (reads Claude Code, Codex, Cursor session files; cached by mtime; newest 60 per project), routes in `src/routes/chat.ts` (`GET /api/chat/external[/:id]`, `importFrom` on session create), sidebar section "From other tools" + read-only viewer in `ui/views/ide.js` (`viewOutside`; sending a message imports and continues). Docs in `docs/chat-api.md`.
Not done: Cursor chats carry no timestamps (file mtime used); Antigravity is not installed here so no reader; cloud-only chats (claude.ai, ChatGPT web, Codex cloud) are not on disk, so they need provider APIs/exports. No tests yet for externalchats.ts.
