// @ts-check
// The IDE tab: project chats on the left, the project's code in the middle, the conversation on the right.
// Built on /api/chat/* and /api/files/* (docs/chat-api.md). It is built once and updates itself, so a runner update does not wipe a half-typed message.
import { api } from '../lib/api.js';
import { toast } from '../lib/dialog.js';
import { h } from '../lib/dom.js';
import { md } from '../lib/markdown.js';
import { S } from '../state.js';

const st = { repo: '', chat: /** @type {any} */ (null), file: '', open: /** @type {Set<string>} */ (new Set()), busy: false };

/**
 * Stream one turn from /send: calls `on` for every server-sent frame.
 * @param {string} id
 * @param {string} text
 * @param {(e: any) => void} on
 */
async function stream(id, text, on) {
  const r = await fetch(`api/chat/sessions/${id}/send`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-autobots': '1' }, body: JSON.stringify({ text }) });
  if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).error?.message || `HTTP ${r.status}`);
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (frame.startsWith('data: ')) try { on(JSON.parse(frame.slice(6))); } catch { /* ignore a broken frame */ }
    }
  }
}

export function ideView() {
  const repos = (S.repos || []).map((r) => r.name);
  if (!repos.length) return h('div', { class: 'box empty' }, 'No projects yet. Add a project folder in Settings, then come back.');
  if (!st.repo || !repos.includes(st.repo)) { st.repo = repos[0]; st.chat = null; st.file = ''; }
  const side = h('div', { class: 'ide-side box' });
  const code = h('div', { class: 'ide-code box' });
  const chatBox = h('div', { class: 'ide-chat box' });
  const root = h('div', { class: 'ide' }, side, code, chatBox);
  const q = encodeURIComponent;

  // ───────── left: project picker, chats, file tree ─────────
  const tree = h('div', { class: 'ide-tree' });
  const chatList = h('div', { class: 'ide-chats' });
  async function loadDir(path, into, depth) {
    try {
      const { entries } = await api(`/api/files/tree?repo=${q(st.repo)}&path=${q(path)}`);
      into.replaceChildren(...entries.map((e) => {
        const row = h('button', { type: 'button', class: `ide-row${e.path === st.file ? ' on' : ''}`, style: `padding-left:${8 + depth * 12}px`, title: e.path }, e.dir ? (st.open.has(e.path) ? '▾ ' : '▸ ') : '· ', e.name);
        if (!e.dir) { row.onclick = () => openFile(e.path); return row; }
        const kids = h('div');
        row.onclick = async () => {
          if (st.open.has(e.path)) { st.open.delete(e.path); kids.replaceChildren(); } else { st.open.add(e.path); await loadDir(e.path, kids, depth + 1); }
          row.firstChild.textContent = st.open.has(e.path) ? '▾ ' : '▸ ';
        };
        if (st.open.has(e.path)) loadDir(e.path, kids, depth + 1);
        return h('div', null, row, kids);
      }));
    } catch (e) { into.replaceChildren(h('div', { class: 'muted', style: 'padding:6px' }, e.message)); }
  }
  async function refreshChats() {
    try {
      const { sessions } = await api(`/api/chat/sessions?repo=${q(st.repo)}`);
      chatList.replaceChildren(...(sessions.length ? sessions.map((c) => h('button', { type: 'button', class: `ide-row${st.chat?.id === c.id ? ' on' : ''}`, title: c.preview, onclick: () => openChat(c.id) }, c.busy ? '… ' : '', c.title || 'New chat')) : [h('div', { class: 'muted', style: 'padding:6px' }, 'No chats yet.')]));
    } catch (e) { chatList.replaceChildren(h('div', { class: 'muted', style: 'padding:6px' }, e.message)); }
  }
  const picker = h('select', {
    'aria-label': 'Project',
    onchange: (e) => { st.repo = e.target.value; st.chat = null; st.file = ''; st.open.clear(); loadDir('', tree, 0); refreshChats(); paintChat(); paintCode(null); },
  }, repos.map((n) => h('option', { value: n, selected: n === st.repo }, n)));
  side.append(picker, h('div', { class: 'ide-h' }, h('span', { class: 'grow' }, 'Chats'), h('button', { class: 'btn sm', type: 'button', onclick: newChat }, 'New chat')), chatList, h('div', { class: 'ide-h' }, 'Files'), tree);

  // ───────── middle: code viewer ─────────
  async function openFile(path) {
    st.file = path;
    try { paintCode(await api(`/api/files/read?repo=${q(st.repo)}&path=${q(path)}`)); } catch (e) { toast(e.message, true); }
    for (const b of tree.querySelectorAll('.ide-row')) b.classList.toggle('on', b.title === path);
  }
  function paintCode(f) {
    if (!f) return code.replaceChildren(h('div', { class: 'empty' }, 'Pick a file to read it here.'));
    const body = f.binary
      ? h('div', { class: 'empty' }, 'Binary file, not shown.')
      : h('pre', { class: 'ide-pre mono' }, f.text.split('\n').map((l, i) => h('div', { class: 'ide-ln' }, h('span', { class: 'ide-n' }, i + 1), l || ' ')));
    code.replaceChildren(h('div', { class: 'ide-h' }, h('span', { class: 'mono grow' }, f.path), h('span', { class: 'muted' }, f.binary ? `${f.size} bytes` : `${f.lines} lines${f.truncated ? ', cut at 512 KB' : ''}`)), body);
  }

  // ───────── right: the chat ─────────
  const log = h('div', { class: 'ide-log' });
  const input = h('textarea', { rows: 3, placeholder: 'Ask about this project, or ask for a change (Ctrl+Enter to send)', 'aria-label': 'Message' });
  const sendBtn = h('button', { class: 'btn primary', type: 'button', onclick: send }, 'Send');
  const stopBtn = h('button', { class: 'btn', type: 'button', hidden: true, onclick: () => st.chat && api(`/api/chat/sessions/${st.chat.id}/stop`, {}).catch((e) => toast(e.message, true)) }, 'Stop');
  const change = (patch) => async () => { if (st.chat) st.chat = await api(`/api/chat/sessions/${st.chat.id}`, patch()).catch((x) => (toast(x.message, true), st.chat)); };
  const backendSel = h('select', { 'aria-label': 'Backend', onchange: change(() => ({ backend: backendSel.value })) });
  const modelIn = h('input', { placeholder: 'model (optional)', 'aria-label': 'Model', style: 'width:150px', onchange: change(() => ({ model: modelIn.value.trim() })) });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
  chatBox.append(h('div', { class: 'ide-h' }, h('span', { class: 'grow' }, 'Chat'), backendSel, modelIn), log, h('div', { class: 'ide-in' }, input, h('div', { class: 'ide-btns' }, stopBtn, sendBtn)));
  api('/api/chat/backends').then((r) => {
    backendSel.replaceChildren(...r.backends.map((b) => h('option', { value: b.id, disabled: !b.ready, title: b.reason || '' }, b.name + (b.ready ? '' : ` (${b.reason})`))));
    if (st.chat) backendSel.value = st.chat.backend;
  }).catch(() => {});

  const bubble = (m) => h('div', { class: `ide-msg ${m.role}${m.error ? ' err' : ''}` }, h('div', { class: 'muted ide-who' }, m.role === 'user' ? 'You' : (m.backend || 'Assistant') + (m.ms ? ` · ${Math.round(m.ms / 1000)}s` : '')), m.role === 'user' ? h('div', { style: 'white-space:pre-wrap' }, m.content) : md(m.content));
  function paintChat() {
    backendSel.disabled = modelIn.disabled = !st.chat;
    if (st.chat) { backendSel.value = st.chat.backend; modelIn.value = st.chat.model || ''; }
    log.replaceChildren(...(st.chat?.log?.length ? st.chat.log.map(bubble) : [h('div', { class: 'empty' }, st.chat ? 'Say something to start.' : 'Start a new chat, or pick one on the left.')]));
    log.scrollTop = log.scrollHeight;
    sendBtn.disabled = st.busy;
    stopBtn.hidden = !st.busy;
  }
  async function openChat(id) {
    try { st.chat = await api(`/api/chat/sessions/${id}`); st.busy = !!st.chat.busy; paintChat(); refreshChats(); } catch (e) { toast(e.message, true); }
  }
  async function newChat() {
    try {
      st.chat = await api('/api/chat/sessions', { repo: st.repo, backend: backendSel.value || undefined, model: modelIn.value.trim() || undefined });
      st.busy = false; paintChat(); refreshChats(); input.focus();
    } catch (e) { toast(e.message, true); }
  }
  async function send() {
    const text = input.value.trim();
    if (!text || st.busy) return;
    if (!st.chat) await newChat();
    if (!st.chat) return;
    const id = st.chat.id;
    input.value = '';
    st.busy = true;
    paintChat();
    const out = h('div', { style: 'white-space:pre-wrap' });
    const live = h('div', { class: 'ide-msg assistant' }, h('div', { class: 'muted ide-who' }, 'Working…'), out);
    const note = h('div', { class: 'muted ide-who' });
    log.append(live, note);
    let acc = '';
    try {
      await stream(id, text, (e) => {
        if (e.type === 'start') log.insertBefore(bubble(e.user), live);
        else if (e.type === 'delta') { acc += e.text; out.textContent = acc; }
        else if (e.type === 'note') note.textContent = e.text;
        else if (e.type === 'message') live.replaceWith(bubble(e.message));
        else if (e.type === 'error') toast(e.message, true);
        log.scrollTop = log.scrollHeight;
      });
    } catch (e) { toast(e.message, true); live.remove(); }
    st.busy = false;
    if (st.chat?.id === id) await openChat(id); // reload the stored chat, so the title is current
    if (st.file) openFile(st.file); // an answer may have changed the open file
  }

  paintChat(); paintCode(null); loadDir('', tree, 0); refreshChats();
  return root;
}
