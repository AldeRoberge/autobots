// @ts-check
// askDialog() (our own confirm and prompt), toast() notices, and act() for fire-and-report requests.
import { api } from './api.js';
import { $, h, ico } from './dom.js';

/**
 * @typedef {object} AskField
 * @property {string} [label]
 * @property {string} [value]
 * @property {string} [placeholder]
 * @property {boolean} [multiline]
 * @property {number} [rows]
 * @property {boolean} [required]
 * @property {any} [suggest]
 */
/**
 * @typedef {object} AskOptions
 * @property {string} title
 * @property {any} [message]
 * @property {any} [body]
 * @property {string[]} [items]
 * @property {string} [itemsLabel]
 * @property {any} [note]
 * @property {AskField} [field]
 * @property {string} [tone]
 * @property {string} [icon]
 * @property {string} [confirmLabel]
 * @property {string} [confirmIcon] icon name shown before the confirm label
 * @property {string} [cancelLabel]
 * @property {string | null} [altLabel]
 */
/**
 * Our own confirm and prompt, in place of the browser's. Resolves to true / false, or, with `field`, to the typed text / null.
 *   title, message  what is about to happen, in plain words
 *   items           names it applies to, shown as a scrollable list under "applies to N projects"
 *   note            one more line of small print (what it will not do)
 *   field           { label, value, placeholder, multiline, required } asks for text
 *   tone            'danger' makes the confirm button red
 * Esc, the backdrop and Cancel all say no.
 * @param {AskOptions} opts
 * @returns {Promise<any>}
 */
export function askDialog({ title, message, body, items, itemsLabel, note, field, tone = '', icon = 'attention', confirmLabel = 'OK', cancelLabel = 'Cancel', altLabel, confirmIcon }) {
  return new Promise((resolve) => {
    const no = field ? null : false;
    const d = h('dialog', { class: `dlg ${tone}`, 'aria-labelledby': 'dlg-t' });
    let input = null;
    let err = null;
    let suggestBar = null;
    let startDraft = null;
    let done = false;
    const finish = (v) => { if (done) return; done = true; d.close(); d.remove(); resolve(v); };
    if (field) {
      input = h(field.multiline ? 'textarea' : 'input', { id: 'dlg-f', rows: field.multiline ? field.rows || 3 : null, placeholder: field.placeholder || '', value: field.multiline ? null : field.value || '' });
      if (field.multiline) input.value = field.value || '';
      err = h('div', { class: 'dlg-err', role: 'alert' });
      input.addEventListener('input', () => (err.textContent = ''));
      if (field.suggest) {
        // An AI draft for the field: filled in once it arrives (only if you have not started typing), and again on request.
        const status = h('span', { class: 'muted sm' });
        const again = h('button', { type: 'button', class: 'btn sm', onclick: () => draft(true) }, 'Write again');
        const draft = async (force) => {
          again.disabled = true;
          status.textContent = 'Writing a message with AI…';
          input.placeholder = 'Writing a message with AI…';
          try {
            const v = await field.suggest();
            if (done) return;
            if (force || !input.value.trim()) input.value = v;
            status.textContent = 'Written by AI from your changes. Edit it freely.';
          } catch (e) {
            if (done) return;
            status.textContent = `${e.message} Type your own below.`;
          } finally {
            if (!done) { again.disabled = false; input.placeholder = field.placeholder || ''; }
          }
        };
        suggestBar = h('div', { class: 'dlg-sug' }, status, h('span', { class: 'grow' }), again);
        startDraft = () => draft(false);
      }
      if (!field.multiline) input.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), d.querySelector('form').requestSubmit()));
    }
    d.append(h('form', {
      method: 'dialog',
      onsubmit: (e) => {
        e.preventDefault();
        if (!input) return finish(true);
        const v = input.value.trim();
        if (!v && field.required !== false) { err.textContent = `${field.label} cannot be empty.`; return input.focus(); }
        finish(v);
      },
    },
    h('div', { class: 'dlg-head' }, h('span', { class: 'dlg-ico' }, ico(icon, '', 18)), h('h3', { id: 'dlg-t' }, title)),
    message ? h('p', { class: 'dlg-msg' }, message) : null,
    body || null,
    items?.length ? h('div', { class: 'dlg-items' }, h('div', { class: 'dlg-items-h' }, itemsLabel || `Applies to ${items.length} ${items.length === 1 ? 'item' : 'items'}`), h('ul', null, items.map((n) => h('li', null, n)))) : null,
    field ? h('label', { for: 'dlg-f' }, field.label, input, err) : null,
    suggestBar,
    note ? h('p', { class: 'dlg-note' }, note) : null,
    h('div', { class: 'dlg-acts' },
      h('button', { type: 'button', class: 'btn', onclick: () => finish(no) }, cancelLabel),
      altLabel ? h('button', { type: 'button', class: 'btn', onclick: () => finish('alt') }, altLabel) : null,
      h('button', { type: 'submit', class: `btn ${tone === 'danger' ? 'danger-solid' : 'primary'}` }, confirmIcon ? ico(confirmIcon, '', 14) : null, confirmLabel))));
    d.addEventListener('cancel', (e) => (e.preventDefault(), finish(no)));
    d.addEventListener('mousedown', (e) => e.target === d && finish(no));
    document.body.append(d);
    d.showModal();
    (input || d.querySelector('button[type=submit]')).focus();
    input?.select?.();
    startDraft?.();
  });
}
/** A short notice. `action` adds one button to it (such as Undo), and keeps it up longer so there is time to press it. */
/** @param {string} msg @param {boolean} [err] @param {{ label: string, run: () => void, icon?: string }} [action] */
export function toast(msg, err = false, action) {
  const t = h('div', { class: `toast${err ? ' err' : ''}${action ? ' has-act' : ''}`, role: err ? 'alert' : 'status' },
    ico(err ? 'failed' : 'check', 'toast-ico', 16), h('span', { class: 'toast-msg' }, msg),
    action ? h('button', { type: 'button', class: 'btn sm toast-act', onclick: () => (t.remove(), action.run()) }, action.icon ? ico(action.icon, '', 12) : null, action.label) : null,
    h('button', { type: 'button', class: 'toast-x', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: () => t.remove() }, ico('close', '', 12)));
  $('#toasts').append(t);
  // After a while it blurs and fades out; hovering (or focusing) it brings it back and restarts the wait. Once faded it is removed.
  const wait = action ? 9000 : err ? 7000 : 3500;
  let timer = 0;
  const arm = () => {
    clearTimeout(timer);
    t.classList.remove('fading');
    timer = setTimeout(() => {
      t.classList.add('fading');
      timer = setTimeout(() => t.remove(), 1500);
    }, wait);
  };
  t.addEventListener('mouseenter', arm);
  t.addEventListener('focusin', arm);
  arm();
}
/** POST and report: a toast with `okMsg` on success, the error otherwise. @type {(p: string, body?: unknown, okMsg?: string) => Promise<unknown>} */
export const act = (p, body, okMsg) => api(p, body ?? {}).then(() => okMsg && toast(okMsg)).catch((e) => toast(e.message, true));
