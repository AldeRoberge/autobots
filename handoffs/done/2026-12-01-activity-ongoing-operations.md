---
status: done
completed: 2026-12-02T23:24:27Z
---

# Activity page: show every ongoing operation

**Task**: Alexandre asked for the Activity page to "show exactly all operations ongoing". He later asked for it to be merged to main. PR #23 holds the change.

**Status**
- Done: `src/ops.ts` keeps a live registry of operations, which are nested with AsyncLocalStorage. The runner, registry, brain, assistant, CI, merge and deploy code all report to it. The server sends `ops` and `opsDone` in the state and pushes over SSE on every change. It also serves `GET /api/ops`. The Activity view shows "Happening now" and "Just finished", and the tab badge counts the operations in flight.
- Done: tests in `test/ops.test.ts`, provider-op tests in `test/providers.test.ts`, and an `ops: new Ops()` on the fake runners in the scout, project-switches, reply and veto tests.
- Done: merged main on 2026-12-01. Main had split `server.ts` into `routes/`, and the UI into `ui/views/*`.
- Remaining: CI on PR #23, then the merge.

**Key decisions**
- An operation started inside another one nests under it and takes its project. Top-level work passes `root: true`. `Runner.tick()` runs detached, so a tick started from a merge doesn't nest new tasks under the merge.
- Left out on purpose: peer polling every 5 seconds, publisher pushes and state saves. These are sub-second heartbeats that would only flicker in the list.
- Host modules (`ci.ts`, `merge.ts`, `deploy.ts`) take `ops` as an optional field of `RunnerHost`, so partial test hosts still work.

**Files touched**: `src/ops.ts` (new), `src/runner.ts`, `src/providers/registry.ts`, `src/brain.ts`, `src/assistant.ts`, `src/ci.ts`, `src/merge.ts`, `src/deploy.ts`, `src/codeindex.ts`, `src/server.ts`, `src/routes/core.ts`, `ui/views/activity.js`, `ui/shell/render.js`, `ui/app.css`, and the tests above.

**Next steps**: When new background work is added, wrap it in `r.ops.run({ kind, title, project, step, root: true }, fn)`, and add its kind to `OpKind` and to `OP_KIND` in `ui/views/activity.js`.

**Open questions / blockers**: On 2026-11-26, the "hosted dashboard Worker bundles" job failed on one self-hosted runner because its PowerShell execution policy blocks scripts. Main's CI now runs on GitHub-hosted runners.
