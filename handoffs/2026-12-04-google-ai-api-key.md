# Add Google AI API key support

## Task
Thread "Add Google AI API key support" (Alex, project Autobots). Requested: support a Google AI API key in autobots, following how existing providers and keys are handled (see the Cursor / Codex / Antigravity subscription work). Coordinator read it as: a Google AI key usable as a provider credential, with UI/docs/tests as for other providers. Open a PR when done.

## Status
- Done: found that Google AI Studio (Gemini) keys already work via the `gemini` built-in provider (`GEMINI_API_KEY`) and the `/gemini` passthrough (`src/passthrough.ts`).
- Done: `GOOGLE_API_KEY` accepted as an alias for the gemini provider; tests, docs.
- Done: `npm test` 715/716 pass (1 todo pre-existing), typecheck and lint clean.
- Done: draft PR #75 https://github.com/AldeRoberge/autobots/pull/75, assigned to AldeRoberge. Review request refused by GitHub (author cannot request own review); best-effort, not retried.
- Done: marked ready and squash-merged to main as 41000c1 ("Accept GOOGLE_API_KEY for the Gemini provider (#75)") on Alex's "commit to main" request.
- Known: macOS CI job `test/orchestrator.test.ts:84` fails on main too (pre-existing, not this change).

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
1. Review PR #75 and mark it ready for review, then merge if it looks right.

## Open questions / blockers
- The request is ambiguous; if Alex wanted something beyond the alias (e.g. a separate Google provider or Vertex AI), that is not covered here.
