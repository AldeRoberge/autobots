# Claude subscriptions usage dashboard

- **Task**: A dashboard in the autobots UI that shows every Claude subscription (one per account), with % left, consumption rate and a prediction of when each runs out, plus email updates on usage ("Slow down, you've used 50% of all your Claude subscriptions") sent only to the owner's address.
- **Status**: done, in a pull request on `claude/project-thread-bgtq04`. `npm run check` passes (648 tests). Checked visually in dark, light and phone widths with demo data (screenshots in the project files, `subscriptions-dashboard/`).
- **Key decisions**:
  - Reuses the existing Accounts watcher (Anthropic's OAuth usage API: 5-hour and 7-day windows) and `data/history.json`; no new data source. The weekly (7-day) window is what a subscription is judged by.
  - Rate = slope of the last 24 h of readings (≥3 samples over ≥1 h), else the average since the week started (after 2 h). Projections are labelled "est." everywhere.
  - Fleet projection simulates each account at its own rate with refills at reset, up to the last current reset.
  - Expected accounts and email settings live in `data/subscriptions.json` (owner-only, never committed: the repo is public). Listed-but-not-signed-in accounts show as gaps, never 0%.
  - Email via a small built-in SMTP client (`src/smtp.ts`, TLS 465 or STARTTLS 587, no dependency). One recipient only, re-checked at send time. Dedup state in `data/usage-mail.json`.
  - Hosted read-only copy: addresses and mail settings are stripped (`sanitizeSubscriptions`).
- **Files touched**: `src/subscriptions.ts`, `src/smtp.ts`, `src/usagemail.ts` (new); `src/server.ts`, `src/cli.ts`, `src/runner.ts`, `src/publish.ts`, `src/routes/accounts.ts`; `ui/views/usage.js` (new), `ui/shell/nav.js`, `ui/shell/render.js`, `ui/app.css`; `test/subscriptions.test.ts` (new), `test/server.test.ts`; `docs/engines-and-providers.md`, `docs/configuration.md`.
- **Next steps**: Alexandre signs in the four accounts (Subscriptions tab → Sign in), lists them with Edit list, sets the recipient and a Gmail app password under Email settings, presses Send test email.
- **Open questions / blockers**: Needs a Gmail app password (or other SMTP) from Alexandre to send. French/Spanish translations of the new strings are not added yet.
