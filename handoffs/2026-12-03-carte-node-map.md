# Carte: node map of projects and providers

## Task

The user liked the "Carte" tab of vvd-ai-proxy and asked for it in autobots. It is a node map: one node per project
(cost, budget, throughput) and one per provider (Local, OpenAI, Gemini, Anthropic...), linked by edges whose width
follows traffic. A dot travels along an edge on each request, and cost shows as it lands. Zoom, pan, drag to
arrange (position kept), click for details. The proxy uses `app/static/graphcanvas.js` (same engine as the Trello
Brain map).

Goal: a "Carte" tab in the autobots dashboard fed by the request journal (`src/requests.ts`), so the map shows real
traffic from the `/v1` endpoint.

## Status

- Not started. Nothing in the Carte design is built yet.
- Depends on: the Requests work (`src/requests.ts`, `src/routes/gateway.ts`, `ui/views/requests.js`), which is
  implemented but not committed. The per-provider lanes (`registry.lanesView()`) and attempts are available for it.

## Key decisions

- Data: a new `GET /api/graph` in `src/routes/gateway.ts`, built from the journal. Nodes: projects (app tag) and
  providers. Edges: (app, provider) with request count, cost and errors for today.
- Engine: port `graphcanvas.js` from `C:\Users\demersa\Documents\GitHub\vvd-ai-proxy\app\static\graphcanvas.js`
  into `ui/lib/graphcanvas.js` (check its license first; it is the user's own project). Do not add a dependency.
- View: `ui/views/carte.js`, a new tab "Carte" in `ui/shell/nav.js` and `ui/shell/render.js`.
- Positions dragged by the user are saved in localStorage (as the proxy does), not on the server.

## Files touched

(none yet for Carte)

## Next steps

1. Read `graphcanvas.js` in vvd-ai-proxy and decide the port (copy the file, keep the API surface small).
2. Add `buildGraph(journal, lanes)` as a pure function in `src/graph.ts` with a unit test in `test/graph.test.ts`.
3. Add `GET /api/graph` to `gatewayRoutes`.
4. Add `ui/lib/graphcanvas.js` and `ui/views/carte.js`; register the tab.
5. Verify in the browser pane against the scratch instance (port 4791, `ab-home`, fake providers on 4899).

## Open questions / blockers

- The "Carte" tab name: the user called it "Carte" (French). Kept as is.
- Projects with no tag appear as "?" the same way as in the table.
