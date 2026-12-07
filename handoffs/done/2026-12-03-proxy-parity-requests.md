---
status: done
---

# Proxy parity: OpenAI-compatible endpoint and live request stream

## Task

Study `vvd-ai-proxy` (`C:\Users\demersa\Documents\GitHub\vvd-ai-proxy`, FastAPI, `app/main.py`) and bring its
features into autobots, so autobots can eventually replace it. First priority, as the user asked: callers can use
autobots like an OpenAI endpoint, and every request is visible in real time (the proxy's "En direct" tab).

## Status

- Done: study of vvd-ai-proxy (routes, SSE journal, pricing table, `X-VVD-App` tagging, failover).
- Done: `POST /v1/chat/completions` and `GET /v1/models` on the autobots server, with failover, streaming and
  `X-VVD-App` tagging. Journal, daily totals, `GET /api/requests`, SSE `/api/requests/stream`.
- Done: "Requests" tab in the dashboard (live rows, totals, connect box, per-app filter).
- Done: dynamic scaling in `src/providers/registry.ts`: per-provider lanes (`acquire`, `learn`, `lanesView`). A limit
  starts at 1 (local-looking URL) or 2 (cloud), grows by one after `limit` successes up to 2 or 16, halves on rate
  limit, quota, server or timeout. Work goes to the least busy provider; priority breaks ties.
- Done: attempt threads: `AttemptEvent` hook, `Attempt` list on each journal entry, shown as a thread in the tab, with
  provider slots shown as a box.
- Not yet verified in the browser: thread and slots boxes against the scratch instance (flaky provider answers 429
  to chat only, to show a retry). Unit tests for lanes pass (16 gateway tests).
- Done since: the Carte node map, top-five provider chips with blink, `$`/"Gratuit" costs, and free-first routing. See `handoffs/2026-12-03-carte-node-map.md`.
- Not done: budgets, cost/savings tabs, Anthropic/Gemini passthroughs.
- Done: `npm run check` passes (lint 337 files, 673 tests pass, 0 fail).
- Verified by hand on a scratch instance (port 4791, scratch data dir): calls answered, rows and totals shown in the
  Requests tab.
- Not committed. Nothing pushed.
- Remaining: budgets, cost/savings tabs, `/anthropic` and `/gemini` passthroughs, LM Studio-specific gate (see
  Next steps).

## Incident (2026-12-03)

A scratch autobots run (`--home` in the scratch folder) was started with `config.json` invalid, so it ignored the file
and fell back to the default root (the parent `GitHub` folder). It discovered the YACHT repo and queued 23 of its
tasks; 3 started and left worktrees and local branches `autobots/521859b4`, `autobots/54f3fc9c`,
`autobots/61f8f3fc` in `C:\Users\demersa\Documents\GitHub\YACHT` (worktrees under the scratch folder `ab-home\wt`).
Their commits sit on those branches only; YACHT `main` was not changed. No engine processes were left running.
The scratch state was cleared and the scratch instance stopped. The user's own instance on port 4790 was not touched.
Resolved: the user approved deletion. The three scratch worktrees and their branches were removed from YACHT (one
needed `git worktree unlock` and `prune`, its folder was already gone). Ten other `autobots/*` branches remain in
YACHT; they were not created by this scratch run, so they were left alone.

## Files touched

- `src/pricing.ts` (new): price table and cost, ported from vvd-ai-proxy `app/pricing.py`.
- `src/requests.ts` (new): request journal (live, finished, totals, persistence).
- `src/routes/gateway.ts` (new): `/v1/chat/completions`, `/v1/models`, `/api/requests`, `/api/requests/stream`.
- `src/routes/context.ts`, `src/server.ts`: journal in the server context; `/v1` auth and CSRF exemption.
- `src/http.ts`: `readBody` takes a size limit (16 MB for `/v1`).
- `ui/views/requests.js` (new), `ui/shell/nav.js`, `ui/shell/render.js`, `ui/app.css`: Requests tab.
- `test/gateway.test.ts` (new): 13 tests.
- Docs (written by a subagent): `docs/openai-endpoint.md` (new), `docs/README.md`, `ARCHITECTURE.md`,
  `handoffs/2026-12-03-openai-endpoint-docs.md` (new).

## Key decisions

- **Reuse autobots' provider registry** (`src/providers/registry.ts`). It already does failover, per-provider holds
  and stats. The proxy's failover logic is not ported.
- **Endpoint lives on the autobots server** at `/v1/chat/completions` and `/v1/models`, same port (4790), not a
  separate port. Auth: the existing bearer token when one is configured; no CSRF header (tools cannot send
  `x-autobots: 1`).
- **Streaming** is answered as one SSE block after the provider has finished (same as the proxy's `/ai/v1`). A
  failover cannot retract text already streamed, so this avoids partial-answer bugs.
- **App tag** from `X-VVD-App` (proxy-compatible) or `X-Autobots-App`. Missing tag shows as `?`.
- **Journal**: in-memory ring plus `data/requests.jsonl` (metadata and short previews; `AUTOBOTS_LOG_PROMPTS=0`
  turns previews off). Daily totals per app in `data/requests-totals.json`.
- **Live view**: SSE at `/api/requests/stream` (`snapshot`, `start`, `note`, `done`), new "Requests" tab.
- **Cost**: port of `vvd-ai-proxy/app/pricing.py` table into `src/pricing.ts`; overrides from `data/pricing.json`.
  Unknown model = cost 0, never invented.

## Files touched

(filled in as work lands)

## Next steps

0. Decide on the YACHT branches and worktrees from the incident above; then, before any new scratch run, use an
   explicit empty `roots` folder in config and confirm the instance has 0 tasks.

1. Budgets per app (`X-VVD-App` budget, warn only, as the proxy does).
2. Anthropic and Gemini passthrough routes, if needed by callers.
3. Cost and savings tabs (proxy "Coûts", "Gains").
4. Retire vvd-ai-proxy: point the tools at autobots' `/v1` and run both for a week.

## Open questions / blockers

- Model routing rule: a requested model name is passed as an override to every provider in the failover chain. A
  model that does not exist at a provider fails there and the chain moves on. Confirm this is what callers want.
- Local model (LM Studio) gating and the `/v1` local queue of the proxy are not ported; autobots has no equivalent.
