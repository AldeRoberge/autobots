// @ts-check
// The Setup tab: first-run onboarding.
import { api } from '../lib/api.js';
import { copyBtn } from '../lib/clipboard.js';
import { toast } from '../lib/dialog.js';
import { h } from '../lib/dom.js';
import { spinner } from '../lib/progress.js';
import { view } from '../shell/nav.js';
import { render } from '../shell/render.js';
import { S } from '../state.js';
import { addAccount } from './accounts.js';
import { engineHead } from './providers.js';

// ───────── first-run setup ─────────
// The Setup tab: pick the folders that hold your git projects (with a scan of this computer), get the engines
// signed in, and add API keys. Everything the user types or finds lives in SU, so the page can be rebuilt
// by a state push without losing a half-typed key or a finished scan.
const SU = { scan: null, scanId: 0, picked: new Set(), preselected: 0, path: '', keys: {}, busy: new Set(), results: {}, allKeys: false, timer: 0, repo: '', task: '', queued: null };
export const SU_DOT = { ok: 'ok', warn: 'unchecked', todo: 'error' };

function suRepaint() { if (view.name === 'onboarding') render(true); }

function suPoll() {
  clearTimeout(SU.timer);
  if (!SU.scanId) return;
  api(`/api/onboarding/scan?id=${SU.scanId}`).then(({ scan }) => {
    if (!scan) return;
    SU.scan = scan;
    if (scan.state !== 'running' && SU.preselected !== scan.id) {
      // First look at a finished scan: tick the folders that hold the most projects, so one click is enough.
      SU.preselected = scan.id;
      SU.picked = new Set(scan.suggestions.filter((s) => s.count >= 2).slice(0, 5).map((s) => s.dir));
      if (!SU.picked.size && scan.suggestions[0]) SU.picked.add(scan.suggestions[0].dir);
    }
    suRepaint();
    if (scan.state === 'running') SU.timer = setTimeout(suPoll, 700);
  }).catch(() => { SU.timer = setTimeout(suPoll, 2000); });
}
async function suScan(mode, path = '') {
  try {
    const { id } = await api('/api/onboarding/scan', { mode, path });
    SU.scanId = id;
    SU.scan = { id, mode, state: 'running', dirs: 0, repos: [], suggestions: [], truncated: false, from: [] };
    SU.picked = new Set();
    suRepaint();
    suPoll();
  } catch (e) { toast(e.message, true); }
}
async function suSaveRoots(roots, msg) {
  try {
    const r = await api('/api/onboarding/roots', { roots });
    toast(msg || `Saved. ${r.repos} project${r.repos === 1 ? '' : 's'} found.`);
    SU.picked = new Set();
  } catch (e) { toast(e.message, true); }
  suRepaint();
}
async function suSaveKey(p, name) {
  const k = `${p.id}:${name}`;
  const value = (SU.keys[k] || '').trim();
  if (!value) return toast(`Paste the ${name} first`, true);
  SU.busy.add(p.id);
  suRepaint();
  try {
    const r = await api(`/api/providers/${p.id}/key`, { var: name, value });
    delete SU.keys[k];
    const hl = r.health;
    SU.results[p.id] = hl?.status === 'ok' ? { ok: true, text: `works, ${hl.latencyMs} ms` } : r.missing?.length ? { ok: true, text: `saved; still needs ${r.missing.join(', ')}` } : { ok: false, text: hl?.lastError?.message || hl?.status || 'no answer' };
    if (hl?.status === 'ok') toast(`${p.name} works`);
    else if (!r.missing?.length) toast(`${p.name}: saved, but the test failed (${SU.results[p.id].text})`, true);
  } catch (e) { toast(e.message, true); }
  SU.busy.delete(p.id);
  suRepaint();
}

function suCard(step, title, ...kids) {
  return h('div', { class: 'box', 'data-step': step?.id || null },
    h('div', { class: 'box-h' }, step ? h('span', { class: `dot ${SU_DOT[step.status]}`, style: 'margin-top:0', title: step.status === 'ok' ? 'Done' : step.status === 'warn' ? 'Optional' : 'To do' }) : null, h('span', { class: 'grow' }, title), step ? h('span', { class: `pill ${step.status === 'ok' ? 'ok' : step.status === 'todo' ? 'bad' : 'warn'}` }, step.status === 'ok' ? 'Done' : step.status === 'todo' ? 'To do' : 'Optional') : null),
    h('div', { class: 'stack', style: 'padding:12px 16px' }, ...kids));
}

