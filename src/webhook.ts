import type { Status, Task } from './types.ts';

// Optional webhook (config `notifyWebhook`, env AUTOBOTS_NOTIFY_WEBHOOK): one POST when a task finishes, fails or waits for you.
// Off unless a URL is set. Only the task's id, project, title and status are sent, never the request text, code or keys.

const WORTH_TELLING: Partial<Record<Status, string>> = { delivered: 'finished', blocked: 'is blocked', inbox: 'needs your approval' };

export interface TaskNews {
  event: 'task';
  id: string;
  repo: string;
  title: string;
  status: Status;
  /** One line, so chat webhooks that only show a text field read well. */
  text: string;
}

/** Remembers each task's status and returns what changed since the last call. The first call only learns: a restart tells nothing. */
export function statusWatcher(): (tasks: Task[]) => TaskNews[] {
  let seen: Map<string, Status> | null = null;
  return (tasks) => {
    const news: TaskNews[] = [];
    for (const t of tasks) {
      const say = WORTH_TELLING[t.status];
      if (seen && say && seen.get(t.id) !== t.status) news.push({ event: 'task', id: t.id, repo: t.repo, title: t.title, status: t.status, text: `${t.repo}: "${t.title}" ${say}` });
    }
    seen = new Map(tasks.map((t) => [t.id, t.status]));
    return news;
  };
}

export const webhookUrl = (v: unknown): string => (typeof v === 'string' && /^https?:\/\/\S+$/i.test(v.trim()) ? v.trim() : '');

/** Best effort: a webhook that is down never affects the runner. */
export async function postNews(url: string, news: TaskNews, onError: (message: string) => void = () => {}): Promise<void> {
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(news), signal: AbortSignal.timeout(10_000) });
    if (!r.ok) onError(`the notification webhook answered ${r.status}`);
  } catch (e) {
    onError(`the notification webhook could not be reached (${(e as Error).message})`);
  }
}
