// @ts-check
// Ask AI: the docked chat about your code, projects, tasks and computers.
import { copyBtn } from '../lib/clipboard.js';
import { toast } from '../lib/dialog.js';
import { $, h, ico } from '../lib/dom.js';
import { ago, fmtMs } from '../lib/format.js';
import { showOnScreen, uiLabel } from '../lib/highlight.js';
import { md } from '../lib/markdown.js';
import { spinner } from '../lib/progress.js';
import { drawerId } from './drawer.js';
import { view } from '../shell/nav.js';
import { PROVIDER_ICONS, S } from '../state.js';

// ───────── Ask AI: a docked chat about your code, projects, tasks and computers ─────────
// The question goes to several models at once. The first answer shows as soon as it lands; in Smart mode the
// answers are then merged into one. Every model's own answer stays one click away.
export const ASK = { open: false, wide: false, chats: [], cur: null, ctl: null, mode: 'smart', hist: false };
const ASK_KEY = 'ask:chats';
try {
  ASK.chats = JSON.parse(localStorage.getItem(ASK_KEY) || '[]');
  ASK.mode = localStorage.getItem('ask:mode') || 'smart';
  ASK.wide = localStorage.getItem('ask:wide') === '1';
} catch {}
let askEl = null;
const ASK_SUGGEST = ['What are my computers doing right now?', 'Which tasks are blocked, and what do I need to do?', 'What did the bots deliver in the last 24 hours?', 'Where is the code that retries failed tasks?', 'Which AI providers are failing, and why?', 'What is 15% of 2,340?'];
function askSave() {
  try {
    const keep = ASK.chats.slice(0, 30).map((c) => ({ ...c, turns: c.turns.map(({ steps, ...t }) => (t.status === 'asking' || t.status === 'merging' ? { ...t, status: 'done' } : t)) }));
    localStorage.setItem(ASK_KEY, JSON.stringify(keep));
  } catch {}
}
const askCur = () => ASK.chats.find((c) => c.id === ASK.cur) || null;
const shownText = (t) => (t.pick && t.pick !== 'merged' ? t.answers.find((a) => a.provider === t.pick)?.text : null) || t.merged?.text || t.answers[0]?.text || '';
function askNew() {
  ASK.cur = null;
  ASK.hist = false;
  drawAsk(true);
}
export function askToggle(force) {
  ASK.open = force ?? !ASK.open;
  if (ASK.open && S?.hosted) return (ASK.open = false), toast('Ask AI runs on your computer. Open the dashboard there to use it.', true);
  if (!askEl) {
    askEl = h('aside', { id: 'askp', class: 'askp', 'aria-label': 'Ask AI' });
    document.body.append(askEl);
  }
  document.body.classList.toggle('ask-on', ASK.open);
  document.body.classList.toggle('ask-wide', ASK.open && ASK.wide);
  $('#askbtn')?.setAttribute('aria-pressed', ASK.open ? 'true' : 'false');
  drawAsk(true);
  if (ASK.open) setTimeout(() => askEl.querySelector('textarea')?.focus(), 30);
}
export async function askSend(text) {
  const q = text.trim();
  if (!q || ASK.ctl) return;
  let c = askCur();
  if (!c) {
    c = { id: Math.random().toString(36).slice(2, 10), title: q.length > 60 ? q.slice(0, 59) + '…' : q, at: Date.now(), turns: [] };
    ASK.chats.unshift(c);
    ASK.cur = c.id;
  }
  c.at = Date.now();
  const history = c.turns.map((t) => ({ role: t.role, content: t.role === 'user' ? t.content : shownText(t) })).filter((t) => t.content);
  c.turns.push({ role: 'user', content: q });
  const turn = { role: 'assistant', status: 'asking', answers: [], fails: [], steps: [], providers: [], merged: null, pick: null, t0: Date.now() };
  c.turns.push(turn);
  const ctl = new AbortController();
  ASK.ctl = ctl;
  drawAsk(true);
  let autoShown = false;
  const on = (e) => {
    if (e.type === 'plan') turn.providers = e.providers;
    else if (e.type === 'step') turn.steps = [...turn.steps.slice(-3), { provider: e.provider, text: e.text }];
    else if (e.type === 'answer') {
      turn.answers.push({ provider: e.provider, name: e.name, model: e.model, text: e.text, ms: e.ms, ui: e.ui });
      // Do what the first answer asked to show; later answers only offer it as a button.
      if (!autoShown && e.ui?.length) (autoShown = true), void showOnScreen(e.ui[0]);
    } else if (e.type === 'fail') turn.fails.push({ provider: e.provider, message: e.message });
    else if (e.type === 'merging') (turn.status = 'merging'), (turn.mergeCount = e.count);
    else if (e.type === 'merged') turn.merged = { provider: e.provider, text: e.text, ms: e.ms, ui: e.ui };
    else if (e.type === 'error') turn.error = e.message;
    else if (e.type === 'done') (turn.status = 'done'), (turn.ms = e.ms || Date.now() - turn.t0);
    drawAsk();
  };
  try {
    const r = await fetch('api/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-autobots': '1' }, body: JSON.stringify({ messages: [...history, { role: 'user', content: q }], mode: ASK.mode, page: { view: view.name, project: view.name === 'project' ? view.project : undefined, task: drawerId || undefined } }), signal: ctl.signal });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.error?.message || `HTTP ${r.status}`);
    }
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = frame.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
        if (data) try { on(JSON.parse(data)); } catch {}
      }
    }
  } catch (e) {
    if (ctl.signal.aborted) turn.stopped = true;
    else turn.error = e.message === 'Failed to fetch' ? 'Could not reach autobots on this computer.' : e.message;
  }
  if (turn.status !== 'done') (turn.status = 'done'), (turn.ms = Date.now() - turn.t0);
  ASK.ctl = null;
  askSave();
  drawAsk(true);
}
function askStop() {
  ASK.ctl?.abort();
}
function answerCard(t) {
  const asking = t.status !== 'done';
  const pick = t.pick || (t.merged ? 'merged' : t.answers[0]?.provider);
  const tabs = [];
  if (t.merged || t.status === 'merging') tabs.push(h('button', { type: 'button', class: 'at', 'aria-pressed': pick === 'merged' ? 'true' : 'false', disabled: !t.merged || null, title: t.merged ? `All answers merged into one by ${t.merged.provider}` : 'Merging the answers…', onclick: () => ((t.pick = 'merged'), drawAsk(true)) }, t.merged ? [ico('done', '', 14), ' Merged'] : [spinner(10), ' Merging']));
  for (const a of t.answers) tabs.push(h('button', { type: 'button', class: 'at', 'aria-pressed': pick === a.provider ? 'true' : 'false', title: `${a.name} · ${a.model}`, onclick: () => ((t.pick = a.provider), drawAsk(true)) }, PROVIDER_ICONS[a.provider] ? `${PROVIDER_ICONS[a.provider]} ` : '', a.name, h('span', { class: 'muted' }, ` ${fmtMs(a.ms)}`)));
  for (const f of t.fails) tabs.push(h('span', { class: 'at bad', title: f.message }, ico('close', '', 14), ' ', S?.providers?.find((p) => p.id === f.provider)?.name || f.provider));
  const pending = asking ? (t.providers || []).filter((p) => !t.answers.some((a) => a.provider === p.id) && !t.fails.some((f) => f.provider === p.id)) : [];
  for (const p of pending) tabs.push(h('span', { class: 'at wait', title: `${p.name} · ${p.model}` }, spinner(10), ' ', p.name));
  const shown = pick === 'merged' ? t.merged : t.answers.find((a) => a.provider === pick);
  const ui = shown?.ui || [];
  let status;
  if (!t.answers.length && asking) status = h('div', { class: 'ask-st' }, spinner(12), h('span', null, t.providers?.length ? `Asking ${t.providers.map((p) => p.name).join(', ')}…` : 'Gathering context…'), t.steps?.length ? h('div', { class: 'ask-steps' }, t.steps.map((s) => h('div', null, h('span', { class: 'muted' }, `${s.provider}: `), s.text))) : null);
  else if (t.status === 'merging') status = h('div', { class: 'ask-st' }, spinner(12), `Showing the fastest answer. Merging ${t.mergeCount} answers…`);
  else if (!asking && t.answers.length) status = h('div', { class: 'ask-st done' }, t.merged ? `Merged from ${t.answers.length} models` : `${t.answers.length} of ${(t.providers || []).length || t.answers.length} models answered`, t.ms ? ` · ${fmtMs(t.ms)}` : '', t.stopped ? ' · stopped' : '');
  return h('div', { class: 'cm assistant ask-a' },
    tabs.length ? h('div', { class: 'ask-tabs', role: 'group', 'aria-label': 'Answers' }, tabs) : null,
    status,
    shown ? md(shown.text) : null,
    t.error && !t.answers.length ? h('div', { class: 'cm-t err' }, t.error) : null,
    t.stopped && !t.answers.length ? h('div', { class: 'muted sm' }, 'Stopped.') : null,
    ui.length ? h('div', { class: 'cm-a' }, ui.map((u) => h('button', { type: 'button', class: 'btn sm', title: u.note || 'Show it on screen', onclick: () => showOnScreen(u) }, ico('pin'), ' ', uiLabel(u) || 'Show'))) : null,
    shown && !asking ? h('div', { class: 'ask-foot' }, copyBtn(() => shown.text), h('span', { class: 'muted sm' }, pick === 'merged' ? `merged by ${t.merged.provider}` : `${shown.name} · ${shown.model}`)) : null);
}
let askDrawn = 0;
function drawAsk(full) {
  if (!askEl || !ASK.open) return askEl?.replaceChildren();
  // Live events can arrive many times a second: coalesce partial redraws.
  if (!full) {
    if (askDrawn) return;
    askDrawn = requestAnimationFrame(() => ((askDrawn = 0), drawAsk(true)));
    return;
  }
  const c = askCur();
  const oldTa = askEl.querySelector('textarea');
  const draft = oldTa ? oldTa.value : '';
  const hadFocus = document.activeElement === oldTa;
  const msgs = h('div', { class: 'ask-msgs', role: 'log', 'aria-live': 'polite' });
  const atBottom = (() => { const m = askEl.querySelector('.ask-msgs'); return !m || m.scrollHeight - m.scrollTop - m.clientHeight < 60; })();
  const prevTop = askEl.querySelector('.ask-msgs')?.scrollTop ?? 0;
  if (!c) {
    msgs.append(h('div', { class: 'ask-empty' },
      h('div', { class: 'ask-logo' }, ico('sparkle', '', 20)),
      h('b', null, 'Ask anything about your code, projects, tasks and computers'),
      h('p', { class: 'muted sm' }, 'Answers use your code index, task history and live state, and can search the web, do math and point at things on screen. ', ASK.mode === 'smart' ? 'Smart mode asks several models at once, shows the fastest answer, then merges them.' : 'Fast mode shows the first answer that comes back.'),
      h('div', { class: 'ask-sugg' }, ASK_SUGGEST.map((s) => h('button', { type: 'button', class: 'chip', onclick: () => askSend(s) }, s)))));
  } else {
    for (const t of c.turns) msgs.append(t.role === 'user' ? h('div', { class: 'cm user' }, h('div', { class: 'cm-t' }, t.content)) : answerCard(t));
  }
  const ta = h('textarea', { rows: 1, placeholder: c ? 'Ask a follow-up…' : 'Ask about your code, projects, computers…', 'aria-label': 'Ask AI' });
  ta.value = draft;
  const fit = () => ((ta.style.height = 'auto'), (ta.style.height = Math.min(200, ta.scrollHeight) + 'px'));
  ta.addEventListener('input', fit);
  const send = () => {
    const v = ta.value;
    if (!v.trim() || ASK.ctl) return;
    ta.value = '';
    void askSend(v);
  };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) (e.preventDefault(), send());
    if (e.key === 'Escape') (e.stopPropagation(), askToggle(false));
  });
  const modeBtn = (m, label, tip) => h('button', { type: 'button', 'aria-pressed': ASK.mode === m ? 'true' : 'false', title: tip, onclick: () => { ASK.mode = m; try { localStorage.setItem('ask:mode', m); } catch {} drawAsk(true); } }, label);
  const hist = ASK.hist ? h('div', { class: 'ask-hist', role: 'menu' },
    ASK.chats.length ? ASK.chats.map((x) => h('div', { class: `ask-hi${x.id === ASK.cur ? ' on' : ''}` },
      h('button', { type: 'button', class: 'grow', role: 'menuitem', onclick: () => { ASK.cur = x.id; ASK.hist = false; drawAsk(true); } }, h('span', null, x.title), h('span', { class: 'muted sm' }, ago(x.at))),
      h('button', { type: 'button', class: 'btn sm icon', 'aria-label': 'Delete this chat', title: 'Delete', onclick: () => { ASK.chats = ASK.chats.filter((y) => y !== x); if (ASK.cur === x.id) ASK.cur = null; askSave(); drawAsk(true); } }, ico('close'))))
      : h('div', { class: 'muted sm', style: 'padding:10px' }, 'No earlier chats yet.')) : null;
  askEl.replaceChildren(
    h('div', { class: 'ask-h' },
      h('b', { class: 'ico-l' }, ico('sparkle'), 'Ask AI'),
      h('button', { type: 'button', class: 'btn sm', 'aria-expanded': ASK.hist ? 'true' : 'false', title: 'Earlier chats', onclick: () => ((ASK.hist = !ASK.hist), drawAsk(true)) }, 'History ', ASK.hist ? '▴' : '▾'),
      h('span', { class: 'grow' }),
      h('button', { type: 'button', class: 'btn sm', title: 'Start a new chat', onclick: askNew }, '+ New'),
      h('button', { type: 'button', class: 'btn sm icon ask-wide-b', title: ASK.wide ? 'Narrower' : 'Wider', 'aria-label': ASK.wide ? 'Make narrower' : 'Make wider', onclick: () => { ASK.wide = !ASK.wide; try { localStorage.setItem('ask:wide', ASK.wide ? '1' : ''); } catch {} askToggle(true); } }, ASK.wide ? '⇥' : '⇤'),
      h('button', { type: 'button', class: 'btn sm icon', 'aria-label': 'Close Ask AI', title: 'Close (Esc)', onclick: () => askToggle(false) }, ico('close'))),
    ...(hist ? [hist] : []),
    msgs,
    h('form', { class: 'ask-f', onsubmit: (e) => (e.preventDefault(), send()) },
      ta,
      h('div', { class: 'ask-fb' },
        h('div', { class: 'ask-seg', role: 'group', 'aria-label': 'Answer mode' },
          modeBtn('smart', 'Smart', 'Ask several models at once, show the fastest, then merge their answers'),
          modeBtn('fast', 'Fast', 'Show the first answer that comes back')),
        h('span', { class: 'muted sm grow' }, 'Enter to send · Shift+Enter for a new line'),
        ASK.ctl ? h('button', { type: 'button', class: 'btn sm danger', onclick: askStop }, 'Stop') : h('button', { type: 'submit', class: 'btn sm primary' }, 'Send'))));
  fit();
  if (atBottom) msgs.scrollTop = msgs.scrollHeight;
  else msgs.scrollTop = prevTop;
  if (hadFocus) ta.focus();
}
