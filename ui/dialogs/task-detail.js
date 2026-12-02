// @ts-check
import { api } from '../lib/api.js';
import { copyText } from '../lib/clipboard.js';
import { h, relabel } from '../lib/dom.js';
import { openTask } from '../panels/drawer.js';
import { S, STATUS } from '../state.js';

function timeline(task) {
  const attempt = task.attempts.at(-1);
  const finished = ['delivered', 'blocked', 'cancelled'].includes(task.status);
  const end = { delivered: 'Completed', blocked: 'Failed', cancelled: 'Cancelled' }[task.status] || 'Completed / Failed';
  const steps = [
    ['Queued', task.status === 'queued', null],
    ['Running', task.status === 'running', attempt?.startedAt],
    [end, finished, finished ? (task.status === 'delivered' || task.status === 'cancelled' ? task.updated : attempt?.endedAt ?? task.updated) : null],
  ];
  return steps.map(([label, current, at]) => h('li', { 'aria-current': current ? 'step' : null },
    label, at ? h('small', null, new Date(at).toLocaleString()) : null));
}

export function openTaskDetail(initial, row) {
  const id = initial.id;
  const path = `/api/tasks/${encodeURIComponent(id)}`;
  const readOnly = S.hosted;
  const dialog = h('dialog', { class: 'dlg task-detail', 'aria-labelledby': 'task-detail-title' });
  const prompt = h('pre', { class: 'task-detail-prompt' });
  const status = h('p', { class: 'meta' });
  const steps = h('ol', { class: 'task-detail-steps' });
  const notice = h('p', { class: 'meta', role: 'status' }, 'Loading task details…');
  const logs = h('pre', { class: 'log mono task-detail-logs', tabindex: '0', 'aria-label': 'Task logs' });
  const follow = h('input', { type: 'checkbox', checked: true });
  follow.onchange = () => { if (follow.checked) logs.scrollTop = logs.scrollHeight; };
  let task = initial;
  let logText = '';
  let timer = 0;
  let retrying = false;
  let retryVersion = 0;

  const retry = h('button', { class: 'btn', type: 'button', disabled: true, onclick: async () => {
    retrying = retry.disabled = true;
    try {
      await api(`${path}/retry`, {});
      retryVersion++;
      if (dialog.open) notice.textContent = 'Queued again.';
    } catch (e) {
      if (dialog.open) {
        retry.disabled = !task.retryable;
        notice.textContent = e.message;
      }
    } finally {
      retrying = false;
    }
  } }, 'Retry');
  const download = h('button', { class: 'btn', type: 'button', disabled: true, onclick: () => {
    const { prompt, retryable, ...result } = task;
    const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2) + '\n'], { type: 'application/json' }));
    h('a', { href: url, download: `${id}-result.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } }, 'Download result');
  const copy = h('button', { class: 'btn', type: 'button', onclick: async () => {
    relabel(copy, await copyText(`autobots logs ${id}`) ? 'Copied CLI command' : 'Copy failed');
  } }, 'Copy CLI command');
  const close = h('button', { class: 'btn', type: 'button', autofocus: true, onclick: () => dialog.close() }, 'Close');
  dialog.append(
    h('div', { class: 'dlg-head' }, h('h3', { id: 'task-detail-title' }, initial.title), h('span', { class: 'grow' }), close),
    h('p', { class: 'meta' }, h('span', { class: 'mono' }, id), h('span', null, initial.repo)),
    h('h4', null, 'Prompt'), prompt,
    h('h4', null, 'Status timeline'), status, steps,
    h('div', { class: 'dlg-head' }, h('h4', null, 'Logs'), h('label', null, follow, ' Auto-scroll')),
    logs, notice,
    h('div', { class: 'dlg-acts' }, retry, download, copy,
      readOnly ? null : h('button', { class: 'btn', type: 'button', onclick: () => { dialog.close(); openTask(id); } }, 'Open task panel')),
  );
  dialog.addEventListener('close', () => {
    clearTimeout(timer);
    dialog.remove();
    const target = row.isConnected ? row : document.querySelector(`.row[data-task="${CSS.escape(id)}"][tabindex]`);
    target?.focus({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();

  function showTask() {
    prompt.textContent = task.prompt || 'No prompt available.';
    status.textContent = STATUS[task.status] || task.status;
    steps.replaceChildren(...timeline(task));
  }
  showTask();
  if (readOnly) {
    notice.textContent = 'Open the dashboard on the owning computer to view logs and download the result.';
    return;
  }

  async function refresh() {
    const version = retryVersion;
    try {
      const detail = await api(`${path}/log?full=1`);
      if (!dialog.open || version !== retryVersion) return;
      task = detail.task;
      showTask();
      retry.disabled = retrying || !task.retryable;
      download.disabled = !['delivered', 'blocked', 'cancelled'].includes(task.status);
      const text = detail.logs.filter((entry) => entry.text).map(({ attempt, text }) =>
        `Attempt ${attempt}\n${text.replace(/\x01\d+\x02|\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')}`).join('\n\n') || 'No output yet.';
      if (text !== logText) {
        const scrollTop = logs.scrollTop;
        logs.textContent = logText = text;
        logs.scrollTop = follow.checked ? logs.scrollHeight : scrollTop;
      }
      notice.textContent = '';
    } catch (e) {
      if (dialog.open) notice.textContent = `Could not load task details (${e.message}). Retrying…`;
    } finally {
      if (dialog.open) timer = setTimeout(refresh, 2000);
    }
  }
  void refresh();
}
