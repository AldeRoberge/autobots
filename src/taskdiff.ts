// The change a task delivered, read from its branch: the diff against the default branch, per file, for review
// and for drafting a pull request. Read-only: nothing is checked out, committed or pushed.

import { gitRaw } from './git.ts';
import type { Repo, Task } from './types.ts';

/** Patch text kept per file, and across all files. Past these, the stats are still counted but the text is left out. */
const PER_FILE_CHARS = 40_000;
const TOTAL_CHARS = 300_000;

export interface DiffFile {
  path: string;
  /** Binary files have no patch text. */
  status: 'added' | 'deleted' | 'modified' | 'binary';
  additions: number;
  deletions: number;
  /** The hunks only (from the first @@ on), cut to the size cap. Empty for binary files and files left out for the total cap. */
  patch: string;
  /** The patch was cut, or left out, for the size cap. */
  truncated: boolean;
}

export interface TaskDiff {
  /** The branch the change is on, or null when there is no branch to read. */
  branch: string | null;
  /** The ref the branch is compared with, or null. */
  base: string | null;
  files: DiffFile[];
  additions: number;
  deletions: number;
  /** Some patch text was left out for the size cap. */
  truncated: boolean;
  /** Why there is no diff, in plain words, when there are no files. */
  reason?: string;
}

/** Split `git diff` output into one record per file. Pure, so it can be tested without a repository. */
export function parseUnifiedDiff(text: string, perFileChars = PER_FILE_CHARS): DiffFile[] {
  const files: DiffFile[] = [];
  for (const chunk of text.split(/^(?=diff --git )/m)) {
    if (!chunk.startsWith('diff --git ')) continue;
    const lines = chunk.replace(/\n$/, '').split('\n');
    const head = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(lines[0]!);
    const path = head?.[2] ?? lines[0]!.slice('diff --git '.length);
    let status: DiffFile['status'] = 'modified';
    let additions = 0;
    let deletions = 0;
    let hunkAt = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (hunkAt < 0 && line.startsWith('@@')) hunkAt = i;
      if (hunkAt < 0) {
        if (line.startsWith('new file mode')) status = 'added';
        else if (line.startsWith('deleted file mode')) status = 'deleted';
        else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) status = 'binary';
        continue;
      }
      if (line.startsWith('+')) additions++;
      else if (line.startsWith('-')) deletions++;
    }
    let patch = hunkAt >= 0 && status !== 'binary' ? lines.slice(hunkAt).join('\n') : '';
    let truncated = false;
    if (patch.length > perFileChars) {
      patch = patch.slice(0, perFileChars).replace(/\n[^\n]*$/, '');
      truncated = true;
    }
    files.push({ path, status, additions, deletions, patch, truncated });
  }
  return files;
}

/** Keep patch text within the total cap, in file order. The stats of a file left out stay in place. */
function capTotal(files: DiffFile[]): DiffFile[] {
  let used = 0;
  for (const f of files) {
    if (f.patch && used + f.patch.length > TOTAL_CHARS) {
      f.patch = '';
      f.truncated = true;
    }
    used += f.patch.length;
  }
  return files;
}

const empty = (branch: string | null, base: string | null, reason: string): TaskDiff => ({ branch, base, files: [], additions: 0, deletions: 0, truncated: false, reason });

/** The branch autobots left a task's change on: the last attempt's branch, else the one named by the task id. */
export function taskBranchName(task: Task): string {
  return task.attempts.at(-1)?.branch ?? `autobots/${task.id}`;
}

/**
 * The raw `git diff` of a task's branch against the default branch (three dots: from where they split).
 * `ok: false` carries the reason when there is nothing to compare, such as a branch already merged and deleted.
 */
export async function branchDiffText(repo: Repo, task: Task): Promise<{ ok: true; branch: string; base: string; text: string } | { ok: false; branch: string | null; reason: string }> {
  const branch = taskBranchName(task);
  const local = (await gitRaw(repo.path, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).code === 0;
  const remote = !local && (await gitRaw(repo.path, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`])).code === 0;
  if (!local && !remote) return { ok: false, branch: null, reason: `the branch ${branch} is gone, so there is no change to show (it was merged, or never made)` };
  const headRef = local ? `refs/heads/${branch}` : `refs/remotes/origin/${branch}`;
  const originRef = `refs/remotes/origin/${repo.defaultBranch}`;
  const baseRef = repo.hasOrigin && (await gitRaw(repo.path, ['rev-parse', '--verify', '-q', originRef])).code === 0 ? originRef : `refs/heads/${repo.defaultBranch}`;
  if ((await gitRaw(repo.path, ['rev-parse', '--verify', '-q', baseRef])).code !== 0) return { ok: false, branch, reason: `${repo.defaultBranch} is not on disk, so the change cannot be compared` };
  const base = baseRef.replace(/^refs\/(heads|remotes)\//, '');
  const r = await gitRaw(repo.path, ['diff', `${baseRef}...${headRef}`, '--no-color', '--no-ext-diff', '--no-renames'], 60_000);
  if (r.code !== 0) return { ok: false, branch, reason: `git could not compare ${branch} with ${base}` };
  return { ok: true, branch, base, text: r.stdout };
}

/** Per-file diff of a task's change. A missing project or branch gives an empty result with a reason, not an error. */
export async function taskDiff(repo: Repo | undefined, task: Task): Promise<TaskDiff> {
  if (!repo) return empty(null, null, `${task.repo} is no longer on disk`);
  const d = await branchDiffText(repo, task);
  if (!d.ok) return empty(d.branch, null, d.reason);
  const files = capTotal(parseUnifiedDiff(d.text));
  const out: TaskDiff = {
    branch: d.branch,
    base: d.base,
    files,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    truncated: files.some((f) => f.truncated),
  };
  if (!files.length) out.reason = `${d.branch} has no changes against ${d.base}`;
  return out;
}
