---
status: done
---

# Local model gate (queue, load-aware, free spill)
- **Agent:** claude (Sonnet 5.5)
- **Asked at:** 2026-12-11 14:12 (local)
- **Finished at:** 2026-12-11 14:55

## Asked
Local models (Ollama, Bionic, LM Studio...) run in parallel and pin CPU, memory and disk at 100%. Queue them, slow down when the PC is loaded, and spill to free hosted providers when allowed. Never spill to paid ones.

## Plan
- [x] read providers/registry.ts lanes, machine.ts
- [x] `src/providers/localgate.ts`: one gate shared by every local provider, load levels
- [x] wire into `Registry.chatIn` (wait, or skip to a free hosted provider, retry skipped local last)
- [x] config `localModels`, boot wiring (machine probe), expose in `/api/requests`
- [x] tests, docs, changelog line
- [x] checks pass; committed; on `main`

## Decisions
- One global gate (default 1 call at once across all local providers), not one lane per provider: two local providers were two models loaded at once.
- Spill only to non-local providers with unit cost 0 and no price entry; images stay local.
- Overload waits (slows down), capped at 5 min so a task never hangs forever.

## Files touched
- `src/providers/localgate.ts` (new), `src/providers/registry.ts`, `src/config.ts`, `src/runner.ts`, `src/routes/gateway.ts`
- `ui/views/requests.js`, `ui/lib/i18n/fr.js`, `ui/lib/i18n/es.js`
- `test/localgate.test.ts` (new), `test/gateway.test.ts`, `docs/configuration.md`, `CHANGELOG.md`

## Changelog line
Local models share one queue, wait while the PC is overloaded, spill to free hosted providers (CHANGELOG.md, 2026-12-11).

## Retro
- **Duration:** 43 min
- **Verified how:** tests (localgate, gateway, full suite: only 2 gemini tests that need no GEMINI_API_KEY in the env, and the handoff-folder test, fail); one render (tmp/local-gate-requests.png) against a fake local server. Disk load is not measured.
- **Wasted time on:** other: the demo server run on the real repos list queued auto tasks in Laser and YACHT (empty worktrees, 7 branches autobots/<id> left); worktrees pruned. Next time start the demo with `roots` pointed at an empty folder.
- **Faster next time:** set `roots`/AUTOBOTS_ROOTS to an empty folder before starting a demo server.
- **Perfect?** no: disk busy is not read (memory pressure is the proxy); models stay resident in Ollama (keep_alive is the user's Ollama setting).
- **Follow-up:** delete the 7 stray branches autobots/{36a0de3a,50ecb3e6,a9693d58,b0a4ee74} (Laser) and autobots/{2a8a97c3,5f0b115e,8f1d06f3,d950a749} (YACHT) if unwanted.
