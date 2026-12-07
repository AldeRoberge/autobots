---
status: pending
---

# Backlog: more agent engines (CLI agents)

## Task
Support more coding-agent CLIs as engines, beside Claude Code, Codex and Antigravity (see `src/engines.ts` and `docs/engines-and-providers.md`, "Engines" and "Custom engines"). T3 Code supports many of these.

## Status
Not started (checked against `src/engines.ts` on 2026-12-03: only Claude Code, Codex, Antigravity and the built-in API agent exist).

## Checklist
- [ ] Gemini CLI
- [ ] OpenCode
- [ ] Aider
- [ ] Cursor CLI
- [ ] Grok Build, Kiro, Pi (check for a headless mode first)
- [ ] ACP adapter

## Candidates, easiest first
- Gemini CLI (`gemini`): headless via `-p`; likely a command template like the existing custom-engine support.
- OpenCode (`opencode run`): non-interactive mode.
- Aider (`aider --message ... --yes`): well known, simple flags.
- Cursor CLI (`cursor-agent -p`).
- Grok Build, Kiro, Pi: check whether each has a headless mode first.
- ACP (Agent Client Protocol): one adapter would cover every ACP agent; bigger, so do it last.

## Key decisions
- Start with whatever the "Custom engines" mechanism already allows; if it is enough, add presets and detection only (autodetect is in `handoffs/done/2026-11-30-command-box-autodetect.md`).

## Next steps
1. Read `src/engines.ts` (note it has uncommitted edits from other work; do not revert them).
2. Add a preset per CLI: binary name, headless flags, how to read the result, install-detection.
3. Document each under "Engines"; add a detection test with a fake binary.

## Open questions
- Exact headless flags change between versions; verify each against `--help` of the installed CLI.
