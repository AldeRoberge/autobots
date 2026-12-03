// @ts-check
// The current view, the tab list and the tab icons.
import { ICONS, ico } from '../lib/dom.js';
import { S } from '../state.js';

// ───────── shell ─────────
export const view ={ name: 'home' };
export const TABS = [['home', 'Overview'], ['team', 'Agents'], ['tasks', 'Tasks'], ['projects', 'Projects'], ['ide', 'IDE'], ['branches', 'Branches'], ['ideas', 'Ideas'], ['providers', 'Providers'], ['usage', 'Subscriptions'], ['requests', 'Requests'], ['carte', 'Carte'], ['activity', 'Activity'], ['computers', 'Computers'], ['onboarding', 'Setup'], ['settings', 'Settings']];
/** Once setup is finished (or on the read-only copy, which has none) the Setup tab goes away; Settings links to it instead. */
export const setupHidden = () => !S.onboarding || S.onboarding.done;
/** The tabs to list in the sidebar, the More sheet and the Go to menu. The Setup page itself stays reachable at #onboarding. */
export const navTabs = () => TABS.filter(([k]) => k !== 'onboarding' || !setupHidden());
// Inline SVG icons for the header tabs (static strings, stroke uses currentColor).
export const TAB_ICONS = {
  home: '<path d="M2 7.5 8 2.5l6 5V14H10v-3.5H6V14H2z"/>',
  team: '<rect x="3.5" y="5.5" width="9" height="7" rx="2"/><path d="M8 2.5v3M1.5 9v1.5M14.5 9v1.5"/><circle cx="6.3" cy="9" r=".6" fill="currentColor"/><circle cx="9.7" cy="9" r=".6" fill="currentColor"/>',
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
  play: '<path d="M4.5 2.8v10.4L13 8z"/>',
  theme: '<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/>',
  more: '<circle cx="3.5" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12.5" cy="8" r="1" fill="currentColor"/>',
  ide: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 3 7 13"/>',
  tasks: '<rect x="2" y="2" width="12" height="12" rx="2"/><path d="m5 8.3 2 2 4-4.3"/>',
  projects: '<path d="M2 4.5c0-.8.7-1.5 1.5-1.5h3l1.5 1.5h4.5c.8 0 1.5.7 1.5 1.5v6c0 .8-.7 1.5-1.5 1.5h-9c-.8 0-1.5-.7-1.5-1.5z"/><path d="M5.5 8.5h5M5.5 10.8h3"/>',
  ideas: '<path d="M6 12.5h4M6.5 14.5h3M8 1.8a4.2 4.2 0 0 0-2.6 7.5c.5.4.6.9.6 1.4h4c0-.5.1-1 .6-1.4A4.2 4.2 0 0 0 8 1.8z"/>',
  branches: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="6" r="1.5"/><path d="M4.5 5v6M11.5 7.5c0 2.5-3 2.5-7 3.5"/>',
  stats: '<path d="M2.5 13.5h11"/><path d="M4.5 11V8M8 11V4.5M11.5 11V6.5"/>',
  providers: '<path d="M6 2v3M10 2v3M4 5h8v2.5a4 4 0 0 1-8 0zM8 11.5V14"/>',
  carte: '<circle cx="4" cy="4" r="2"/><circle cx="12" cy="5" r="2"/><circle cx="8" cy="12" r="2"/><path d="M5.6 5.2 6.8 10.4M10.4 6l-1.6 4.6"/>',
  requests: '<path d="M2 8h3.5M10.5 8H14M5.5 8 8 3l2.5 5M5.5 8 8 13l2.5-5"/>',
  usage: '<path d="M2.2 11.5a6 6 0 1 1 11.6 0"/><path d="M8 9.6 10.6 6"/><circle cx="8" cy="10" r=".9" fill="currentColor"/>',
  computers: '<rect x="2" y="2.5" width="12" height="8.5" rx="1.5"/><path d="M6 14h4M8 11v3"/>',
  activity: '<path d="M1.5 8h3l2-4.5 3 9 2-4.5h3"/>',
  onboarding: '<path d="M2.5 4.2l1.2 1.2 2-2.2M2.5 9.2l1.2 1.2 2-2.2M8 4.5h5.5M8 9.5h5.5M2.5 13h11"/>',
  settings: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.3 3.3l1.4 1.4M11.3 11.3l1.4 1.4M3.3 12.7l1.4-1.4M11.3 4.7l1.4-1.4"/>',
};
export const tabIcon = (k) => {
  const s = document.createElement('span');
  s.className = 'ico';
  s.setAttribute('aria-hidden', 'true');
  for (const [n, d] of Object.entries(TAB_ICONS)) ICONS[n] ??= d;
  s.append(ico(k, '', 16));
  return s;
};
