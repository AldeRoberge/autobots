// @ts-check
// Buttons for slow jobs: spinner, elapsed time and a progress bar, keyed so a re-render keeps them.
import { toast } from './dialog.js';
import { h, ico, relabel } from './dom.js';
import { fmtMs } from './format.js';
import { OVER_MS } from './progress.js';

// ───────── buttons that run a slow job ─────────
// While the job runs the button shows a spinner, the elapsed time and a progress bar along its bottom edge.
// Jobs are keyed, so a button re-rendered mid-job still shows its spinner and cannot start the job twice.
const jobs = new Map(); // key -> { t0, expectMs }
function paintJobs() {
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('button[data-job]'))) {
    const j = jobs.get(b.dataset.job);
    if (!j) continue;
    const ms = Date.now() - j.t0;
    const t = b.querySelector('.job-t');
    const bar = /** @type {HTMLElement | null} */ (b.querySelector('.job-bar'));
    if (t) t.textContent = fmtMs(ms);
    // expectMs is an estimate, so the bar stops at 97% until the job really ends.
    if (bar) {
      const over = ms > j.expectMs; // past its estimate: sweep instead of waiting at 97%
      if (over && !bar.classList.contains('over')) bar.style.animationDelay = `-${Date.now() % OVER_MS}ms`;
      bar.classList.toggle('over', over);
      bar.style.width = over ? '' : `${Math.min(97, (ms / j.expectMs) * 100)}%`;
    }
  }
}
setInterval(paintJobs, 200);
/** A button for a slow job. `run` is async and reports its own outcome; a thrown error becomes an error toast. */
export function jobButton({ key, label, cls = 'btn sm', disabled = false, expectMs = 8000, run }) {
  const b = h('button', { class: cls, type: 'button', 'data-job': key });
  const paint = () => {
    const j = jobs.get(key);
    b.classList.toggle('busy', !!j);
    if (j) {
      b.disabled = true;
      b.replaceChildren(ico('running', 'spin', 13), h('span', null, label), h('span', { class: 'job-t mono sm' }, fmtMs(Date.now() - j.t0)), h('i', { class: 'job-bar', style: 'width:0' }));
      b.title = `Working… ${fmtMs(Date.now() - j.t0)} elapsed`;
    } else {
      b.disabled = disabled;
      relabel(b, label);
      b.title = '';
    }
  };
  b.paintNow = paint; // lets paintAllFor repaint this button when its job starts or ends
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (jobs.has(key)) return;
    jobs.set(key, { t0: Date.now(), expectMs });
    paintAllFor(key);
    try {
      await run();
    } catch (x) {
      toast(x.message, true);
    } finally {
      jobs.delete(key);
      paintAllFor(key);
    }
  });
  paint();
  return b;
}
function paintAllFor(key) {
  for (const x of /** @type {NodeListOf<HTMLElement & { paintNow?: () => void }>} */ (document.querySelectorAll('button[data-job]'))) if (x.dataset.job === key) x.paintNow?.();
}
