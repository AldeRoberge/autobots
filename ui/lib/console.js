// @ts-check
// The live log console in the task panel: parses the run log into timed, coloured lines.
import { h, relabel } from './dom.js';
import { drawerId } from '../panels/drawer.js';

// ───────── console (live output) ─────────
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const STAMP = /^\x01(\d+)\x02/;
function classify(s) {
  if (/^\s*→/.test(s)) return 'tool';
  if (/\b(error|failed|fatal|exception|traceback|panic|denied|cannot|ENOENT|EACCES)\b/i.test(s)) return 'err';
  if (/\b(warn(ing)?|deprecated|timed? ?out|retry|skipped)\b/i.test(s)) return 'warn';
  if (/\b(passed|success|ok|done|delivered|merged|created)\b/i.test(s)) return 'ok';
  if (/^\s*\[.*\]\s*$/.test(s)) return 'sys';
  return 'info';
}
/** @param {string} text */
function parseLog(text) {
  /** @type {{ n: number, t: number, dt: number, body: string, lv: string, gap?: boolean }[]} */
  const lines = [];
  let prev = 0;
  for (const raw of text.split('\n')) {
    const m = STAMP.exec(raw);
    const body = (m ? raw.slice(m[0].length) : raw.replace(/^\d*\x02/, '')).replace(/\x01\d+\x02/g, '').replace(ANSI, '').replace(/\r/g, '');
    if (!body.trim() && !m) { if (lines.length) lines.at(-1).gap = true; continue; }
    const t = m ? +m[1] : 0;
    lines.push({ n: lines.length + 1, t, dt: t && prev ? t - prev : 0, body, lv: classify(body) });
    if (t) prev = t;
  }
  return lines;
}
const clock = (t) => new Date(t).toLocaleTimeString([], { hour12: false }) + '.' + String(t % 1000).padStart(3, '0');
const short = (ms) => (ms < 1000 ? `+${ms}ms` : ms < 60000 ? `+${(ms / 1000).toFixed(1)}s` : `+${Math.round(ms / 60000)}m`);

