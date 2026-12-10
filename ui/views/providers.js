// @ts-check
// The Providers tab: engines, model providers, their stats, model pickers and tests.
import { repoTag } from '../components.js';
import { api } from '../lib/api.js';
import { copyBtn } from '../lib/clipboard.js';
import { askDialog, toast } from '../lib/dialog.js';
import { NS, h, ico } from '../lib/dom.js';
import { cap, compact, fmtMs, niceMs, plural, when } from '../lib/format.js';
import { jobButton } from '../lib/jobs.js';
import { openTask } from '../panels/drawer.js';
import { render } from '../shell/render.js';
import { PROVIDER_ICONS, S, engineInfo, openKeys } from '../state.js';
import { accountsSection } from './accounts.js';
import { improvementSection, providersOverview } from './providers-overview.js';

// "Test now" on a provider. The server's probe times out after 20s, and it answers 200 even when the provider
// is down, so the real result is read back from the provider's health and reported here.
const PROBE_TIMEOUT_MS = 20000;
export const probeExpectMs = (hl) => (hl?.latencyMs ? Math.min(PROBE_TIMEOUT_MS, Math.max(2000, Math.round(hl.latencyMs * 1.5))) : 8000);
// The last test of each provider this page session, so "Make them better" can keep saying what it found.
// A test does not touch the call history those rows are judged on, so without this a test looks like it did nothing.
export const probeSeen = new Map(); // provider id -> { ok, at, text }
export async function testProvider(p) {
  const t0 = Date.now();
  const { health: hl } = await api(`/api/providers/${p.id}/probe`, {});
  const took = fmtMs(Date.now() - t0);
  const ok = hl?.status === 'ok';
  probeSeen.set(p.id, { ok, at: Date.now(), text: ok ? `works, ${hl.latencyMs} ms` : `failed, ${hl?.lastError?.message || hl?.status || 'no answer'}` });
  if (ok) toast(`${p.name} works: ${hl.latencyMs} ms (checked in ${took})`);
  else toast(`${p.name} is failing: ${hl?.lastError?.message || hl?.status || 'no answer'} (checked in ${took})`, true);
  render(true);
}

/** Paste boxes for a provider's missing keys. Saving sends each key to the server, which tests the provider. */
/** A key the provider refused: reset it (clears the saved value) or paste a new one over it. */
function rejectedKeyBox(p) {
  const reset = h('button', { class: 'btn sm', type: 'button' }, 'Reset key');
  reset.addEventListener('click', async () => {
    reset.disabled = true;
    try {
      let last = null;
      for (const name of p.vars) last = await api(`/api/providers/${p.id}/key`, { var: name, value: '' });
      if (last?.missing?.length) toast(`${p.name}: key reset. Paste a new one below.`);
      else toast(`${p.name}: key reset, but a key still comes from an environment variable. Remove it there.`, true);
      render(true);
    } catch (err) {
      toast(err.message, true);
      reset.disabled = false;
    }
  });
  return h('div', { class: 'rejected-key', style: 'display:flex;flex-direction:column;gap:6px;margin-top:8px' },
    h('div', { class: 'meta', style: 'display:block' }, 'The provider refused this key. Paste a new one to replace it, or reset it first.'),
    h('div', null, reset),
    providerKeyForm(p, p.vars));
}

export function providerKeyForm(p, names = p.missing) {
  const fields = names.map((name) => ({
    name,
    inp: h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'data-nodraft': '', placeholder: 'paste it here', 'aria-label': `${p.name} ${name}`, style: 'flex:1;min-width:160px' }),
  }));
  const go = h('button', { class: 'btn sm primary', type: 'submit' }, 'Save and test');
  return h('form', { style: 'display:flex;flex-direction:column;gap:6px;margin-top:8px', onsubmit: async (e) => {
    e.preventDefault();
    const filled = fields.filter((f) => f.inp.value.trim());
    if (!filled.length) return fields[0].inp.focus();
    go.disabled = true;
    go.textContent = 'Saving…';
    try {
      let last = null;
      for (const f of filled) last = await api(`/api/providers/${p.id}/key`, { var: f.name, value: f.inp.value });
      for (const f of filled) f.inp.value = '';
      const hl = last?.health;
      if (hl?.status === 'ok') toast(`${p.name} works: ${hl.latencyMs} ms`);
      else if (last?.missing?.length) toast(`${p.name}: saved, still needs ${last.missing.join(', ')}`);
      else toast(`${p.name}: saved, but the test failed (${hl?.lastError?.message || hl?.status || 'no answer'})`, true);
      render(true);
    } catch (err) {
      toast(err.message, true);
    }
    go.disabled = false;
    go.textContent = 'Save and test';
  } },
  ...fields.map((f) => h('div', { style: 'display:flex;gap:8px;align-items:center' }, h('span', { class: 'mono muted sm', style: 'min-width:120px' }, f.name), f.inp)),
  h('div', null, go));
}

