// @ts-check
// A small syntax highlighter for the code viewer: comments, strings, numbers and keywords. No dependencies.
import { h } from './dom.js';

const KW = 'abstract as async await break case catch class const continue debugger def default delete do else enum export extends false finally fn for from func function if implements import in instanceof interface is let lambda match mod new nil none null of package private protected pub public readonly return self static struct super switch this throw true try type typeof undefined use var void while with yield elif except pass raise print echo fi done then'.split(' ');
const KEYWORDS = new Set(KW);
const HASH = new Set(['python', 'shell', 'yaml', 'toml', 'powershell']);
const SLASH = new Set(['typescript', 'javascript', 'json', 'css', 'rust', 'go', 'java', 'csharp', 'c', 'cpp']);

/**
 * Split one line of code into [className, text] pieces.
 * @param {string} line
 * @param {string} lang
 * @returns {[string, string][]}
 */
export function tokenize(line, lang) {
  /** @type {[string, string][]} */
  const out = [];
  const lineComment = HASH.has(lang) ? '#' : SLASH.has(lang) ? '//' : '';
  let i = 0;
  let plain = '';
  const flush = () => { if (plain) out.push(['', plain]); plain = ''; };
  while (i < line.length) {
    const c = line[i];
    if (lineComment && line.startsWith(lineComment, i)) { flush(); out.push(['tk-c', line.slice(i)]); return out; }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1;
      flush();
      out.push(['tk-s', line.slice(i, j + 1)]);
      i = j + 1;
    } else if (/[0-9]/.test(c) && !/\w/.test(line[i - 1] ?? '')) {
      const m = /^(0x[0-9a-f]+|\d[\d_]*\.?\d*(e[+-]?\d+)?)/i.exec(line.slice(i));
      flush();
      out.push(['tk-n', m ? m[0] : c]);
      i += m ? m[0].length : 1;
    } else if (/[A-Za-z_$]/.test(c)) {
      const m = /^[\w$]+/.exec(line.slice(i)) ?? [c];
      if (KEYWORDS.has(m[0])) { flush(); out.push(['tk-k', m[0]]); } else plain += m[0];
      i += m[0].length;
    } else { plain += c; i++; }
  }
  flush();
  return out;
}

/** One line of code as DOM nodes. */
export const codeLine = (line, lang) => tokenize(line, lang).map(([k, t]) => (k ? h('span', { class: k }, t) : t));

const EXT = { ts: 'typescript', tsx: 'typescript', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', json: 'json', css: 'css', py: 'python', sh: 'shell', ps1: 'powershell', yml: 'yaml', yaml: 'yaml', toml: 'toml', rs: 'rust', go: 'go', java: 'java', cs: 'csharp', c: 'c', h: 'c', cpp: 'cpp' };
/** The language to highlight a file as, from its extension. */
export const langOf = (path) => EXT[(path.split('.').pop() || '').toLowerCase()] ?? 'text';
