# Handoff: merge open autobots PRs to main

## Task
Alexandre asked to merge all PRs to main ("merge to main now", "ensure all prs are merged"). Draft #56 must not be merged; report whether it is ready.

## Status
- Done: #66 (Subscriptions tab) squash-merged as 808252e. #63 (provider failure reasons) squash-merged; main head is now abc6761.
- Blocked: #23 (live Activity operations). Its branch conflicts with main in 5 files: src/providers/registry.ts, src/server.ts, ui/app.css (219-line conflict), ui/shell/render.js, ui/views/activity.js. Test merge was aborted; nothing pushed.
- Not touched: draft #56 ("#23, updated for main"). Its body says merging it also merges #23.
- Pre-existing: the macOS check "lint, typecheck, test (macos-latest, node 22)" fails on main too, so it does not block merges.

## Key decisions
- Merged #63 and #66 with squash, since their checks on Linux, Windows and the Worker bundle passed; macOS red is pre-existing.
- Did not resolve #23 conflicts by hand. The conflicts touch server and provider behavior and a large CSS block, so guessing risks breaking the Activity page. #56 is the branch another thread already rebased onto main.

## Files touched
- handoffs/2026-12-02-merge-open-prs.md (this file)
- No source changes on main.

## Next steps
1. Ask the owner of #56 to mark it ready; then merge #56 (it includes #23).
2. Or resolve #23 conflicts in the five files above and re-run npm test and typecheck.
3. Re-check the macOS job once main's failing checks are fixed.

## Open questions / blockers
- Should #56 be merged once ready, given it also brings in #23?
- Is it acceptable to merge #23 if #56 is not ready?
