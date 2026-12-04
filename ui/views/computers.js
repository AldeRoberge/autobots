// @ts-check
// The Computers tab: each computer and its CPU, memory, disk and runners (a table, with Start on the stopped ones).
import { repoTag } from '../components.js';
import { api } from '../lib/api.js';
import { act, askDialog, toast } from '../lib/dialog.js';
import { h, ico, relabel } from '../lib/dom.js';
import { when } from '../lib/format.js';
import { openTask } from '../panels/drawer.js';
import { view } from '../shell/nav.js';
import { newTask } from '../dialogs/new-task.js';
import { S, task } from '../state.js';
import { actOn } from './peer-tasks.js';

// One computer's CPU, memory, disk, GPUs and self-hosted runners, as small bars.
const GB = 1024 ** 3;
function meter(label, pct, text, tip) {
  return h('div', { class: 'spend', style: 'padding-left:0', title: tip || '' },
    h('span', { class: 'muted sm', style: 'min-width:62px' }, label),
    h('div', { class: `bar${pct == null ? ' unk' : ''}` }, h('i', { class: pct >= 90 ? 'low' : pct >= 75 ? 'mid' : '', style: `width:${pct ?? 0}%` })),
    h('span', { class: 'muted sm spend-t' }, text));
}
// Starts pressed here and not yet seen in a reading, by computer and runner, so the button spins from the click on.
/** @type {Map<string, number>} */
const pressed = new Map();
const runnerLabel = (r) => r.repo || r.name.replace(/^actions\.runner\./i, '').split('.')[0];
// The service name ends with the runner's own name (actions.runner.<owner>-<repo>.<runner>).
const runnerHost = (r) => { const p = r.name.replace(/^actions\.runner\./i, '').split('.'); return p.length > 1 ? p.slice(1).join('.') : ''; };
// Where GitHub lists the runner: the repo's or the organization's runner settings.
const runnerPage = (r) => r.repo ? `https://github.com/${r.repo}/settings/actions/runners` : `https://github.com/organizations/${runnerLabel(r)}/settings/actions/runners`;

async function startRunner(c, r, btn) {
  const key = `${c.name}\n${r.name}`;
  pressed.set(key, Date.now());
  btn.disabled = true;
  btn.classList.add('runner-wait');
  btn.setAttribute('aria-label', 'Starting…');
  btn.replaceChildren(h('span', { class: 'spinner', style: 'width:12px;height:12px' }));
  try {
    if (c.self) await api('/api/machine/runners/start', { name: r.name });
    else await api('/api/peers/act', { name: c.name, path: '/api/machine/runners/start', body: { name: r.name } });
  } catch (e) {
    pressed.delete(key);
    toast(e.message, true);
    btn.disabled = false;
    btn.classList.remove('runner-wait');
    btn.removeAttribute('aria-label');
    relabel(btn, 'Start');
  }
}

/** One row per runner: what it serves, whether it runs, and a Start button on the ones that do not. */
function runnersTable(c, runners) {
  const canStart = !S.hosted && c.online;
  const up = runners.filter((r) => r.running).length;
  const list = [...runners].sort((a, b) => runnerLabel(a).localeCompare(runnerLabel(b)));
  // The owner is shown only when the runners serve more than one; one owner everywhere is noise.
  const owners = new Set(runners.filter((r) => r.repo).map((r) => r.repo.split('/')[0]));
  return h('div', { class: 'runners' },
    h('div', { class: 'runners-h' }, h('span', { class: 'muted sm' }, 'GitHub runners'), h('span', { class: `sm ${up === runners.length ? 's-ok' : 's-failed'}` }, `${up} of ${runners.length} running`)),
    h('table', { class: 'tbl runners-t' },
      h('tbody', null, list.map((r) => {
        const key = `${c.name}\n${r.name}`;
        const at = pressed.get(key);
        if (at && (r.running || (r.start && r.start.at >= at && r.start.state !== 'starting') || Date.now() - at > 180_000)) pressed.delete(key);
        const starting = !r.running && (r.start?.state === 'starting' || pressed.has(key));
        const failed = !r.running && !starting && r.start?.state === 'failed';
        const host = runnerHost(r);
        const state = r.running ? ['ok', 's-ok', 'Running'] : starting ? ['unchecked', 's-running', 'Starting…'] : ['error', 's-failed', 'Stopped'];
        const slash = r.repo && owners.size > 1 ? r.repo.indexOf('/') : -1;
        return h('tr', { class: failed ? 'has-err' : null },
          h('td', { class: 'runner-d' }, h('span', { class: `dot ${state[0]}${starting ? ' pulse' : ''}`, title: state[2] })),
          h('td', { class: 'runner-n' },
            h('div', { class: 'runner-t' },
              h('a', { href: runnerPage(r), target: '_blank', rel: 'noreferrer', title: `${r.repo || r.name}${host ? ` · ${host}` : ''}\nOpen its runner settings on GitHub` },
                slash > 0 ? [h('span', { class: 'muted', 'data-notr': '' }, r.repo.slice(0, slash + 1)), h('span', { 'data-notr': '' }, r.repo.slice(slash + 1))] : h('span', { 'data-notr': '' }, r.repo ? r.repo.slice(r.repo.indexOf('/') + 1) : runnerLabel(r))),
              r.repo ? null : h('span', { class: 'chip-org' }, 'org')),
            h('div', { class: 'meta runner-sub' }, h('span', { class: state[1] }, state[2]), host && !r.repo ? h('span', { class: 'mono', title: r.name, 'data-notr': '' }, host) : null),
            failed ? h('div', { class: 'meta s-failed runner-err' }, r.start.message || 'It did not start.') : null,
            starting && r.start?.message ? h('div', { class: 'meta runner-err' }, r.start.message) : null),
          h('td', { class: 'runner-a' }, r.running || !canStart ? null
            : starting ? h('button', { class: 'btn sm runner-wait', type: 'button', disabled: true, title: 'Starting…', 'aria-label': 'Starting…' }, h('span', { class: 'spinner', style: 'width:12px;height:12px' }))
            : h('button', { class: 'btn sm', type: 'button', title: c.self ? 'Start this runner service on this computer' : `Start this runner service on ${c.name}`, onclick: (e) => startRunner(c, r, e.currentTarget) }, failed ? 'Try again' : 'Start')));
      }))));
}

