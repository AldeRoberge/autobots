# Handoffs

A handoff is the note an agent leaves so another agent can pick up its task. Every handoff lives in one of three
folders, and **the folder is its status**:

| Folder | Meaning |
| --- | --- |
| `pending/` | Ready to be worked on. Nobody holds it. |
| `working/` | Claimed by one agent, which refreshes its `keepalive` while it works. Leave it alone unless it is stale. |
| `done/` | Finished. |

No handoff sits directly in `handoffs/`. `npm test` fails if one does (`npm run handoff -- tidy` files it into
`pending/`).

## The file

Named `YYYY-MM-DD-short-task-name.md`. It starts with front matter that repeats the status and, while working, says
who holds it and when they last checked in:

```markdown
---
status: working
owner: claude/project-thread-p8c1sy
claimed: 2026-12-03T04:15:00Z
keepalive: 2026-12-03T04:40:00Z
---

# Fix Safari export button

## Task
What was asked, and the goal behind it.

## Checklist
- [x] Reproduce in Safari
- [ ] Fix and add a test

## Key decisions
## Files touched
## Next steps
## Open questions / blockers
```

A `done/` file has `completed:` instead of the owner fields. Times are UTC, ISO 8601.

## Rules

1. **Starting a task**: claim its pending handoff, or create one already claimed:
   `npm run handoff -- new fix-safari-export "what was asked" --claim`.
2. **While working**: tick checklist boxes as steps finish, and refresh the keepalive at least every **15 minutes**
   (`npm run handoff -- keepalive <name>`), committing and pushing it with your work so other machines see it.
3. **Stale claims**: a `working/` handoff with no keepalive for **30 minutes** is stale. Its agent is presumed gone,
   and anyone may `claim` it. Never take over a live claim.
4. **Stopping early**: `release` it back to `pending/`, with the checklist and next steps current.
5. **Finished**: `done` moves it to `done/`.

`git mv` is not needed: the tool renames the file, and git tracks the move.

## Commands

```
npm run handoff -- list                 # by status, with [checked/total] and stale claims marked (--all shows done)
npm run handoff -- new <name> ["task"]  # pending/, or working/ with --claim
npm run handoff -- claim <name>         # pending or stale -> working
npm run handoff -- keepalive <name>
npm run handoff -- release <name>       # working -> pending
npm run handoff -- done <name>          # -> done
npm run handoff -- reopen <name>        # done -> pending
npm run handoff -- check                # exit 1 on any rule broken
npm run handoff -- tidy                 # loose files -> pending/, front matter fixed
```

`<name>` is the file name or any unique part of it. The owner is `--owner`, else `$HANDOFF_OWNER`, else the current
git branch. The code is in `src/handoffs.ts`.
