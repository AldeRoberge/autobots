# IDE tab: act and look like Claude Code

## Task
User: "Fix IDE is FUGLY it should act and behave exactly like claude code" (http://localhost:4790/#ide).
Goal: the IDE tab (`ui/views/ide.js`, styles at the end of `ui/app.css`) should feel like Claude Code: one centered conversation column, plain assistant text, Enter sends / Shift+Enter newline / Esc stops, a rounded composer with backend/model controls inside, chat list on the left, code viewer only when a file is open.

## Status
- [x] Explored code. Backend (`src/chats.ts`, `docs/chat-api.md`) streams plain text only (start/delta/note/message/error/done); there are no tool-call frames, so tool cards are not possible without a backend change.
- [ ] Rewrite `ui/views/ide.js` + `.ide*` CSS
- [ ] Verify in browser at localhost:4790/#ide

## Key decisions
- UI-only change; API contract untouched.
- Code viewer becomes a closable right pane (hidden until a file is opened) instead of a permanent column.
- Enter sends (Shift+Enter newline), Esc stops, as in Claude Code.

## Files touched
- `ui/views/ide.js`, `ui/app.css` (`.ide*` block at the end)

## Next steps
- If tool-call display is wanted, extend the chat stream with tool frames in `src/chats.ts` and render them as collapsible rows.

## Open questions
- None yet.

## Update 2026-11-30 (round 2)
- Backend/model pickers are custom menus (ui/views/ide.js menu()); default is Auto (client-side: new chats omit `backend`; switching an existing chat to Auto resolves to the first ready engine). Model is a menu of the backend suggestions, not free text.
- Failed turns render as an error card with fixes: Retry with Auto, Try <ready backend>, Open Providers/Setup, Copy error.
- Not done: server-side automatic fallback inside a turn; tool-call rows.
