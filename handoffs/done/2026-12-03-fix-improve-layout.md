---
status: done
---

# Fix "Make them better" layout

## Task
User reported that the "Les améliorer" (Make them better) section on the Providers page is broken: in each row, the provider name and reason text were squeezed into a narrow column (about 90px) by the two buttons ("Changer de modèle", "Tester maintenant") sitting beside it.

## Status
- Done: found the rules in `ui/app.css` (`.imp-row`, `.imp-row .acts`, and a mobile media query).
- Done: changed the row to a two-column grid. The icon takes the first column, and the text and buttons share the second. Buttons now sit under the text.
- Done: verified in the Browser pane after a reload. The text column is about 632px wide and the buttons sit below the text.
- Not done: no visual check at mobile width; no automated tests run.
- Side note: the autobots background server stopped when its task ended, and was restarted with `node src/cli.ts up`.

## Key decisions
- Used a grid with buttons in the second column, not a width-based media query, so the layout does not depend on the pane width.
- Removed the old `.imp-row { flex-wrap: wrap }` rule from the 560px media query, because the grid replaces it.

## Files touched
- `ui/app.css`
- `handoffs/2026-12-03-fix-improve-layout.md` (this file)

## Next steps
1. Check the section at a narrow width (about 375px) to confirm the buttons still wrap cleanly.
2. Commit when ready.

## Open questions / blockers
- None.
