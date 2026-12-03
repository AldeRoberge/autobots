---
status: done
completed: 2026-12-02T23:04:21Z
---

# Clearer "the assistant could not answer" errors

- **Task**: the task panel's assistant showed "the assistant could not answer: AggregateError". Make it say which providers were tried and why each failed, short, with no API keys, and add a test.
- **Status**: done, in a PR from `claude/project-thread-xf7y5r`. `npm run check` passes (570 tests, lint has the 2 old warnings only).
- **Root cause**: `src/providers/client.ts` built network errors from `String(e.cause)`. When `localhost` resolves to both `::1` and `127.0.0.1` (Windows) and nothing listens (e.g. Bionic on 1235 is off), Node's cause is an `AggregateError` with an empty message, so the text was literally "AggregateError". `raceChat` then threw only the first provider's error.
- **Key decisions**:
  - New `src/providers/explain.ts`: `networkReason` (walks cause / AggregateError.errors, maps codes like ECONNREFUSED to words, names host:port only, never the path or query), `failureReason` (kind in words plus short detail, retry-after for rate limits, "no key" for missing keys), `redactSecrets` (known key values and key-shaped tokens), `explainFailures`.
  - `raceChat` now throws one ProviderError listing every provider tried: `Bionic: unreachable (connection refused at localhost:1235); Groq: rate limited, retry in 40s (HTTP 429: …)`. Kind and provider of the main failure are kept for callers. This also improves the commit-message drafting errors, which use `raceChat`.
  - Ask panel `fail` events use `failureReason` too. The route allows 400 chars and reads "the assistant could not answer. <list>".
- **Files touched**: `src/providers/explain.ts` (new), `src/providers/client.ts`, `src/ask.ts`, `src/routes/tasks.ts`, `test/ask.test.ts`, `test/providers.test.ts`.
- **Next steps**: none required. Could show the same per-provider list in the Ask panel's "none of the models could answer" message.
- **Open questions**: none.
