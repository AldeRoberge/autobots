// @ts-check
// The Settings tab and themes.
import { api } from '../lib/api.js';
import { toast } from '../lib/dialog.js';
import { h } from '../lib/dom.js';
import { when } from '../lib/format.js';
import { canNotify, notifyOn, setNotify } from '../lib/task-notify.js';
import { addTemplate, setTemplates, templates } from '../lib/templates.js';
import { LANGS, currentLang, setLang } from '../lib/i18n.js';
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
  { id: 'aero', name: 'Aero Splash', note: 'Glossy glass, sky blue and grass green', colors: ['#d9f0fb', '#1596e0', '#0a3550'] },
  { id: 'solarpunk', name: 'Solarpunk Garden', note: 'Sunlit paper, leaf green and warm gold', colors: ['#f3efd9', '#2e8b3d', '#23361d'] },
  { id: 'year-3000', name: 'Year 3000', note: 'Deep space with neon cyan glow', colors: ['#07041a', '#00f0ff', '#e8f6ff'] },
];
export const currentTheme = () => { try { const t = localStorage.getItem('theme'); return THEMES.some((x) => x.id === t) ? t : 'system'; } catch { return 'system'; } };
export function applyTheme(id) {
  if (!id || id === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = id;
  try { localStorage.setItem('theme', id || 'system'); } catch {}
  if (view.name === 'settings') render(true);
}
/** Settings as one JSON file: the safe part of config.json, plus this browser's theme and saved prompts. No keys or tokens. */
async function exportAll() {
  try {
    const file = { config: await api('/api/settings/export'), theme: currentTheme(), templates: templates() };
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    h('a', { href: url, download: 'autobots-settings.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) { toast(e.message, true); }
}
async function importAll(input) {
  const picked = input.files?.[0];
  if (!picked) return;
  try {
    const file = JSON.parse(await picked.text());
    const r = file.config ? await api('/api/settings/import', { settings: file.config }) : { applied: [], ignored: [] };
    if (Array.isArray(file.templates)) setTemplates([...templates(), ...file.templates.filter((x) => typeof x === 'string')]);
    if (THEMES.some((x) => x.id === file.theme)) applyTheme(file.theme);
    toast(r.applied.length ? 'Settings imported. Restart autobots to apply them.' : 'Settings imported');
    render(true);
  } catch (e) { toast(`Could not import: ${e.message}`, true); }
  input.value = '';
}
function transferSection() {
  const input = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: (e) => importAll(e.currentTarget) });
  return [
    h('h3', null, 'Export and import'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
      h('button', { type: 'button', class: 'btn', title: 'Keys, tokens and commands are left out', onclick: exportAll }, 'Export settings'),
      h('button', { type: 'button', class: 'btn', onclick: () => input.click() }, 'Import settings'),
      input),
  ];
}
/** @type {{ version: string, commit: string, builtAt: string, startedAt: string } | null} */
let about = null;
let aboutAsked = false;
/** Version and build stamp of the running server (GET /api/health), read once when Settings first opens. */
function aboutSection() {
  if (!aboutAsked) {
    aboutAsked = true;
    api('/api/health').then((i) => { about = i; if (view.name === 'settings') render(true); }, () => { aboutAsked = false; });
  }
  if (!about) return [h('h3', null, 'About')];
  const repo = 'https://github.com/AldeRoberge/autobots';
  const rows = [
    ['Version', about.version],
    ['Commit', about.commit ? h('a', { href: `${repo}/commit/${about.commit}`, target: '_blank', rel: 'noreferrer', 'data-notr': true }, about.commit) : 'unknown'],
    ['Built', about.builtAt ? [new Date(about.builtAt).toLocaleString(), ' · ', when(Date.parse(about.builtAt))] : 'unknown'],
    ['Started', when(Date.parse(about.startedAt))],
  ];
  return [
    h('h3', null, 'About'),
    h('div', { class: 'box' }, rows.map(([k, v]) => h('div', { class: 'row', style: 'padding:8px 16px;align-items:center;gap:8px;flex-wrap:wrap' },
      h('b', { style: 'min-width:90px' }, k), h('span', { style: 'flex:1;min-width:0;overflow-wrap:anywhere' }, v)))),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' },
      h('a', { class: 'btn', href: 'changelog/' }, 'Changelog'),
      h('a', { class: 'btn', href: 'status/' }, 'Status'),
      h('a', { class: 'btn', href: 'api/openapi.json' }, 'API description')),
  ];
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
  const lang = currentLang();
  const langs = h('div', { class: 'theme-grid', role: 'group', 'aria-label': 'Language' }, LANGS.map((l) =>
    h('button', { type: 'button', class: 'theme-opt', 'aria-pressed': lang === l.id ? 'true' : 'false', lang: l.id, 'data-notr': true, onclick: () => setLang(l.id) },
      h('b', null, l.name))));
  const redraw = () => render(true);
  const notify = canNotify() ? [
    h('h3', null, 'Notifications'),
    h('button', { type: 'button', class: 'btn', 'aria-pressed': notifyOn() ? 'true' : 'false', onclick: async () => {
      const want = !notifyOn();
      if ((await setNotify(want)) !== want) toast('The browser refused notifications for this page', true);
      redraw();
    } }, notifyOn() ? 'Turn notifications off' : 'Notify me when tasks finish, fail or need me'),
  ] : null;
  const saved = templates();
  const draft = h('input', { type: 'text', placeholder: 'A prompt you use often', 'aria-label': 'New saved prompt', style: 'flex:1 1 240px' });
  const addDraft = (e) => { e.preventDefault(); if (draft.value.trim()) (addTemplate(draft.value), redraw()); };
  const prompts = [
    h('h3', null, 'Saved prompts'),
    saved.length ? h('div', { class: 'box' }, saved.map((x, i) => h('div', { class: 'row', style: 'padding:8px 16px;align-items:center;gap:8px' },
      h('span', { style: 'flex:1;min-width:0;overflow-wrap:anywhere', 'data-notr': true }, x),
      h('button', { type: 'button', class: 'btn sm', onclick: () => (setTemplates(saved.filter((_, j) => j !== i)), redraw()) }, 'Remove')))) : null,
    h('form', { onsubmit: addDraft, style: 'display:flex;gap:8px;margin-top:8px;flex-wrap:wrap' }, draft, h('button', { type: 'submit', class: 'btn' }, 'Save prompt')),
  ];
  return h('div', null,
    h('h2', null, 'Settings'),
    h('h3', null, 'Language'),
    langs,
    h('h3', null, 'Theme'),
    grid,
    notify,
    prompts,
    S.hosted ? null : transferSection(),
    aboutSection(),
    ob && !S.hosted ? [
      h('h3', null, 'Setup'),
      h('div', { class: 'box' }, ob.steps.map((s) => h('div', { class: 'row', style: 'padding:8px 16px;align-items:center;flex-wrap:wrap;row-gap:2px' },
        h('span', { class: `dot ${SU_DOT[s.status]}`, style: 'margin-top:0' }), h('b', { style: 'min-width:110px' }, s.label), h('span', { class: 'meta', style: 'margin:0;flex:1 1 220px;min-width:0;overflow-wrap:anywhere' }, s.detail)))),
      h('div', { style: 'margin-top:10px' }, h('a', { class: 'btn', href: '#onboarding' }, ob.done ? 'Open setup' : 'Continue setup')),
    ] : null);
}
