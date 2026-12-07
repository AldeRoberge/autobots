@AGENTS.md

# CLAUDE.md

## Handoff Files

Whenever you are given a new task, always create a handoff file so other agents can pick up and carry the work forward.

A handoff file should include:

- **Task**: what was requested and the goal
- **Checklist**: the steps, as `- [ ]` boxes, ticked as each one finishes
- **Key decisions**: choices made and why
- **Files touched**: paths created or modified
- **Next steps**: concrete actions for the next agent
- **Open questions / blockers**

Create it at the start of the task and keep it updated as work progresses, so it is always current if work is interrupted or transferred. Name it `YYYY-MM-DD-<short-task-name>.md`.

Handoffs live in status folders under `handoffs/`, never at its top level (`npm test` checks this):

- `handoffs/pending/`: ready to be worked on. Pick up work from here.
- `handoffs/working/`: claimed by an agent. Front matter names the `owner` and a `keepalive` time. Refresh the keepalive at least every 15 minutes while you work, and push it. Do not touch another agent's working handoff unless its keepalive is over 30 minutes old (stale).
- `handoffs/done/`: finished.

Use the tool rather than moving files by hand:

```
npm run handoff -- new <short-name> "task" --claim   # start a task (working/)
npm run handoff -- claim <name>                      # pick up a pending or stale handoff
npm run handoff -- keepalive <name>                  # still working on it
npm run handoff -- done <name>                       # finished
npm run handoff -- release <name>                    # stopping before it is finished
```

See `handoffs/README.md` for the format and all commands.
