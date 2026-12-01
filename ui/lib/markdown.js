// @ts-check
// Tiny, safe markdown renderer (DOM nodes only, never innerHTML).
// Handles headings, paragraphs, bold/italic/strike/code/links, fenced code, quotes, rules, nested and task lists, and tables.
import { copyBtn } from './clipboard.js';
import { h } from './dom.js';

// ───────── tiny, safe markdown (DOM nodes only, never innerHTML) ─────────
function mdInline(s) {
  const out = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(~~[^~\n]+~~)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  let at = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    if (m[1]) out.push(h('code', null, m[1].slice(1, -1)));
    else if (m[2]) out.push(h('b', null, mdInline(m[2].slice(2, -2))));
    else if (m[3]) out.push(h('s', null, mdInline(m[3].slice(2, -2))));
    else if (m[4]) out.push(h('i', null, m[4].slice(1, -1)));
    else if (m[5]) out.push(h('a', { href: m[6], target: '_blank', rel: 'noreferrer' }, m[5].slice(1, m[5].indexOf(']('))));
    else out.push(h('a', { href: m[7], target: '_blank', rel: 'noreferrer' }, m[7]));
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}

/** Cells of a table row: `| a | b |` -> ['a', 'b'] (an escaped \| stays inside a cell). */
function cells(line) {
  return line.trim().replace(/\\\|/g, '\u0000').replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.replace(/\u0000/g, '|').trim());
}
const SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

export function md(text) {
  const root = h('div', { class: 'md' });
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  /** @type {{ indent: number, ordered: boolean, el: any }[]} open lists, outermost first */
  let stack = [];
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
      stack = [];
      const body = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i]);
      const code = body.join('\n');
      root.append(h('div', { class: 'md-code' }, h('div', { class: 'md-code-h' }, h('span', null, fence[1] || 'code'), copyBtn(() => code)), h('pre', null, h('code', null, code))));
      continue;
    }
    if (l.includes('|') && i + 1 < lines.length && SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flush();
      stack = [];
      const head = cells(l);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      i--;
      const cell = (tag, c, k) => h(tag, { ...(align[k] ? { style: `text-align:${align[k]}` } : {}) }, mdInline(c));
      root.append(h('div', { class: 'md-table' }, h('table', null, h('thead', null, h('tr', null, head.map((c, k) => cell('th', c, k)))), h('tbody', null, rows.map((r) => h('tr', null, head.map((_, k) => cell('td', r[k] ?? '', k))))))));
      continue;
    }
    const hd = /^(#{1,4})\s+(.*)/.exec(l);
    const li = /^(\s*)([-*•+]|\d+[.)])\s+(.*)/.exec(l);
    if (hd) {
      flush();
      stack = [];
      root.append(h(`h${Math.min(6, hd[1].length + 3)}`, null, mdInline(hd[2])));
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) {
      flush();
      stack = [];
      root.append(h('hr'));
    } else if (li) {
      flush();
      const indent = li[1].replace(/\t/g, '    ').length;
      const ordered = /\d/.test(li[2]);
      while (stack.length && indent < stack[stack.length - 1].indent) stack.pop();
      let top = stack[stack.length - 1];
      if (top && indent === top.indent && top.ordered !== ordered) { stack.pop(); top = stack[stack.length - 1]; }
      if (!top || indent > top.indent) {
        const parent = top ? top.el.lastChild || top.el : root;
        const el = h(ordered ? 'ol' : 'ul', ordered && parseInt(li[2], 10) > 1 ? { start: String(parseInt(li[2], 10)) } : null);
        parent.append(el);
        top = { indent, ordered, el };
        stack.push(top);
      }
      const task = /^\[([ xX])\]\s+(.*)/.exec(li[3]);
      top.el.append(task
        ? h('li', { class: 'md-task' }, h('span', { class: 'md-box' }, task[1] === ' ' ? '☐' : '☑'), ' ', mdInline(task[2]))
        : h('li', null, mdInline(li[3])));
    } else if (/^\s*>\s?/.test(l)) {
      flush();
      stack = [];
      root.append(h('blockquote', null, mdInline(l.replace(/^\s*>\s?/, ''))));
    } else if (!l.trim()) {
      flush();
      stack = [];
    } else if (stack.length && /^\s{2,}\S/.test(l)) {
      stack[stack.length - 1].el.lastChild?.append(' ', ...mdInline(l.trim()));
    } else {
      stack = [];
      para.push(l.trim());
    }
  }
  flush();
  return root;
}
