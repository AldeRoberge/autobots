# Add Google AI API key support

## Task
Thread "Add Google AI API key support" (Alex, project Autobots). Requested: support a Google AI API key in autobots, following how existing providers and keys are handled (see the Cursor / Codex / Antigravity subscription work). Coordinator read it as: a Google AI key usable as a provider credential, with UI/docs/tests as for other providers. Open a PR when done.

## Status
- Done: found that Google AI Studio (Gemini) keys already work via the `gemini` built-in provider (`GEMINI_API_KEY`) and the `/gemini` passthrough (`src/passthrough.ts`).
- In progress: add `GOOGLE_API_KEY` as an accepted alias (Google's own SDKs use that name too).
- Remaining: tests, docs, PR.

## Key decisions
- Keep `GEMINI_API_KEY` as the primary var so the Providers UI, keys.json slot and existing docs stay the same.
- Add optional `keyAliases` on `ProviderPlugin`: the first var is satisfied by any alias, and the alias value becomes the key.
- Alternative (not chosen): a second `vars` entry. That would make both keys required and break the UI.

## Files touched
- src/providers/types.ts (keyAliases field)
- src/providers/builtin.ts (gemini keyAliases)
- src/providers/registry.ts (resolve uses aliases)
- src/passthrough.ts (missing-key message names both vars)
- test/providers.test.ts (alias test)
- docs/engines-and-providers.md, docs/reference.md (mention GOOGLE_API_KEY)

## Next steps
1. Run `npm test` (or the relevant test files) and fix failures.
2. Commit, push `claude/project-thread-m4752g`, open a draft PR with the project's attribution lines.

## Open questions / blockers
- The request is ambiguous; if Alex wanted something beyond the alias (e.g. a separate Google provider or Vertex AI), that is not covered here.
