// @ts-check
// Tiny, safe markdown renderer (DOM nodes only, never innerHTML).
import { copyBtn } from './clipboard.js';
import { h } from './dom.js';

// ───────── tiny, safe markdown (DOM nodes only, never innerHTML) ─────────
function mdInline(s) {
  const out = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  let at = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    if (m[1]) out.push(h('code', null, m[1].slice(1, -1)));
    else if (m[2]) out.push(h('b', null, mdInline(m[2].slice(2, -2))));
    else if (m[3]) out.push(h('i', null, m[3].slice(1, -1)));
    else if (m[4]) out.push(h('a', { href: m[5], target: '_blank', rel: 'noreferrer' }, m[4].slice(1, m[4].indexOf(']('))));
    else out.push(h('a', { href: m[6], target: '_blank', rel: 'noreferrer' }, m[6]));
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}
export function md(text) {
  const root = h('div', { class: 'md' });
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  let list = null;
  let para = [];
  const flush = () => {
    if (para.length) root.append(h('p', null, mdInline(para.join(' '))));
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const fence = /^\s*```(\S*)/.exec(l);
    if (fence) {
      flush();
      list = null;
      const body = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i]);
      const code = body.join('\n');
      root.append(h('div', { class: 'md-code' }, h('div', { class: 'md-code-h' }, h('span', null, fence[1] || 'code'), copyBtn(() => code)), h('pre', null, h('code', null, code))));
      continue;
    }
    const hd = /^(#{1,4})\s+(.*)/.exec(l);
    const li = /^\s*([-*•]|\d+[.)])\s+(.*)/.exec(l);
    if (hd) {
      flush();
      list = null;
      root.append(h(`h${Math.min(6, hd[1].length + 3)}`, null, mdInline(hd[2])));
    } else if (li) {
      flush();
      const ordered = /\d/.test(li[1]);
      if (!list || list.ordered !== ordered) {
        list = { ordered, el: h(ordered ? 'ol' : 'ul') };
        root.append(list.el);
      }
      list.el.append(h('li', null, mdInline(li[2])));
    } else if (/^\s*>\s?/.test(l)) {
      flush();
      list = null;
      root.append(h('blockquote', null, mdInline(l.replace(/^\s*>\s?/, ''))));
    } else if (!l.trim()) {
      flush();
      list = null;
    } else if (list && /^\s{2,}\S/.test(l)) {
      list.el.lastChild?.append(' ', ...mdInline(l.trim()));
    } else {
      list = null;
      para.push(l.trim());
    }
  }
  flush();
  return root;
}
