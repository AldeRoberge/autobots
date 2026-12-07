---
status: done
---

# Self-healing providers

## Task
Gateway request for `deepseek-chat` failed on 18 providers (screenshot). Most failures are "model not found": the caller's model id is forwarded verbatim to every provider. Fix what is fixable and make providers self-heal.

## Status
- In progress: model healing in `src/providers/registry.ts` (`chatIn`).

## Key decisions
- A model-name rejection (400/404/422 mentioning model/alias) is not a provider fault: no failure count, no 30 min hold.
- On such a rejection: look up the provider's `/models` catalog (cached), fuzzy-match the requested id (exact, suffix after `/`, `:free`), retry with it, then fall back to the provider's own default + `fallbackModels`.
- Successful remaps are remembered in memory (`healed`), dropped if they later fail.
- Not fixable in code (user action): deepseek 402 balance, vercel 403 card, meganova/huggingface 401 keys, bionic/ollama not running.

## Files touched
- `src/providers/registry.ts`
- `test/model-heal.test.ts` (new)

## Next steps
- Run `npm test` and `npm run typecheck`.

## Open questions / blockers
- None.
