// @ts-check
// Ask AI about one task: a section inside the task panel.
import { api } from '../lib/api.js';
import { toast } from '../lib/dialog.js';
import { h, ico } from '../lib/dom.js';
import { md } from '../lib/markdown.js';
import { spinner } from '../lib/progress.js';
import { drawerId } from './drawer.js';
import { S, task } from '../state.js';

// ───────── Ask AI about one task: a section inside the task panel ─────────
const chats = new Map(); // task id -> { turns, busy, open, started, ctl, t0 }
const OPENER = 'Why is this in its current state, what went wrong (if anything), and how do I fix it?';
let chatEl = null;
let chatTimer = 0;
const ACTION_NOTE = { retry: 'Queued again', retry_with_prompt: 'Rewritten and queued again', retry_with_engine: 'Queued on the new engine', approve: 'Approved', cancel: 'Cancelled', probe_provider: 'Provider checked', resume_runner: 'Runner resumed' };

function chatOf(id) {
  if (!chats.has(id)) chats.set(id, { turns: [], busy: false, open: false, started: false, ctl: null, t0: 0 });
  return chats.get(id);
}
async function chatSend(id, text, hidden = false) {
  const c = chatOf(id);
  if (c.busy) return;
  c.turns.push({ role: 'user', content: text, hidden });
  c.busy = true;
  c.open = true;
  c.t0 = Date.now();
  c.ctl = new AbortController();
  drawChat();
  clearInterval(chatTimer);
  chatTimer = setInterval(() => chatEl?.querySelector('.cm-wait-t') && (chatEl.querySelector('.cm-wait-t').textContent = `Thinking… ${Math.round((Date.now() - c.t0) / 1000)}s`), 1000);
  try {
    // Not api(): this request can be stopped, and it must not hang the panel if the runner never answers.
    const r = await fetch(`api/tasks/${encodeURIComponent(id)}/chat`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-autobots': '1' }, body: JSON.stringify({ messages: c.turns.map(({ role, content }) => ({ role, content })) }), signal: AbortSignal.any([c.ctl.signal, AbortSignal.timeout(75_000)]) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
    c.turns.push({ role: 'assistant', content: j.reply, actions: j.actions || [], provider: j.provider });
  } catch (e) {
    const stopped = c.ctl?.signal.aborted;
    c.turns.push({ role: 'assistant', content: stopped ? 'Stopped.' : e.name === 'TimeoutError' ? 'No model answered within 75 seconds. Check the Providers tab, then try again.' : e.message, error: !stopped, note: stopped });
  }
  clearInterval(chatTimer);
  c.busy = false;
  c.ctl = null;
  drawChat();
}
async function chatApply(id, turn, a) {
  const c = chatOf(id);
  try {
    await api(`/api/tasks/${id}/apply`, { type: a.type, prompt: a.prompt, value: a.value });
    turn.actions = turn.actions.filter((x) => x !== a);
    c.turns.push({ role: 'assistant', content: `Done: ${ACTION_NOTE[a.type] || a.label}.`, note: true });
    toast(ACTION_NOTE[a.type] || 'Done');
  } catch (e) {
    toast(e.message, true);
  }
  drawChat();
}
function drawChat() {
  if (!chatEl || !drawerId) return;
  const id = drawerId;
  const c = chatOf(id);
  const input = chatEl.querySelector('textarea');
  const draft = input ? input.value : '';
  const hadFocus = document.activeElement === input;
  const msgs = h('div', { class: 'chat-msgs', role: 'log', 'aria-live': 'polite' });
  for (const m of c.turns) {
    if (m.hidden) continue;
    const el = h('div', { class: `cm ${m.role}${m.error ? ' err' : ''}${m.note ? ' note' : ''}` }, m.role === 'assistant' && !m.error && !m.note ? md(m.content) : h('div', { class: 'cm-t' }, m.content));
    if (m.actions?.length) el.append(h('div', { class: 'cm-a' }, m.actions.map((a) => h('button', { class: `btn sm${a.type === 'cancel' ? ' danger' : ' primary'}`, type: 'button', title: a.type === 'retry_with_prompt' ? a.prompt : a.type, onclick: () => chatApply(id, m, a) }, a.label))));
    if (m.role === 'assistant' && m.provider) el.append(h('div', { class: 'meta' }, `via ${m.provider}`));
    msgs.append(el);
  }
  if (c.busy) msgs.append(h('div', { class: 'cm assistant cm-wait' }, spinner(12), h('span', { class: 'cm-wait-t muted' }, `Thinking… ${Math.round((Date.now() - c.t0) / 1000)}s`), h('button', { type: 'button', class: 'btn sm', onclick: () => c.ctl?.abort() }, 'Stop')));
  const ta = h('textarea', { rows: 1, placeholder: 'Ask about this task…', 'aria-label': 'Ask about this task' });
  ta.value = draft;
  const send = () => {
    const v = ta.value.trim();
    if (!v || c.busy) return;
    ta.value = '';
    void chatSend(id, v);
  };
  ta.addEventListener('keydown', (e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), send()));
  const quick = [['Why is it in this state?', OPENER], ['Suggest a better request', 'Rewrite the request so it is clearer and more likely to succeed, and offer it as an action.']].map(([l, q]) => h('button', { type: 'button', class: 'chip', disabled: c.busy || null, onclick: () => chatSend(id, q) }, l));
  chatEl.classList.toggle('open', c.open);
  chatEl.replaceChildren(
    h('button', { type: 'button', class: 'chat-h', 'aria-expanded': c.open ? 'true' : 'false', onclick: () => ((c.open = !c.open), drawChat()) }, h('b', { class: 'ico-l' }, ico('sparkle'), 'Ask AI about this task'), h('span', { class: 'grow' }), c.busy && !c.open ? spinner(12) : null, h('span', { class: 'sm muted' }, c.open ? '▾' : '▸')),
    ...(c.open ? [c.turns.some((m) => !m.hidden) || c.busy ? msgs : null, h('div', { class: 'chips' }, quick), h('form', { class: 'chat-f', onsubmit: (e) => (e.preventDefault(), send()) }, ta, h('button', { class: 'btn primary sm', type: 'submit', disabled: c.busy || null }, 'Send'))].filter(Boolean) : []),
  );
  if (c.open) {
    msgs.scrollTop = msgs.scrollHeight;
    if (hadFocus) ta.focus();
  }
}
/** The task's Ask AI section: one element per open task, kept across drawer re-renders. */
export function chatSection() {
  return chatEl;
}
export function openChat(id) {
  closeChat();
  if (S?.hosted) return; // the assistant runs on your computer, not on the hosted copy
  chatEl = h('section', { class: 'tchat', 'aria-label': 'Ask AI about this task' });
  const c = chatOf(id);
  // Explain blocked tasks straight away: what went wrong and what to do. Others wait until you ask.
  const t = task(id);
  if (!c.started && t && t.status === 'blocked') {
    c.started = true;
    c.open = true;
    void chatSend(id, OPENER, true);
  }
  drawChat();
}
export function closeChat() {
  clearInterval(chatTimer);
  chatEl?.remove();
  chatEl = null;
}
