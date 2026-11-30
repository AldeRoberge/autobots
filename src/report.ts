import type { AccountSnapshot } from './accounts.ts';
import type { Trend } from './history.ts';
import type { SpendReport } from './spend.ts';
import type { Task } from './types.ts';

// What the read-only CLI commands print, from the running server's /api/state. Pure, so it is easy to test.

export interface CliState {
  tasks: Task[];
  repos: { name: string; defaultBranch: string; deliver: string; open: number; hasOrigin: boolean }[];
  accounts: AccountSnapshot[];
  trends: Trend[];
  spend: SpendReport;
  providers: { id: string; health: { status: string; lastError?: { kind: string } } }[];
}

const when = (ms: number) => new Date(ms).toLocaleString();

export function describeRepos(s: CliState): string[] {
  if (!s.repos.length) return ['No repos found. Check "roots" in data/config.json.'];
  return s.repos.map((r) => `${r.name.padEnd(30)} ${r.defaultBranch.padEnd(10)} ${r.deliver.padEnd(7)} ${r.open} open${r.hasOrigin ? '' : '  (no origin)'}`);
}

export function describeRuns(s: CliState, n: number): string[] {
  const runs = s.tasks.flatMap((t) => t.attempts.map((a) => ({ t, a }))).sort((x, y) => y.a.startedAt - x.a.startedAt).slice(0, n);
  if (!runs.length) return ['No runs yet.'];
  return runs.map(({ t, a }) => `${when(a.startedAt).padEnd(23)} ${(a.outcome ?? 'running').padEnd(13)} ${a.engine.padEnd(10)} ${t.repo.padEnd(20)} ${a.files === undefined ? '' : `${a.files} file(s)  `}${t.title}`);
}

export function describeWhy(s: CliState, id: string): string[] {
  const found = s.tasks.filter((t) => t.id.startsWith(id));
  if (found.length !== 1) return [found.length ? `"${id}" matches ${found.length} tasks: give more characters.` : `No task matches "${id}".`];
  const t = found[0]!;
  const out = [`${t.title}  [${t.status}]  ${t.repo}`];
  if (t.note) out.push(t.note);
  if (!t.attempts.length) out.push('No attempts yet.');
  for (const a of t.attempts) {
    out.push(`attempt ${a.n} with ${a.engine}, ${when(a.startedAt)}: ${a.outcome ?? 'running'}${a.reason ? ` - ${a.reason}` : ''}`);
    if (a.failedCheck) out.push(`  failed check: ${a.failedCheck}`);
    if (a.detail) out.push(`  ${a.detail.trim().split('\n').slice(-5).join('\n  ')}`);
  }
  return out;
}

export function describeSpend(s: CliState): string[] {
  const out = s.spend.lines.map((l) => `${l.label.padEnd(24)} $${l.spentUsd.toFixed(2)}  (${l.source}, ${when(l.fetchedAt)})`);
  for (const b of s.spend.budgets) out.push(`cap ${b.key.padEnd(20)} ${b.spentUsd === null ? 'spend unknown' : `$${b.spentUsd.toFixed(2)}`} of $${b.limitUsd}  ${b.state}`);
  return out.length ? out : ['No spend figures or caps. Add caps on the Providers tab, and spendUsd in data/manual.json.'];
}

export function describeUsage(s: CliState): string[] {
  if (!s.accounts.length) return ['No AI accounts found. Sign in with the claude or codex CLI, or run: autobots signin claude'];
  const out: string[] = [];
  for (const a of s.accounts) {
    out.push(`${a.label}  (${a.provider}, source: ${a.source}${a.fetchedAt ? `, ${when(a.fetchedAt)}` : ''})${a.error ? `  ${a.error}` : ''}`);
    for (const w of a.windows) {
      const t = s.trends.find((x) => x.account === a.id && x.window === w.label);
      const est = t?.limitAt ? `  estimate: full around ${when(t.limitAt)}` : '';
      out.push(`  ${w.label.padEnd(16)} ${w.usedPercent === null ? '?' : `${w.usedPercent}%`}${est}`);
    }
  }
  return out;
}

export function describeProviders(s: CliState): string[] {
  return s.providers.map((p) => `${p.id.padEnd(14)} ${p.health.status}${p.health.lastError ? ` (${p.health.lastError.kind})` : ''}`);
}
