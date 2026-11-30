// @ts-check
// Formatting: relative times ("3m ago") kept ticking, durations, sizes and compact numbers.
import { h } from './dom.js';

// ───────── formatting ─────────
/** @param {number} n */
const pad = (n) => String(n).padStart(2, '0');
/** @param {number} t ms timestamp */
export function ago(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
/** Time left until a future moment: "in 42m". */
function until(t) {
  const s = Math.round((t - Date.now()) / 1000);
  if (s < 5) return 'any moment';
  if (s < 60) return `in ${s}s`;
  if (s < 3600) return `in ${Math.ceil(s / 60)}m`;
  if (s < 86400) return `in ${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`;
  return `in ${Math.floor(s / 86400)}d`;
}
function elapsed(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s` : `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`;
}
export const fmtWhen = (t, mode) => (mode === 'ago' ? ago(t) : mode === 'in' ? until(t) : elapsed(t));
/** A time that keeps itself current: "3m ago", "in 42m" or elapsed. @type {(t: number, mode?: 'ago' | 'in' | 'elapsed') => HTMLElement} */
export const when = (t, mode = 'ago') => h('span', { 'data-t': t, 'data-m': mode, title: new Date(t).toLocaleString() }, fmtWhen(t, mode));
function tick() {
  for (const e of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-t]'))) e.textContent = fmtWhen(+e.dataset.t, e.dataset.m);
}
setInterval(tick, 1000);
/** 75s → "1m 15s", 3900000 → "1h 05m". */
/** @param {number} ms */
export function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${pad(s % 60)}s` : `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}
/** @param {number} ms */
export const fmtMs = (ms) => (ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m ${pad(Math.floor((ms % 60000) / 1000))}s`);
export const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

// Compact human units: 8400 -> "8.4k", 2213 ms -> "2.2 s", 312 ms -> "312 ms".
export const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
export const niceMs = (ms) => (ms == null ? '–' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s` : `${Math.round(ms / 60000)} min`);
/** @type {(n: number, one: string, many?: string) => string} */
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** @type {(ms: number) => Promise<void>} */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Bytes as "812 B", "4.2 KB", "1.3 MB". @param {number} n */
export const fmtKB = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