function suFolders(ob) {
  const sc = SU.scan;
  const roots = ob.roots;
  const current = h('div', { class: 'stack' }, roots.map((d) => h('div', { class: 'row', style: 'align-items:center;border:0;padding:0' },
    h('span', { class: 'mono grow', style: 'overflow-wrap:anywhere' }, d),
    h('button', { class: 'btn sm', type: 'button', disabled: roots.length < 2 || null, title: roots.length < 2 ? 'Keep at least one folder' : 'Stop looking for projects here', onclick: () => suSaveRoots(roots.filter((x) => x !== d), 'Folder removed') }, 'Remove'))));
  const path = h('input', { type: 'text', placeholder: ob.platform === 'win32' ? 'C:\\Users\\you\\code' : '/home/you/code', 'aria-label': 'Folder path', value: SU.path, style: 'flex:1;min-width:180px', oninput: (e) => { SU.path = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') suScan('folder', SU.path); } });
  const scanning = sc?.state === 'running';
  const sug = sc?.suggestions || [];
  const pickedList = [...SU.picked];
  const results = !sc ? null : h('div', { class: 'stack', 'aria-live': 'polite' },
    h('div', { class: 'meta' }, scanning ? [spinner(13, 'Scanning'), ` Looking… ${sc.repos.length} project${sc.repos.length === 1 ? '' : 's'} so far in ${sc.dirs} folders`] : `Found ${sc.repos.length} project${sc.repos.length === 1 ? '' : 's'} in ${sc.dirs} folders${sc.truncated ? ' (stopped at the time limit; scan a smaller folder for the rest)' : ''}.`),
    sug.length ? h('div', { class: 'box' }, sug.slice(0, 40).map((s) => {
      const id = `su-${btoa(unescape(encodeURIComponent(s.dir))).replace(/\W/g, '').slice(0, 24)}`;
      const known = roots.includes(s.dir);
      return h('label', { class: 'row', for: id, style: 'padding:8px 12px;align-items:center;font-weight:400;display:flex;gap:10px' },
        h('input', { id, type: 'checkbox', style: 'width:auto', checked: known || SU.picked.has(s.dir) || null, disabled: known || null, onchange: (e) => { if (e.target.checked) SU.picked.add(s.dir); else SU.picked.delete(s.dir); suRepaint(); } }),
        h('div', { class: 'grow' }, h('div', { class: 'mono', style: 'overflow-wrap:anywhere' }, s.dir), h('div', { class: 'meta' }, `${s.count} project${s.count === 1 ? '' : 's'}: ${s.sample.join(', ')}${s.count > s.sample.length ? ', …' : ''}`)),
        known ? h('span', { class: 'pill ok' }, 'In use') : null);
    })) : (scanning ? null : h('div', { class: 'meta' }, 'No git projects found there. Try another folder, or scan the whole computer.')),
    pickedList.length ? h('div', null, h('button', { class: 'btn primary', type: 'button', onclick: () => suSaveRoots([...new Set([...roots, ...pickedList])]) }, `Add ${pickedList.length} folder${pickedList.length === 1 ? '' : 's'}`), ' ',
      h('button', { class: 'btn', type: 'button', title: 'Use only the ticked folders and stop looking in the current ones', onclick: () => suSaveRoots(pickedList) }, 'Use only these')) : null);
  return [
    h('div', { class: 'meta' }, 'Autobots works on the git projects inside these folders (each project is a folder that has a .git inside, up to two levels down).'),
    current,
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
      h('button', { class: 'btn primary', type: 'button', disabled: scanning || null, onclick: () => suScan('common') }, 'Scan this computer for git projects'),
      h('button', { class: 'btn', type: 'button', disabled: scanning || null, title: 'Walks every drive: can take a few minutes', onclick: () => suScan('drive') }, 'Scan every drive (slow)'),
      scanning ? h('button', { class: 'btn', type: 'button', onclick: () => api('/api/onboarding/scan/cancel', {}).then(suPoll) }, 'Stop') : null),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, path,
      h('button', { class: 'btn', type: 'button', disabled: scanning || !SU.path.trim() || null, onclick: () => suScan('folder', SU.path) }, 'Scan this folder'),
      h('button', { class: 'btn', type: 'button', disabled: !SU.path.trim() || null, title: 'Add it as a project folder without scanning', onclick: () => suSaveRoots([...new Set([...roots, SU.path.trim()])]).then(() => { SU.path = ''; suRepaint(); }) }, 'Add this folder')),
    results,
  ];
}

/** A shell command the user can copy, with its button. */
function suCmd(text) {
  return h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, h('code', { class: 'mono', style: 'overflow-wrap:anywhere;flex:1;min-width:0' }, text), copyBtn(() => text));
}

