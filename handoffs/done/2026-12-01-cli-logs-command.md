---
status: done
completed: 2026-12-01T21:54:48Z
---

# Handoff: CLI `logs` command

- **Task**: add `autobots logs <id|latest> [-f|--follow]` to src/cli.ts to print a task's logs, optionally tailing.
- **Status**: implemented; type check run (see below).
- **Key decisions**: task logs live in `<home>/events.jsonl` (Log in src/store.ts, entries tagged with `task`). The command reads it directly (no server needed), filters by task id, supports id prefix and `latest` (most recently updated task). Follow polls every 500ms by byte offset.
- **Files touched**: src/cli.ts, this file.
- **Next steps**: none required; optionally add a test.
- **Open questions**: none.
