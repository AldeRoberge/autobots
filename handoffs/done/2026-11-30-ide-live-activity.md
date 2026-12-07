---
status: done
completed: 2026-12-01T04:41:22Z
---

# IDE chat: live activity instead of a bare "Working…"

## Task
The IDE chat only showed "Working… Ns · esc to interrupt" (French: "En cours"). Wanted: show what is happening under the
hood: streaming of the answer as it arrives, errors, retries, fallbacks.

## Status
- In progress. Backend: provider streaming (SSE) + new `trying` event + note levels. UI: live activity feed under the answer.

## Key decisions
- Providers streamed nothing (one `delta` at the end). Add real `stream: true` in `src/providers/client.ts` chat() when no tools,
  falling back to JSON if the server does not answer with an event stream.
- Registry gets an optional `hooks {onDelta,onReset}` arg; a failed model/provider after partial text calls `onReset`.
- Chat events: `trying` (backend, model, index/total) and `level` on `note`. Engines already stream raw stdout via `delta`.
- UI derives phase (connecting / waiting for first token / streaming with chars and rate) and keeps a timestamped feed.

## Files touched
(see below, updated as work proceeds)

## Next steps
- Verify in the UI; translate new strings in ui/lib/i18n/fr.js and es.js.

## Open questions / blockers
- Engine CLIs (claude, codex) emit plain stdout; tool-call level detail would need their JSON output modes.