/** Tiny inline-SVG line chart. `vals` may hold nulls (gaps). Built with DOM calls only. */
function sparkline(vals, title, opts = {}) {
  const W = 80, H = 22, P = 2;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('width', String(W));
  svg.setAttribute('height', String(H));
  svg.setAttribute('class', 'spark');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', title);
  const t = document.createElementNS(NS, 'title');
  t.textContent = title;
  svg.append(t);
  const nums = vals.filter((v) => v != null);
  if (nums.length) {
    const lo = opts.min ?? Math.min(...nums), hi = opts.max ?? Math.max(...nums);
    const x = (i) => P + (i * (W - 2 * P)) / Math.max(1, vals.length - 1);
    const y = (v) => H - P - (hi === lo ? 0.5 : (v - lo) / (hi - lo)) * (H - 2 * P) * (hi === lo ? 1 : 1);
    let d = '', pen = false;
    vals.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.5');
    p.setAttribute('stroke-linejoin', 'round');
    svg.append(p);
    const last = vals.map((v, i) => [v, i]).filter(([v]) => v != null).pop();
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', x(last[1]).toFixed(1));
    c.setAttribute('cy', y(last[0]).toFixed(1));
    c.setAttribute('r', '1.8');
    c.setAttribute('fill', 'currentColor');
    svg.append(c);
  }
  return svg;
}

/** One clickable metric tile: a big readable value, a plain label, a trend line, and an explanation that opens on click. */
function statTile(pid, key, o) {
  const k = `pstat:${pid}:${key}`;
  const open = openKeys.has(k);
  const panel = h('div', { class: 'pstat-x', hidden: !open || null },
    h('div', null, o.explain),
    o.rows?.length ? h('ul', null, o.rows.map((r) => h('li', null, r))) : null);
  const btn = h('button', { class: 'pstat-b', type: 'button', 'aria-expanded': String(open), title: 'Click to see what this means' },
    h('span', { class: 'pstat-l' }, o.label, ' ', h('span', { class: 'pstat-q', 'aria-hidden': 'true' }, '?')),
    h('span', { class: `pstat-v ${o.cls || ''}` }, o.value),
    o.bar ? h('span', { class: 'pstat-bar', 'aria-hidden': 'true' }, o.bar.map(([w, c]) => h('i', { class: c, style: `width:${w}%` }))) : null,
    h('span', { class: 'meta sm' }, o.sub),
    o.spark ? h('span', { class: 'pstat-spark' }, o.spark) : null);
  btn.addEventListener('click', () => {
    const on = !openKeys.has(k);
    if (on) openKeys.add(k); else openKeys.delete(k);
    btn.setAttribute('aria-expanded', String(on));
    panel.hidden = !on;
  });
  return h('div', { class: 'pstat' }, btn, panel);
}

/** Inline text that opens a short explanation when clicked. */
function explainable(k, text, explain) {
  const open = openKeys.has(k);
  const panel = h('span', { class: 'explain', hidden: !open || null }, explain);
  const b = h('button', { class: 'linkish', type: 'button', 'aria-expanded': String(open) }, text, ' ', h('span', { class: 'pstat-q', 'aria-hidden': 'true' }, '?'));
  b.addEventListener('click', () => {
    const on = !openKeys.has(k);
    if (on) openKeys.add(k); else openKeys.delete(k);
    b.setAttribute('aria-expanded', String(on));
    panel.hidden = !on;
  });
  return [b, panel];
}

