---
status: done
completed: 2026-12-01T04:06:12Z
---

# Handoff: deploy alderoberge.com

## Task
"Run deploy so alderoberge.com version is up to date." Deploy = `scripts\deploy-worker.ps1` (Cloudflare Worker in `worker\`, URL from AUTOBOTS_SITE_URL). See docs/hosting.md.

## Status
- [x] Found the deploy script
- [x] Dry run
- [x] Real deploy of committed main (f58b498) with WIP stashed, then restored; live check showed the sign-in page.
  Deploy time: 2026-11-30. Open question below resolved: only committed main.

## Key decisions
- The working tree has uncommitted IDE-view work (see 2026-11-30-ide-view.md). The script pulls only on a clean tree and otherwise deploys what is checked out, so a plain deploy would publish that unfinished work.

## Files touched
- handoffs/done/2026-11-30-deploy-alderoberge.md (this file). No source changes.

## Next steps
Run `powershell scripts\deploy-worker.ps1` (add `-DryRun` first) once it is decided what code should go live.

## Open questions / blockers
- Deploy the dirty tree (with WIP IDE view) or only committed main?
