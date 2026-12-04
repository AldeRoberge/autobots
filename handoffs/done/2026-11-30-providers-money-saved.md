---
status: done
completed: 2026-12-01T04:41:22Z
---

# Providers: "Money saved" KPI

## Task
On the Providers tab (`#providers`), show "Money saved": what the tokens sent through free/cheap providers would have cost on OpenAI for equivalent models.

## Status
Implemented, needs browser verification (server restart needed for new `tokensIn`/`tokensOut` fields).

## Key decisions
- Price by OpenAI tier matched to the provider's model size (gpt-5-nano / gpt-5-mini / gpt-5 list prices, USD per 1M in/out). Rough guide, hardcoded in `ui/views/providers-overview.js` (`OPENAI_TIERS`).
- Input and output tokens priced separately, so history rows now carry `tokensIn`/`tokensOut`.
- Covers the same 30-day window as the other overview KPIs.

## Files touched
- `src/providerhistory.ts` (tokensIn/tokensOut on `ProviderHistoryRow`)
- `ui/views/providers-overview.js` (pricing, `saved` per provider, new KPI tile)

## Next steps
- Verify tile in the UI; update prices if OpenAI changes them; consider per-provider saved column on a leaderboard.

## Open questions
- Which OpenAI models count as "equivalent" is a guess; the user may want a specific one.
