// @ts-check
// Shown when the address names a page that does not exist, instead of silently showing the Overview.
import { h } from '../lib/dom.js';

export function notFoundView() {
  const page = decodeURIComponent(location.hash.slice(1).split('/')[0] || '');
  return h('div', { class: 'box' }, h('div', { class: 'empty' }, h('p', { style: 'font-size:var(--fs-lg)' }, 'Page not found'), h('p', { class: 'muted' }, `There is no page called "${page}".`), h('a', { class: 'btn primary', href: '#home' }, 'Back to the Overview')));
}
