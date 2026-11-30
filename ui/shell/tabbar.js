// @ts-check
// The phone tab bar and its More sheet.
import { act } from '../lib/dialog.js';
import { $, h, ico } from '../lib/dom.js';
import { askToggle } from '../panels/ask.js';
import { navTabs, tabIcon, view } from './nav.js';
import { S } from '../state.js';
import { allAgents } from '../views/team.js';

// ───────── phone tab bar, like the GitHub and Claude apps ─────────
const BAR = [['home', 'Home'], ['team', 'Agents'], ['projects', 'Projects'], ['tasks', 'Tasks']];
export function paintTabbar(counts) {
  const cur = view.name === 'project' ? 'projects' : view.name;
  const more = !BAR.some(([k]) => k === cur);
  const ag = allAgents().length;
  const badge = { home: counts.home, team: ag || '', tasks: counts.tasks || '' };
  $('#tabbar').replaceChildren(
    ...BAR.map(([k, label]) => h('a', { href: `#${k}`, 'aria-current': cur === k ? 'page' : null }, tabIcon(k), h('span', null, label), badge[k] ? h('i', { class: `tb-n${k === 'home' ? ' attn' : ''}` }, badge[k]) : null)),
    h('button', { type: 'button', 'aria-current': more ? 'page' : null, 'aria-haspopup': 'true', onclick: openMore }, tabIcon('more'), h('span', null, 'More')));
}
function openMore() {
  const sheet = $('#sheet');
  const close = () => sheet.classList.remove('on');
  const go = (k) => () => { close(); location.hash = `#${k}`; };
  sheet.replaceChildren(
    h('div', { class: 'sheet-bg', onclick: close }),
    h('div', { class: 'sheet-in', role: 'dialog', 'aria-label': 'More' },
      h('div', { class: 'grab' }),
      navTabs().filter(([k]) => !BAR.some(([b]) => b === k)).map(([k, label]) => h('button', { type: 'button', class: 'li', onclick: go(k) }, h('span', { class: 'li-i' }, tabIcon(k)), h('span', { class: 'grow' }, label), ico('chev', 'muted'))),
      S && !S.hosted ? h('button', { type: 'button', class: 'li', onclick: () => { close(); askToggle(true); } }, h('span', { class: 'li-i' }, ico('sparkle')), h('span', { class: 'grow' }, 'Ask AI'), ico('chev', 'muted')) : null,
      S && !S.hosted ? h('button', { type: 'button', class: 'li', onclick: () => { close(); act('/api/runner', { paused: !S.computer.paused }); } }, h('span', { class: 'li-i' }, tabIcon(S.computer.paused ? 'play' : 'pause')), h('span', { class: 'grow' }, S.computer.paused ? 'Resume all work' : 'Pause all work')) : null,
      h('button', { type: 'button', class: 'li', onclick: () => { close(); $('#theme').click(); } }, h('span', { class: 'li-i' }, tabIcon('theme')), h('span', { class: 'grow' }, 'Toggle light or dark'))));
  sheet.classList.add('on');
}