/** Tiles for a provider's request log. Totals cover every logged request (up to STATS_CAP); the trend lines cover the last 24 hours. */
function providerStatsView(st, pid = '') {
  if (!st || !st.total) return null;
  const b = st.buckets;
  const last24 = b.reduce((a, x) => a + x.n, 0);
  const ok = st.ok, bad = st.errors + st.timeouts;
  const rate = st.successRate == null ? null : Math.round(st.successRate * 100);
  const rateCls = rate == null ? '' : rate >= 80 ? 's-delivered' : rate >= 50 ? 's-active' : 's-failed';
  const tok = st.tokensIn + st.tokensOut;
  const inPct = tok ? Math.round((100 * st.tokensIn) / tok) : 0;
  const perReq = Math.round(tok / st.total);
  // Some or all token counts were estimated (the provider did not report them): mark every figure built on them.
  const est = st.tokensEst > 0;
  const tl = est ? '~' : '';

  const tiles = [
    statTile(pid, 'requests', {
      label: 'Requests',
      value: compact(st.total),
      sub: `${last24.toLocaleString()} in the last 24 h`,
      spark: sparkline(b.map((x) => x.n), `Requests per hour, last 24 hours: ${last24} total`, { min: 0 }),
      explain: `Every call we sent to this provider and logged. Totals cover the latest ${st.total.toLocaleString()} call${st.total === 1 ? '' : 's'} (we keep up to 500). The line shows each hour of the last 24 hours.`,
      rows: [`${ok.toLocaleString()} worked`, `${st.errors.toLocaleString()} failed with an error`, `${st.timeouts.toLocaleString()} timed out`],
    }),
    statTile(pid, 'success', {
      label: 'Worked',
      value: rate == null ? '–' : `${rate}%`,
      cls: rateCls,
      bar: rate == null ? null : [[rate, 'ok']],
      sub: `${ok.toLocaleString()} of ${st.total.toLocaleString()} calls`,
      spark: sparkline(b.map((x) => (x.n ? (100 * x.ok) / x.n : null)), `Share of calls that worked, per hour`, { min: 0, max: 100 }),
      explain: 'The share of calls that got a usable answer. Errors and timeouts count against it. Green is 80% or better, amber 50–79%, red below 50%.',
      rows: [`${ok.toLocaleString()} worked`, `${st.errors.toLocaleString()} errored (bad key, rate limit, or a server fault)`, `${st.timeouts.toLocaleString()} timed out (no reply in time)`, bad ? `${bad.toLocaleString()} did not work in total` : 'Nothing has failed yet'],
    }),
    statTile(pid, 'speed', {
      label: 'Typical reply',
      value: niceMs(st.avgLatencyMs),
      sub: ok ? `average of ${plural(ok, 'working call')}` : 'no working calls yet',
      spark: sparkline(b.map((x) => x.avgLatencyMs), `Average reply time per hour (working calls only)`, { min: 0 }),
      explain: 'How long a full reply took, on average, from sending the request to the last word. Only calls that worked are counted, so failures do not make it look faster or slower.',
      rows: st.avgLatencyMs != null ? [`Average: ${st.avgLatencyMs.toLocaleString()} ms`, 'Lower is faster. A few seconds is normal for a long answer.'] : null,
    }),
    statTile(pid, 'tokens', {
      label: est ? 'Tokens (est.)' : 'Tokens',
      value: tl + compact(tok),
      sub: `${tl}${compact(st.tokensIn)} in · ${tl}${compact(st.tokensOut)} out`,
      bar: tok ? [[inPct, 'in'], [100 - inPct, 'out']] : null,
      spark: sparkline(b.map((x) => x.tokensIn + x.tokensOut), `Tokens (in + out) per hour`, { min: 0 }),
      explain: 'Tokens are the small pieces of text a model reads and writes; they are what providers bill and limit. "In" is what we sent (your request plus code context). "Out" is what the model wrote back. Fewer tokens is cheaper and faster.' + (est ? ' Numbers marked ~ are estimates: this provider does not report token counts, so they are worked out from the text at about 4 characters per token.' : ''),
      rows: tok ? [`In: ${tl}${st.tokensIn.toLocaleString()} tokens (${inPct}%)`, `Out: ${tl}${st.tokensOut.toLocaleString()} tokens (${100 - inPct}%)`, `About ${tl}${perReq.toLocaleString()} tokens per call`, ...(est ? [st.tokensEst >= tok ? 'All estimated (~4 characters per token)' : `~${compact(st.tokensEst)} of these estimated, the rest reported by the provider`] : [])] : ['No token counts yet. New calls are estimated when the provider does not report them.'],
    }),
  ];
  return h('div', { class: 'provider-stats' },
    h('div', { class: 'pstats-h meta' }, h('span', null, 'Last 24 hours'), h('span', null, 'Tap any tile to see what it means')),
    h('div', { class: 'pstats' }, tiles));
}

