// @ts-check
// The command box at the top of Overview and project pages.
import { api } from '../lib/api.js';
import { toast } from '../lib/dialog.js';
import { $, h, ico } from '../lib/dom.js';
import { tr } from '../lib/i18n.js';
import { forgetDraft } from '../lib/drafts.js';
import { addTemplate, templates } from '../lib/templates.js';
import { askSend, askToggle } from '../panels/ask.js';
import { openTask } from '../panels/drawer.js';
import { view } from './nav.js';
import { S } from '../state.js';

let cmdBuilt = false;

// The top box. It works on ONE project, found from what you write ("In Hexalt, add…"), from the project page you are on, or from the
// picker. When none is named it asks "In which project?" with suggestions. Queued work may come back with a few questions from the
// AI first. Words like "all projects" plan a goal across every repo.
export const CMD = { repo: '', last: '', mode: 'work', sig: '', set: null, paint: null };
const CMD_ALL = '*';
// A question reads like one: it ends in "?" or opens with a question word. Anything else is work for the bots.
const QUESTION = /^(?:(?:in|for|on|about)\s+[\w.-]+[,:]?\s+)?(?:how|what|whats|what's|why|where|when|who|which|is|are|was|were|does|do|did|can|could|should|would|will|explain|describe|show me|tell me|list|summari[sz]e)\b/i;
export const detectMode = (text) => { const t = text.trim(); return t && (t.endsWith('?') || QUESTION.test(t)) ? 'ask' : 'work'; };
export function buildCmd() {
  if (cmdBuilt) return;
  cmdBuilt = true;
  try {
    CMD.last = localStorage.getItem('ab-cmd-repo') || ''; // only a suggestion: a sentence that names no project is never sent to it unasked
  } catch { /* ignore */ }
  const scope = h('select', { id: 'cmd-scope', 'aria-label': 'Which project is this for?' });
  const scopeWrap = h('label', { class: 'cmd-scope', title: 'Which project this is for. Leave on Auto-detect and name the project in your text.' }, ico('repo'), scope, ico('chev', 'cmd-caret'));
  const ta = h('textarea', { id: 'goal', rows: 2, 'aria-label': 'Describe what you want', placeholder: tr('Describe a change. Example: "Add a Share button to vvd"') }); // the translator skips text boxes, so translate it here
  const btn = h('button', { class: 'btn primary cmd-send', type: 'submit' });
  const label = (t) => btn.replaceChildren(ico('send'), h('span', null, t));
  const qbox = h('div', { class: 'cmd-q', hidden: true });
  const chipsEl = h('div', { class: 'chips' });
  // Saved prompts: pick one to fill the box. Hidden until there is something saved or something typed to save.
  const tpl = h('select', { 'aria-label': 'Saved prompts' });
  const tplWrap = h('label', { class: 'cmd-scope', title: 'Reuse a saved prompt, or save the one you are writing' }, tpl, ico('chev', 'cmd-caret'));
  const paintTpl = () => {
    const list = templates();
    const text = ta.value.trim();
    tplWrap.hidden = !list.length && !text;
    tpl.replaceChildren(h('option', { value: '' }, 'Saved prompts'),
      ...list.map((x, i) => h('option', { value: String(i), 'data-notr': true }, x.length > 60 ? x.slice(0, 60) + '…' : x)),
      ...(text && !list.includes(text) ? [h('option', { value: 'save' }, 'Save this prompt')] : []));
    tpl.value = '';
  };
  tpl.onchange = () => {
    if (tpl.value === 'save') (addTemplate(ta.value), toast('Prompt saved'));
    else if (tpl.value) (ta.value = templates()[Number(tpl.value)] || '', ta.dispatchEvent(new Event('input', { bubbles: true })), ta.focus());
    paintTpl();
  };
  const fit = () => ((ta.style.height = 'auto'), (ta.style.height = Math.min(180, ta.scrollHeight) + 'px'));
  const clear = () => ((ta.value = ''), forgetDraft(ta)); // sent on purpose: the saved copy must not come back
  const all = () => CMD.repo === CMD_ALL;
  let pending = null; // questions the AI asked: { repo, text, qs }

  const paint = () => {
    const repos = (S?.repos || []).map((r) => r.name);
    if (CMD.repo && CMD.repo !== CMD_ALL && S && !repos.includes(CMD.repo)) CMD.repo = '';
    if (CMD.repo === CMD_ALL && !pending && !CMD.keepAll) CMD.repo = ''; // "all projects" is never the starting point
    const sig = repos.join('|');
    if (sig !== CMD.sig) {
      CMD.sig = sig;
      scope.replaceChildren(h('option', { value: '' }, 'Auto-detect project'), ...repos.map((n) => h('option', { value: n }, n)), h('option', { value: CMD_ALL }, 'All projects'));
    }
    scope.value = CMD.repo;
    CMD.mode = detectMode(ta.value);
    label(all() ? 'Plan it' : !ta.value.trim() ? 'Send' : CMD.mode === 'ask' ? 'Ask question' : 'Queue task');
    btn.disabled = false;
    chipsEl.hidden = !all();
    qbox.hidden = !pending;
    if (pending) (pending.pick ? drawPicker : drawQuestions)();
  };
  const paintLabel = () => {
    if (btn.disabled || pending) return;
    CMD.mode = detectMode(ta.value);
    label(all() ? 'Plan it' : !ta.value.trim() ? 'Send' : CMD.mode === 'ask' ? 'Ask question' : 'Queue task');
  };
  CMD.set = (repo) => {
    if (!repo || repo === CMD.repo) return;
    CMD.repo = repo;
    pending = null;
    paint();
  };
  CMD.paint = paint;
  // Picking "All projects" is a deliberate choice for this visit only; it is not remembered.
  scope.onchange = () => {
    CMD.repo = scope.value;
    CMD.keepAll = CMD.repo === CMD_ALL;
    pending = null;
    if (CMD.repo && CMD.repo !== CMD_ALL) remember(CMD.repo);
    paint();
    ta.focus();
  };
  const remember = (repo) => {
    CMD.last = repo;
    try { localStorage.setItem('ab-cmd-repo', repo); } catch { /* ignore */ }
  };

  const queued = (r) => toast(`Queued: ${r.title}`, false, { label: 'Open', run: () => openTask(r.id) });
  function drawQuestions() {
    const inputs = pending.qs.map((q) => h('label', { class: 'cmd-qi' }, h('span', null, q), h('input', { type: 'text', placeholder: 'Your answer' })));
    const go = async (skip) => {
      const answers = pending.qs.map((q, i) => ({ q, a: inputs[i].querySelector('input').value.trim() })).filter((x) => x.a);
      qbox.querySelectorAll('button').forEach((b) => (b.disabled = true));
      try {
        const r = await api('/api/intake', { repo: pending.repo, text: pending.text, answers, skip });
        pending = null;
        clear();
        fit();
        paint();
        queued(r);
      } catch (x) {
        toast(x.message, true);
        qbox.querySelectorAll('button').forEach((b) => (b.disabled = false));
      }
    };
    qbox.replaceChildren(
      h('div', { class: 'cmd-qh' }, h('b', { class: 'ico-l' }, ico('sparkle'), `A few questions before this is queued for ${pending.repo}`), h('span', { class: 'muted sm' }, 'Answer what you can; blank ones are skipped.')),
      ...inputs,
      h('div', { class: 'cmd-qa' },
        h('button', { type: 'button', class: 'btn primary sm', onclick: () => go(false) }, 'Send answers & queue'),
        h('button', { type: 'button', class: 'btn sm', title: 'Queue exactly what you wrote, without the questions', onclick: () => go(true) }, 'Skip, queue as written'),
        h('button', { type: 'button', class: 'btn sm', onclick: () => { pending = null; paint(); ta.focus(); } }, 'Cancel')));
    qbox.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), go(false))));
  }

  // Projects to offer when the text names none: the ones it hints at, the one you are looking at, then the most recently used.
  const suggest = (hints) => {
    const names = (S?.repos || []).map((r) => r.name);
    const recent = [...(S?.tasks || [])].sort((a, b) => b.created - a.created).map((t) => t.repo);
    const out = [];
    for (const n of [...hints, view.name === 'project' ? view.project : '', CMD.last, ...recent]) if (n && names.includes(n) && !out.includes(n)) out.push(n);
    return out.slice(0, 5);
  };
  function drawPicker() {
    const choose = (repo) => {
      if (repo !== CMD_ALL) remember(repo);
      go(repo, pending.text);
    };
    const pick = h('select', { 'aria-label': 'Which project?', onchange: (e) => e.target.value && choose(e.target.value) }, h('option', { value: '' }, 'Pick a project…'), ...(S?.repos || []).map((r) => h('option', { value: r.name }, r.name)), h('option', { value: CMD_ALL }, 'All projects (plan across every repo)'));
    qbox.replaceChildren(
      h('div', { class: 'cmd-qh' }, h('b', { class: 'ico-l' }, ico('sparkle'), 'In which project?'), h('span', { class: 'muted sm' }, 'Could not tell from your text. Pick one, or start with it next time: "In Hexalt, …"')),
      pending.suggestions.length ? h('div', { class: 'chips' }, pending.suggestions.map((n) => h('button', { type: 'button', class: 'chip', onclick: () => choose(n) }, n))) : null,
      h('div', { class: 'cmd-qa' }, pick, h('button', { type: 'button', class: 'btn sm', onclick: () => { pending = null; paint(); ta.focus(); } }, 'Cancel')));
  }

  // Send `text` to `repo` (or, when repo is CMD_ALL, plan it across every project).
  async function go(repo, text) {
    pending = null;
    btn.disabled = true;
    try {
      if (repo === CMD_ALL) {
        await api('/api/goals', { text });
        toast('Planning across your repos…');
        clear();
      } else if (CMD.mode === 'ask') {
        clear();
        askToggle(true);
        askSend(`About the "${repo}" project: ${text}`);
      } else {
        label(`Reading ${repo}…`);
        const r = await api('/api/intake', { repo, text });
        if (r.questions) pending = { repo, text, qs: r.questions };
        else (clear(), queued(r));
      }
      fit();
    } catch (x) {
      toast(x.message, true);
    } finally {
      paint();
    }
  }

  const submit = async (e) => {
    e?.preventDefault();
    const text = ta.value.trim();
    if (!text || pending) return;
    btn.disabled = true;
    let found = { repo: null, all: false, candidates: [] };
    try { found = await api('/api/route', { text }); } catch { /* no answer: fall back to the picker below */ }
    const repo = found.all ? CMD_ALL : found.repo || CMD.repo; // a project named in the text wins over the one selected above
    if (repo) return go(repo, text);
    pending = { pick: true, text, suggestions: suggest(found.candidates || []) };
    paint();
  };
  ta.addEventListener('input', () => (fit(), paintLabel(), paintTpl()));
  ta.addEventListener('focus', paintTpl); // picks up prompts added or removed in Settings
  ta.addEventListener('keydown', (e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), submit()));
  for (const c of ['Ensure all projects have a version defined like V1.0.0', 'Add a README to every repo that lacks one', 'Add a LICENSE file where missing', 'Fix any failing CI']) chipsEl.append(h('button', { type: 'button', class: 'chip', onclick: () => ((ta.value = c), fit(), ta.focus()) }, c));
  $('#cmd').replaceChildren(
    h('form', { class: 'cmd-box', onsubmit: submit }, ta, h('div', { class: 'cmd-bar' }, scopeWrap, tplWrap, h('span', { class: 'grow' }), btn)),
    qbox, chipsEl);
  paint();
  paintTpl();
}
