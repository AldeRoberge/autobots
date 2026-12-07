---
status: working
owner: claude/project-thread-p8c1sy
claimed: 2026-12-03T04:12:45Z
keepalive: 2026-12-03T04:14:27Z
---

# Organize handoffs into status folders

## Task
Alexandre asked for handoffs in pending/, working/ and done/ folders: pending = ready to be worked on, working = claimed with a keepalive time and checkboxes, done = completed. Every handoff must be in a folder.

## Checklist
- [x] Audit the 44 existing handoffs against main
- [x] `src/handoffs.ts` + `npm run handoff` (new, claim, keepalive, release, done, reopen, list, check, tidy)
- [x] Move every handoff with `git mv`: 3 backlogs to pending/, the rest to done/; front matter added
- [x] `handoffs/README.md`, CLAUDE.md rules
- [x] Tests (`test/handoffs.test.ts`) and a repo check that fails when a handoff is outside the folders
- [ ] `npm run check`, PR, merge to main

## Key decisions
- Folder names: `pending/`, `working/`, `done/` ("done" rather than "completed", to match the short folder names).
- The folder is the status; front matter repeats it so a file read on its own still says where it belongs.
- Stale after 30 min without a keepalive (not 15): agents on other machines only see a keepalive once it is pushed, so the window has to cover a push cycle. Refresh every 15 min.
- Handoffs whose work is on main went to done/ even when a browser check was never made; their notes keep that caveat.
- `tidy` files loose handoffs into pending/, never done/: deciding something is finished needs judgement.

## Files touched
- `src/handoffs.ts`, `scripts/handoff.mjs`, `package.json`, `test/handoffs.test.ts`
- `handoffs/README.md`, `CLAUDE.md`, every file under `handoffs/`

## Next steps
- Merge the PR. Branches opened before it that add a flat `handoffs/*.md` will fail the repo check after merging main; `npm run handoff -- tidy` fixes them.

## Open questions / blockers
None.
