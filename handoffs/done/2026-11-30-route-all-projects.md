---
status: done
completed: 2026-12-01T04:41:22Z
---

# Command box: AI decides which project

- **Task**: "ensure no project fails CI" (no project named, Auto-detect) showed the "In which project?" picker. Autobots should work out the scope itself, with AI, not heuristics.
- **Status**: done. `POST /api/route` now calls `routeRequest` (src/brain.ts): a model sees every project (name, remote, has-CI, one-line description from package.json/README, cached 10 min) and returns `{repo, all, candidates}`; names are validated against real repos. Tests in test/route.test.ts (9 pass), tsc clean. Not tried in the browser UI.
- **Key decisions**: the word matcher (`src/route.ts`, with the broadened "no/any/across project(s)" regex) stays only as the fallback when no provider is available or the model fails/times out (20s), so the box never blocks. Ambiguous → model returns candidates → picker shows them as chips.
- **Files touched**: src/brain.ts, src/routes/core.ts, src/route.ts, test/route.test.ts
- **Next steps**: try it in the UI with a real provider ("ensure no project fails CI", "fix the footer links"); watch latency added to every submit (one extra model call).
- **Open questions**: should the picker's "Your text did not name one" copy change now that a model, not name matching, decides?
