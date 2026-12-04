---
status: done
completed: 2026-12-02T23:09:13Z
---

# Credit Autobots as commit co-author

**Task**: When an autobots task commits its work, add Autobots as a co-author so GitHub / GitHub Desktop show it next to the user (the user's screenshot showed task commits credited to the user alone).

**Status**: Done. PR open from `claude/project-thread-ftxtlb`. Full suite: 637 pass, 0 fail.

**Key decisions**
- Identity is `Autobots <autobots@localhost>` (`src/coauthor.ts`). It is the same address autobots already used as its fallback commit identity, and no GitHub account can verify it, so the credit can never attach to a stranger's profile (e.g. `autobots@users.noreply.github.com` would point at whoever owns the `autobots` login). GitHub shows the name without an avatar.
- The trailer goes on the task commit (`src/attempt.ts`), and on both PR bodies (`gh pr create` in `attempt.ts` and `prBody` in `src/openpr.ts`) so a GitHub squash merge that uses the PR description as the message keeps the credit. Local rebase-and-push merges keep the original commit, so the trailer survives.
- `withCoAuthor` joins an existing trailer block (e.g. `Autobots-Task:`) instead of starting a second one, and is idempotent.
- Not applied to `projectsync.ts`'s "Save work in progress" commit: that saves the user's own edits, not task work.

**Files touched**: `src/coauthor.ts` (new), `src/attempt.ts`, `src/openpr.ts`, `test/coauthor.test.ts` (new), `test/backlog.test.ts`, `test/runner.test.ts`.

**Next steps**: None required. Optional: a setting to turn the credit off or change the identity, if ever asked.

**Open questions**: None.
