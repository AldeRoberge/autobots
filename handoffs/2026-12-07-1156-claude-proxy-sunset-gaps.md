# Proxy sunset: close the gaps in autobots

## Asked
Sunset vvd-ai-proxy and use autobots instead; make sure autobots has every feature the proxy has.

## Plan
- [x] Gap audit against the proxy (gateway.ts, passthrough.ts, parity handoff of 2026-12-03)
- [x] `/health` route (launcher and tools)
- [x] `/openai/...` passthrough, OpenAI and xAI built-in providers (paid, priority 85/86)
- [x] Image route falls back down the candidate list on retryable statuses (`passthrough` `retryOn`)
- [x] Tests: `test/image-fallback.test.ts` (6 cases), passthrough and provider files green
- [ ] Not built (see OPEN): urgency gate, LM Studio gate, Anthropic chat fallback, X-VVD-Priority, /api/savings

## Decisions
- Worktree `../autobots-proxy-sunset` on `feat/proxy-sunset-gaps`, from local `main` (4d2a545). The main checkout has
  other sessions' uncommitted files, so nothing there was touched.
- OpenAI and xAI are paid: priority 85 and 86, last in the default chain.
- Retry statuses match vvd-ai-proxy: 401, 402, 403, 404, 408, 409, 425, 429, and 5xx. A 400 is final.
- Without a buffered body, the image route tries only the first provider (a streamed body cannot be resent).

## Files touched
- src/passthrough.ts, src/providers/builtin.ts, src/routes/gateway.ts, test/image-fallback.test.ts, CHANGELOG.md

## Changelog line
Yes, see CHANGELOG.md (2026-12-07).

## Retro
- Duration: about 1 session.
- Verified how: node --test on the 15 passthrough and image tests; typecheck clean; 332 of 335 in provider and gateway
  files pass. The 2 failing (GEMINI_API_KEY credential tests) fail identically on the main checkout.
- Not verified: no live run of `/health`, the OpenAI passthrough, or the image fallback against real providers.
- Perfect? no.
- Follow-up: see handoffs/OPEN.md.
