---
status: done
---

# Subscriptions: Antigravity read live, and clean French/Spanish

- **Task**: Alexandre asked for Antigravity, Cursor and the rest in the Subscriptions tab, not only Claude, and the "Your Claude subscriptions" dialog showed mixed French/English ("instead sur quietly", "sur pace"). While this thread worked, PR #70 (another thread) merged the multi-provider tab itself; this branch was rebuilt on top of it and adds what #70 left out.
- **Status**: done; PR opened from `claude/project-thread-5nwovm`, merged once checks pass. `npm run check` passes.
- **Key decisions**:
  - Antigravity has no public usage API. `src/antigravity.ts` reads the running app's language server: finds the process (PowerShell `Get-CimInstance` on Windows, `ps` elsewhere), takes `--csrf_token` from its command line, finds its listening ports (`netstat -ano` / `lsof` / `ss`), and POSTs Connect-protocol JSON to `https://127.0.0.1:<port>/exa.language_server_pb.LanguageServerService/GetUserStatus` (then `RetrieveUserQuotaSummary`), self-signed cert accepted on loopback only. Windows become "Gemini · weekly", "Claude and GPT · 5-hour"… A missing `remainingFraction` next to a reset time means 0 left (protobuf drops zeros). Response shapes come from public issue write-ups (OFK0/ai-usage-tracker#74, firejune/AgentBridge#34), not a live capture: verify on Alexandre's PC.
  - The Accounts watcher gets it through the `antigravity` option (wired in `src/cli.ts`, not by default, so tests never spawn processes). Source `local`, no fail backoff. Once seen, a closed app keeps the last numbers marked as an error. `AUTOBOTS_ANTIGRAVITY=off` disables it.
  - An account with no address (Antigravity when the app does not say) pairs with the first unmatched listed account of its provider. Antigravity's main window is its most used weekly quota.
  - i18n bug root cause: generic catalog patterns like `{0} of {1}` / `{0} on {1}` matched untranslated sentences and translated just the word "of"/"on". `ui/lib/i18n.js` now marks patterns with under 6 letters of fixed text as weak: they apply only when every capture is a value (known text, a number, a name), and strong patterns are tried first. Times in translated sentences switch to 24-hour. Every string of the tab and its dialogs now has French and Spanish (`test/i18n.test.ts` checks a sample).
  - Dialog renamed "Your AI subscriptions" with rewritten wording; the Add account dialog has an Antigravity choice with "Check now".
- **Files touched**: `src/antigravity.ts` (new), `src/accounts.ts`, `src/cli.ts`, `src/subscriptions.ts`, `ui/lib/i18n.js`, `ui/lib/i18n/fr.js`, `ui/lib/i18n/es.js`, `ui/views/usage.js`, `ui/views/accounts.js`, `docs/reference.md`, `docs/engines-and-providers.md`, `test/antigravity-quota.test.ts`, `test/i18n.test.ts` (new), `test/subscriptions.test.ts`.
- **Next steps**: On Alexandre's PC with Antigravity open: Subscriptions → Add account → Antigravity → Check now. If it says the quota could not be read, capture the language server's answer to adjust the parser.
- **Open questions / blockers**: Antigravity's local API is unofficial and may change between app versions.