/** 'last worked 3m ago' / 'failing since 1h' / 'never used' */
// Model dropdown. Options load from the provider's own server the first time it is opened; picking one saves it at once.
// "Default" clears the choice, "Other…" asks for any id. A state push re-renders the card, which just resets the dropdown.
export function modelPicker(p) {
  const DEFAULT = '__default__';
  const OTHER = '__other__';
  const sel = h('select', { class: 'mono model-select', 'aria-label': p.name + ' model', disabled: p.health.status === 'disabled', title: 'Choose which model ' + p.name + ' uses' });
  const opt = (value, label, selected) => h('option', { value, selected: selected || null }, label);
  const fill = (models) => {
    const cur = p.model;
    const ids = [...new Set([cur, ...models])];
    sel.replaceChildren(
      opt(DEFAULT, p.autoModel ? 'Default (whatever the server has loaded)' : 'Default'),
      ...ids.map((m) => opt(m, m, m === cur)),
      opt(OTHER, 'Other…'),
    );
    sel.value = cur;
  };
  fill([]);
  const note = h('div', { class: 'muted sm' }, p.modelOverridden ? 'your choice' : p.autoModel ? 'auto: whatever the server has loaded' : 'default');
  let loaded = false;
  const load = async () => {
    if (loaded) return;
    loaded = true;
    note.textContent = 'loading models…';
    try {
      const j = await api('/api/providers/' + p.id + '/models');
      fill(j.models);
      note.textContent = j.models.length + ' models available';
    } catch (e) {
      loaded = false;
      note.textContent = 'could not list models (' + e.message + '); use Other…';
    }
  };
  const save = async (value, quiet = false) => {
    const before = p.model;
    try {
      await api('/api/providers/' + p.id + '/model', { model: value });
      p.model = value || null;
      const said = value ? p.name + ' will use ' + value : p.name + ' is back on its default model';
      if (quiet) toast(said);
      else toast(said, false, { label: 'Undo', icon: 'undo', run: async () => { await save(before || '', true); sel.value = before || ''; } });
    } catch (e) {
      toast(e.message, true);
      sel.value = p.model;
    }
  };
  sel.addEventListener('mousedown', load);
  sel.addEventListener('focus', load);
  sel.addEventListener('change', () => {
    if (sel.value === DEFAULT) return save('');
    if (sel.value === OTHER) {
      return askDialog({ title: `Model for ${p.name}`, icon: 'edit', message: 'Type the exact model id the provider expects, as it appears in its model list.', field: { label: 'Model id', value: p.model, placeholder: 'e.g. gpt-oss-120b' }, confirmLabel: 'Use this model' })
        .then((v) => (v ? save(v) : (sel.value = p.model)));
    }
    return save(sel.value);
  });
  return h('div', { class: 'meta model-line' }, sel, note);
}

function providerBadge(hl) {
  if (hl.status === 'no-key' || hl.status === 'disabled') return null;
  const failing = hl.failingSince && (!hl.lastOkAt || hl.failingSince > hl.lastOkAt);
  if (failing) return h('div', { class: 'meta s-failed', 'data-health': 'failing' }, 'failing since ', when(hl.failingSince, 'elapsed'), hl.lastOkAt ? [' · last worked ', when(hl.lastOkAt)] : '');
  if (hl.lastOkAt) return h('div', { class: 'meta', 'data-health': 'ok' }, 'last worked ', when(hl.lastOkAt));
  return h('div', { class: 'meta', 'data-health': 'never' }, 'never used');
}

/** Providers the failover list would try right now, in order (mirrors Registry.usable). */
function usableProviders() {
  const t = Date.now();
  return S.providers.filter((p) => !['no-key', 'disabled'].includes(p.health.status) && !(p.health.holdUntil > t));
}

