---
status: done
completed: 2026-12-01T04:41:21Z
---

# Compare autobots with t3.codes (T3 Code)

## Task
User asked: "compare with https://t3.codes/". Goal: a comparison of autobots against T3 Code. No code changes requested.

## Status
- Done: fetched t3.codes, /download and the GitHub README (pingdotgg/t3code) via a subagent; read autobots README.md.
- Done: comparison delivered in chat.
- Not done: did not read T3 Code's docs/internals/01_architecture.md or docs/user/*.md; did not deeply audit autobots source (comparison is based on README and git status only).

## Key decisions
- Comparison is README-level, not a code audit, to keep it cheap.

## Files touched
- handoffs/done/2026-11-30-compare-t3-code.md (this file). No source changes.

## T3 Code facts (from t3.codes and its README)
- "Open-source control plane for coding agents"; MIT (branding excluded); free, bring-your-own agent subscription.
- Agents: Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi and any ACP agent.
- Clients: desktop (mac/win/linux), web, iOS/Android, `t3` CLI; one server, shared threads; remote via LAN, Tailscale or T3 Connect.
- Threads, per-thread git worktrees, inline diff review, one-button commit/push/PR with generated PR text, model switching mid-thread.

## Next steps
- If the user wants, read T3's docs/internals/01_architecture.md and turn gaps (mobile client, ACP support, diff review, PR generation) into backlog items.

## Open questions
- Does the user want a feature-gap backlog, or only the comparison?
