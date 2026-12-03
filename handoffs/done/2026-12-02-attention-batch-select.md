---
status: done
completed: 2026-12-02T14:32:18Z
---

# Batch selection in "Needs your attention"

## Task
Alexandre asked to "allow batch selecting" in the Overview's "Needs your attention" list (French UI: "Requiert votre
attention"). Each blocked task there has its own Retry, Cancel and Copy buttons; there was no way to act on several.
Goal: a tick box per row, a select-all control, a visible count, and bulk Retry, Cancel and Copy for the ticked rows,
with the per-row buttons unchanged.

## Status
Done. `npm run lint` 0 errors (2 old warnings in `ui/dialogs/connection.js`), `npm run typecheck` passed,
`npm test` 631 tests, 630 pass, 0 fail, 1 todo. Checked in Chromium against a mocked state with 6 blocked tasks
(dark/French, light/English, phone): shift-click range, indeterminate select-all, Esc clears, bulk Cancel confirm
then one POST per task. Screenshots in the project files under `attention-batch/`.

## Key decisions
- Follows the Projects table's selection pattern (`ui/views/projects/table.js`): tick box per row, a select-all box
  that goes indeterminate on a partial selection, shift-click to tick a range, "{0} selected" count.
- Clicking a row still opens the task detail; only the tick box selects, so the existing row behaviour is kept.
- Selection is repainted in place (no full `render()`), and lives in a module-level set in `ui/views/home.js` that
  survives the view being rebuilt by runner updates; ids that leave the list are dropped.
- Bulk Cancel asks first (`askDialog`, danger tone, lists the tasks) when more than one task is ticked. Retry does not.
- Requests run one after another, like the existing "Retry all", so the server sees the same load as before.
- Hidden in the hosted read-only copy and when the list has a single task.

## Files touched
- `ui/views/home.js`
- `ui/components.js` (`taskRow` takes an optional pick box)
- `ui/app.css`
- `ui/lib/i18n/fr.js`, `ui/lib/i18n/es.js` (new strings, plus `tasks` so "Applies to N tasks" translates)
- `handoffs/done/2026-12-02-attention-batch-select.md`

## Next steps
- Review and merge the PR. Possible follow-up: the same selection on the Tasks tab's Blocked filter.

## Open questions / blockers
None.
