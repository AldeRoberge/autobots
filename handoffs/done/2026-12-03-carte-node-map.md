---
status: done
---

# Carte: node map of projects and providers

## Task

The user liked the "Carte" tab of vvd-ai-proxy and asked for it in autobots. It is a node map: one node per caller
(app tag) and one per provider, linked by wires whose width follows traffic. Zoom, pan, drag to arrange (position kept
on this computer), click for details.

Follow-up requests in the same task:
- Top right, a list of the top five providers as chips; each chip and its provider's node blinks when used.
- Show cost in $ when a provider has a cost, otherwise "Gratuit" (free).
- Routing prefers free providers before paid fallback, cheapest paid first (OpenAI is expected to be cheapest).

## Status

- Done: Carte tab, `GET /api/graph`, graph engine port, drag/zoom/pan, side panel, Reset layout.
- Done: top-five chips (top right), blink on use (chip and provider node), `$` cost or "Gratuit" per provider.
- Done: routing order free first, then cheapest paid, then least busy, then priority (`src/providers/registry.ts`).
- Verified: `npm run check` passes (678 pass, 0 fail, 10 skipped). Browser check on the scratch instance (port 4791):
  chips render top right with costs or "gratuit"; a request made from the page made the chip and provider node get the
  `blink` class.
- Not verified: the blink animation is seen only as a class change in the DOM, not by a screenshot in motion. The
  "Gratuit" label only appeared on free providers, since no paid provider was in the scratch run.
- Nothing is committed.

## Key decisions

- Data: `GET /api/graph` in `src/routes/gateway.ts`, built by `buildGraph` in `src/graph.ts` from the journal.
  Providers appear only with traffic, errors, in-flight calls or waiting calls, so unused keyless providers do not
  clutter the map.
- Engine: `ui/lib/graphcanvas.js`, copied from `vvd-ai-proxy/app/static/graphcanvas.js`, with `// @ts-nocheck`
  because its circular `export=` alias breaks the UI typecheck.
- Blink: the view compares each provider's request count and in-flight count with the previous 2 s poll. A rise or
  an in-flight call starts a 1.4 s blink window (`BLINK_MS`).
- Unknown prices rank as free in the routing order (`unitCost` returns 0 when no price is known). The endpoint doc
  says so, so the user can add a price in `pricing.json`.
- Labels are "Gratuit" in the Carte, to match the French UI labels in the rest of the dashboard.

## Files touched

- `ui/views/carte.js`: chips (`paintTop`), blink state (`CARTE.prev`, `CARTE.blinkUntil`), `costLabel`.
- `ui/app.css`: `.carte-top`, `.carte-chip` (with `.dot`, `.cost`, `.free`, `.blink`), `carte-blink` keyframes.
- `src/providers/registry.ts`: `unitCost()` and free-first sort in `chat()`.
- `test/gateway.test.ts`: "routing cost order" test.
- `docs/openai-endpoint.md`: routing order, Carte tab, `/api/graph` route.
- `scratchpad/patch-carte.mjs`: one-off patch script (applied). Not part of the project.

## Next steps

1. Optional: capture a screenshot mid-blink to confirm it visually.
2. Test with a paid provider configured (or a `pricing.json` entry) to see a `$` chip.
3. Decide whether to commit. Nothing is committed.

## Open questions / blockers

- Whether the French "Gratuit" wording should be "Gratuit" or "Free" (the nav is French, the Carte header is English).
- Projects with no tag appear as "?" the same way as in the table.
