---
status: pending
---

# Backlog: easy OpenAI-compatible providers

## Task
Add more API providers to autobots. All are OpenAI-compatible chat endpoints, so each is a small entry in `src/providers/builtin.ts` plus a row in `docs/engines-and-providers.md` (table at "Providers"). Follow how `groq`, `cerebras` and `deepseek` are declared.

## Status
Audited against main on 2026-12-03. Each item is independent (one commit each).

## Checklist
- [ ] together
- [ ] fireworks
- [ ] xai
- [ ] github-models
- [x] huggingface (in `src/providers/builtin.ts`)
- [ ] hyperbolic
- [ ] moonshot
- [x] ollama
- [x] llamacpp

## Candidates (base URL / key variable to verify against the vendor docs before coding)
- `together`: Together AI, `TOGETHER_API_KEY`, `https://api.together.xyz/v1`
- `fireworks`: Fireworks AI, `FIREWORKS_API_KEY`, `https://api.fireworks.ai/inference/v1`
- `xai`: xAI Grok, `XAI_API_KEY`, `https://api.x.ai/v1`
- `github-models`: GitHub Models (free with a GitHub token), `GITHUB_TOKEN`, `https://models.github.ai/inference`
- `huggingface`: Hugging Face router, `HF_TOKEN`, `https://router.huggingface.co/v1`
- `hyperbolic`: Hyperbolic, `HYPERBOLIC_API_KEY`, `https://api.hyperbolic.xyz/v1`
- `moonshot`: Moonshot / Kimi, `MOONSHOT_API_KEY`
- `ollama`: local, no key, `http://localhost:11434/v1`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL` (mirror `lmstudio`)
- `llamacpp`: local llama.cpp server, no key, `http://localhost:8080/v1`

## Key decisions
- Prefer providers with a free tier or local use first: `ollama`, `github-models`, `huggingface`, `together`.
- Reuse the failure classification already in the registry (auth/quota/rate_limit...); do not special-case.

## Next steps
1. Read `src/providers/builtin.ts` and `registry.ts`; copy the `lmstudio` entry for `ollama`.
2. Add the entry, a docs row, and a registry test in `test/` using a stubbed fetch.
3. Check the key-paste flow (see `handoffs/done/2026-11-30-provider-key-paste.md`) picks up the new key variable.

## Open questions
- Default model id per provider (verify against vendor docs; do not guess).
