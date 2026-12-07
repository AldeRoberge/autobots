import { readFileSync } from 'node:fs';

// Time saved (ported from vvd-ai-proxy /api/savings): a fast model estimates how many minutes a competent person would
// have needed for each answered request. An estimate, not a measurement; the dashboard says so.

export interface SavingRecord {
  atMs: number;
  app: string;
  minutes: number;
}

/** The minutes in a model's reply: "12", "about 12 minutes", "1,5 heure". Null when there is no number. Capped at 10 h. */
export function parseMinutes(text: string): number | null {
  const m = /(\d+(?:[.,]\d+)?)\s*(hours?|heures?|h\b|min(?:ute)?s?)?/i.exec(text);
  if (!m) return null;
  let v = Number(m[1]!.replace(',', '.'));
  if (/^h/i.test(m[2] ?? '')) v *= 60;
  return Math.min(Math.max(v, 0), 600);
}

/** The saved records of the file (one JSON per line). Bad lines are skipped. */
export function readSavings(file: string): SavingRecord[] {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: SavingRecord[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as SavingRecord;
      if (typeof r.atMs === 'number' && typeof r.minutes === 'number') out.push({ atMs: r.atMs, app: String(r.app ?? '?'), minutes: r.minutes });
    } catch {
      /* skip */
    }
  }
  return out;
}

/**
 * Asks a model how many minutes a competent person would have needed for the task, given the answer. Null when no model
 * answers with a number. The task and answer text are sent to that model, as the gateway already does for the answer.
 */
export async function estimateMinutes(chat: (messages: { role: string; content: string }[]) => Promise<{ message: { content?: string | null } }>, task: string, answer: string): Promise<number | null> {
  const out = await chat([
    { role: 'system', content: 'You estimate how many minutes a competent person would need to do a task by hand. Reply with one number of minutes and nothing else.' },
    { role: 'user', content: `Task:\n${task.slice(0, 2000)}\n\nAI answer:\n${answer.slice(0, 2000)}` },
  ]);
  return parseMinutes(out.message.content ?? '');
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Totals since `sinceMs`, per app and per UTC day, at an hourly rate. */
export function summarizeSavings(records: SavingRecord[], sinceMs: number, rateUsdPerHour: number) {
  const rows = records.filter((r) => r.atMs >= sinceMs);
  const minutes = rows.reduce((a, r) => a + r.minutes, 0);
  const apps = new Map<string, { requests: number; minutes: number }>();
  const days = new Map<string, number>();
  for (const r of rows) {
    const a = apps.get(r.app) ?? { requests: 0, minutes: 0 };
    a.requests++;
    a.minutes += r.minutes;
    apps.set(r.app, a);
    const day = new Date(r.atMs).toISOString().slice(0, 10);
    days.set(day, (days.get(day) ?? 0) + r.minutes);
  }
  return {
    estimated_requests: rows.length,
    human_minutes: round(minutes),
    human_hours: round(minutes / 60, 3),
    rate_usd_per_hour: rateUsdPerHour,
    human_cost_usd: round((minutes / 60) * rateUsdPerHour),
    by_app: [...apps].map(([app, a]) => ({ app, requests: a.requests, human_minutes: round(a.minutes), human_cost_usd: round((a.minutes / 60) * rateUsdPerHour) })).sort((x, y) => y.human_minutes - x.human_minutes),
    by_day: [...days].map(([day, m]) => ({ day, human_minutes: round(m) })).sort((x, y) => x.day.localeCompare(y.day)),
    note: 'Estimates from a fast model: an order of magnitude, not a measurement.',
  };
}
