import { withCoAuthor } from './coauthor.ts';
import { gitRaw } from './git.ts';
import type { Repo, Task } from './types.ts';
import { run, tail, which } from './util.ts';

// "Open PR" for work that is waiting on a branch: pushes that branch and runs `gh pr create`. Only ever on a click.

/** Why this task cannot get a pull request, or null when it can. */
export function noPrReason(repo: Repo | undefined, task: Task, gh: boolean): string | null {
  const a = task.attempts.at(-1);
  if (!repo) return `${task.repo} is no longer on disk`;
  if (task.merged) return 'this task is already merged';
  if (a?.prUrl) return 'this task already has a pull request';
  if (task.status !== 'delivered' || !a?.branch) return 'this task has no delivered branch';
  if (!repo.hasOrigin) return 'this project has no origin remote';
  if (!gh) return 'install the GitHub CLI (gh) to open pull requests, or copy the text instead';
  return null;
}

/**
 * The PR body always carries the task marker: autobots recognises the task by it. It also credits autobots as a
 * co-author, so a squash merge on GitHub that takes its message from the PR description keeps the credit.
 */
export function prBody(body: string, taskId: string): string {
  const marker = `Autobots-Task: ${taskId}`;
  return withCoAuthor(body.includes(marker) ? body : `${body.trim()}\n\n${marker}`.trim());
}

export async function openPr(repo: Repo, task: Task, title: string, body: string): Promise<{ url: string }> {
  const branch = task.attempts.at(-1)!.branch!;
  const push = await gitRaw(repo.path, ['push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`]);
  // A task delivered as a PR branch was pushed already and may have no local copy: gh says so below if it is really missing.
  if (push.code !== 0 && !/src refspec .* does not match/i.test(push.out)) throw new Error(`could not push ${branch}: ${tail(push.out, 300)}`);
  const r = await run(which('gh') ?? 'gh', ['pr', 'create', '--base', repo.defaultBranch, '--head', branch, '--title', title.slice(0, 200), '--body', prBody(body, task.id)], { cwd: repo.path, timeoutMs: 60_000 });
  const url = r.stdout.trim().split('\n').pop() ?? '';
  if (r.code !== 0 || !/^https:\/\//.test(url)) throw new Error(`gh pr create failed: ${tail(r.out, 300)}`);
  return { url };
}