function machineStats(m, c) {
  const mem = Math.round((100 * m.memory.usedBytes) / m.memory.totalBytes);
  const disk = m.disk ? Math.round((100 * (m.disk.totalBytes - m.disk.freeBytes)) / m.disk.totalBytes) : null;
  return h('div', { class: 'machine' },
    meter('CPU', m.cpu.usagePercent, m.cpu.usagePercent == null ? 'measuring…' : `${Math.round(m.cpu.usagePercent)}% · ${m.cpu.cores} cores${m.cpu.load1 != null ? ` · load ${m.cpu.load1}` : ''}`, m.cpu.model),
    meter('Memory', mem, `${(m.memory.usedBytes / GB).toFixed(1)} of ${(m.memory.totalBytes / GB).toFixed(1)} GB`),
    m.disk ? meter('Disk', disk, `${(m.disk.freeBytes / GB).toFixed(0)} GB free of ${(m.disk.totalBytes / GB).toFixed(0)} GB`, 'The disk holding the autobots data folder, where worktrees are made') : null,
    m.gpus.map((g) => meter('GPU', g.usagePercent, `${g.usagePercent ?? '–'}%${g.tempC != null ? ` · ${g.tempC}°C` : ''}${g.memTotalMB ? ` · ${(g.memUsedMB / 1024).toFixed(1)} of ${(g.memTotalMB / 1024).toFixed(0)} GB` : ''}`, g.name)),
    m.runners.length ? runnersTable(c, m.runners) : null,
    h('div', { class: 'meta' }, m.os, ' · booted ', when(Date.now() - m.uptimeSec * 1000)));
}

