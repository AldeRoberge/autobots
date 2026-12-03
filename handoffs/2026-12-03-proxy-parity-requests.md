# Proxy parity: OpenAI-compatible endpoint and live request stream

## Task

Study `vvd-ai-proxy` (`C:\Users\demersa\Documents\GitHub\vvd-ai-proxy`, FastAPI, `app/main.py`) and bring its
features into autobots, so autobots can eventually replace it. First priority, as the user asked: callers can use
autobots like an OpenAI endpoint, and every request is visible in real time (the proxy's "En direct" tab).

## Status

- Done: study of vvd-ai-proxy (routes, SSE journal, pricing table, `X-VVD-App` tagging, failover).
- In progress: implementation (see the plan in the session).
- Remaining: budgets, cost/savings tabs, `/anthropic` and `/gemini` passthroughs, LM Studio-specific gate (see
  Next steps).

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

1. Budgets per app (`X-VVD-App` budget, warn only, as the proxy does).
2. Anthropic and Gemini passthrough routes, if needed by callers.
3. Cost and savings tabs (proxy "Coûts", "Gains").
4. Retire vvd-ai-proxy: point the tools at autobots' `/v1` and run both for a week.

## Open questions / blockers

- Model routing rule: a requested model name is passed as an override to every provider in the failover chain. A
  model that does not exist at a provider fails there and the chain moves on. Confirm this is what callers want.
- Local model (LM Studio) gating and the `/v1` local queue of the proxy are not ported; autobots has no equivalent.
