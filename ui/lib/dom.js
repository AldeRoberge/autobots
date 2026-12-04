// @ts-check
// Tiny DOM kit: h() and sv() build elements, ico() draws the shared icon set. Leaf module: imports nothing.
export const NS = 'http://www.w3.org/2000/svg';
/** First element matching a selector. Typed loosely: call sites know which element they asked for. @type {(s: string, r?: ParentNode) => any} */
export const $ = (s, r = document) => r.querySelector(s);

// ───────── tiny DOM kit ─────────
/**
 * Append children: skips null and false, flattens arrays, turns anything else into text.
 * @template {Node & ParentNode} E
 * @param {E} e
 * @param {any[]} kids
 * @returns {E}
 */
function add(e, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    e.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return e;
}
/**
 * Build an HTML element: attributes (`class`, `on*` listeners, `true` for a bare attribute) and children, as add() takes them.
 * @param {string} tag
 * @param {Record<string, any> | null} [a]
 * @param {...any} kids
 * @returns {any} typed loosely, like $(), because call sites set tag-specific properties
 */
export function h(tag, a, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(a || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  add(e, kids);
  if ((tag === 'button' || tag === 'a') && e.classList.contains('btn') && !e.classList.contains('icon') && !e.querySelector('svg')) {
    const n = btnIcon(e.textContent);
    if (n) e.prepend(ico(n, '', e.classList.contains('sm') ? 13 : 15), ' ');
  }
  return e;
}
// Every labelled button gets the icon for its label, so no call site has to ask for one. Labels that start with a symbol
// or an emoji, and ones that end in "…" (a job in progress shows its own spinner), are left alone.
/** @type {[RegExp, string][]} */
const BTN_ICONS = [
  [/^fetch\b/i, 'fetch'], [/^pull\b/i, 'pull'], [/^push\b/i, 'push'], [/^commit\b/i, 'commit'],
  [/^(refresh|reload)\b/i, 'refresh'], [/^(new|add)\b/i, 'plus'], [/^copied/i, 'check'], [/^copy/i, 'copy'],
  [/^(remove|delete|clear)\b/i, 'trash'], [/^(resume|continue|test now|start)\b/i, 'play'], [/^(pause|keep open)\b/i, 'pause'],
  [/^stop\b/i, 'stop'], [/^cancel\b/i, 'cancelled'], [/^save\b/i, 'save'], [/^(send|plan it)\b/i, 'send'],
  [/^merge\b/i, 'merge'], [/^deploy/i, 'deploy'], [/^(retry|reset)/i, 'undo'], [/^(approve|queue)\b/i, 'check'],
  [/^(show more|history)\b/i, 'history'], [/^open\b/i, 'external'], [/^sign in/i, 'login'], [/^(edit caps|set a cap)\b/i, 'edit'],
  [/^(wrap|no wrap)\b/i, 'wrap'], [/^why\b/i, 'info'],
];
/** Change a button's label and keep its icon in step with it. */
/** @param {HTMLElement} b @param {string} text */
export function relabel(b, text) {
  const n = btnIcon(text);
  b.replaceChildren(...(n ? [ico(n, '', b.classList.contains('sm') ? 13 : 15), ' '] : []), text);
}
/** @param {unknown} label @returns {string} the icon name for a button label, or '' */
function btnIcon(label) {
  const t = String(label || '').trim();
  if (!t || t.endsWith('…') || !/^\p{L}/u.test(t)) return '';
  for (const [re, n] of BTN_ICONS) if (re.test(t)) return n;
  return '';
}
/** Icon name -> inner SVG markup (static, trusted strings). Other modules add their own. @type {Record<string, string>} */
export const ICONS = {
  queued: '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/>',
  running: '<circle cx="8" cy="8" r="6" opacity=".25"/><path d="M8 2a6 6 0 0 1 6 6"/>',
  delivered: '<circle cx="4" cy="3.5" r="1.6"/><circle cx="4" cy="12.5" r="1.6"/><circle cx="12" cy="8" r="1.6"/><path d="M4 5.1v5.8M4 6.5c0 1.8 2 1.5 6.4 1.5"/>',
  blocked: '<circle cx="8" cy="8" r="6"/><path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"/>',
  cancelled: '<circle cx="8" cy="8" r="6"/><path d="M4.2 11.8l7.6-7.6"/>',
  inbox: '<circle cx="8" cy="8" r="6" stroke-dasharray="2.2 2.4"/>',
  skipped: '<path d="M3.5 8h9"/>',
  planning: '<circle cx="8" cy="8" r="6" opacity=".25"/><path d="M8 2a6 6 0 0 1 6 6"/>',
  error: '<path d="M8 2.5l6 10.5H2z"/><path d="M8 7v2.7M8 11.6v.1"/>',
  check: '<path d="M3 8.5l3.2 3L13 4.5"/>',
  chev: '<path d="M6 3.5L10.5 8 6 12.5"/>',
  active: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>',
  done: '<circle cx="8" cy="8" r="6"/><path d="M5.2 8.3l2 2 3.7-4"/>',
  attention: '<path d="M8 2.5l6 10.5H2z"/><path d="M8 7v2.7M8 11.6v.1"/>',
  failed: '<circle cx="8" cy="8" r="6"/><path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"/>',
  pr: '<circle cx="4" cy="3.5" r="1.6"/><circle cx="4" cy="12.5" r="1.6"/><circle cx="12" cy="12.5" r="1.6"/><path d="M4 5.1v5.8M12 10.9V6.5c0-1.2-.8-2-2-2H7.5M9 3l-1.6 1.5L9 6"/>',
  veto: '<circle cx="8" cy="8" r="6"/><path d="M3.8 12.2l8.4-8.4"/>',
  undo: '<path d="M5.5 3.5L2.5 6.5l3 3"/><path d="M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7"/>',
  chevron: '<path d="M6 3.5L10.5 8 6 12.5"/>',
  more: '<circle cx="3.5" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12.5" cy="8" r="1" fill="currentColor"/>',
  fetch: '<path d="M8 2.5v7M4.8 6.8L8 10l3.2-3.2"/><path d="M3 12.5h10"/>',
  pull: '<path d="M8 2.5v8.5M4.8 8L8 11.2 11.2 8"/><path d="M3 13.5h10"/>',
  push: '<path d="M8 11V2.5M4.8 5.7L8 2.5l3.2 3.2"/><path d="M3 13.5h10"/>',
  commit: '<circle cx="8" cy="8" r="2.6"/><path d="M1.5 8h3.9M10.6 8h3.9"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.6-3.7"/><path d="M13 2.5v3h-3"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-2c0-.8-.7-1.5-1.5-1.5H4c-.8 0-1.5.7-1.5 1.5v5c0 .8.7 1.5 1.5 1.5h1.5"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
  play: '<path d="M5 3l8 5-8 5z"/>',
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.2"/>',
  save: '<path d="M3 3.5c0-.3.2-.5.5-.5H10l3 3v6.5c0 .3-.2.5-.5.5h-9a.5.5 0 0 1-.5-.5z"/><path d="M5.5 3v3h4M5.5 13v-3.5h5V13"/>',
  send: '<path d="M2.5 8L13.5 2.5 9 13.5 7.5 9z"/><path d="M7.5 9l6-6.5"/>',
  merge: '<circle cx="4" cy="3.5" r="1.6"/><circle cx="4" cy="12.5" r="1.6"/><circle cx="12" cy="8" r="1.6"/><path d="M4 5.1v5.8M4 6c0 1.4 1.5 2 6.4 2"/>',
  deploy: '<path d="M8 14V6.5M5 9.5l3-3 3 3"/><path d="M5.5 2.5c1.5-.7 3.5-.7 5 0"/>',
  history: '<path d="M2.5 8a5.5 5.5 0 1 0 1.7-4"/><path d="M2.5 2.5v3h3M8 5v3.2l2 1.2"/>',
  external: '<path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5"/><path d="M11.5 9.5v3c0 .5-.4 1-1 1h-7c-.6 0-1-.5-1-1v-7c0-.6.4-1 1-1h3"/>',
  login: '<path d="M6.5 2.5h5c.6 0 1 .4 1 1v9c0 .6-.4 1-1 1h-5"/><path d="M2.5 8h7M7 5.2L9.8 8 7 10.8"/>',
  edit: '<path d="M10.5 3l2.5 2.5L6 12.5l-3.2.7.7-3.2z"/>',
  wrap: '<path d="M2.5 4h11M2.5 8h8a2 2 0 0 1 0 4H8.5M10 10.5L8.5 12 10 13.5M2.5 12h3"/>',
  repo: '<path d="M2 4.5c0-.8.7-1.5 1.5-1.5h3l1.5 1.5h4.5c.8 0 1.5.7 1.5 1.5v6c0 .8-.7 1.5-1.5 1.5h-9c-.8 0-1.5-.7-1.5-1.5z"/>',
};
Object.assign(ICONS, {
  bolt: '<path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z"/>',
  info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.3v3.7M8 4.9v.1"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  sparkle: '<path d="M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6z"/>',
  key: '<circle cx="5" cy="11" r="3"/><path d="M7.2 8.8 13.5 2.5M11 5l2 2M12.5 3.5l1.5 1.5"/>',
  pin: '<path d="M8 14.5s4.5-4.2 4.5-8a4.5 4.5 0 0 0-9 0c0 3.8 4.5 8 4.5 8z"/><circle cx="8" cy="6.5" r="1.5"/>',
  tool: '<path d="M9.5 2.5a3.5 3.5 0 0 0-3.4 4.6L2.7 10.5a1.4 1.4 0 0 0 2 2l3.4-3.4a3.5 3.5 0 0 0 4.6-3.4l-2 2-2-.5-.5-2z"/>',
  arrowUp: '<path d="M8 13V3M4.5 6.5 8 3l3.5 3.5"/>',
  arrowDown: '<path d="M8 3v10M4.5 9.5 8 13l3.5-3.5"/>',
  theme: '<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/>',
});
// One icon scale for the whole app: small (14), normal (16), large (20). Call sites may pass any size; it snaps to the nearest.
/** @param {string} n icon name @param {string} [cls] @param {number} [size] @returns {SVGSVGElement} */
export function ico(n, cls = '', size = 16) {
  const px = size <= 14 ? 14 : size <= 16 ? 16 : 20;
  const e = document.createElementNS(NS, 'svg');
  e.setAttribute('viewBox', '0 0 16 16');
  e.setAttribute('width', String(px));
  e.setAttribute('height', String(px));
  e.setAttribute('class', `ico ${cls}`);
  e.innerHTML = ICONS[n] || ''; // static, trusted strings only
  return e;
}
/** An SVG element, built like h(). @param {string} tag @param {Record<string, any> | null} [a] @param {...any} kids @returns {any} */
export function sv(tag, a, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(a || {})) if (v != null) e.setAttribute(k, v);
  for (const k of kids.flat(Infinity)) if (k != null) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
/** Replaces an element's children; like h(), skips null and flattens arrays. */
/** @type {(el: Element, ...kids: any[]) => Element} */
export const fill = (el, ...kids) => (el.replaceChildren(), add(el, kids));
