---
status: done
---

# Handoff: document the OpenAI-compatible endpoint and request journal

## Task
Write user docs for the new `/v1` OpenAI-compatible endpoint and the Requests tab, and link them from the docs index and the architecture source map. Documentation only: do not touch `src/`, `ui/` or `test/`. Do not commit.

## Status
- Done: `docs/openai-endpoint.md` created.
- Done: link added to `docs/README.md`.
- Done: rows added to `ARCHITECTURE.md` source map (`requests.ts`, `pricing.ts`, `routes/gateway.ts`).
- Not done: no dashboard view table in `ARCHITECTURE.md` lists views by name, so `ui/views/requests.js` was not added.

## Key decisions
- Port left as a placeholder (`<port>`): the server port is not fixed in the docs I read.
- Costs and privacy switch documented as given in the brief.
- Commands shown in ```powershell blocks.

## Files touched
- `docs/openai-endpoint.md` (new)
- `docs/README.md`
- `ARCHITECTURE.md`
- `handoffs/2026-12-03-openai-endpoint-docs.md` (this file)

## Next steps
- Check the port the server actually prints on start and replace `<port>` in `docs/openai-endpoint.md`.
- Consider a French version (`docs/fr/`) if the docs index is translated.

## Open questions / blockers
- None blocking.
