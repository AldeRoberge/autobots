import { run, tail, which } from './util.ts';
import type { Repo } from './types.ts';

export interface Workflow {
  workflow: string;
  runId: number;
  conclusion: string;
  url: string;
}

/** Newest finished run per workflow on the default branch, via `gh`. null when gh is missing or fails. */
export async function ciStatus(repo: Repo): Promise<Workflow[] | null> {
  if (!repo.github || !which('gh')) return null;
  const r = await run('gh', ['run', 'list', '--branch', repo.defaultBranch, '--limit', '30', '--json', 'databaseId,conclusion,status,workflowName,url'], { cwd: repo.path, timeoutMs: 30_000 });
  if (r.code !== 0) return null;
  try {
    const runs = JSON.parse(r.stdout) as { databaseId: number; conclusion: string; status: string; workflowName: string; url: string }[];
    const seen = new Map<string, Workflow>();
    for (const x of runs) {
      if (x.status !== 'completed' || seen.has(x.workflowName)) continue;
      seen.set(x.workflowName, { workflow: x.workflowName, runId: x.databaseId, conclusion: x.conclusion, url: x.url });
    }
    return [...seen.values()];
  } catch {
    return null;
  }
}

export async function failedLog(repo: Repo, runId: number): Promise<string> {
  const r = await run('gh', ['run', 'view', String(runId), '--log-failed'], { cwd: repo.path, timeoutMs: 45_000 });
  return tail(r.out, 6000);
}
