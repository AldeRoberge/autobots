---
status: done
completed: 2026-12-01T04:06:12Z
---

# Handoff: prepare autobots for open sourcing

## Task
"Prepare for open sourcing this project." Goal: make the repo safe and welcoming to flip public.

## Status
- [x] Audit: tracked files, full git history (2 commits scanned) and working tree for secrets, keys, personal paths: clean (only scanner regexes and test fixtures match).
- [x] `.env`, `data/`, `autobots/`, worker `.dev.vars` are gitignored and were never committed.
- [x] Already present: MIT LICENSE, README (+fr), CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, issue/PR templates, CI.
- [x] package.json: added homepage, bugs, keywords, author (kept `private: true` so it is never published to npm by accident).
- [x] start-runner.bat: header now says it is maintainer-only (it clones a private repo).
- [ ] Maintainer actions listed under Next steps.

## Key decisions
- CI self-hosted jobs are gated on `github.event.repository.private`, so they skip automatically once public. No change.
- Did not touch the uncommitted IDE-view work (see 2026-11-30-ide-view.md) or commit anything.

## Files touched
- handoffs/done/2026-11-30-open-source-prep.md, package.json, start-runner.bat

## Next steps (maintainer)
1. Decide whether `handoffs/` should be committed (internal notes, mention the deploy flow) or gitignored.
2. Git history contains the author email alderoberge@gmail.com in commit metadata; accept, or rewrite history before going public.
3. Commit or stash the IDE-view WIP, run `npm run check`, then flip visibility; enable private vulnerability reporting (SECURITY.md links to it), Discussions if wanted, branch protection.
4. Consider github-self-hosted-runner-tools (private) staying private; start-runner.bat is useless to others.

## Open questions / blockers
- Items 1 and 2 above need the owner's call.