export function makeConsole() {
  const st = { text: '', q: '', lv: new Set(), ts: 'rel', wrap: true, follow: true, err: '' };
  try { Object.assign(st, JSON.parse(localStorage.getItem('ab-console') || '{}'), { lv: new Set(), q: '', follow: true }); } catch { /* defaults */ }
  const save = () => { try { localStorage.setItem('ab-console', JSON.stringify({ ts: st.ts, wrap: st.wrap })); } catch { /* ignore */ } };
  const out = h('div', { class: 'con-out mono', tabindex: '0', role: 'log', 'aria-live': 'off' });
  const count = h('span', { class: 'muted sm' });
  const meta = h('span'); // the one-line summary shown on the folded "Live output" row
  const counts = { err: 0, warn: 0, ok: 0, tool: 0, info: 0, sys: 0 };
  let lines = [];
  let lastKey = '';

  const matches = (l) => (!st.lv.size || st.lv.has(l.lv)) && (!st.q || l.body.toLowerCase().includes(st.q.toLowerCase()));
  const hi = (body) => {
    if (!st.q) return body;
    const i = body.toLowerCase().indexOf(st.q.toLowerCase());
    if (i < 0) return body;
    const frag = document.createDocumentFragment();
    let pos = 0;
    const lo = body.toLowerCase(), q = st.q.toLowerCase();
    for (let j = lo.indexOf(q); j >= 0; j = lo.indexOf(q, pos)) {
      frag.append(body.slice(pos, j), h('mark', null, body.slice(j, j + q.length)));
      pos = j + q.length;
    }
    frag.append(body.slice(pos));
    return frag;
  };
  const stamp = (l) => (!l.t ? h('span', { class: 'c-ts' }) : st.ts === 'off' ? null : st.ts === 'abs' ? h('span', { class: 'c-ts', title: new Date(l.t).toLocaleString() }, clock(l.t)) : h('span', { class: 'c-ts', title: `${clock(l.t)} (${new Date(l.t).toLocaleDateString()})` }, l.dt ? short(l.dt) : clock(l.t)));

  function draw(force) {
    const shown = lines.filter(matches);
    const key = `${st.text.length}|${st.q}|${[...st.lv]}|${st.ts}|${st.wrap}|${st.err}`;
    if (!force && key === lastKey) return;
    lastKey = key;
    const stick = st.follow && true;
    out.classList.toggle('nowrap', !st.wrap);
    count.textContent = st.q || st.lv.size ? `${shown.length} of ${lines.length} lines` : `${lines.length} line${lines.length === 1 ? '' : 's'}`;
    meta.textContent = lines.length ? `${lines.length} lines${counts.err ? ` · ${counts.err} error${counts.err === 1 ? '' : 's'}` : ''}` : 'no output yet';
    meta.classList.toggle('s-blocked', counts.err > 0);
    const kids = shown.map((l) => h('div', { class: `cl l-${l.lv}${l.gap ? ' gap' : ''}` }, h('span', { class: 'c-n' }, String(l.n)), stamp(l), h('span', { class: 'c-b' }, hi(l.body) )));
    if (st.err) kids.push(h('div', { class: 'cl l-err' }, st.err));
    if (!kids.length) kids.push(h('div', { class: 'con-empty' }, lines.length ? 'No lines match.' : 'No output yet.'));
    out.replaceChildren(...kids);
    if (stick) out.scrollTop = out.scrollHeight;
  }
  const chip = (k, label) => {
    const b = h('button', { class: `btn sm chip c-${k}`, type: 'button', 'aria-pressed': 'false', onclick: () => { st.lv.has(k) ? st.lv.delete(k) : st.lv.add(k); b.setAttribute('aria-pressed', String(st.lv.has(k))); b.classList.toggle('on', st.lv.has(k)); draw(true); } }, label, ' ', h('span', { class: 'cnt' }, '0'));
    b.upd = () => (b.lastChild.textContent = String(counts[k]));
    return b;
  };
  const chips = [chip('err', 'Errors'), chip('warn', 'Warnings'), chip('ok', 'Success'), chip('tool', 'Tools'), chip('info', 'Other')];
  const search = h('input', { type: 'search', placeholder: 'Search output…', class: 'con-q', 'aria-label': 'Search output', oninput: (e) => { st.q = e.target.value.trim(); draw(true); } });
  const tsBtn = h('button', { class: 'btn sm', type: 'button', title: 'Cycle timestamp style', onclick: () => { st.ts = { rel: 'abs', abs: 'off', off: 'rel' }[st.ts] || 'rel'; save(); tsBtn.textContent = tsLabel(); draw(true); } });
  const tsLabel = () => ({ rel: 'Time: relative', abs: 'Time: clock', off: 'Time: off' }[st.ts] || 'Time: relative');
  tsBtn.textContent = tsLabel();
  const wrapBtn = h('button', { class: 'btn sm', type: 'button', onclick: () => { st.wrap = !st.wrap; save(); relabel(wrapBtn, st.wrap ? 'Wrap' : 'No wrap'); draw(true); } }, st.wrap ? 'Wrap' : 'No wrap');
  const follow = h('button', { class: `btn sm${st.follow ? ' primary' : ''}`, type: 'button', title: 'Keep scrolled to the newest line', onclick: () => { st.follow = !st.follow; follow.classList.toggle('primary', st.follow); if (st.follow) out.scrollTop = out.scrollHeight; } }, 'Follow');
  out.addEventListener('scroll', () => {
    const atEnd = out.scrollTop + out.clientHeight >= out.scrollHeight - 24;
    if (atEnd !== st.follow) { st.follow = atEnd; follow.classList.toggle('primary', atEnd); }
  });
  const dl = h('button', { class: 'btn sm', type: 'button', onclick: () => { const a = h('a', { href: URL.createObjectURL(new Blob([plain()], { type: 'text/plain' })), download: `${drawerId || 'output'}.log` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); } }, 'Save');
  const plain = () => lines.filter(matches).map((l) => `${l.t ? clock(l.t) + ' ' : ''}${l.body}`).join('\n');

  const root = h('div', { class: 'console' },
    h('div', { class: 'con-bar' }, search, ...chips),
    h('div', { class: 'con-bar' }, tsBtn, wrapBtn, follow, dl, h('span', { class: 'grow' }), count),
    out);
  root.setText = (text) => {
    st.err = '';
    if (text === st.text && lines.length) return;
    st.text = text;
    lines = parseLog(text);
    for (const k of Object.keys(counts)) counts[k] = 0;
    for (const l of lines) counts[l.lv]++;
    chips.forEach((c) => c.upd());
    draw(true);
  };
  root.setError = (m) => { st.err = m; draw(true); };
  root.plain = plain;
  root.meta = meta;
  draw(true);
  return root;
}
