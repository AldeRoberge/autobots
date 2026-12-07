---
status: pending
---

# Study recurring patterns across GitHub projects

## Task
Alex asked to study the structure and meta work (CLAUDE.md, AGENTS.md, skills, settings, model choice, handoffs,
scripts, CI) of every project in the Documents\GitHub folder, find recurring habits, suggest automation,
and draft one unified prompt for every project. Read-only on the device folder.

## Status
- [x] Listed all 65 folders; read every CLAUDE.md, AGENTS.md, .claude/, .cursor/, .mcp.json, handoff folder found
- [x] Wrote findings, inconsistencies, automation ideas and a draft unified prompt in a Claude Doc:
      https://claude.ai/artifact/UuLXYS15AcHWEyET7mvJ23
- [ ] Alex reviews the draft prompt and picks sides on the five inconsistencies

## Key decisions
- App code was not reviewed; only structure and agent setup.
- Draft prompt takes the majority side of each conflict: `cd`-prefixed PowerShell commands, land work on `main`
  by any route, one handoff format in `handoffs/`.
- No files on the device were changed.

## Files touched
- `handoffs/2026-12-07-study-project-patterns.md` (this file)

## Next steps
1. Save the draft as the user-level `~/.claude/CLAUDE.md` once Alex approves it.
2. Trim each repo's CLAUDE.md / AGENTS.md to project-only facts.
3. Build the suggested skills (handoff, ship, new-project) and the weekly learning scheduled task.

## Open questions / blockers
- Which `main` route to standardise on (direct commit vs PR then merge).
- Whether to keep Hexalt's richer handoff template (retro, duration) as the shared one.