/** What a ready engine will actually use, so "ready" says something. */
function engineReadyDetail(e) {
  if (e.name === 'api') {
    const ps = usableProviders();
    if (!ps.length) return null;
    const short = (p) => p.name.replace(/\s*\(.*\)$/, '');
    const first = ps.slice(0, 3).map((p) => h('span', { class: 'eng-p' }, h('span', { 'aria-hidden': 'true' }, PROVIDER_ICONS[p.id] || '🔌'), ' ', short(p)));
    const chain = first.flatMap((x, i) => (i ? [h('span', { class: 'eng-arrow', 'aria-label': 'then' }, '→'), x] : [x]));
    return h('span', { class: 'eng-chain', title: 'Tries these in order and moves to the next when one is limited or failing' }, 'tries ', ...chain, ps.length > 3 ? h('span', { class: 'muted' }, `+${ps.length - 3} more`) : null);
  }
  if (e.name === 'bionic') {
    const b = S.providers.find((p) => p.id === 'bionic');
    return b ? h('span', null, 'runs ', h('span', { class: 'mono' }, b.model || b.models?.[0] || 'the local model'), ', no limits') : null;
  }
  return null;
}

export function engineHead(e) {
  const info = engineInfo(e.name);
  // Server reasons name the engine by id ("claude is at its limit"): use its label, but leave `command` names alone.
  const id = new RegExp(`(?<![\\w\`])${e.name.replace(/[.*+?^$|()[\]{}\\]/g, '\\$&')}(?![\\w\`])`, 'g');
  const reason = e.reason && cap(e.reason.replace(id, info.name));
  const detail = e.ready ? engineReadyDetail(e) : null;
  // Ready but named by no engine order: it works, yet no task will ever be given to it. Older runners send no inOrder.
  const off = e.ready && e.inOrder === false;
  return h('div', { class: 'row eng grow', style: 'border:0;padding:0;background:none;font-weight:400' },
    h('span', { class: `dot ${off ? '' : e.ready ? 'ok' : 'error'}`, title: off ? 'Ready, but not used' : e.ready ? 'Ready' : 'Not available' }),
    h('span', { class: 'eng-ico', 'aria-hidden': 'true' }, info.icon),
    h('div', { class: 'grow' },
      h('div', { class: 'eng-h' }, h('b', null, info.name), h('span', { class: 'muted sm' }, info.what), h('span', { class: 'label mono eng-id', title: 'Engine id, as used in config and when retrying on another engine' }, e.name)),
      reason
        ? h('div', { class: 'meta' }, h('span', null, reason, e.holdUntil ? [' · back ', when(e.holdUntil, 'in')] : null))
        : off
        ? h('div', { class: 'meta' }, h('span', { style: 'font-weight:600' }, 'Ready, but not used'), ' · add ', h('span', { class: 'mono' }, `"${e.name}"`), ' to engines.order in config.json to give it tasks')
        : h('div', { class: 'meta' }, h('span', { class: e.ready ? 's-ok' : 's-failed', style: 'font-weight:600' }, e.ready ? 'Ready' : 'Not available', detail ? [' · ', detail] : null)),
    ),
    e.fails ? h('span', { class: 'label' }, `${e.fails} recent failure${e.fails === 1 ? '' : 's'}`) : null,
    installBtn(e),
  );
}

/** Asks the computer to install an engine's CLI for the current user (no admin rights). Progress arrives through the state push. */
async function installEngine(name) {
  openKeys.add(`eng:${name}`); // open the row so the progress is visible
  try {
    await api('/api/engines/install', { engine: name });
  } catch (e) {
    toast(e.message, true);
  }
}

/** "Install now" for an engine whose CLI is missing. Sits in the row's header, so it must not toggle the row. */
function installBtn(e) {
  const job = S.installs?.[e.name];
  const running = job?.state === 'running';
  if (S.hosted || !(e.installable || running)) return null;
  const b = h('button', { class: 'btn sm primary', type: 'button', disabled: running || null, title: 'Installs it into your own user folders and adds it to PATH. No admin rights needed.' },
    running ? [ico('running', 'spin', 14), 'Installing…'] : job?.state === 'failed' ? 'Try again' : 'Install now');
  b.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    installEngine(e.name);
  });
  return b;
}

