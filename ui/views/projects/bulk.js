// @ts-check
// Projects tab: fetch, sync, pull, push, commit and update to main on many projects at once, with live job progress.
// On another computer's tab, the same actions run there (the runner forwards them).
import { api } from '../../lib/api.js';
import { askDialog, toast } from '../../lib/dialog.js';
import { h, ico } from '../../lib/dom.js';
import { fmtDur } from '../../lib/format.js';
import { overDelay, spinner } from '../../lib/progress.js';
import { PS, loadStatus, onComputer, paintStatus, statusBox, statusRows } from './table.js';

/**
 * The Commit dialog for several projects: a table with one row per project. Each row drafts its own message with AI
 * from that project's own changes and shows its own spinner, progress bar and time estimate while it works.
 * Every message stays editable, and "Write again" (per row, or for all) replaces what is in the box.
 * Resolves to { projectName: message } for the projects that have changes, or null when cancelled.
 */
function commitDialog(names, many) {
  return new Promise((resolve) => {
    const PAR = 4; // drafts running at once; each one already asks two providers
    const FIRST_GUESS = 9000; // until one draft has finished, assume this long per project
    const d = h('dialog', { class: 'dlg dlg-xwide', 'aria-labelledby': 'dlg-t' });
    let done = false;
    let active = 0;
    let batchT0 = Date.now();
    const queue = [];
    const took = []; // how long each finished draft took, for the estimates
    const typical = () => (took.length ? took.reduce((a, b) => a + b, 0) / took.length : FIRST_GUESS);
    const finish = (v) => { if (done) return; done = true; clearInterval(tick); d.close(); d.remove(); resolve(v); };
    const err = h('div', { class: 'dlg-err', role: 'alert' });
    const rows = new Map(); // name -> { tr, ta, prog, state, t0, t1, note, force, gen }

    for (const n of names) {
      const ta = h('textarea', { rows: 2, placeholder: 'What changed, in a sentence', 'aria-label': `Commit message for ${n}` });
      ta.addEventListener('input', () => (err.textContent = ''));
      const prog = h('td', { class: 'cm-prog' });
      const r = { name: n, ta, prog, state: 'queued', t0: 0, t1: 0, note: '', force: false, gen: 0 };
      r.tr = h('tr', null, h('td', { class: 'cm-name mono' }, n), prog, h('td', { class: 'cm-msg' }, ta));
      rows.set(n, r);
    }

    const again = (r, label) => h('button', { type: 'button', class: 'btn sm', title: 'Write this message again; it replaces what is in the box', onclick: () => write([r.name], true) }, label);
    /** One row's status cell: waiting, working (spinner, bar, time), written, nothing to commit or failed. */
    const paintRow = (r) => {
      const now = Date.now();
      const avg = typical();
      let body;
      if (r.state === 'queued') {
        body = h('span', { class: 'pg-line muted' }, h('span', { class: 'pg-wait' }, ico('active', '', 14)), h('span', { class: 'pg-step' }, 'Waiting for a free slot'), h('span', { class: 'pg-time' }, `usually ~${fmtDur(avg)}`));
      } else if (r.state === 'running') {
        const spent = now - r.t0;
        const pct = Math.min(95, Math.round((spent / avg) * 100));
        const left = took.length ? (spent >= avg ? 'taking a bit longer than usual' : `about ${fmtDur(avg - spent)} left`) : 'estimating…';
        const over = took.length > 0 && spent >= avg;
        body = h('span', { class: 'pg-line' }, spinner(12, 'Writing'), h('span', { class: 'pg-step' }, 'Reading changes, writing'),
          h('span', { class: `bar pg-bar${over ? ' over' : ''}`, title: over ? 'Taking longer than usual, still working' : `${pct}% of the usual time` }, h('i', { style: over ? overDelay() : `width:${pct}%` })),
          h('span', { class: 'pg-time' }, `${fmtDur(spent)} · ${left}`));
      } else if (r.state === 'done') {
        body = h('span', { class: 'pg-line ok' }, h('span', { class: 'pg-wait' }, ico('check', '', 14)), h('span', { class: 'pg-step' }, 'Written by AI'), h('span', { class: 'pg-time' }, `took ${fmtDur(r.t1 - r.t0)}`), again(r, 'Write again'));
      } else if (r.state === 'clean') {
        body = h('span', { class: 'pg-line muted' }, h('span', { class: 'pg-wait' }, ico('check', '', 14)), h('span', { class: 'pg-step' }, 'Nothing to commit'));
      } else {
        body = h('span', { class: 'pg-line bad' }, h('span', { class: 'pg-wait' }, ico('close', '', 14)), h('span', { class: 'pg-step' }, `AI could not write one: ${r.note} Type your own.`), again(r, 'Try again'));
      }
      r.prog.replaceChildren(body);
      r.ta.placeholder = r.state === 'clean' ? 'Nothing to commit' : r.state === 'queued' || r.state === 'running' ? 'Writing a message with AI…' : 'What changed, in a sentence';
    };

    // The strip above the table: counts, time elapsed, time left, one overall bar.
    const ico$ = h('span', { class: 'pg-wait' });
    const title$ = h('b');
    const text$ = h('span', { class: 'muted sm' });
    const fill$ = h('i', { style: 'width:0' });
    const againAll = h('button', { type: 'button', class: 'btn sm', title: 'Write every message again; it replaces what is in the boxes', onclick: () => { batchT0 = Date.now(); write(names, true); } }, 'Write all again');
    const banner = h('div', { class: 'pjob', role: 'status' }, h('div', { class: 'pjob-h' }, ico$, title$, text$, h('span', { class: 'grow' }), againAll), h('div', { class: 'bar' }, fill$));
    const commitBtn = h('button', { type: 'submit', class: 'btn primary' }, 'Commit');
    const paintBanner = () => {
      const rs = [...rows.values()];
      const n = rs.length;
      const now = Date.now();
      const avg = typical();
      const run = rs.filter((r) => r.state === 'running');
      const wait = rs.filter((r) => r.state === 'queued');
      const bad = rs.filter((r) => r.state === 'failed').length;
      const fin = n - run.length - wait.length;
      const busyNow = run.length + wait.length > 0;
      const share = (fin + run.reduce((a, r) => a + Math.min(0.95, (now - r.t0) / avg), 0)) / n;
      let etaMs = null;
      if (busyNow && took.length) {
        const rem = run.map((r) => Math.max(0, avg - (now - r.t0)));
        etaMs = Math.round(Math.max(0, ...rem, (rem.reduce((a, b) => a + b, 0) + wait.length * avg) / Math.min(PAR, run.length + wait.length)));
      }
      ico$.replaceChildren(busyNow ? spinner(14, 'Writing') : ico(bad ? 'attention' : 'check', '', 14));
      title$.textContent = busyNow ? `Writing messages for ${n} project${n === 1 ? '' : 's'}` : bad ? 'Messages written, some need you' : 'All messages written';
      text$.textContent = `${fin} of ${n} done${bad ? `, ${bad} failed` : ''}${busyNow ? ` · ${run.length} writing · ${fmtDur(now - batchT0)} elapsed · ${leftText(etaMs)}` : ` · took ${fmtDur(now - batchT0)}`}`;
      fill$.style.width = `${Math.round(share * 100)}%`;
      againAll.disabled = busyNow;
    };
    // Only the moving parts repaint, so typing and clicking are never interrupted.
    const tick = setInterval(() => {
      for (const r of rows.values()) if (r.state === 'queued' || r.state === 'running') paintRow(r);
      paintBanner();
    }, 250);

    /** Draft one project's message. A newer request for the same project (gen) makes this answer obsolete. */
    const run = async (r) => {
      const gen = r.gen;
      r.state = 'running';
      r.t0 = Date.now();
      paintRow(r);
      try {
        const res = await api('/api/repos/commit-messages', { repos: [r.name], ...(PS.computer ? { computer: PS.computer } : {}) });
        if (done || gen !== r.gen) return;
        r.t1 = Date.now();
        if (res.clean.includes(r.name)) {
          r.state = 'clean';
          r.ta.value = '';
          r.ta.disabled = true;
        } else if (res.messages[r.name]) {
          r.state = 'done';
          took.push(r.t1 - r.t0);
          if (r.force || !r.ta.value.trim()) r.ta.value = res.messages[r.name]; // never over something you typed, unless you asked
        } else {
          r.state = 'failed';
          r.note = res.failed[r.name] || 'No message came back.';
        }
      } catch (e) {
        if (done || gen !== r.gen) return;
        r.t1 = Date.now();
        r.state = 'failed';
        r.note = e.message.replace(/^could not write the messages: /, '');
      }
      paintRow(r);
    };
    const pump = () => {
      while (!done && active < PAR && queue.length) {
        const r = rows.get(queue.shift());
        active++;
        run(r).finally(() => { active--; pump(); });
      }
      paintBanner();
    };
    const write = (list, force) => {
      for (const n of list) {
        const r = rows.get(n);
        r.state = 'queued';
        r.force = force;
        r.gen++;
        r.ta.disabled = false;
        paintRow(r);
        if (!queue.includes(n)) queue.push(n);
      }
      pump();
    };

    d.append(h('form', {
      method: 'dialog',
      onsubmit: (e) => {
        e.preventDefault();
        const out = {};
        for (const [n, r] of rows) {
          if (r.state === 'clean') continue;
          const v = r.ta.value.trim();
          if (!v) {
            err.textContent = r.state === 'queued' || r.state === 'running' ? `${n} is still being written. Wait for it, or type your own message.` : `${n} needs a commit message.`;
            r.ta.scrollIntoView({ block: 'center' });
            return r.ta.focus();
          }
          out[n] = v;
        }
        if (!Object.keys(out).length) { err.textContent = 'Nothing has changed in the selected projects.'; return; }
        finish(out);
      },
    },
    h('div', { class: 'dlg-head' }, h('span', { class: 'dlg-ico' }, ico('commit', '', 18)), h('h3', { id: 'dlg-t' }, `Commit changes in ${many}`)),
    h('p', { class: 'dlg-msg' }, 'Everything that changed in each project, new files included, is staged and committed with that project’s own message. AI drafts each one from its changes.'),
    banner,
    h('div', { class: 'cm-wrap' }, h('table', { class: 'cm-table' },
      h('thead', null, h('tr', null, h('th', null, 'Project'), h('th', null, 'Status'), h('th', null, 'Commit message'))),
      h('tbody', null, [...rows.values()].map((r) => r.tr)))),
    err,
    h('div', { class: 'dlg-acts' },
      h('button', { type: 'button', class: 'btn', onclick: () => finish(null) }, 'Cancel'),
      commitBtn)));
    d.addEventListener('cancel', (e) => (e.preventDefault(), finish(null)));
    d.addEventListener('mousedown', (e) => e.target === d && finish(null));
    document.body.append(d);
    d.showModal();
    write(names, false);
    rows.values().next().value?.ta.focus();
  });
}
/** The ticked projects an operation would actually change: the same ones the button's count shows. */
const NEEDS = { pull: 'behind', push: 'ahead', commit: 'changed' };
/** `list` is the projects to act on (Update all); by default, the ticked ones. */
export async function bulkOp(op, list) {
  let names = list ? [...list] : [...PS.sel];
  if (!names.length || PS.busy) return;
  const key = NEEDS[op];
  if (key) {
    const rows = new Map(statusRows().map((x) => [x.name, x]));
    names = names.filter((n) => rows.get(n)?.[key]);
    if (!names.length) return toast(op === 'pull' ? 'Nothing to pull in the selection as of the last fetch. Fetch first to check the remotes.' : op === 'push' ? 'No unpushed commits in the selection.' : 'No uncommitted changes in the selection.');
  }
  let message;
  let messages;
  const many = `${names.length} project${names.length === 1 ? '' : 's'}${PS.computer ? ` on ${PS.computer}` : ''}`;
  if (op === 'commit') {
    messages = await commitDialog(names, many);
    if (!messages) return;
  } else if (op !== 'fetch') {
    const text = {
      pull: { title: `Pull ${many}?`, message: 'Each project is brought up to date with its remote, fast-forward only.', note: 'A project that would need a merge is left as it is and reported in its row.', confirmLabel: 'Pull' },
      push: { title: `Push ${many}?`, message: 'Each project’s unpushed commits are sent to its remote.', note: 'Never forces. A project the remote has moved ahead of is refused and reported in its row.', confirmLabel: 'Push' },
      sync: { title: `Sync ${many}?`, message: 'Each project is fetched, its local commits are put on top of the remote’s when both moved, and what is ahead is pushed.', note: `Never forces.${PS.fix ? ' Local commits that conflict are saved on a branch and a task is queued to reapply them.' : ' A conflict leaves the project as it was.'}`, confirmLabel: 'Sync' },
      all: { title: `Update all ${many}?`, message: 'Each project: uncommitted changes are committed (nothing that looks like a secret), the remote is fetched, the branch is pulled level with it (your commits go on top), conflicts are fixed, and the result is pushed.', note: 'Never forces. If local commits conflict with the remote, they are saved on a branch, the project matches the remote, and a task is queued to reapply them.', confirmLabel: 'Update all' },
      update: { title: `Update ${many} to the default branch?`,
        message: PS.merge
          ? 'A project on another branch has its uncommitted work committed on that branch, the branch pushed, merged into its default branch and pushed, and then stays on the default branch. Nothing that looks like a secret is committed. Every project is then brought level with its remote.'
          : 'Each project is switched to its default branch and brought level with its remote. Uncommitted changes are saved in a git stash first (never discarded).',
        note: PS.fix ? 'When something conflicts, the local commits are kept on a branch and a task is queued to do the merge.' : 'A conflict leaves the project untouched.', confirmLabel: 'Update' },
    }[op];
    const icon = { pull: 'pull', push: 'push', sync: 'refresh', update: 'merge', all: 'refresh' }[op];
    if (!(await askDialog({ ...text, icon, items: names, itemsLabel: `${OP_ING[op]} ${many}` }))) return;
  }
  PS.busy = op;
  paintStatus();
  try {
    // The runner does the work in the background; pollJob shows each project's step, progress and time left.
    const j = await api('/api/repos/git', { op, repos: names, message, messages, fix: PS.fix, merge: PS.merge, dirty: 'stash', ...(PS.computer ? { computer: PS.computer } : {}) });
    names.forEach((n) => PS.notes.delete(n));
    PS.job = j.job;
    PS.sig = '';
    pollJob();
  } catch (e) {
    toast(e.message, true);
    PS.busy = '';
    paintStatus();
  }
}

