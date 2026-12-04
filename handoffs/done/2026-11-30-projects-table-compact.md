---
status: done
completed: 2026-12-01T12:59:22Z
---

# Projects table: compact rows

- **Task**: The Projects table rows are too tall (name, remote, pushed and delivery stacked in the name cell). Put those details inline in table columns.
- **Status**: In progress. Plan: move remote/pushed/delivery out of the name cell into columns, single-line rows.
- **Key decisions**: New hideable columns `pushed` and `deliver` (ui/views/projects/table.js); name cell stays one line.
- **Files touched**: ui/views/projects/table.js, ui/app.css
- **Next steps**: Verify in browser; check i18n strings (fr/es) for new headers.
- **Open questions**: none
