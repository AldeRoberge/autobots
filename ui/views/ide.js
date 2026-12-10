// @ts-check
// The IDE tab, shaped like Claude Code: project chats on the left, one centred conversation, a rounded composer.
// The code viewer opens on the right only while a file is open. Built on /api/chat/* and /api/files/* (docs/chat-api.md).
// It is built once and updates itself, so a runner update does not wipe a half-typed message.
import { api } from '../lib/api.js';
import { copyBtn } from '../lib/clipboard.js';
import { toast } from '../lib/dialog.js';
import { h, ico } from '../lib/dom.js';
import { md } from '../lib/markdown.js';
import { codeLine, langOf } from '../lib/syntax.js';
import { S } from '../state.js';

const st = { repo: '', chat: /** @type {any} */ (null), file: '', open: /** @type {Set<string>} */ (new Set()), busy: false, none: false };

/** Open the IDE fresh, as Ask AI does: no project picked, a blank chat on Auto. */
export function ideStartBlank() { st.repo = ''; st.none = true; st.chat = null; st.file = ''; st.busy = false; try { sessionStorage.removeItem('ide.chat'); } catch { /* none */ } }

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
  if (!repos.length) return h('div', { class: 'box empty' }, h('div', { class: 'empty-t' }, 'No projects yet'), h('a', { class: 'btn sm primary', href: '#onboarding', style: 'margin-top:10px' }, 'Find my projects'));
  if (st.none) st.repo = '';
  else if (!st.repo || !repos.includes(st.repo)) { st.repo = repos[0]; st.chat = null; st.file = ''; }
  const side = h('aside', { class: 'ide-side' });
  const code = h('section', { class: 'ide-code', hidden: true });
  const main = h('section', { class: 'ide-main' });
  const root = h('div', { class: 'ide' }, side, main, code, h('div', { class: 'ide-scrim', onclick: () => root.classList.remove('nav-on') }));
  const q = encodeURIComponent;
  /** @type {string[]} */ const sent = []; // what was typed this visit, for the Up arrow
  let hist = -1;

  // ───────── left: project, chats, files ─────────
  const tree = h('div', { class: 'ide-tree' });
  const chatList = h('div', { class: 'ide-chats' });
  const filesBox = h('details', { class: 'ide-files' }, h('summary', null, 'Files'), tree);
  const changeList = h('div', { class: 'ide-tree' });
  const changesBox = h('details', { class: 'ide-files', open: true }, h('summary', null, 'Changes'), changeList);
  /** What the agent changed in this project, from git; click one to see its diff. */
  async function refreshChanges() {
    if (!st.repo) return;
    try {
      const { files } = await api(`/api/files/changes?repo=${q(st.repo)}`);
      changesBox.querySelector('summary').textContent = files.length ? `Changes (${files.length})` : 'Changes';
      changeList.replaceChildren(...(files.length
        ? files.map((f) => h('button', { type: 'button', class: 'ide-row', title: f.path, onclick: () => openDiff(f.path) }, h('span', { class: `ide-chg ${f.status}` }, f.status), h('span', { class: 'ide-t' }, f.path)))
        : [h('div', { class: 'muted', style: 'padding:6px 8px' }, 'No changes yet.')]));
    } catch (e) { changeList.replaceChildren(h('div', { class: 'muted', style: 'padding:6px 8px' }, e.message)); }
  }
  async function loadDir(path, into, depth) {
    if (!st.repo) return into.replaceChildren();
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
  const SRC = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };
  async function refreshChats() {
    const repo = st.repo, mine = ++chatsAsk; // a slower answer for a project we already left must not overwrite this one
    try {
      const { sessions } = await api(`/api/chat/sessions?${repo ? `repo=${q(repo)}` : 'none=1'}`);
      if (mine !== chatsAsk) return;
      paintChatList(sessions, []);
      if (!repo) return;
      const other = await api(`/api/chat/external?repo=${q(repo)}`).then((r) => r.chats, () => []);
      if (mine === chatsAsk) paintChatList(sessions, other);
    } catch (e) { if (mine === chatsAsk) chatList.replaceChildren(h('div', { class: 'muted', style: 'padding:6px 8px' }, e.message)); }
  }
  let chatsAsk = 0;
  function paintChatList(sessions, other) {
    {
      chatList.replaceChildren(...(sessions.length
        ? sessions.map((c) => h('button', { type: 'button', class: `ide-row${st.chat?.id === c.id ? ' on' : ''}`, title: c.preview, onclick: () => openChat(c.id) }, c.busy ? h('span', { class: 'spinner', style: 'width:10px;height:10px' }) : null, h('span', { class: 'ide-t' }, c.title || 'New chat')))
        : [h('div', { class: 'muted', style: 'padding:6px 8px' }, 'No chats yet.')]), ...(other.length ? [h('div', { class: 'ide-mh ide-oh' }, 'From other tools'), ...other.map((c) => h('button', { type: 'button', class: `ide-row${outside === c.id ? ' on' : ''}`, title: `${SRC[c.source] || c.source} · ${c.messages} messages`, onclick: () => viewOutside(c.id) }, h('span', { class: 'ide-t' }, c.title), h('span', { class: 'ide-src' }, SRC[c.source] || c.source)))] : []));
    }
  }
  /** Show a chat another tool kept, read-only; sending a message continues it as a chat here. */
  async function viewOutside(id) {
    try {
      const c = await api(`/api/chat/external/${encodeURIComponent(id)}`);
      clearTimeout(poll); st.chat = null; st.busy = false; outside = id; root.classList.remove('show-side'); paintChat();
      log.replaceChildren(h('div', { class: 'ide-outside' }, h('b', null, c.title), h('span', { class: 'muted' }, ` · ${SRC[c.source] || c.source} · read-only. Send a message to continue it here with the backend you pick below.`)), ...c.log.map((m) => (m.role === 'user' ? userMsg({ ...m, id: '' }) : asstMsg({ ...m, id: '' }))));
      log.scrollTop = 0; refreshChats(); input.focus();
    } catch (e) { toast(e.message, true); }
  }
  // Projects are collapsible groups like Claude's sidebar: the open one shows its chats, a + starts a new chat in it.
  let folded = false;
  let outside = ''; // a chat from another tool being shown: the next message continues it here
  function selectRepo(n) { outside = ''; chatList.replaceChildren(); st.none = false; st.repo = n; st.chat = null; st.busy = false; folded = false; sel = 'auto'; model = ''; st.file = ''; st.open.clear(); paintSide(); refreshChanges(); loadDir('', tree, 0); refreshChats(); paintChat(); paintCode(null); }
  function blankChat() { outside = ''; root.classList.remove('show-side'); if (st.chat || st.busy) { st.chat = null; st.busy = false; sel = 'auto'; model = ''; paintChat(); refreshChats(); } input.focus(); }
  function selectNone() { ideStartBlank(); outside = ''; chatList.replaceChildren(); folded = false; sel = 'auto'; model = ''; st.open.clear(); paintSide(); refreshChats(); paintChat(); paintCode(null); input.focus(); }
  function paintSide() {
    side.replaceChildren(...['', ...repos].map((n) => {
      const on = n === st.repo && (n !== '' || st.none);
      const label = n || 'No project';
      const open = on && !folded;
      const head = h('div', { class: `ide-proj${on ? ' on' : ''}` },
        h('button', { class: 'ide-pn', type: 'button', 'aria-expanded': String(open), title: label, onclick: () => { if (on) { folded = !folded; paintSide(); } else if (n) selectRepo(n); else selectNone(); } }, h('span', { class: 'ide-t' }, label), ico('chevron', `ide-cv${open ? ' open' : ''}`)),
        h('button', { class: 'ide-new', type: 'button', title: `New chat in ${label}`, 'aria-label': `New chat in ${label}`, onclick: () => { if (on) { folded = false; paintSide(); blankChat(); } else if (n) { selectRepo(n); input.focus(); } else selectNone(); } }, ico('plus')));
      return open ? h('div', { class: 'ide-group' }, head, chatList) : head;
    }), ...(st.repo ? [changesBox, filesBox] : []));
  }
  paintSide();

  // ───────── right: code viewer, only while a file is open ─────────
  async function openFile(path) {
    st.file = path;
    try { paintCode(await api(`/api/files/read?repo=${q(st.repo)}&path=${q(path)}`)); } catch (e) { toast(e.message, true); }
    for (const b of tree.querySelectorAll('.ide-row')) b.classList.toggle('on', b.title === path);
  }
  async function openDiff(path) {
    try {
      const { diff } = await api(`/api/files/diff?repo=${q(st.repo)}&path=${q(path)}`);
      paintCode({ path, diff: diff || 'No changes.', lines: 0 });
    } catch (e) { toast(e.message, true); }
  }
  function paintCode(f) {
    code.hidden = !f;
    root.classList.toggle('with-code', !!f);
    if (!f) { st.file = ''; return code.replaceChildren(); }
    const body = f.diff != null
      ? h('pre', { class: 'ide-pre mono' }, f.diff.split('\n').map((l) => h('div', { class: `ide-ln ${l.startsWith('+') && !l.startsWith('+++') ? 'df-add' : l.startsWith('-') && !l.startsWith('---') ? 'df-del' : l.startsWith('@@') ? 'df-hunk' : ''}` }, l || ' ')))
      : f.binary
      ? h('div', { class: 'empty' }, 'Binary file, not shown.')
      : h('pre', { class: 'ide-pre mono' }, f.text.split('\n').map((l, i) => h('div', { class: 'ide-ln' }, h('span', { class: 'ide-n' }, i + 1), l ? codeLine(l, langOf(f.path)) : ' ')));
    const close = h('button', { class: 'ide-x', type: 'button', 'aria-label': 'Close file', title: 'Close file', onclick: () => { paintCode(null); for (const b of tree.querySelectorAll('.ide-row.on')) b.classList.remove('on'); } }, ico('close'));
    code.replaceChildren(h('div', { class: 'ide-h' }, h('span', { class: 'mono grow ide-t' }, f.path), h('span', { class: 'muted' }, f.diff != null ? 'diff' : f.binary ? `${f.size} bytes` : `${f.lines} lines${f.truncated ? ', cut at 512 KB' : ''}`), close), body);
  }

  // ───────── centre: the conversation ─────────
  const log = h('div', { class: 'ide-log' });
  const input = h('textarea', { rows: 1, placeholder: 'Message…', 'aria-label': 'Message' });
  const sendBtn = h('button', { class: 'ide-go', type: 'button', title: 'Send (Enter)', 'aria-label': 'Send', onclick: send }, ico('arrowUp'));
  const stopBtn = h('button', { class: 'ide-go stop', type: 'button', hidden: true, title: 'Stop (Esc)', 'aria-label': 'Stop', onclick: stop }, ico('stop'));
  let stopping = false;
  function stop() { if (st.chat && st.busy && !stopping) { stopping = true; const s = log.querySelector('.ide-status span'); if (s) s.textContent = 'Stopping…'; stopBtn.disabled = true; } if (st.chat && st.busy) api(`/api/chat/sessions/${st.chat.id}/stop`, {}).catch((e) => toast(e.message, true)); }
  // Backend and model pickers: custom menus with the details a native <select> cannot show.
  /** @type {any[]} */ let backends = [];
  let sel = 'auto'; // 'auto' or a backend id
  let model = ''; // '' means the backend's default
  const autoPick = () => backends.find((b) => b.ready && b.kind === 'engine') || backends.find((b) => b.ready);
  const cur = () => (sel === 'auto' ? autoPick() : backends.find((b) => b.id === sel));
  const pretty = (b) => (b.kind === 'engine' ? b.name[0].toUpperCase() + b.name.slice(1) : b.name);
  const patchChat = async (patch) => { if (st.chat) st.chat = await api(`/api/chat/sessions/${st.chat.id}`, patch).catch((x) => (toast(x.message, true), st.chat)); };
  const backendBtn = h('button', { class: 'ide-pick', type: 'button', 'aria-label': 'Backend', 'aria-haspopup': 'listbox' });
  const modelBtn = h('button', { class: 'ide-pick', type: 'button', 'aria-label': 'Model', 'aria-haspopup': 'listbox' });
  function paintCtl() {
    const b = cur();
    backendBtn.replaceChildren(h('span', { class: `ide-st ${b?.ready ? 'ok' : 'off'}` }), sel === 'auto' ? 'Auto' : (b ? pretty(b) : sel), ...(sel === 'auto' && b ? [h('span', { class: 'muted' }, `  · ${pretty(b)}`.replace('  ·', ' ·'))] : []), ico('chevron', 'ide-cv'));
    modelBtn.replaceChildren(model || 'Default model', ico('chevron', 'ide-cv'));
    modelBtn.disabled = !b || sel === 'auto';
    modelBtn.title = sel === 'auto' ? 'Auto picks the model too' : '';
  }
  /** Open a menu above `btn`; items are {label, desc, tag, state, on, off, pick}. */
  function menu(btn, groups) {
    document.querySelector('.ide-menu')?.remove();
    const m = h('div', { class: 'ide-menu', role: 'listbox' });
    const close = () => { m.remove(); document.removeEventListener('mousedown', away, true); document.removeEventListener('keydown', esc, true); };
    const away = (e) => { if (!m.contains(e.target) && !btn.contains(e.target)) close(); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); input.focus(); } };
    for (const g of groups) {
      if (g.title) m.append(h('div', { class: 'ide-mh' }, g.title));
      for (const it of g.items) m.append(h('button', { type: 'button', role: 'option', class: `ide-opt${it.on ? ' on' : ''}${it.off ? ' off' : ''}`, disabled: !!it.off, onclick: () => { close(); it.pick(); input.focus(); } },
        h('span', { class: `ide-st ${it.state || 'none'}` }),
        h('span', { class: 'ide-ot' }, h('b', null, it.label, it.tag ? h('span', { class: 'ide-tag' }, it.tag) : null), it.desc ? h('small', null, it.desc) : null),
        it.on ? ico('check', 'ide-ck') : null));
    }
    btn.parentElement.append(m);
    document.addEventListener('mousedown', away, true); document.addEventListener('keydown', esc, true);
  }
  function chooseBackend(id) {
    sel = id; model = ''; paintCtl();
    const b = cur();
    if (st.chat && (b || id === 'auto')) patchChat({ backend: id === 'auto' ? 'auto' : b.id, model: '' }); // Auto stays Auto: the server picks per turn and falls back
  }
  backendBtn.onclick = () => {
    const item = (b) => ({
      label: pretty(b), on: sel === b.id, off: !b.ready, state: b.ready ? 'ok' : 'off',
      tag: b.kind === 'engine' ? 'edits files' : 'chat only',
      desc: b.ready ? (b.kind === 'engine' ? 'Coding agent: reads and edits files in the project' + (b.models.length ? ` · ${b.models.join(', ')}` : '') : `Answers only, no file access${b.models[0] ? ` · ${b.models[0]}` : ''}`) : b.reason || 'not ready',
      pick: () => chooseBackend(b.id),
    });
    const a = autoPick();
    menu(backendBtn, [
      { items: [{ label: 'Auto', on: sel === 'auto', state: a ? 'ok' : 'off', tag: 'recommended', desc: a ? `Uses the first ready agent, now ${pretty(a)}, and moves on when one is at its limit` : 'Nothing is ready yet; see the Setup tab', pick: () => chooseBackend('auto') }] },
      { title: 'Agents · edit files', items: backends.filter((b) => b.kind === 'engine').map(item) },
      { title: 'Providers · chat only', items: backends.filter((b) => b.kind === 'provider').map(item) },
    ]);
  };
  modelBtn.onclick = () => {
    const b = cur();
    if (!b) return;
    const names = [...new Set([...(b.models || []), ...(model ? [model] : [])])];
    const pick = (v) => () => { model = v; paintCtl(); if (st.chat) patchChat({ model: v }); };
    menu(modelBtn, [{ items: [{ label: 'Default model', on: !model, desc: `What ${pretty(b)} uses unless told otherwise`, pick: pick('') }, ...names.map((n) => ({ label: n, on: n === model, pick: pick(n) }))] }]);
  };
  const fit = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 240) + 'px'; };
  input.addEventListener('input', fit);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    else if (e.key === 'Escape' && st.busy) { e.preventDefault(); stop(); }
    else if (e.key === 'ArrowUp' && !input.value && sent.length) { e.preventDefault(); hist = Math.min(hist + 1, sent.length - 1); input.value = sent[sent.length - 1 - hist]; fit(); }
    else if (e.key === 'ArrowDown' && hist >= 0) { e.preventDefault(); hist -= 1; input.value = hist < 0 ? '' : sent[sent.length - 1 - hist]; fit(); }
  });
  const composer = h('div', { class: 'ide-composer' }, input, h('div', { class: 'ide-ctl' }, backendBtn, modelBtn, h('span', { class: 'grow' }), stopBtn, sendBtn));
  const menuBtn = h('button', { class: 'ide-menu-btn', type: 'button', title: 'Chats and files', 'aria-label': 'Chats and files', onclick: () => root.classList.toggle('show-side') }, ico('repo'));
  const titleText = h('span', { class: 'ide-tt' });
  const newTop = h('button', { class: 'ide-new ide-new-top', type: 'button', title: 'New chat', 'aria-label': 'New chat', onclick: () => { newChat(); root.classList.remove('show-side'); } }, ico('plus'));
  const title = h('div', { class: 'ide-title', hidden: true }, menuBtn, titleText, newTop);
  root.append(h('div', { class: 'ide-scrim', onclick: () => root.classList.remove('show-side') }));
  main.append(title, log, h('div', { class: 'ide-dock' }, composer, h('div', { class: 'ide-hint muted' }, 'Enter to send · Shift+Enter for a new line · Esc to stop')));
  api('/api/chat/backends').then((r) => {
    backends = r.backends; paintCtl();
  }).catch(() => {});

  /** Engines print their tool use as "→ name args [context ~1k tokens]"; show those as quiet rows, like Claude Code, and the rest as markdown. */
  function body(text) {
    const out = [];
    let tools = null, last = 0, m;
    const re = /\s*→ ([^\n[→]+?)\s*(?:\[([^\]]*)\])?(?=\s*(?:→|\n|$))/g;
    const flush = (t) => { if (t.trim()) { tools = null; out.push(md(t.trim())); } };
    while ((m = re.exec(text))) {
      flush(text.slice(last, m.index));
      if (!tools) { tools = h('div', { class: 'ide-tools' }); out.push(tools); }
      tools.append(h('div', { class: 'ide-tool' }, ico('tool'), h('code', null, m[1]), m[2] ? h('span', { class: 'muted' }, m[2]) : null));
      last = m.index + m[0].length;
    }
    flush(text.slice(last));
    return out;
  }
  const who = (m) => (m.backend || 'assistant').replace(/^(engine|provider):/, '');
  const ago = (t) => {
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 45) return 'just now';
    const mi = Math.round(s / 60);
    if (mi < 60) return `${mi} min ago`;
    const hr = Math.round(mi / 60);
    return hr < 24 ? `${hr} h ago` : new Date(t).toLocaleDateString();
  };
  const act = (icon, label, fn) => h('button', { class: 'ide-act', type: 'button', title: label, 'aria-label': label, onclick: fn }, ico(icon));
  /** A new chat that starts as a copy of this one up to and including message `upto` (none: empty), in the same backend. */
  async function branch(upto, title) {
    const c = await api('/api/chat/sessions', { repo: st.repo, backend: st.chat.backend, ...(st.chat.model ? { model: st.chat.model } : {}), title, ...(upto ? { forkFrom: st.chat.id, forkUpto: upto } : {}) });
    st.chat = c; st.busy = false; paintChat(); refreshChats();
  }
  /** Copy / edit / redo / fork, shown under a stored message. */
  function actions(m, ctx) {
    if (!m.id) return null;
    const btns = [act('copy', 'Copy', () => navigator.clipboard.writeText(m.content).then(() => toast('Copied'), () => toast('Could not copy', true)))];
    if (m.role === 'user') btns.push(act('edit', 'Edit and resend', () => { input.value = m.content; fit(); input.focus(); }));
    else if (ctx?.prompt) btns.push(act('undo', 'Redo in a new chat', async () => { if (st.busy) return; try { await branch(ctx.before, st.chat.title); input.value = ctx.prompt; fit(); send(); } catch (e) { toast(e.message, true); } }));
    btns.push(act('delivered', 'Fork from here', async () => { try { await branch(m.id, `${st.chat.title || 'Chat'} (fork)`); toast('Forked into a new chat'); } catch (e) { toast(e.message, true); } }));
    return h('div', { class: 'ide-acts' }, ...btns, h('span', { class: 'muted ide-ago', title: new Date(m.at).toLocaleString() }, ago(m.at) + (m.role === 'assistant' && m.backend ? ` · ${who(m)}${m.model ? ` · ${m.model}` : ''}` : '')));
  }
  const userMsg = (m) => h('div', { class: 'ide-msg user' }, h('div', { class: 'ide-ub' }, m.content), actions(m));
  const asstMsg = (m, ctx) => h('div', { class: `ide-msg assistant${m.error ? ' err' : ''}` }, h('span', { class: 'ide-dot', title: who(m) + (m.ms ? ` · ${Math.round(m.ms / 1000)}s` : '') }, '●'), h('div', { class: 'ide-body' }, body(m.content), actions(m, ctx)));
  /** What the answer at index `i` was a reply to: the user message before it, and the message before that. */
  const replyTo = (all, i) => { const u = all.slice(0, i).map((x, k) => [x, k]).reverse().find(([x]) => x.role === 'user'); return u ? { prompt: u[0].content, before: all[u[1] - 1]?.id } : undefined; };
  /** Re-send `text`, first moving the chat to `backendId` ('auto' lets the server's order decide). */
  async function retryWith(text, backendId) {
    if (st.busy) return;
    if (backendId) { sel = backendId; model = ''; paintCtl(); const b = cur(); if (st.chat && (b || backendId === 'auto')) await patchChat({ backend: backendId === 'auto' ? 'auto' : b.id, model: '' }); }
    input.value = text; fit(); send();
  }
  /** An error as a card: what happened, why, and buttons that fix it. */
  function errorCard(m, text) {
    const raw = String(m.content || 'The turn failed.');
    const failed = backends.find((b) => b.id === (m.backend || st.chat?.backend));
    const unavailable = /not ready|paused|limit|no key|not signed in|not installed|quota|rate/i.test(raw);
    const alts = backends.filter((b) => b.ready && b.id !== failed?.id).sort((a, b) => Number(b.kind === 'engine') - Number(a.kind === 'engine')).slice(0, 3);
    const fix = [];
    const isAuto = st.chat?.backend === 'auto';
    if (text && !isAuto && autoPick()) fix.push(h('button', { class: 'btn primary sm', type: 'button', onclick: () => retryWith(text, 'auto') }, 'Switch to Auto and retry'));
    else if (text) fix.push(h('button', { class: 'btn primary sm', type: 'button', onclick: () => retryWith(text) }, 'Retry'));
    if (!isAuto) for (const b of alts) if (b.id !== autoPick()?.id) fix.push(h('button', { class: 'btn sm', type: 'button', onclick: () => retryWith(text, b.id) }, `Try ${pretty(b)}`));
    if (unavailable) fix.push(h('button', { class: 'btn sm', type: 'button', onclick: () => { location.hash = '#providers'; } }, 'Open Providers'));
    if (!alts.length && !autoPick()) fix.push(h('button', { class: 'btn sm', type: 'button', onclick: () => { location.hash = '#onboarding'; } }, 'Open Setup'));
    const copy = h('button', { class: 'btn sm', type: 'button', onclick: () => navigator.clipboard?.writeText(raw).then(() => toast('Copied')) }, 'Copy error');
    return h('div', { class: 'ide-err' },
      h('div', { class: 'ide-err-h' }, ico('error'), h('b', null, unavailable ? `${failed ? pretty(failed) : 'This backend'} can't answer right now` : 'This turn failed')),
      h('div', { class: 'ide-err-m' }, raw),
      unavailable ? h('div', { class: 'muted ide-err-w' }, isAuto ? 'Auto already tried every ready backend. Fix one in Providers (a key, a quota, a paused engine) and retry.' : 'Nothing was sent to a model and no files were changed. Pick another backend below, or let Auto choose one that is ready.') : null,
      h('div', { class: 'ide-err-b' }, fix, copy));
  }
  const bubble = (m, i, all) => (m.role === 'user' ? userMsg(m) : m.error ? errorCard(m, [...all].slice(0, i).reverse().find((x) => x.role === 'user')?.content) : asstMsg(m, replyTo(all, i)));
  function paintChat() {
    if (st.chat) { sel = st.chat.backend; model = st.chat.model || ''; }
    paintCtl();
    titleText.textContent = st.chat ? (st.chat.title || 'New chat') : (st.repo || 'New chat');
    title.hidden = !st.chat;
    log.replaceChildren(...(st.chat?.log?.length ? st.chat.log.map((m, i, all) => bubble(m, i, all)) : [h('div', { class: 'ide-welcome' }, h('div', { class: 'ide-hi' }, st.repo || 'Ask AI'), h('div', { class: 'muted' }, st.repo ? 'Ask about this project, or ask for a change. Chats run in the project folder.' : 'No project selected, so this is a general chat. Pick a project on the left to work in its folder.'))]));
    log.scrollTop = log.scrollHeight;
    sendBtn.hidden = st.busy;
    stopBtn.hidden = !st.busy;
  }
  let streaming = false; // this tab is reading the answer's stream itself
  let poll = 0;
  async function openChat(id) {
    clearTimeout(poll); outside = ''; root.classList.remove('show-side');
    try {
      st.chat = await api(`/api/chat/sessions/${id}`);
      st.busy = !!st.chat.busy;
      try { sessionStorage.setItem('ide.chat', id); } catch { /* private mode: the chat just is not restored */ }
      paintChat(); refreshChats();
      if (st.busy && !streaming) { // answering in the background (after a reload, or from another tab): wait for it
        log.append(h('div', { class: 'ide-status muted' }, 'Still working in the background… the answer appears here when it is done.'));
        poll = setTimeout(() => { if (st.chat?.id === id && !streaming) openChat(id); }, 2500);
      }
    } catch (e) { toast(e.message, true); }
  }
  async function newChat() {
    try {
      st.chat = await api('/api/chat/sessions', { repo: st.repo || undefined, backend: sel === 'auto' ? undefined : sel, model: model || undefined, ...(outside ? { importFrom: outside } : {}) });
      outside = ''; st.busy = false; refreshChats(); refreshChanges();
    } catch (e) { toast(e.message, true); }
  }
  async function send() {
    const text = input.value.trim();
    if (!text || st.busy) return;
    if (!st.chat) await newChat();
    if (!st.chat) return;
    const id = st.chat.id;
    sent.push(text); hist = -1;
    input.value = ''; fit();
    st.busy = true;
    sendBtn.hidden = true; stopBtn.hidden = false;
    log.querySelector('.ide-welcome')?.remove();
    log.append(userMsg({ content: text })); // shown at once; the stored copy replaces it when the turn ends
    const out = h('div', { class: 'ide-body' });
    const t0 = Date.now();
    // What is happening under the hood: a live phase line (connecting, waiting for the first text, streaming) and a timestamped feed
    // of every step, retry, fallback and error. The feed stays under the answer when something went wrong.
    const phase = h('span', null, 'Working… 0s · esc to interrupt');
    const feed = h('div', { class: 'ide-feed mono' });
    const status = h('div', { class: 'ide-status muted' }, phase, feed);
    const live = h('div', { class: 'ide-msg assistant' }, h('span', { class: 'ide-dot pulse' }, '●'), out);
    let who = '', firstAt = 0, chars = 0, trouble = 0;
    const secs = (ms) => (ms / 1000).toFixed(1);
    const step = (msg, cls = '') => { if (cls === 'warn' || cls === 'err') trouble++; feed.append(h('div', { class: cls }, h('span', { class: 'ide-ts' }, `+${secs(Date.now() - t0)}s`), ' ', msg)); log.scrollTop = log.scrollHeight; };
    const paintPhase = () => {
      if (stopping) return;
      const s = Math.round((Date.now() - t0) / 1000);
      const wait = firstAt ? 0 : Date.now() - t0;
      const rate = firstAt && Date.now() - firstAt > 1500 ? ` · ${Math.round(chars / ((Date.now() - firstAt) / 1000))} chars/s` : '';
      const head = !who ? 'Connecting…' : firstAt ? `Streaming from ${who} · ${chars} chars${rate}` : `Waiting for ${who} to start answering${wait > 15000 ? ' (slow, still waiting)' : '…'}`;
      phase.textContent = `${head} · ${s}s · esc to interrupt`;
    };
    const tick = setInterval(paintPhase, 1000);
    log.append(live, status);
    log.scrollTop = log.scrollHeight;
    let acc = '', pending = false;
    const paintLive = () => { pending = false; out.replaceChildren(...body(acc)); log.scrollTop = log.scrollHeight; paintPhase(); };
    streaming = true;
    try {
      await stream(id, text, (e) => {
        if (e.type === 'start') step(`Sent to ${e.backend === 'auto' ? 'Auto (first ready backend, falls back on failure)' : e.backend}${e.model ? ` · ${e.model}` : ''}`);
        else if (e.type === 'trying') { who = e.backend.slice(e.backend.indexOf(':') + 1); firstAt = 0; chars = 0; step(`${e.total > 1 ? `Attempt ${e.index} of ${e.total}: ` : ''}asking ${who}${e.model ? ` · ${e.model}` : ''}`); paintPhase(); }
        else if (e.type === 'delta') {
          if (!firstAt) { firstAt = Date.now(); step(`First text from ${who || 'the backend'} after ${secs(firstAt - t0)}s`, 'ok'); }
          acc += e.text; chars += e.text.length;
          if (!pending) { pending = true; requestAnimationFrame(paintLive); }
        }
        else if (e.type === 'note') step(e.text, e.level === 'error' ? 'err' : 'warn');
        else if (e.type === 'reset') { acc = ''; chars = 0; firstAt = 0; out.replaceChildren(); step('Partial answer dropped; starting over', 'warn'); } // the backend failed midway: the next one starts the answer over
        else if (e.type === 'error') step(e.message, 'err');
        else if (e.type === 'message') {
          step(`${e.message.error ? 'Failed' : 'Done'} after ${secs(Date.now() - t0)}s`, e.message.error ? '' : 'ok');
          const card = e.message.error ? errorCard(e.message, text) : asstMsg(e.message);
          live.replaceWith(card);
          if (trouble) { // retries or errors happened: keep the trail, folded away
            const keep = h('details', { class: 'ide-trail muted' }, h('summary', null, `What happened (${trouble} issue${trouble === 1 ? '' : 's'})`), feed);
            card.after(keep);
          }
        }
      });
    } catch (e) { toast(e.message, true); step(e.message, 'err'); live.remove(); }
    clearInterval(tick); status.remove();
    streaming = false; stopping = false; stopBtn.disabled = false;
    st.busy = false;
    if (st.chat?.id === id) await openChat(id); // reload the stored chat, so the title is current
    if (st.file) openFile(st.file); // an answer may have changed the open file
    input.focus();
  }

  paintChat(); paintCode(null); loadDir('', tree, 0); refreshChats(); refreshChanges();
  let last = null;
  try { last = sessionStorage.getItem('ide.chat'); } catch { /* none */ }
  if (st.chat) openChat(st.chat.id); // came back to the tab: reload it, it may have finished meanwhile
  else if (last) api(`/api/chat/sessions/${last}`).then((c) => { if (c.repo === st.repo) openChat(last); }).catch(() => {});
  return root;
}
