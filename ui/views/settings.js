// @ts-check
// The Settings tab and themes.
import { h } from '../lib/dom.js';
import { view } from '../shell/nav.js';
import { render } from '../shell/render.js';
import { S } from '../state.js';
import { SU_DOT } from './setup.js';

// Themes. 'system' follows the OS; 'dark'/'light' are built in; the rest are custom (CSS in app.css).
export const THEMES = [
  { id: 'system', name: 'Match my computer', note: 'Light or dark, whichever your system uses' },
  { id: 'dark', name: 'Midnight Coder', note: 'The classic dark look', colors: ['#0d1117', '#2f81f7', '#e6edf3'] },
  { id: 'light', name: 'Daytime Paper', note: 'Plain white, easy on sunny days', colors: ['#ffffff', '#0969da', '#1f2328'] },
  { id: 'brushed-toaster', name: 'Brushed Toaster', note: 'Grey metal, glossy blue buttons, very 2006', colors: ['#e6e6e6', '#1f5fbf', '#111111'] },
  { id: 'frosted-phone-2027', name: 'Tomorrow Phone', note: 'Soft glass cards and rounded everything', colors: ['#f2f2f7', '#007aff', '#000000'] },
  { id: 'beige-brick-box', name: 'Beige Brick Box', note: 'Grey window frames and a blue title bar, 1998 style', colors: ['#c0c0c0', '#000080', '#000000'] },
  { id: 'frosted-gummy-bear', name: 'Frosted Gummy Bear', note: 'Sky-blue glass with a soft glow', colors: ['#cfe3f3', '#1e6fd0', '#0b2540'] },
  { id: 'pea-soup-handheld', name: 'Pea Soup Handheld', note: 'Four shades of green, pixel font, no color', colors: ['#9bbc0f', '#0f380f', '#306230'] },
];
export const currentTheme = () => { try { return localStorage.getItem('theme') || 'system'; } catch { return 'system'; } };
export function applyTheme(id) {
  if (!id || id === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = id;
  try { localStorage.setItem('theme', id || 'system'); } catch {}
  if (view.name === 'settings') render(true);
}
export function settingsView() {
  const cur = currentTheme();
  const grid = h('div', { class: 'theme-grid', role: 'group', 'aria-label': 'Theme' }, THEMES.map((t) => {
    // Swatch colors are inline so every card shows its own theme, whatever theme the page is in now.
    const sw = t.colors
      ? h('div', { class: 'sw', style: `background:${t.colors[0]};color:${t.colors[2]}`, 'aria-hidden': 'true' }, h('div', { class: 'sw-bar', style: `background:${t.colors[1]}` }), h('div', { class: 'sw-dots' }, t.colors.map((c) => h('i', { style: `background:${c}` }))))
      : h('div', { class: 'sw sw-sys', 'aria-hidden': 'true' }, h('div', { class: 'sw-bar' }));
    return h('button', { type: 'button', class: 'theme-opt', 'aria-pressed': cur === t.id ? 'true' : 'false', title: t.note, onclick: () => applyTheme(t.id) },
      sw, h('b', null, t.name), h('span', { class: 'muted sm' }, t.note));
  }));
  const ob = S.onboarding;
  return h('div', null,
    h('h2', null, 'Settings'),
    h('h3', null, 'Theme'),
    h('p', { class: 'muted sm' }, 'Pick a look. It is saved in this browser only.'),
    grid,
    ob && !S.hosted ? [
      h('h3', null, 'Setup'),
      h('p', { class: 'muted sm' }, ob.done ? 'Setup is finished. Come back to change your project folders, sign in an engine or add API keys.' : 'Setup is not finished yet.'),
      h('div', { class: 'box' }, ob.steps.map((s) => h('div', { class: 'row', style: 'padding:8px 16px;align-items:center;flex-wrap:wrap;row-gap:2px' },
        h('span', { class: `dot ${SU_DOT[s.status]}`, style: 'margin-top:0' }), h('b', { style: 'min-width:110px' }, s.label), h('span', { class: 'meta', style: 'margin:0;flex:1 1 220px;min-width:0;overflow-wrap:anywhere' }, s.detail)))),
      h('div', { style: 'margin-top:10px' }, h('a', { class: 'btn', href: '#onboarding' }, ob.done ? 'Open setup' : 'Continue setup')),
    ] : null);
}