/** What the install is doing or did, inside the engine row. */
function installPanel(e) {
  const job = S.installs?.[e.name];
  if (!job) return e.installable && !S.hosted ? h('div', { class: 'meta' }, 'Not installed. “Install now” puts it in your own user folders, so it needs no admin rights.') : null;
  const cls = job.state === 'failed' ? 's-failed' : job.state === 'done' ? 's-ok' : 's-active';
  return h('div', { class: 'perr', 'data-install': job.state },
    h('div', { class: 'meta', style: 'display:block' },
      h('b', { class: cls }, job.state === 'running' ? `Installing ${job.label}` : job.state === 'done' ? `${job.label} installed` : `${job.label} did not install`),
      job.state === 'running' ? [' · ', when(job.startedAt, 'elapsed')] : null),
    h('div', { class: 'meta', style: 'display:block' }, job.message),
    job.log ? h('details', { class: 'raw' }, h('summary', { class: 'muted sm' }, 'Show output'), h('pre', { class: 'log mono' }, job.log), copyBtn(() => job.log)) : null);
}

const ENGINE_ABOUT = {
  claude: 'Claude Code CLI (the `claude` command) runs in the task worktree.',
  codex: 'OpenAI Codex CLI (the `codex` command) runs in the task worktree.',
  antigravity: 'Google Antigravity CLI (the `agy` command) runs in the task worktree, headless, with every permission approved inside its terminal sandbox. Run `agy` once in a terminal to sign in.',
  bionic: 'Built-in coding agent driven by the local model server on this computer.',
  api: 'Built-in coding agent driven by the hosted model providers below, with failover.',
};
// One engine as a collapsible row: status in the header, recent attempts and stats inside.
function engineRow(e) {
  const key = `eng:${e.name}`;
  const runs = S.tasks.flatMap((t) => t.attempts.filter((a) => a.engine === e.name).map((a) => ({ t, a }))).sort((x, y) => y.a.startedAt - x.a.startedAt);
  const week = runs.filter((x) => x.a.startedAt > Date.now() - 7 * 86400000);
  const ok = week.filter((x) => x.a.outcome === 'delivered').length;
  const bad = week.filter((x) => x.a.outcome && !['delivered', 'no-change', 'cancelled', 'interrupted'].includes(x.a.outcome)).length;
  const live = runs.filter((x) => !x.a.outcome).length;
  const repos = (S.repos || []).filter((r) => r.engines?.includes?.(e.name)).map((r) => r.name);
  const d = h('details', { class: 'box prow', 'data-k': key, 'data-engine': e.name, open: openKeys.has(key) },
    h('summary', { class: 'box-h prow-h', style: 'flex-wrap:nowrap' }, ico('chev', 'chev'), engineHead(e),
      live ? h('span', { class: 'label' }, `${live} running`) : null,
      week.length ? h('span', { class: 'muted sm', style: 'font-weight:400;white-space:nowrap' }, `${ok}/${week.length} delivered this week`) : null),
    h('div', { class: 'prow-b' },
      h('div', { class: 'meta' }, ENGINE_ABOUT[e.name] || 'Plugin engine.'),
      installPanel(e),
      e.holdUntil ? h('div', { class: 'meta' }, 'Back ', when(e.holdUntil)) : null,
      e.quota?.state === 'low' ? h('div', { class: 'meta s-active' }, 'Close to its limit: ', e.quota.reason, '. Other engines go first while one has room.') : null,
      h('div', { class: 'meta' }, `${runs.length} attempt${runs.length === 1 ? '' : 's'} on record · ${week.length} this week (${ok} delivered, ${bad} failed)`, runs[0] ? [' · last used ', when(runs[0].a.startedAt)] : ''),
      repos.length ? h('div', { class: 'meta' }, 'Preferred by: ', repos.join(', ')) : null,
      runs.length ? h('div', { style: 'margin-top:6px' }, runs.slice(0, 6).map(({ t, a }) => h('div', { class: 'row click', style: 'padding:4px 0;border:0', onclick: () => openTask(t.id) },
        h('span', { class: a.outcome === 'delivered' ? 's-delivered' : a.outcome ? 's-blocked' : 's-running' }, ico(a.outcome === 'delivered' ? 'delivered' : a.outcome ? 'blocked' : 'running', a.outcome ? '' : 'spin', 14)),
        h('div', { class: 'grow' }, repoTag(t.repo), ' ', h('span', { 'data-notr': '' }, t.title), h('div', { class: 'meta' }, `attempt ${a.n} · ${a.outcome || 'running'}`, a.reason ? [' · ', a.reason] : '')),
        h('span', { class: 'muted sm' }, when(a.startedAt))))) : h('div', { class: 'meta' }, 'Not used yet.'),
    ));
  d.addEventListener('toggle', () => (d.open ? openKeys.add(key) : openKeys.delete(key)));
  return d;
}