function suBasics(ob) {
  return [
    h('div', { class: 'meta' }, `Checked on this computer (${ob.os}). Node.js and Git are required; the GitHub CLI lets autobots open pull requests and read CI results.`),
    (ob.basics || []).map((b) => h('div', { class: 'stack', style: 'gap:4px' },
      h('div', { class: 'row', style: 'align-items:center;border:0;padding:0' }, h('span', { class: `dot ${b.ok ? 'ok' : b.required ? 'error' : 'unchecked'}`, style: 'margin-top:0' }), h('b', { style: 'min-width:110px' }, b.label), h('span', { class: 'meta', style: 'margin:0' }, b.detail)),
      b.ok ? null : suCmd(b.fix))),
  ];
}

function suEngines(ob) {
  const help = ob.engineHelp || [];
  return [
    h('div', { class: 'meta' }, 'Engines are the coding agent CLIs that write the code. One ready engine is enough to start. After installing, sign in once in a terminal, then reload this page.'),
    S.engines.map((e) => h('div', { class: 'row', style: 'align-items:center;border:0;padding:0' }, engineHead(e))),
    help.map((g) => h('div', { class: 'box', 'data-engine-help': g.name }, h('div', { class: 'stack', style: 'padding:10px 14px' },
      h('div', { class: 'row', style: 'align-items:center;border:0;padding:0' }, h('b', { class: 'grow' }, g.label), h('a', { class: 'btn sm', href: g.docs, target: '_blank', rel: 'noopener noreferrer' }, 'Docs')),
      g.install ? [h('div', { class: 'meta' }, `1. Install it on ${ob.os}:`), suCmd(g.install)] : null,
      h('div', { class: 'meta' }, `${g.install ? '2. ' : ''}Sign in: ${g.signIn}.`)))),
    h('div', { class: 'meta' }, 'Subscription accounts (optional): link Claude or ChatGPT so the dashboard shows how much of the plan is used, and can pause an engine at a spend cap.'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
      h('button', { class: 'btn', type: 'button', onclick: () => addAccount('claude') }, 'Sign in to Claude'),
      h('button', { class: 'btn', type: 'button', onclick: () => addAccount('codex') }, 'Sign in to ChatGPT (Codex)'),
      (S.accounts || []).length ? h('span', { class: 'muted sm' }, `Linked: ${S.accounts.map((a) => a.label).slice(0, 4).join(', ')}`) : null),
  ];
}

async function suQueue() {
  const prompt = SU.task.trim();
  if (!SU.repo) return toast('Pick a project first', true);
  if (!prompt) return toast('Pick an idea or describe the task', true);
  try {
    const { id } = await api('/api/tasks', { repo: SU.repo, prompt });
    SU.queued = { id, repo: SU.repo };
    SU.task = '';
    toast(`Queued on ${SU.repo}`);
  } catch (e) { toast(e.message, true); }
  suRepaint();
}

function suFirstTask(ob) {
  const repos = S.repos || [];
  if (!repos.length) return [h('div', { class: 'meta' }, 'Pick a project folder in step 2 first; then give autobots something small to do here.')];
  if (!SU.repo || !repos.some((r) => r.name === SU.repo)) SU.repo = repos[0].name;
  return [
    h('div', { class: 'meta' }, 'Start small to see the whole loop: autobots works in its own branch, runs the project\'s checks, and shows every attempt. Nothing lands without passing.'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
      h('label', { class: 'muted sm', for: 'su-repo' }, 'Project'),
      h('select', { id: 'su-repo', onchange: (e) => { SU.repo = e.target.value; } }, repos.map((r) => h('option', { value: r.name, selected: r.name === SU.repo || null }, r.name)))),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, (ob.starters || []).map((t) => h('button', { class: `btn sm${SU.task === t.prompt ? ' primary' : ''}`, type: 'button', title: t.prompt, onclick: () => { SU.task = t.prompt; suRepaint(); } }, t.title))),
    h('textarea', { rows: 3, 'aria-label': 'First task', placeholder: 'Pick an idea above, or describe what you want done', value: SU.task, oninput: (e) => { SU.task = e.target.value; } }),
    h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
      h('button', { class: 'btn primary', type: 'button', onclick: suQueue }, 'Queue this task'),
      SU.queued ? h('span', { class: 'meta s-ok', role: 'status' }, `Queued on ${SU.queued.repo}. `, h('a', { href: '#tasks' }, 'Watch it on the Tasks tab')) : null),
  ];
}

