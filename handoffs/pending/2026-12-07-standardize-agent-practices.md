---
status: pending
---

# Standardize agent practices across all projects

## Task
Turn the practices found in the project study (see `2026-12-07-study-project-patterns.md`) into one standard, choosing the best option wherever projects disagreed, and roll it into every active repo's agent files. Changes on the owner's machine stay uncommitted for review.

## Status
- Done: shared kit in a new local `agent-standard` repo (standard block, templates, Haiku explorer and Sonnet reviewer agents, handoff/ship/new-project skills, git deny rules, `sync.ps1`, `install-user.ps1`).
- Done: wrote new agent files into 42 repos: `AGENTS.md` = shared block + a "This project" section, `CLAUDE.md` = `@AGENTS.md`, `handoffs/` templates, union-merge lines in `.gitattributes`. Every overwrite was guarded by the file's previous modification time. Nothing committed.
- Done: the 206 KB diary CLAUDE.md of vvd-photo-metadata moved verbatim to `docs/agent-history.md`.
- Done (after review): the standard bans dated notes in agent files and loose files at the workspace root; the handoff template records duration.
- Not done: the PowerShell scripts were never run (no PowerShell in the cloud container). Loose root files (two `.diff`, a Vite log, a 77 MB `.bundle`) still need moving by the owner.

## Key decisions
- Commands start with `cd "<repo path>";` (the owner pastes into fresh windows); confirmed by the owner.
- Landing: merge finished work to `main` without asking; fast-forward first, otherwise resolve file by file; PR plus self-merge when `main` can't be pushed; watch the deploy.
- One handoff file per task in `handoffs/`, plus `LOG.md` (one-liners), `OPEN.md` (unfinished), `MEMORY.md` (lessons). Committed with the work.
- Per-repo exceptions kept only where tooling depends on them: Hexalt-1 `docs/handoffs`, YACHT protocol and claim CLI, management learning log, storage/weather `whats-new` changelogs, trello French changelog.

## Files touched
- This file only, in this repo. The rollout lives on the owner's machine.

## Next steps
1. Owner runs `install-user.bat`, then `sync.bat` (dry run) in `agent-standard`, and reviews `git diff` in each repo before committing.
2. Port Hexalt-1, YACHT and management tooling to the standard handoff format, then drop their exceptions.
3. Replace the copy folders (`*-merge-tmp`, `storage-*`, `Chess-*`, `vvd-smart-dashboard-*`) with git worktrees or delete them after checking they hold nothing unmerged.

## Open questions / blockers
- `.cursor` rules files were left untouched; they may still contradict the standard.