// Provider errors arrive as "HTTP 402 CODE: message". Turn them into a headline, the message, a link, and the raw body on click.
export const ERR_HEAD = { quota: 'Out of credit or quota', auth: 'Key rejected', rate_limit: 'Rate limited', network: "Can't reach the server", timeout: 'No answer in time', server: 'Server error', bad_request: 'Request rejected', unknown: 'Failed' };
function prettyError(err, holdUntil) {
  let msg = err.message || '';
  let code = '';
  const m = /^HTTP (\d+)(?: ([A-Za-z0-9_.-]+))?: ([\s\S]*)$/.exec(msg);
  if (m) {
    code = m[2] || '';
    msg = m[3];
    // Older messages carried the raw (often cut-off) JSON body: pull the message out of it.
    if (/^\s*[[{]/.test(msg)) {
      code ||= /"code"\s*:\s*"([^"]+)"/.exec(msg)?.[1] || '';
      msg = /"message"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(msg)?.[1] || msg;
    }
  }
  // The untruncated body, when the server kept it, has the full message.
  try { const j = JSON.parse(err.raw || ''); const e = (Array.isArray(j) ? j[0] : j)?.error ?? j; if (typeof e?.message === 'string') { msg = e.message; code ||= e.code == null ? '' : String(e.code); } } catch {}
  const link = err.link || /https?:\/\/[^\s"'<>)]+/.exec(err.raw || err.message || '')?.[0];
  const nice = code ? String(code).toLowerCase().replace(/_/g, ' ') : '';
  const raw = err.raw || err.message;
  return h('div', { class: 'perr' },
    h('div', null, h('b', { class: 's-failed' }, ERR_HEAD[err.kind] || err.kind), nice ? h('span', { class: 'muted' }, ` (${nice})`) : null, holdUntil && holdUntil > Date.now() ? h('span', { class: 'muted sm', title: new Date(holdUntil).toLocaleString() }, ` · paused until ${new Date(holdUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`) : null),
    msg ? h('div', { class: 'meta', style: 'display:block' }, msg) : null,
    link ? h('a', { class: 'btn sm', href: link, target: '_blank', rel: 'noopener noreferrer', style: 'margin-top:6px' }, /bill|plan|pay|credit/i.test(link) ? 'Open billing page' : 'Open link') : null,
    raw && raw !== msg ? h('details', { class: 'raw' }, h('summary', { class: 'muted sm' }, 'Show raw error'), h('pre', { class: 'log mono' }, raw), copyBtn(() => raw)) : null);
}

// Spending: how much of the provider's quota is left. Measured from its rate-limit headers when it sends them;
// otherwise the server's estimate (calls counted here against published limits), always labelled "~… (est.)".
function spendBar(p) {
  const q = p.health.quota;
  const w = q?.windows?.length ? [...q.windows].sort((a, b) => a.remaining / a.limit - b.remaining / b.limit)[0] : null;
  const est = !q?.exhausted && !w && p.health.status !== 'no-key' ? p.spendEstimate : null;
  const pct = q?.exhausted ? 0 : w ? Math.max(0, Math.min(100, Math.round((100 * w.remaining) / w.limit))) : est ? est.pct : null;
  const tip = q?.windows?.map((x) => `${x.remaining.toLocaleString()} of ${x.limit.toLocaleString()} ${x.label} left${x.resetAt ? ', resets ' + new Date(x.resetAt).toLocaleTimeString() : ''}`).join('\n') || est?.tip || '';
  const text = q?.exhausted ? 'none left (out of credit)' : w ? `${pct}% left · ${w.remaining.toLocaleString()} of ${w.limit.toLocaleString()} ${w.label}` : p.health.status === 'no-key' ? 'no key' : est ? est.text : 'not used yet';
  return h('div', { class: 'spend', title: tip || 'Read from the rate-limit headers of the last answer. Most free tiers report per-minute limits only.' },
    h('span', { class: 'muted sm', style: 'min-width:62px' }, 'Spending'),
    h('div', { class: `bar${pct == null ? ' unk' : ''}${est ? ' est' : ''}` }, h('i', { class: pct != null && pct < 15 ? 'low' : pct != null && pct < 40 ? 'mid' : '', style: `width:${pct ?? 0}%` })),
    h('span', { class: 'muted sm spend-t' }, text));
}

export function providersView() {
  const frag = h('div', null);
  for (const e of S.pluginErrors) frag.append(h('div', { class: 'bn', style: 'border-radius:6px;margin-bottom:8px' }, `Plugin ${e.file} failed to load: ${e.message}`));
  frag.append(providersOverview());
  frag.append(improvementSection());
  frag.append(accountsSection());
  frag.append(h('h2', null, 'Engines'));
  frag.append(h('div', { class: 'stack' }, S.engines.map(engineRow)));
  const PSTATE = { ok: 'Working', error: 'Failing', 'no-key': 'No key', disabled: 'Disabled' };
  const stateOf = (hl) => PSTATE[hl.status] || 'Not checked yet';
  frag.append(h('h2', null, 'Model providers'));
  frag.append(
    h('div', { class: 'stack' }, S.providers.map((p) => {
      const hl = p.health;
      const key = `prov:${p.id}`;
      // Clicks on controls inside the summary must not toggle the row.
      const noToggle = (el) => h('span', { onclick: (e) => { e.stopPropagation(); if (e.target !== e.currentTarget) e.preventDefault(); } }, el);
      const failing = hl.lastError && hl.status === 'error';
      const d = h('details', { class: 'box prow', 'data-k': key, 'data-provider': p.id, 'data-pname': p.name, 'data-signup': p.signup || null, open: openKeys.has(key) },
        h('summary', { class: 'box-h prow-h' },
          ico('chev', 'chev'),
          h('span', { class: `dot ${hl.status}`, style: 'margin:0' }),
          h('span', { 'aria-hidden': 'true' }, PROVIDER_ICONS[p.id] || '🔌'),
          h('b', { class: 'prow-name' }, p.name),
          p.source === 'plugin' ? h('span', { class: 'label' }, 'plugin') : null,
          h('span', { class: `prow-state${failing ? ' s-failed' : ''}`, title: failing ? hl.lastError.message : null }, failing ? ERR_HEAD[hl.lastError.kind] || stateOf(hl) : stateOf(hl)),
          h('span', { class: 'muted sm prow-model mono', title: 'Model in use' }, p.model || p.models?.[0] || ''),
          h('span', { class: 'grow' }),
          hl.latencyMs ? h('span', { class: 'muted sm mono' }, `${hl.latencyMs} ms`) : null,
          hl.checkedAt ? h('span', { class: 'muted sm' }, 'checked ', when(hl.checkedAt)) : null,
          noToggle(jobButton({ key: `probe:${p.id}`, label: 'Test now', cls: 'btn sm test-now', disabled: hl.status === 'no-key' || hl.status === 'disabled', expectMs: probeExpectMs(hl), run: () => testProvider(p) })),
          spendBar(p),
        ),
        h('div', { class: 'prow-b' },
          modelPicker(p),
          providerBadge(hl),
          hl.lastError ? prettyError(hl.lastError, hl.holdUntil) : null,
          p.missing.length ? h('div', { class: 'meta' }, `needs ${p.missing.join(', ')} in data/keys.json or env`) : null,
          p.missing.length && p.signup ? h('div', { style: 'margin-top:6px' }, h('a', { class: 'btn sm', href: p.signup, target: '_blank', rel: 'noopener noreferrer' }, ico('key'), ' Open API key page')) : null,
          p.missing.length ? providerKeyForm(p) : null,
          !p.missing.length && hl.lastError?.kind === 'auth' && p.vars?.length ? rejectedKeyBox(p) : null,
          p.limits ? h('div', { class: 'meta' }, p.limits) : null,
          hl.calls ? h('div', { class: 'meta' }, explainable(`pcalls:${p.id}`, `${hl.calls.toLocaleString()} calls since start`, `Calls this provider has handled since autobots started (not saved across restarts). ${hl.failures.toLocaleString()} of them failed, which is ${Math.round((100 * hl.failures) / hl.calls)}%.`)) : null,
          providerStatsView(p.stats, p.id),
        ),
      );
      d.addEventListener('toggle', () => (d.open ? openKeys.add(key) : openKeys.delete(key)));
      return d;
    })),
  );
  return frag;
}
