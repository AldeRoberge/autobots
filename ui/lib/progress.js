// @ts-check
// Spinners, progress bars and time estimates for running attempts, and the busy() button wrapper.
import { $, h } from './dom.js';
import { fmtDur } from './format.js';
import { drawerId, openTask } from '../panels/drawer.js';
import { S, task } from '../state.js';

// ───────── spinners, progress and timing ─────────
/** A small spinning ring. Shown wherever work is in flight, so nothing looks frozen. */
export function spinner(size = 14, label = 'Working') {
  return h('span', { class: 'spinner', role: 'status', 'aria-label': label, style: `width:${size}px;height:${size}px` });
}
/** Average duration of a stage on this computer, or null when none has finished yet. */
const stageAvg = (key) => S?.timing?.[key]?.avgMs ?? null;

/**
 * Where an attempt stands. Time already spent is measured; time still to come is the average of
 * earlier finished stages with the same key. `known` stays false until there is history to use.
 */
function analyse(a) {
  const now = Date.now();
  const rows = (a.steps || []).map((s) => ({ s, est: stageAvg(s.key), dur: s.startedAt ? (s.endedAt ?? now) - s.startedAt : 0 }));
  let spent = 0, left = 0, known = true, over = false, got = 0, live = 0, n = 0;
  for (const { s, est, dur } of rows) {
    if (s.state === 'skipped') continue;
    n++;
    if (s.state === 'done') { spent += dur; got++; }
    else if (s.state === 'running') {
      spent += dur;
      live++;
      if (est == null) known = false;
      else if (dur > est) over = true;
      else left += est - dur;
    } else if (s.state === 'pending') {
      if (est == null) known = false;
      else left += est;
    }
  }
  const total = spent + left;
  const share = known && total > 0 ? spent / total : n ? (got + live / 2) / n : 0;
  return { rows, spent, left: known ? left : null, known, over, elapsed: now - a.startedAt, pct: Math.min(a.endedAt ? 1 : 0.97, share) };
}
/** A run's typical length, from delivered attempts on this computer. */
function typicalRun() {
  let n = 0, sum = 0;
  for (const t of S?.tasks ?? []) for (const a of t.attempts) if (a.outcome === 'delivered' && a.endedAt) { sum += a.endedAt - a.startedAt; n++; }
  return n ? { ms: sum / n, n } : null;
}
/** Position in the queue, in the same order the runner picks work: priority, then age. */
function queuePosition(t) {
  const q = S.tasks.filter((x) => x.status === 'queued').sort((a, b) => a.priority - b.priority || a.created - b.created);
  const i = q.findIndex((x) => x.id === t.id);
  return i < 0 ? null : { at: i + 1, of: q.length };
}
/** A bar whose estimate ran out sweeps quickly left to right instead of sitting near the end, so you can see it is still working.
 *  The sweep's start is tied to the clock, so a bar that is rebuilt every second keeps one steady rhythm. */
export const OVER_MS = 900;
export const overDelay = () => `animation-delay:-${Date.now() % OVER_MS}ms`;
const ETA_HELP = 'Estimates are the average of earlier finished stages on this computer. The first runs of a stage have no estimate.';
/** The bar and its line of numbers for one running attempt. Re-rendered every second by tickLive(). */
function progressLine(t, a) {
  const p = analyse(a);
  const eta = !p.known ? 'estimating…' : p.over ? 'longer than usual' : p.left > 0 ? `about ${fmtDur(p.left)} left` : 'finishing';
  return h('div', { class: 'pline', 'data-live': `bar|${t.id}|${a.n}`, title: `${Math.round(p.pct * 100)}% done. ${ETA_HELP} Click for every stage.`, onclick: (e) => { e.stopPropagation(); if (drawerId === t.id) $('#ptree')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); else openTask(t.id); } },
    h('div', { class: `bar${p.over ? ' over' : ''}` }, h('i', { style: p.over ? overDelay() : `width:${Math.round(p.pct * 100)}%` })),
    h('span', { class: 'muted sm nowrap' }, `${Math.round(p.pct * 100)}% · `, h('span', { 'data-t': a.startedAt, 'data-m': 'elapsed' }, fmtDur(p.elapsed)), ' elapsed · ', eta));
}
/** Keeps the live bars moving without a server push. */
function tickLive() {
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-live]'))) {
    const [kind, id, n] = el.dataset.live.split('|');
    const t = task(id);
    if (!t) continue;
    if (kind === 'bar') {
      const a = t.attempts.find((x) => x.n === +n);
      if (a && !a.endedAt) el.replaceWith(progressLine(t, a));
    }
  }
}
setInterval(tickLive, 1000);

/** Disable a button and show a spinner on it until the action finishes. */
export async function busy(btn, fn) {
  if (!btn || btn.dataset.busy) return;
  btn.dataset.busy = '1';
  btn.disabled = true;
  const sp = spinner(12, 'Working');
  btn.prepend(sp, ' ');
  try {
    return await fn();
  } finally {
    delete btn.dataset.busy;
    sp.remove();
    btn.disabled = false;
  }
}