function suKeys() {
  const need = S.providers.filter((p) => p.health.status === 'no-key');
  const have = S.providers.filter((p) => p.health.status !== 'no-key' && p.health.status !== 'disabled');
  const shown = SU.allKeys ? need : need.slice(0, 5);
  const row = (p) => {
    const res = SU.results[p.id];
    const busy = SU.busy.has(p.id);
    return h('div', { class: 'box', 'data-provider': p.id }, h('div', { class: 'stack', style: 'padding:10px 14px' },
      h('div', { class: 'row', style: 'align-items:center;border:0;padding:0' }, h('b', { class: 'grow' }, p.name), p.limits ? h('span', { class: 'muted sm' }, p.limits) : null,
        p.signup ? h('a', { class: 'btn sm', href: p.signup, target: '_blank', rel: 'noopener noreferrer' }, 'Get a key') : null),
      p.missing.map((v) => h('form', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center', onsubmit: (e) => { e.preventDefault(); suSaveKey(p, v); } },
        h('span', { class: 'mono muted sm', style: 'min-width:120px' }, v),
        h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'data-nodraft': '', placeholder: 'paste it here', 'aria-label': `${p.name} ${v}`, value: SU.keys[`${p.id}:${v}`] || '', style: 'flex:1;min-width:160px', oninput: (e) => { SU.keys[`${p.id}:${v}`] = e.target.value; } }),
        h('button', { class: 'btn sm primary', type: 'submit', disabled: busy || null }, busy ? 'Testing…' : 'Save and test'))),
      res ? h('div', { class: `meta ${res.ok ? 's-ok' : 's-failed'}`, role: 'status' }, `${p.name}: ${res.text}`) : null));
  };
  return [
    h('div', { class: 'meta' }, 'A key lets autobots plan work and answer questions through that provider. Several have a free tier. Keys are saved only in data/keys.json on this computer, and tested right away.'),
    have.length ? h('div', { class: 'meta' }, h('b', { class: 's-ok' }, 'With a key: '), have.map((p) => p.name).join(', ')) : null,
    shown.map(row),
    need.length > 5 ? h('div', null, h('button', { class: 'btn sm', type: 'button', onclick: () => { SU.allKeys = !SU.allKeys; suRepaint(); } }, SU.allKeys ? 'Show fewer providers' : `Show all ${need.length} providers`)) : null,
    !need.length ? h('div', { class: 'meta' }, 'Every provider already has its key.') : null,
  ];
}

export function setupView() {
  const ob = S.onboarding;
  if (!ob) return h('div', { class: 'box' }, h('div', { class: 'empty' }, 'Setup is not available on this copy.'));
  const by = Object.fromEntries(ob.steps.map((s) => [s.id, s]));
  const todo = ob.steps.filter((s) => s.status === 'todo').length;
  return h('div', { class: 'stack' },
    h('h2', null, 'Setup'),
    h('p', { class: 'muted sm' }, ob.done ? 'Setup was finished. You can come back here any time to change folders or add keys.' : 'A few steps get autobots working: where your projects are, a coding engine, optionally API keys, and a first task. Nothing here is permanent.'),
    ob.next ? h('div', { class: 'bn warn', role: 'status', 'data-next': '' }, h('b', null, 'Next: '), ob.next) : null,
    h('div', { class: 'box' }, ob.steps.map((s) => h('div', { class: 'row', style: 'padding:8px 16px;align-items:center;flex-wrap:wrap;row-gap:2px' },
      h('span', { class: `dot ${SU_DOT[s.status]}`, style: 'margin-top:0' }), h('b', { style: 'min-width:110px' }, s.label), h('span', { class: 'meta', style: 'margin:0;flex:1 1 220px;min-width:0;overflow-wrap:anywhere' }, s.detail)))),
    by.basics && by.basics.status !== 'ok' ? suCard(by.basics, 'Before you start', ...suBasics(ob)) : null,
    suCard(by.folders, '1. Your project folders', ...suFolders(ob)),
    suCard(by.engines, '2. Engines and accounts', ...suEngines(ob)),
    suCard(by.providers, '3. API keys', ...suKeys()),
    suCard(by.firstTask, '4. A first task', ...suFirstTask(ob)),
    h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
      h('button', { class: 'btn primary', type: 'button', onclick: async () => { try { if (!ob.done) { await api('/api/onboarding/done', {}); toast('Setup finished. You can find it again in Settings.'); } location.hash = ob.done ? '#settings' : '#home'; } catch (e) { toast(e.message, true); } } }, ob.done ? 'Back to settings' : todo ? 'Skip for now' : 'Finish setup'),
      h('span', { class: 'muted sm' }, 'Prefer the terminal? Run "npm run onboard".')));
}
