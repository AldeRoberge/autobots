// @ts-check
// Autobots UI: no framework, no build. All dynamic text goes through textContent (no innerHTML on data).
// This is the entry point index.html loads; the page is split into ES modules under lib/, views/, panels/, dialogs/ and shell/.
import { initI18n } from './lib/i18n.js';
import { boot } from './shell/boot.js';
import './lib/context-menu.js';
import './lib/brand-blink.js';
import './lib/splash.js';

// The catalog loads first so the very first render is already translated.
await initI18n();
boot();
// Lets the dashboard install as an app (needs localhost or HTTPS; elsewhere there is no service worker and nothing changes).
navigator.serviceWorker?.register('sw.js').catch(() => {});
