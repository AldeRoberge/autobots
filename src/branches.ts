import { createHash } from 'node:crypto';
import { gitRaw } from './git.ts';
import type { Activity, Repo, Task } from './types.ts';

/**
 * The Branches tab: a GitKraken-style graph of one project's branches, with autobots' merges live (merging now,
 * waiting, conflict, merged). Read only: git log, for-each-ref and cherry, nothing that changes a repository.
 * The page asks again every 2 seconds with the `sig` it has; an unchanged project costs one for-each-ref.
 */

export interface GitCommit {
  sha: string;
  parents: string[];
  subject: string;
  author: string;
  at: number;
  /** Ref names pointing at this commit, e.g. "main", "origin/main", "autobots/ab12cd34". */
  refs: string[];
}
export interface GraphNode extends GitCommit {
  short: string;
  row: number;
  lane: number;
  merge: boolean;
}
export interface GraphEdge {
  fromRow: number;
  fromLane: number;
  toRow: number;
  toLane: number;
  /** Second and later parents of a merge: the line bends right below the merge. */
  second: boolean;
}
export interface BranchGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  lanes: number;
}

/** Fields in the order `git log --format=GIT_LOG_FORMAT` writes them. Fields never contain \x1f or \x1e. */
export const GIT_LOG_FORMAT = '%H%x1f%P%x1f%an%x1f%ct%x1f%D%x1f%s%x1e';

export function parseGitLog(text: string): GitCommit[] {
  const out: GitCommit[] = [];
  for (const rec of text.split('\x1e')) {
    const f = rec.replace(/^[\r\n]+/, '').split('\x1f');
    if (f.length < 6 || !/^[0-9a-f]{7,64}$/.test(f[0]!)) continue;
    const refs = f[4]!
      .split(',')
      .map((r) => r.trim().replace(/^HEAD -> /, '').replace(/^tag: /, ''))
      .filter((r) => r && r !== 'HEAD' && !r.endsWith('/HEAD'));
    out.push({ sha: f[0]!, parents: f[1]!.split(' ').filter(Boolean), author: f[2]!, at: Number(f[3]) * 1000 || 0, refs, subject: f.slice(5).join('\x1f').trim() });
  }
  return out;
}

/**
 * A row and a lane per commit (given newest first, children before parents). `mainSha` seeds lane 0, so the default
 * branch's first-parent line is the straight left-most line. A lane is reused once its line ends.
 */
export function layoutGraph(commits: readonly GitCommit[], mainSha?: string): BranchGraph {
  const known = new Set(commits.map((c) => c.sha));
  const active: (string | null)[] = [];
  if (mainSha && known.has(mainSha)) active[0] = mainSha;
  const nodes: GraphNode[] = [];
  const laneOf = new Map<string, number>();
  const rowOf = new Map<string, number>();
  const free = () => {
    const i = active.indexOf(null);
    if (i >= 0) return i;
    active.push(null);
    return active.length - 1;
  };
  commits.forEach((c, row) => {
    let lane = active.indexOf(c.sha);
    if (lane < 0) lane = free();
    active.forEach((s, i) => {
      if (s === c.sha && i !== lane) active[i] = null;
    });
    active[lane] = null;
    c.parents.filter((p) => known.has(p)).forEach((p, k) => {
      const waiting = active.indexOf(p);
      // The parent is already waited for further right: take that line over, so the older line stays on the left.
      if (waiting >= 0 && k === 0 && waiting > lane) {
        active[waiting] = null;
        active[lane] = p;
        return;
      }
      if (waiting >= 0) return;
      if (k === 0) active[lane] = p;
      else active[free()] = p;
    });
    laneOf.set(c.sha, lane);
    rowOf.set(c.sha, row);
    nodes.push({ ...c, short: c.sha.slice(0, 7), row, lane, merge: c.parents.length > 1 });
  });
  const edges: GraphEdge[] = [];
  for (const n of nodes) {
    n.parents.forEach((p, k) => {
      if (rowOf.has(p)) edges.push({ fromRow: n.row, fromLane: n.lane, toRow: rowOf.get(p)!, toLane: laneOf.get(p)!, second: k > 0 });
    });
  }
  return { nodes, edges, lanes: Math.max(1, ...nodes.map((n) => n.lane + 1)) };
}

export type BranchState = 'default' | 'merged' | 'open' | 'conflict' | 'merging';
export interface BranchInfo {
  name: string;
  /** "autobots" for branches the runner made. */
  kind: 'default' | 'autobots' | 'other';
  sha: string;
  state: BranchState;
  /** Commits not yet on the default branch (rebased copies count as merged). */
  ahead: number;
  at: number;
  subject: string;
  taskId?: string;
  detail?: string;
}
export interface BranchesView {
  sig: string;
  generatedAt: number;
  repo: { name: string; defaultBranch: string };
  graph: BranchGraph;
  branches: BranchInfo[];
  events: Activity[];
  merging: { branch: string; taskId: string; phase: string } | null;
}

