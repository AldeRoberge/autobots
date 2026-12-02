// @ts-check
// Browser notifications when a task finishes, fails or needs you. Off until you turn it on in Settings; kept per browser.
const KEY = 'ab-notify';
const SAY = { delivered: 'Task finished', blocked: 'Task is blocked', inbox: 'Task needs your approval' };
/** @type {Map<string, string> | null} */
let seen = null;

export const canNotify = () => typeof Notification !== 'undefined';
export function notifyOn() {
  try { return canNotify() && localStorage.getItem(KEY) === 'on' && Notification.permission === 'granted'; } catch { return false; }
}
/** Turn notifications on (asking the browser's permission) or off. Resolves to what they are now. @param {boolean} on */
export async function setNotify(on) {
  const granted = on && canNotify() && (await Notification.requestPermission()) === 'granted';
  try { localStorage.setItem(KEY, granted ? 'on' : 'off'); } catch {}
  return granted;
}
/** Call with every new state. The first call only learns where things stand. @param {{ id: string, repo: string, title: string, status: string }[]} tasks */
export function watchTasks(tasks) {
  if (!tasks) return;
  if (seen && notifyOn()) {
    for (const t of tasks) {
      const say = SAY[t.status];
      if (!say || seen.get(t.id) === t.status) continue;
      try {
        const n = new Notification(say, { body: `${t.repo}: ${t.title}`, tag: t.id, icon: 'favicon.svg' });
        n.onclick = () => { focus(); location.hash = `#tasks/${encodeURIComponent(t.id)}`; n.close(); };
      } catch { /* Android browsers only allow notifications from a service worker */ }
    }
  }
  seen = new Map(tasks.map((t) => [t.id, t.status]));
}
