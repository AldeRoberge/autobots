// @ts-check
// Localization. The UI is written in English; the English text is the key. For French and Spanish a catalog
// (lib/i18n/fr.js, es.js) maps English -> translation, and a MutationObserver translates text and a few attributes
// as the DOM is built, so call sites stay plain English. Catalog keys may hold {0}, {1}... placeholders that match any
// text (the captured text is translated too), which covers strings with a count or a name in them.
// Leaf module: imports nothing static.

export const LANGS = [
  { id: 'en', name: 'English' },
  { id: 'fr', name: 'Français' },
  { id: 'es', name: 'Español' },
];
const IDS = LANGS.map((l) => l.id);

/** The saved language, else the browser's, else English. */
export function currentLang() {
  try {
    const saved = localStorage.getItem('lang');
    if (saved && IDS.includes(saved)) return saved;
  } catch {}
  for (const l of navigator.languages || [navigator.language]) {
    const id = String(l || '').slice(0, 2).toLowerCase();
    if (IDS.includes(id)) return id;
  }
  return 'en';
}
/** Save the language and reload, so every string built in memory is rebuilt in it. @param {string} id */
export function setLang(id) {
  if (!IDS.includes(id) || id === currentLang()) return;
  try { localStorage.setItem('lang', id); } catch {}
  location.reload();
}

/** @type {Record<string, string>} */ let exact = {};
/** @type {{ re: RegExp, out: string, weak: boolean }[]} */ let patterns = [];
let lang = 'en';

const esc = (s) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
/** @param {Record<string, string>} cat */
function compile(cat) {
  exact = {}; patterns = [];
  for (const [k, v] of Object.entries(cat)) {
    if (!v) continue;
    if (!/\{\d+\}/.test(k)) { exact[k] = v; continue; }
    const re = new RegExp('^' + k.split(/\{\d+\}/).map(esc).join('([\\s\\S]*?)') + '$');
    // A key whose fixed text is a word or two ("{0} of {1}", "on {0}") matches far more than it was written for.
    patterns.push({ re, out: v, weak: (k.replace(/\{\d+\}/g, '').match(/\p{L}/gu) || []).length < 6 });
  }
  // Patterns with real words in them first, then longer (more specific) ones first.
  patterns.sort((a, b) => Number(a.weak) - Number(b.weak) || b.re.source.length - a.re.source.length);
}

/**
 * Whether a piece a weak pattern captured is a value (a number, a name, a date, or text the catalog knows) rather than
 * a slice of an English sentence. "12 pts ahead" or "…shows as a gap instead" is prose: translating around it would mix
 * the two languages ("12 pts ahead sur pace"), so the whole string is left as it is instead.
 * @param {string} c
 */
function valueLike(c) {
  if (!c || tr(c) !== c) return true;
  if (c.split(/\s+/).length > 3) return false;
  return !/(^|\s)\p{Ll}{2,}\s+\p{Ll}{2,}(\s|$)/u.test(c);
}

/** Translate one string; returns it unchanged when there is no translation. @param {string} s @returns {string} */
export function tr(s) {
  if (lang === 'en' || !s) return s;
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  if (!m || !m[2]) return s;
  const core = m[2];
  let out = exact[core];
  if (out === undefined) {
    for (const p of patterns) {
      const g = p.re.exec(core);
      if (!g || (p.weak && !g.slice(1).every(valueLike))) continue;
      out = p.out.replace(/\{(\d+)\}/g, (_, i) => tr(g[+i + 1] ?? ''));
      break;
    }
  }
  return out === undefined ? s : m[1] + clock(out) + m[3];
}
/** "8:49 PM" inside a translated sentence reads "20:49": French and Spanish use the 24-hour clock. @param {string} s */
const clock = (s) => s.replace(/\b(\d{1,2}):(\d{2})\s?([AP])M\b/g, (_, h, m, ap) => `${(+h % 12) + (ap === 'P' ? 12 : 0)}:${m}`);
/** t('Save') style helper for strings built outside the DOM. @param {string} s @param {...any} args */
export const t = (s, ...args) => {
  const base = tr(s);
  return args.length ? base.replace(/\{(\d+)\}/g, (_, i) => String(args[+i] ?? '')) : base;
};

const ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'aria-description'];
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'PRE', 'CODE', 'NOSCRIPT']);
/** @param {Node} n */
const skipped = (n) => {
  const el = n.nodeType === 1 ? /** @type {Element} */ (n) : n.parentElement;
  return !el || !!el.closest('script,style,textarea,pre,code,[data-notr],[contenteditable="true"]');
};
/** @param {Node} root */
function walk(root) {
  if (root.nodeType === 3) {
    if (!skipped(root)) { const v = root.nodeValue || ''; const o = tr(v); if (o !== v) root.nodeValue = o; }
    return;
  }
  if (root.nodeType !== 1 || SKIP.has(/** @type {Element} */ (root).tagName) || skipped(root)) return;
  const el = /** @type {Element} */ (root);
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v) { const o = tr(v); if (o !== v) el.setAttribute(a, o); }
  }
  for (const c of el.childNodes) walk(c);
}

/** Translate with this catalog from now on (initI18n's loader; tests call it directly). @param {string} id @param {Record<string, string>} cat */
export function useCatalog(id, cat) {
  lang = id;
  compile(cat);
}

/** Load the catalog for the current language and start translating the page. Call once, before the first render. */
export async function initI18n() {
  lang = currentLang();
  document.documentElement.lang = lang;
  if (lang === 'en') return;
  try {
    const mod = await import(`./i18n/${lang}.js`);
    useCatalog(lang, mod.default || {});
  } catch (e) { console.warn('i18n: could not load', lang, e); lang = 'en'; return; }
  document.title = tr(document.title);
  const obs = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'childList') m.addedNodes.forEach((n) => walk(n));
      else if (m.type === 'characterData') walk(m.target);
      else if (m.type === 'attributes') walk(m.target);
    }
  });
  walk(document.body);
  obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