export function branchState(input: { ahead: number; merging: boolean; conflict: boolean }): BranchState {
  if (input.merging) return 'merging';
  if (input.ahead === 0) return 'merged';
  return input.conflict ? 'conflict' : 'open';
}

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16);
const out = async (cwd: string, args: string[]) => {
  const r = await gitRaw(cwd, args, 60_000);
  return r.code === 0 ? r.stdout : null;
};
const cache = new Map<string, BranchesView>();
/** Commits a branch has that main lacks, by "branch sha|main sha": each answer costs a git process. */
const aheadCache = new Map<string, number>();

async function pool<T, R>(items: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const res: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      res[i] = await fn(items[i]!);
    }
  }));
  return res;
}

/** True while a task is merging or delivering its branch. */
const mergingPhase = (t: Task) => t.status === 'running' && !!t.phase && /^(merging|rebasing|pushing|opening a pull request|delivering)/i.test(t.phase);

export async function branchesView(repo: Repo, tasks: readonly Task[], activity: readonly Activity[], limit = 200): Promise<BranchesView> {
  const refsText = (await out(repo.path, ['for-each-ref', '--format=%(refname)%1f%(objectname)%1f%(committerdate:unix)%1f%(subject)', 'refs/heads', 'refs/remotes'])) ?? '';
  const mine = tasks.filter((t) => t.repo === repo.name);
  const ids = new Set(mine.map((t) => t.id));
  const events = activity.filter((a) => a.task && ids.has(a.task)).slice(-40).reverse();
  const now = mine.find(mergingPhase);
  const conflicts = new Map(mine.filter((t) => t.attempts.at(-1)?.outcome === 'conflict' && t.status !== 'delivered').map((t) => [`autobots/${t.id}`, t]));
  const sig = sha1(JSON.stringify([refsText, now?.id, now?.phase, [...conflicts.keys()], events[0]?.t ?? 0, limit]));
  const key = `${repo.path}|${limit}`;
  const hit = cache.get(key);
  if (hit && hit.sig === sig) return hit;

  const defaultRef = repo.hasOrigin ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
  const mainSha = (await out(repo.path, ['rev-parse', '--verify', '-q', `${defaultRef}^{commit}`]))?.trim() || undefined;
  const log = (await out(repo.path, ['log', '--branches', '--remotes', '--topo-order', `--max-count=${limit}`, `--format=${GIT_LOG_FORMAT}`])) ?? '';
  const graph = layoutGraph(parseGitLog(log), mainSha);

  const byBranch = new Map(mine.map((t) => [`autobots/${t.id}`, t]));
  for (const t of mine) for (const a of t.attempts) if (a.branch) byBranch.set(a.branch, t);
  const wanted: { ref: string; name: string; sha: string; at: number; subject: string; isDefault: boolean; kind: BranchInfo['kind'] }[] = [];
  for (const line of refsText.split('\n')) {
    const [ref, sha, ct, subject] = line.split('\x1f');
    if (!ref || !sha) continue;
    const name = ref.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, '');
    if ((ref.startsWith('refs/remotes/') && name !== defaultRef) || name.endsWith('/HEAD')) continue;
    const isDefault = name === defaultRef;
    const kind = isDefault ? 'default' : name.startsWith('autobots/') ? 'autobots' : 'other';
    if (kind === 'other' && name === repo.defaultBranch && repo.hasOrigin) continue; // the local copy of the default branch
    wanted.push({ ref, name, sha, at: Number(ct) * 1000 || 0, subject: subject ?? '', isDefault, kind });
  }
  const aheads = await pool(wanted, 8, async (w) => {
    if (w.isDefault || !mainSha) return 0;
    const k = `${w.sha}|${mainSha}`;
    const known = aheadCache.get(k);
    if (known !== undefined) return known;
    // `git cherry` marks a commit "-" when an equivalent one is already upstream, so rebased copies count as merged.
    const cherry = await out(repo.path, ['cherry', defaultRef, w.ref]);
    const n = cherry === null ? 0 : cherry.split('\n').filter((l) => l.startsWith('+')).length;
    if (aheadCache.size > 5000) aheadCache.clear();
    aheadCache.set(k, n);
    return n;
  });
  const branches: BranchInfo[] = wanted.map((w, i) => {
    const ahead = aheads[i]!;
    const task = byBranch.get(w.name);
    const conflict = conflicts.get(w.name);
    return {
      name: w.name,
      kind: w.kind,
      sha: w.sha,
      state: w.isDefault ? 'default' : branchState({ ahead, merging: !!now && byBranch.get(w.name)?.id === now.id, conflict: !!conflict }),
      ahead,
      at: w.at,
      subject: task?.title ?? w.subject,
      ...(task ? { taskId: task.id } : {}),
      ...(conflict ? { detail: conflict.attempts.at(-1)?.reason ?? 'rebase conflict' } : {}),
    };
  });
  branches.sort((a, b) => Number(b.kind === 'default') - Number(a.kind === 'default') || b.at - a.at);
  const view: BranchesView = {
    sig,
    generatedAt: Date.now(),
    repo: { name: repo.name, defaultBranch: repo.defaultBranch },
    graph,
    branches,
    events,
    merging: now ? { branch: `autobots/${now.id}`, taskId: now.id, phase: now.phase! } : null,
  };
  cache.set(key, view);
  return view;
}
