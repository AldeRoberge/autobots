// @ts-check
// Autobots UI: no framework, no build. All dynamic text goes through textContent (no innerHTML on data).
// This is the entry point index.html loads; the page is split into ES modules under lib/, views/, panels/, dialogs/ and shell/.
import { boot } from './shell/boot.js';
import './lib/context-menu.js';

boot();