// ───────── bulk job progress ─────────
const OP_ING = { fetch: 'Fetching', pull: 'Pulling', push: 'Pushing', commit: 'Committing', sync: 'Syncing', update: 'Updating', all: 'Updating all' };
const jobDone = (r) => r.state === 'done' || r.state === 'failed';
/** Poll the runner's bulk job: repaint the rows when one changes state, otherwise only the numbers. */
export async function pollJob() {
  clearTimeout(PS.jobTimer);
  let j;
  const cp = PS.computer;
  try { j = await api('/api/repos/git/job' + onComputer('?')); } catch { PS.jobTimer = setTimeout(pollJob, 2000); return; }
  if (cp !== PS.computer) return; // switched computers while it was asking
  PS.skew = (j.now ?? Date.now()) - Date.now();
  const job = j.job;
  if (!job || (job.endedAt && !PS.busy)) return; // nothing running that this page started or picked up
  PS.job = job;
  if (job.endedAt) return finishJob(job);
  PS.busy = job.op;
  const sig = job.rows.map((r) => r.state).join();
  if (sig !== PS.sig) { PS.sig = sig; paintStatus(); } else paintJob();
  PS.jobTimer = setTimeout(pollJob, 600);
}
function finishJob(job) {
  let bad = 0;
  for (const r of job.rows) { PS.notes.set(r.name, { ok: !!r.ok, text: `${r.step}${r.startedAt && r.endedAt ? ` (${fmtDur(r.endedAt - r.startedAt)})` : ''}`, op: job.op }); if (!r.ok) bad++; }
  toast(`${OP_LABEL[job.op]}: ${job.rows.length - bad} done${bad ? `, ${bad} could not (see the rows)` : ''}, took ${fmtDur(job.endedAt - job.startedAt)}`, !!bad);
  PS.job = null;
  PS.busy = '';
  PS.sig = '';
  loadStatus(true);
}
const OP_LABEL = { fetch: 'Fetch', pull: 'Pull', push: 'Push', commit: 'Commit', sync: 'Sync', update: 'Update', all: 'Update all' };
const leftText = (ms) => (ms == null ? 'estimating…' : ms < 1000 ? 'almost done' : `about ${fmtDur(ms)} left`);
/** One project's line while a job runs: what it is doing, how far along, time spent and time left. */
export function progBody(r) {
  const now = Date.now() + PS.skew;
  if (r.state === 'queued') return h('span', { class: 'pg-line muted' }, h('span', { class: 'pg-wait' }, ico('active', '', 14)), h('span', { class: 'pg-step' }, 'Waiting for a free slot'), r.etaMs != null ? h('span', { class: 'pg-time' }, `usually takes ${fmtDur(r.etaMs)}`) : null);
  if (jobDone(r)) return h('span', { class: `pg-line ${r.ok ? 'ok' : 'bad'}` }, h('span', { class: 'pg-wait' }, ico(r.ok ? 'check' : 'close', '', 14)), h('span', { class: 'pg-step' }, r.step), r.startedAt && r.endedAt ? h('span', { class: 'pg-time muted' }, `took ${fmtDur(r.endedAt - r.startedAt)}`) : null);
  const pct = r.pct == null ? null : Math.round(r.pct * 100);
  const over = pct == null && r.etaMs === 0; // only a guess from earlier runs, and it has run out
  const line = h('span', { class: 'pg-line' }, spinner(12, 'Working'), h('span', { class: 'pg-step' }, r.step),
    h('span', { class: `bar pg-bar${pct == null ? (over ? ' over' : ' ind') : ''}`, title: over ? 'Taking longer than usual, still working' : pct == null ? 'git gives no numbers for this step' : `${pct}% of this step` }, h('i', { style: over ? overDelay() : pct == null ? '' : `width:${pct}%` })),
    h('span', { class: 'pg-time' }, `${fmtDur(now - (r.startedAt ?? now))} elapsed · ${leftText(r.etaMs)}`));
  // The steps it already went through (sync and update have several), so a long one shows where it is.
  return r.trail?.length ? h('span', null, line, h('span', { class: 'pg-trail muted sm' }, r.trail.map((t) => h('span', null, '✓ ', t)))) : line;
}
/** The strip above the table: how many projects are done, how long it has run and how long is left. */
export function jobBanner(job) {
  const now = Date.now() + PS.skew, n = job.rows.length;
  const fin = job.rows.filter(jobDone).length, bad = job.rows.filter((r) => r.state === 'failed').length, run = job.rows.filter((r) => r.state === 'running');
  const share = (fin + run.reduce((a, r) => a + (r.pct || 0), 0)) / n;
  return h('div', { class: 'pjob', role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'pjob-h' }, spinner(14, OP_ING[job.op]), h('b', null, `${OP_ING[job.op]} ${n} project${n === 1 ? '' : 's'}`),
      h('span', { class: 'muted sm' }, `${fin} of ${n} done${bad ? `, ${bad} failed` : ''} · ${run.length} running · ${fmtDur(now - job.startedAt)} elapsed · ${leftText(job.etaMs)}`)),
    h('div', { class: 'bar' }, h('i', { style: `width:${Math.round(share * 100)}%` })));
}
/** Repaint only the moving parts (banner, progress lines, button label) so clicks are not lost to a full redraw. */
function paintJob() {
  const job = PS.job;
  if (!job || !statusBox?.isConnected) return;
  statusBox.querySelector('.pjob')?.replaceWith(jobBanner(job));
  const by = new Map(job.rows.map((r) => [r.name, r]));
  for (const tr of statusBox.querySelectorAll('tr.p-prog')) { const r = by.get(tr.dataset.name); if (r) tr.lastElementChild.replaceChildren(progBody(r)); }
  const b = statusBox.querySelector(`[data-opbtn="${job.op}"]`);
  if (b) b.textContent = jobBtnLabel(job);
}
export const jobBtnLabel = (job) => `${OP_ING[job.op]} ${job.rows.filter(jobDone).length}/${job.rows.length}…`;
