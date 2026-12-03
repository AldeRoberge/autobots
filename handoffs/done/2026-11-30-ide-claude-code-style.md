---
status: done
completed: 2026-12-01T04:41:22Z
---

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

## Update (round 3)
- Root cause of "answered hi, then odd tool calls, then failed": engine:api is an autonomous task agent (nudged to use tools; no edits = failure). Chat turns now pass `chat: true` (RunCtx) so it answers directly and no edits is ok. Auto still picks engine:api when it is the first ready engine.
- Message actions: copy, edit and resend, redo in a new chat, fork from here (API: POST /api/chat/sessions with forkFrom/forkUpto), relative time.
- Chat restores after reload (sessionStorage); background-busy chats poll.
- Another session is editing ide.js (project groups in the sidebar); sidebar rows no longer squash with many projects.

## Update (round 3)
- Root cause of "answered hi, then odd tool calls, then failed": engine:api is an autonomous task agent (nudged to use tools; no edits = failure). Chat turns now pass `chat: true` (RunCtx) so it answers directly and no edits is ok. Auto still picks engine:api when it is the first ready engine.
- Message actions: copy, edit and resend, redo in a new chat, fork from here (API: POST /api/chat/sessions with forkFrom/forkUpto), relative time.
- Chat restores after reload (sessionStorage); background-busy chats poll.
- Another session is editing ide.js (project groups in the sidebar); sidebar rows no longer squash with many projects.

## Update (round 4: mobile)
- <=760px: chat fills the screen above the tab bar (100dvh); sidebar is a slide-in drawer (menu button + scrim; class `show-side`, NOT `drawer`, which the app already uses globally); file viewer is a full-screen sheet with a big close button; composer font 16px (no iOS zoom); 34-40px tap targets; message actions always visible; backend menu fits the screen. 761-900px: two columns, file viewer overlays.

## Update (round 5: real Auto)
- Auto is a stored backend ("auto", the default). runTurn walks autoOrder(): up to 2 ready coding agents (config engines.order; engines that only wrap one provider are skipped) then up to 4 ready providers, moving on when one fails; emits `note` + `reset`; the saved message `backend` is who answered; if all fail, one error lists each reason. Providers now get the root file list + README start so they do not invent project details.
- UI keeps Auto when retrying (no more pinning to a resolved backend); error card: Retry / Switch to Auto and retry / Open Providers.
- Known gaps: markdown tables are not rendered by ui/lib/markdown.js; Auto can take ~1 min when a slow agent is first in line.

## Update (round 6: markdown)
- ui/lib/markdown.js now renders tables (with alignment, scrollable), nested and task lists, rules, strikethrough, ordered-list start numbers; `.md*` CSS at the end of ui/app.css. Shared by the Ask panel too.
