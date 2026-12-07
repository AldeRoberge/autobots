# Build the proxy gaps in autobots

## Asked
"Yes, build them": the gaps left after the first pass (urgency gate, LM Studio gate, cooldowns, Anthropic and
Gemini translation, X-VVD-Priority, /api/savings, Gemini images, /docs). Goal: autobots replaces vvd-ai-proxy.

## Plan
- [x] Urgency gate: `src/gating.ts`, `registry.chat(..., gate)`, `gateFrom` reads X-VVD-Urgency and X-VVD-Priority
- [x] LM Studio: `src/lmstudio-gate.ts` (load, unload, memory waits, idle unload), `lmstudio` provider, `cli.ts` hook
- [x] Cooldowns: already there (`ProviderError.holdMs` by kind, honours Retry-After). Nothing to build.
- [x] Anthropic: `src/providers/wire.ts`, `wire: 'anthropic'` in client, provider entry, tools skipped
- [x] X-VVD-Priority: lane waiters ordered by priority (`acquire(p, priority)`)
- [x] /api/savings: `src/savings.ts`, background estimate per answered gateway call
- [x] Gemini images: Imagen relay in `passthrough.ts`, generations only
- [x] /openapi.json and /docs: `src/openapi.ts`
- [x] Tests: gating, wire, lmstudio-gate, savings; gateway tests updated for the gate
- [ ] Not live-tested: LM Studio with real `lms`, Anthropic and Imagen with real keys, /docs in a browser

## Decisions
- The gate covers gateway callers only. Internal work (tasks, scouts) is not gated.
- "Local" = a plugin with `local: true` (Ollama, bionic, LM Studio). A cloud provider is an escalation.
- A request naming a provider (`only`) skips the gate: naming it is the choice.
- Anthropic tool calls are not translated: such a provider is skipped, with no hold.
- Savings are estimated in the background; a failed estimate records nothing.
- Cooldowns not changed: autobots' holds (2 min outage, 10 min rate limit, 1 h quota, 6 h auth) differ from the proxy's
  30 s but follow the same rule (Retry-After first).

## Files touched
src/gating.ts, src/lmstudio-gate.ts, src/savings.ts, src/openapi.ts, src/providers/wire.ts (new);
src/providers/registry.ts, client.ts, types.ts, builtin.ts; src/passthrough.ts; src/routes/gateway.ts; src/cli.ts;
test/gating.test.ts, wire.test.ts, lmstudio-gate.test.ts, savings.test.ts (new); test/gateway.test.ts;
docs/openai-endpoint.md; CHANGELOG.md

## Changelog line
Yes, CHANGELOG.md, 2026-12-07.

## Retro
- Verified how: node --test on the new files and the gateway, passthrough and provider tests; typecheck (both configs).
- Not verified: anything that needs a live provider or a real LM Studio.
- Wasted time on: the gateway tests needed the urgency header once the gate went in (expected; the test now says why).
- Perfect? no. Follow-up: a live smoke run with keys, `lms` and a browser for /docs.
