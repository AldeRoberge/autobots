// @ts-check
// The IDE tab, shaped like Claude Code: project chats on the left, one centred conversation, a rounded composer.
// The code viewer opens on the right only while a file is open. Built on /api/chat/* and /api/files/* (docs/chat-api.md).
// It is built once and updates itself, so a runner update does not wipe a half-typed message.
import { api } from '../lib/api.js';
import { toast } from '../lib/dialog.js';
import { h, ico } from '../lib/dom.js';
import { md } from '../lib/markdown.js';
import { codeLine, langOf } from '../lib/syntax.js';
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
  const side = h('aside', { class: 'ide-side' });
  const code = h('section', { class: 'ide-code', hidden: true });
  const main = h('section', { class: 'ide-main' });
  const root = h('div', { class: 'ide' }, side, main, code);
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
    try {
      const { files } = await api(`/api/files/changes?repo=${q(st.repo)}`);
      changesBox.querySelector('summary').textContent = files.length ? `Changes (${files.length})` : 'Changes';
      changeList.replaceChildren(...(files.length
        ? files.map((f) => h('button', { type: 'button', class: 'ide-row', title: f.path, onclick: () => openDiff(f.path) }, h('span', { class: `ide-chg ${f.status}` }, f.status), h('span', { class: 'ide-t' }, f.path)))
        : [h('div', { class: 'muted', style: 'padding:6px 8px' }, 'No changes yet.')]));
    } catch (e) { changeList.replaceChildren(h('div', { class: 'muted', style: 'padding:6px 8px' }, e.message)); }
  }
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
      chatList.replaceChildren(...(sessions.length
        ? sessions.map((c) => h('button', { type: 'button', class: `ide-row${st.chat?.id === c.id ? ' on' : ''}`, title: c.preview, onclick: () => openChat(c.id) }, c.busy ? h('span', { class: 'spinner', style: 'width:10px;height:10px' }) : null, h('span', { class: 'ide-t' }, c.title || 'New chat')))
        : [h('div', { class: 'muted', style: 'padding:6px 8px' }, 'No chats yet.')]));
    } catch (e) { chatList.replaceChildren(h('div', { class: 'muted', style: 'padding:6px 8px' }, e.message)); }
  }
  const picker = h('select', {
    'aria-label': 'Project',
    onchange: (e) => { st.repo = e.target.value; st.chat = null; sel = 'auto'; model = ''; st.file = ''; st.open.clear(); loadDir('', tree, 0); refreshChats(); refreshChanges(); paintChat(); paintCode(null); },
  }, repos.map((n) => h('option', { value: n, selected: n === st.repo }, n)));
  const newBtn = h('button', { class: 'ide-new', type: 'button', title: 'New chat', 'aria-label': 'New chat', onclick: () => { st.chat = null; st.busy = false; sel = 'auto'; model = ''; paintChat(); refreshChats(); input.focus(); } }, ico('plus'));
  side.append(h('div', { class: 'ide-proj' }, picker, newBtn), chatList, changesBox, filesBox);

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
  function stop() { if (st.chat && st.busy) api(`/api/chat/sessions/${st.chat.id}/stop`, {}).catch((e) => toast(e.message, true)); }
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
    if (st.chat && b) patchChat({ backend: b.id, model: '' });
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
  const title = h('div', { class: 'ide-title', hidden: true });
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
  const userMsg = (m) => h('div', { class: 'ide-msg user' }, m.content);
  const asstMsg = (m) => h('div', { class: `ide-msg assistant${m.error ? ' err' : ''}` }, h('span', { class: 'ide-dot', title: who(m) + (m.ms ? ` · ${Math.round(m.ms / 1000)}s` : '') }, '●'), h('div', { class: 'ide-body' }, body(m.content)));
  /** Re-send `text`, first moving the chat to `backendId` ('auto' lets the server's order decide). */
  async function retryWith(text, backendId) {
    if (st.busy) return;
    if (backendId) { sel = backendId; model = ''; paintCtl(); const b = cur(); if (st.chat && b) await patchChat({ backend: b.id, model: '' }); }
    input.value = text; fit(); send();
  }
  /** An error as a card: what happened, why, and buttons that fix it. */
  function errorCard(m, text) {
    const raw = String(m.content || 'The turn failed.');
    const failed = backends.find((b) => b.id === (m.backend || st.chat?.backend));
    const unavailable = /not ready|paused|limit|no key|not signed in|not installed|quota|rate/i.test(raw);
    const alts = backends.filter((b) => b.ready && b.id !== failed?.id).sort((a, b) => Number(b.kind === 'engine') - Number(a.kind === 'engine')).slice(0, 3);
    const fix = [];
    if (text && autoPick() && autoPick().id !== failed?.id) fix.push(h('button', { class: 'btn primary sm', type: 'button', onclick: () => retryWith(text, 'auto') }, `Retry with Auto (${pretty(autoPick())})`));
    else if (text && !unavailable) fix.push(h('button', { class: 'btn primary sm', type: 'button', onclick: () => retryWith(text) }, 'Retry'));
    for (const b of alts) if (b.id !== autoPick()?.id) fix.push(h('button', { class: 'btn sm', type: 'button', onclick: () => retryWith(text, b.id) }, `Try ${pretty(b)}`));
    if (unavailable) fix.push(h('button', { class: 'btn sm', type: 'button', onclick: () => { location.hash = '#providers'; } }, 'Open Providers'));
    if (!alts.length && !autoPick()) fix.push(h('button', { class: 'btn sm', type: 'button', onclick: () => { location.hash = '#onboarding'; } }, 'Open Setup'));
    const copy = h('button', { class: 'btn sm', type: 'button', onclick: () => navigator.clipboard?.writeText(raw).then(() => toast('Copied')) }, 'Copy error');
    return h('div', { class: 'ide-err' },
      h('div', { class: 'ide-err-h' }, ico('error'), h('b', null, unavailable ? `${failed ? pretty(failed) : 'This backend'} can't answer right now` : 'This turn failed')),
      h('div', { class: 'ide-err-m' }, raw),
      unavailable ? h('div', { class: 'muted ide-err-w' }, 'Nothing was sent to a model and no files were changed. Pick another backend below, or let Auto choose one that is ready.') : null,
      h('div', { class: 'ide-err-b' }, fix, copy));
  }
  const bubble = (m, i, all) => (m.role === 'user' ? userMsg(m) : m.error ? errorCard(m, [...all].slice(0, i).reverse().find((x) => x.role === 'user')?.content) : asstMsg(m));
  function paintChat() {
    if (st.chat) { sel = st.chat.backend; model = st.chat.model || ''; }
    paintCtl();
    title.textContent = st.chat ? (st.chat.title || 'New chat') : '';
    title.hidden = !st.chat;
    log.replaceChildren(...(st.chat?.log?.length ? st.chat.log.map((m, i, all) => bubble(m, i, all)) : [h('div', { class: 'ide-welcome' }, h('div', { class: 'ide-hi' }, st.repo), h('div', { class: 'muted' }, 'Ask about this project, or ask for a change. Chats run in the project folder.'))]));
    log.scrollTop = log.scrollHeight;
    sendBtn.hidden = st.busy;
    stopBtn.hidden = !st.busy;
  }
  let streaming = false; // this tab is reading the answer's stream itself
  let poll = 0;
  async function openChat(id) {
    clearTimeout(poll);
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
      st.chat = await api('/api/chat/sessions', { repo: st.repo, backend: sel === 'auto' ? undefined : sel, model: model || undefined });
      st.busy = false; refreshChats(); refreshChanges();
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
    const status = h('div', { class: 'ide-status muted' }, h('span', null, 'Working… 0s · esc to interrupt'));
    const live = h('div', { class: 'ide-msg assistant' }, h('span', { class: 'ide-dot pulse' }, '●'), out);
    const tick = setInterval(() => { status.firstChild.textContent = `Working… ${Math.round((Date.now() - t0) / 1000)}s · esc to interrupt`; }, 1000);
    log.append(live, status);
    log.scrollTop = log.scrollHeight;
    let acc = '', pending = false;
    const paintLive = () => { pending = false; out.replaceChildren(...body(acc)); log.scrollTop = log.scrollHeight; };
    streaming = true;
    try {
      await stream(id, text, (e) => {
        if (e.type === 'delta') { acc += e.text; if (!pending) { pending = true; requestAnimationFrame(paintLive); } }
        else if (e.type === 'note') status.append(h('div', null, e.text));
        else if (e.type === 'message') live.replaceWith(e.message.error ? errorCard(e.message, text) : asstMsg(e.message));
      });
    } catch (e) { toast(e.message, true); live.remove(); }
    clearInterval(tick); status.remove();
    streaming = false;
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
