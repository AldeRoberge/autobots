---
status: done
completed: 2026-12-01T04:41:22Z
---

# Logo blink/wink on click

**Task**: Make the autobots robot icon (top-left, `.brand` in `ui/index.html`) blink or wink when clicked.

**Status**: Implemented; browser verification in progress.

**Key decisions**
- Eyes are SVG `<circle>`s, so a CSS `scaleY` keyframe animation does the blink (no markup change).
- 35% of clicks wink (right eye only), the rest blink both eyes. Disabled under `prefers-reduced-motion`.
- Click still navigates to `#home`.

**Files touched**
- `ui/lib/brand-blink.js` (new): click handler toggles `.blink` / `.wink` on `.brand`.
- `ui/app.js`: imports it.
- `ui/app.css`: `.brand circle` + `@keyframes eye-blink`.

**Next steps**: confirm visually at http://127.0.0.1:4790/#home; tweak timing (`.35s`) or add a smile if wanted.

## Follow-up: splash screen
Added `#splash` in `ui/index.html` (mascot SVG + smile), CSS in `ui/app.css` (blur backdrop, eyes squint to scaleY .35, smile draws in, fade-out from 1.7s to 2.2s), and `ui/lib/splash.js` (removes it on animationend, click, or at 3s max; skipped under reduced motion). Verified computed styles by seeking animations; no screenshot (browser pane was hidden). Not committed.

**Open questions**: none.
