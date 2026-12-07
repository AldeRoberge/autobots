---
status: done
completed: 2026-12-01T04:41:22Z
---

# Localization (English / French / Spanish) + language switch in Settings

**Task**: Add a language switch in Settings and localize the app to French, Spanish and English.

**Status**: Done. fr.js (1178) and es.js (1181) catalogs generated from the UI strings. Translator logic checked in Node; not yet eyeballed in the browser (pane was hidden).

**Key decisions**
- The UI code is ~300 KB of hard-coded English, so call sites are NOT rewritten. English text is the key: `ui/lib/i18n.js` loads `ui/lib/i18n/{fr,es}.js` (English -> translation maps) and a MutationObserver translates text nodes and title/placeholder/aria-label/alt as the DOM is built (before paint). `h()`'s button-icon regexes still see English because translation happens after creation.
- Catalog keys may contain `{0}`, `{1}` placeholders matching any text (captured text is translated too) for counts/names.
- Language change = save `localStorage.lang` and reload (strings built in memory get rebuilt). Default: saved choice, else `navigator.languages`, else English.
- `data-notr` on an element opts it out (language picker names stay native). `pre/code/textarea` are never translated.
- Server-sent text (src/*.ts messages, onboarding step labels) is NOT translated yet.

**Files touched**: `ui/lib/i18n.js` (new), `ui/lib/i18n/fr.js`, `ui/lib/i18n/es.js` (new), `ui/app.js` (await initI18n), `ui/views/settings.js` (Language section).

**Next steps**: review translations in the browser; translate server messages if wanted; add new strings to both catalogs when adding UI text (missing ones fall back to English).

**Open questions**: none.
