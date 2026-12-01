import type { OpHandle } from './ops.ts';
import type { RunnerHost } from './runner.ts';
import type { Repo } from './types.ts';
import { now, run, tail, which } from './util.ts';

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

const MIN = 60_000;

/**
 * Queue a fix for each workflow failing on the default branch of `repos`, and cancel the fixes still waiting once it is
 * green again. `gh` hears, per repo, whether gh could be read.
 */
export async function scanCi(h: Pick<RunnerHost, 'tasks' | 'set' | 'add'> & Partial<Pick<RunnerHost, 'ops'>>, repos: readonly Repo[], gh: (state: 'ok' | 'missing') => void) {
  if (!repos.length) return;
  const op = h.ops?.start({ kind: 'ci', title: 'Check CI on GitHub', step: 'starting', detail: `${repos.length} project${repos.length === 1 ? '' : 's'}`, root: true });
  try {
    await scanCiIn(h, repos, gh, op);
    op?.end('ok');
  } catch (e) {
    op?.end('failed', String((e as Error)?.message ?? e));
    throw e;
  }
}

async function scanCiIn(h: Pick<RunnerHost, 'tasks' | 'set' | 'add'>, repos: readonly Repo[], gh: (state: 'ok' | 'missing') => void, op?: OpHandle) {
  for (const [i, repo] of repos.entries()) {
    op?.project(repo.name);
    op?.step(`reading the latest workflow runs (${i + 1} of ${repos.length})`);
    const wfs = await ciStatus(repo);
    if (!wfs) {
      gh('missing');
      continue;
    }
    gh('ok');
    for (const w of wfs) {
      // The deploy workflow is watched and fixed by the deploy flow; two fixers for one failure would race.
      if (repo.deploy?.workflow && repo.deploy.workflow.toLowerCase() === w.workflow.toLowerCase()) continue;
      const ref = `ci:${repo.name}:${w.workflow}`;
      const mine = h.tasks().filter((t) => t.sourceRef === ref);
      if (w.conclusion === 'success') {
        for (const t of mine) if (t.status === 'queued' || t.status === 'inbox') h.set(t, (x) => ((x.status = 'cancelled'), (x.note = 'CI is green again')));
        continue;
      }
      if (w.conclusion !== 'failure') continue;
      const openOrRecent = mine.some((t) => ['inbox', 'queued', 'running', 'blocked'].includes(t.status) || now() - t.created < 30 * MIN);
      if (openOrRecent || mine.some((t) => t.key === `${ref}:${w.runId}`)) continue;
      op?.step(`fetching the failed log of "${w.workflow}"`);
      const logText = await failedLog(repo, w.runId);
      h.add({
        repo: repo.name,
        priority: 1,
        source: 'ci',
        sourceRef: ref,
        key: `${ref}:${w.runId}`,
        prompt: `CI workflow "${w.workflow}" is failing on ${repo.defaultBranch}. Fix the cause.\nRun: ${w.url}\n\nFailed log (tail):\n${logText}`,
      });
    }
  }
}
