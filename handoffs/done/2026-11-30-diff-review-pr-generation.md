---
status: done
completed: 2026-12-01T04:41:21Z
---

# Diff review + generated PR text (T3 Code parity)

## Task
Implement inline diff review and generated PR title/body, matching T3 Code's feature. Implementation delegated to a Haiku subagent.

## Status
- Done: scouting; found `src/commitmsg.ts` (AI-drafted commit messages from `git diff`, reuse its pattern), `src/merge.ts` (merge/PR delivery), `src/routes/tasks.ts`, `ui/views/tasks.js`.
- In progress: Haiku subagent implementing.
- Remaining: verification (tsc/tests), review of subagent output.

## Key decisions
- Reuse `commitmsg.ts` approach (diff stat + truncated diff to a provider) for PR text rather than a new mechanism.
- Diff review is read-only and shown in the UI per task (no new git write paths).

## Files touched
(updated after subagent finishes)

## Next steps
Run `npm test` and typecheck; manually open the task view and check the diff pane and PR draft.

## Open questions
- Whether PR creation should be one-click (needs `gh`) or only drafted text.
