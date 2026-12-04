---
status: done
completed: 2026-12-02T14:32:20Z
---

# Cute splash screen animation

**Task**: Alexandre said the splash screen blink "is extremely ugly, it should be cute". Replace it with a friendly animation.

**Status**: Done. PR open on `claude/project-thread-laltbs`, awaiting review.

**What was wrong**: the eyes squashed to `scaleY(.35)` and stayed there, so the robot ended on a flat, sleepy squint that read as smug.

**New timeline** (2.35s total, splash.js still caps at 3s and skips under reduced motion):
- 0 to .7s: the bot drops in and lands with squash and stretch; a soft shadow grows under it; the antenna wobbles.
- .8s: one quick natural blink (close and open).
- 1.1s: eyes turn into happy `^ ^` arcs, pink cheeks blush in, the smile draws, the head does a small tilt, the antenna bulb pings and a little heart floats up.
- 1.9s: the splash fades while the bot drifts up and shrinks slightly.

**Key decisions**
- Pure CSS + inline SVG, no JS changes. Nested `<g>` groups (`.sb-hop`, `.sb-head`, `.sb-antenna`) so transform animations don't fight each other.
- Blush and heart use `--blush` (#ff7eb6) set on `.splash`, readable on dark and light themes.
- The header logo blink (`.brand`, `eye-blink`) is untouched.

**Files touched**: `ui/index.html` (splash markup), `ui/app.css` (splash styles and keyframes).

**Verification**: frames rendered with Playwright by seeking the animations (dark and light). GIFs in the project files under `splash-blink/`. `npm run lint`, `npm run typecheck`, `npm test` all pass.

**Next steps**: tune timings if Alexandre wants it shorter or longer (change the `1.1s` happy beat and the `1.9s` fade together).

**Open questions**: none.
