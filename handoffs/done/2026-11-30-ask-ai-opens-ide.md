---
status: done
completed: 2026-12-01T04:41:22Z
---

# Ask AI button opens the IDE (Auto, no project)

## Task
The header "Ask AI" button should open the IDE tab with Auto backend and no project selected.

## Status
Done in code; not verified in a browser.

## Key decisions
- `ui/shell/boot.js`: `#askbtn` calls `ideStartBlank()` then goes to `#ide` (or re-renders if already there). The docked Ask panel is still reachable via the `A` key, context menu, command box.
- `ui/views/ide.js`: new `st.none` state + exported `ideStartBlank()`. With no project: all groups collapsed, no file tree, welcome says "No project selected". Picking a project clears the state.

## Files touched
ui/shell/boot.js, ui/views/ide.js

## Next steps


## Open questions
Should repo-less chats be supported server-side?

## Follow-up: repo-less chats
Chats may now have `repo: ''` (POST /api/chat/sessions with no repo). Engines run in an empty `tmpdir()/autobots-chat` folder; prompts say no project is attached. UI no longer blocks sending. Not listed in the sidebar (list is per project). Files: src/chats.ts, src/routes/chat.ts, ui/views/ide.js. Docs in docs/chat-api.md not updated.
