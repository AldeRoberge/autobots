// @ts-check
// Projects tab: GitHub facts per project (status, deployment, CI) and the "checked" bar.
import { api } from '../../lib/api.js';
import { toast } from '../../lib/dialog.js';
import { h, ico } from '../../lib/dom.js';
import { when } from '../../lib/format.js';
import { busy, spinner } from '../../lib/progress.js';
import { render } from '../../shell/render.js';
import { S } from '../../state.js';

// What each project looks like from outside: its status, last deployment, CI with the latest error, and
// open pull requests. The runner reads them from GitHub with gh every 30 minutes and maps them to cells
// (src/projects.ts), so the page only draws: a badge, one detail line, a link and a tooltip per cell.
const FACTS = [
  ['status', 'Status', 'One word for the whole project: failing CI, a failed deploy or an offline site make it red. Hover a badge for every reason'],
  ['deploy', 'Last deployment', 'The newest deploy: a deploy, release, publish or Pages workflow run on the default branch, a GitHub deployment, or a deploy autobots ran'],
  ['ci', 'CI', 'The latest run of each workflow on the default branch, deploys aside. When one fails, its error line is shown; click to open the run'],
  ['prs', 'PRs', 'Open pull requests on GitHub'],
];
const TONE_ICON = { ok: 'check', bad: 'blocked', info: 'running', warn: 'attention' };

/** One fact: a badge (a link when there is somewhere to go), then a detail line with how long ago. */
export function factCell(r, key, label, c) {
  if (!c) return h('div', { class: 'fact', 'data-col': key }, h('span', { class: 'cell-lab' }, label), h('span', { class: 'tb t-muted' }, 'unknown'));
  const live = c.tone === 'info' && (c.label === 'running' || c.label === 'deploying');
  const mark = key === 'prs' && c.count ? ico('pr', '', 12) : c.tone === 'muted' ? h('i', { class: 'tb-dot', 'aria-hidden': 'true' }) : ico(TONE_ICON[c.tone] || 'queued', live ? 'spin' : '', 12);
  const badgeKids = [mark, c.label];
  const tip = c.tip;
  const badge = c.url
    ? h('a', { class: `tb t-${c.tone}`, href: c.url, target: '_blank', rel: 'noopener', title: tip, 'aria-label': `${label} for ${r.name}: ${c.label}. ${c.tip}` }, badgeKids)
    : h('span', { class: `tb t-${c.tone}`, title: tip, tabindex: '0', 'aria-label': `${label} for ${r.name}: ${c.label}. ${c.tip}` }, badgeKids);
  const det = c.detail || c.at ? h('div', { class: `f-det${key === 'ci' && c.tone === 'bad' ? ' err' : ''}`, title: c.detail || null }, c.detail ? h('span', { class: 'f-txt' }, c.detail) : null, c.detail && c.at ? h('span', { class: 'f-sep', 'aria-hidden': 'true' }, '·') : null, c.at ? when(c.at) : null) : null;
  return h('div', { class: 'fact', 'data-col': key }, h('span', { class: 'cell-lab', 'aria-hidden': 'true' }, label), h('div', { class: 'f-top' }, badge), det);
}
/** "Checked 3m ago" and a button to check every project again now. */
export function factsBar(ro) {
  const f = S.facts || {};
  const repos = S.repos || [];
  const bad = repos.filter((r) => r.view?.status?.tone === 'bad').length;
  const prs = repos.reduce((n, r) => n + (r.view?.prs?.count || 0), 0);
  const summary = h('span', { class: 'facts-sum' },
    bad ? h('span', { class: 'tb t-bad' }, ico('blocked', '', 12), `${bad} failing`) : repos.some((r) => r.view?.status?.tone === 'ok') ? h('span', { class: 'tb t-ok' }, ico('check', '', 12), 'nothing failing') : null,
    prs ? h('span', { class: 'muted' }, `${prs} open PR${prs === 1 ? '' : 's'}`) : null);
  const checked = f.busy ? h('span', { class: 'muted facts-at' }, spinner(12, 'Checking projects'), ' checking GitHub…') : f.at ? h('span', { class: 'muted facts-at' }, 'checked ', when(f.at)) : h('span', { class: 'muted facts-at' }, 'not checked yet');
  const btn = ro ? null : h('button', { type: 'button', class: 'btn sm', disabled: f.busy || null, title: 'Read CI, deployments and pull requests from GitHub again now (it also happens every 30 minutes)',
    onclick: (e) => busy(e.currentTarget, async () => {
      try {
        await api('/api/repos/facts', {});
        S.facts = { ...(S.facts || {}), busy: true };
        render(true);
      } catch (err) {
        toast(`Could not check the projects: ${err.message}`, true);
      }
    }) }, 'Check now');
  return h('div', { class: 'facts-bar' }, summary, h('span', { class: 'grow' }), checked, btn);
}