export function computersView() {
  const addr = h('input', { type: 'text', placeholder: 'Address, e.g. 192.168.1.20', 'aria-label': 'Address of the other computer', style: 'flex:1;min-width:0' });
  const tok = h('input', { type: 'password', placeholder: 'Token (only if different)', 'aria-label': 'Token', style: 'display:none;width:100%;margin-top:8px' });
  const go = h('button', { class: 'btn primary', type: 'submit' }, 'Add');
  const form = h('form', { class: 'box', style: 'padding:12px 16px', onsubmit: async (e) => {
    e.preventDefault();
    if (!addr.value.trim()) return addr.focus();
    go.disabled = true;
    go.textContent = 'Connecting…';
    try {
      const r = await api('/api/peers', { url: addr.value, token: tok.value });
      toast(`Added ${r.name}`);
      addr.value = tok.value = '';
    } catch (err) {
      toast(err.message, true);
    }
    go.disabled = false;
    relabel(go, 'Add');
  } },
    h('b', null, 'Add a computer'),
    S.finding?.on
      ? h('div', { class: 'meta', style: 'margin:4px 0 8px' }, ico('running', 'spin s-running', 12), ' Looking for other computers on this network. Any computer running autobots with the same token shows up here by itself.')
      : h('div', { class: 'meta', style: 'margin:4px 0 8px' }, `Computers are not found automatically here (${S.finding?.why || 'unknown'}). Run autobots on the other computer, then type its address.`),
    (S.nearby || []).map((n) => h('div', { class: 'meta s-failed', style: 'margin:4px 0 8px' },
      n.why === 'token' ? `${n.name || n.ip} (${n.ip}) is on the network but uses a different token. ` : `${n.name || n.ip} (${n.ip}) answered but could not be reached over HTTP; a firewall may be blocking port ${n.port}. `,
      n.why === 'token' ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); addr.value = n.ip; tok.style.display = 'block'; tok.focus(); } }, 'Add it with its token') : null)),
    h('div', { class: 'meta', style: 'margin:8px 0 4px' }, 'Or type its address:'),
    h('div', { style: 'display:flex;gap:8px' }, addr, go),
    tok,
    h('a', { href: '#', class: 'sm', style: 'display:inline-block;margin-top:6px', onclick: (e) => { e.preventDefault(); tok.style.display = 'block'; e.target.remove(); } }, 'It uses a different token'),
  );
  return h('div', { class: 'grid' }, S.computers.map((c) => {
    const d = c.data;
    return h('div', { class: 'box', style: 'padding:12px 16px' },
      h('div', { style: 'display:flex;gap:8px;align-items:center' }, h('span', { class: `dot ${c.online ? 'ok' : 'error'}`, style: 'margin:0' }), h('b', { class: 'grow' }, c.name, c.self ? ' (this computer)' : ''), c.url ? h('a', { href: c.url, target: '_blank', rel: 'noreferrer', class: 'sm' }, 'open') : null, !c.self && !S.hosted && c.online && c.feed ? [h('button', { class: 'btn sm', type: 'button', onclick: () => newTask(undefined, c) }, 'New task'), h('button', { class: 'btn sm', type: 'button', title: c.feed.paused ? 'Let this computer work again' : 'Stop this computer starting new work', onclick: () => actOn(c.name, '/api/runner', { paused: !c.feed.paused }, c.feed.paused ? 'Resumed' : 'Paused') }, c.feed.paused ? 'Resume' : 'Pause')] : null, c.self || S.hosted ? null : h('button', { class: 'btn sm', title: 'Stop showing this computer', onclick: async () => (await askDialog({ title: `Remove ${c.name}?`, icon: 'trash', tone: 'danger', message: 'This computer stops showing in the list and its tasks and projects disappear from this dashboard.', note: 'Nothing is deleted on that computer. It is not added again by itself; type its address under “Add a computer” to bring it back.', confirmLabel: 'Remove' })) && act('/api/peers/remove', { name: c.name }, `Removed ${c.name}`) }, 'Remove')),
      c.online && d
        ? [h('div', { class: 'meta' }, h('span', { class: d.paused ? 's-running' : 's-ok', style: 'font-weight:600' }, d.paused ? 'Paused' : 'Running'), ' · loop ', when(d.tickAt), ' · up ', when(d.startedAt, 'elapsed')),
           h('div', { class: 'meta' }, ...(c.self
             ? [`${d.repos} repos · `,h('a', { href: '#tasks', onclick: () => ((view.filter = 'queued'), (view.q = '')) }, `${d.queued} queued`), ' · ', h('a', { href: '#tasks', onclick: () => ((view.filter = 'blocked'), (view.q = '')) }, `${d.blocked} blocked`), ' · ', h('a', { href: '#tasks', onclick: () => ((view.filter = 'done'), (view.q = '')) }, `${d.delivered24h} delivered in 24h`)]
             : [`${d.repos} repos · ${d.queued} queued · ${d.blocked} blocked · ${d.delivered24h} delivered in 24h`])),
           d.machine ? machineStats(d.machine, c) : null,
           d.running.length ? h('div', { class: 'stack', style: 'margin-top:8px' }, d.running.map((r) => { const open = (c.self || S.hosted) && task(r.id); return h('div', { class: open ? 'click' : null, title: open ? 'Open this task' : null, onclick: open ? () => openTask(r.id) : null }, ico('running', 'spin s-running', 12), ' ', repoTag(r.repo), ' ', r.title, h('div', { class: 'meta' }, r.branch ? h('span', { class: 'mono' }, r.branch) : null, r.branch && r.phase ? ' · ' : null, r.phase || null)); })) : h('div', { class: 'meta' }, 'idle')]
        : h('div', { class: 'meta s-failed' }, c.error || 'offline', c.seenAt ? [' · last seen ', when(c.seenAt)] : ''),
    );
  }).concat(S.hosted ? [] : [form]));
}
