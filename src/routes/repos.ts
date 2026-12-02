import { branchesView } from '../branches.ts';
import { draftCommitMessage, draftCommitMessages } from '../commitmsg.ts';
import { HttpError, json, type Call, type Route } from '../http.ts';
import { REFRESH_GAP_MS } from '../projects.ts';
import { GIT_OPS, gitJobBusy, gitJobView, moveOrigin, projectDetail, projectOp, startGitJob, type GitOp, type OpResult } from '../projectstatus.ts';
import type { ProjectSwitch, Repo } from '../types.ts';
import { PROJECT_SWITCHES, now, oneLine } from '../util.ts';
import type { ServerCtx } from './context.ts';

// Projects: their details, branches, bulk git operations, commit drafts, switches and GitHub facts.
// The status, details, bulk job and bulk actions can also be asked of another computer (`?computer=` or a `computer`
// field), so one dashboard drives the projects on every computer.
export function repoRoutes(s: ServerCtx): Route[] {
  const { r, store, push, peers, status } = s;
  /** Runs the request on the named computer instead, when there is one; otherwise here. */
  const remote = (here: (c: Call) => unknown) => async (c: Call) => {
    const { res, url, path, body } = c;
    if (c.req.method === 'POST') {
      if (typeof body.computer === 'string' && body.computer) {
        const { computer, ...rest } = body;
        return json(res, 200, await peers.forward(computer, path, rest));
      }
    } else {
      const computer = url.searchParams.get('computer');
      if (computer) {
        const q = new URLSearchParams(url.searchParams);
        q.delete('computer');
        return json(res, 200, await peers.forward(computer, `${path}${q.size ? '?' + q : ''}`));
      }
    }
    return here(c);
  };
  /** Local commits that conflicted were saved on a branch: queue a task that puts them back on top of the remote's code. */
  const reapply = (repo: Repo, out: OpResult) => {
    if (!out.saved) return;
    const { branch, base, commits } = out.saved;
    const files = out.conflicts?.length ? ` The conflicts were in: ${out.conflicts.join(', ')}.` : '';
    const t = r.add({
      repo: repo.name,
      key: `reapply:${repo.name}:${branch}`,
      priority: 2,
      prompt: `Land local work that conflicted with ${base}.

The ${commits} commit${commits === 1 ? '' : 's'} on the local branch "${branch}" are not on ${base} and could not be put on it without conflicts.${files} Look at them with read-only git (git log ${base}..${branch}, git diff ${base}...${branch}) and make the same changes on top of the current code, resolving each conflict so both sides' intent is kept. Do not delete or weaken tests. If a change is already present or no longer applies, leave it out and say so in your report.`,
    });
    if (t) out.detail += ` Task queued to reapply them (${t.id}).`;
    push();
  };
  const repoNamed = (name: string): Repo => {
    const repo = r.repos.find((x) => x.name === name);
    if (!repo) throw new HttpError(404, 'no_project', `no project named "${name}"`);
    return repo;
  };
  /** `repos` in a body: 1 to 100 names, each a known project. */
  const pickRepos = (b: Record<string, unknown>): { names: string[]; picked: Repo[] } => {
    const names = Array.isArray(b.repos) ? b.repos.map(String) : [];
    if (!names.length || names.length > 100) throw new HttpError(400, 'bad_repos', 'repos must be a list of 1 to 100 project names');
    return { names, picked: names.map(repoNamed) };
  };
  return [
    { method: 'GET', path: '/api/repos/detail', handle: remote(async ({ res, url }) => json(res, 200, await projectDetail(repoNamed(url.searchParams.get('name') ?? '')))) },
    {
      method: 'GET',
      path: '/api/branches',
      handle: async ({ res, url }) => {
        const repo = repoNamed(url.searchParams.get('repo') ?? '');
        const limit = Math.min(1000, Math.max(20, Number(url.searchParams.get('limit')) || 200));
        const v = await branchesView(repo, store.state.tasks, r.log.ring, limit);
        json(res, 200, url.searchParams.get('since') === v.sig ? { sig: v.sig, same: true } : v);
      },
    },
    { method: 'GET', path: '/api/repos/git/job', handle: remote(({ res }) => json(res, 200, { job: gitJobView(), now: now() })) },
    {
      method: 'GET',
      path: '/api/repos/status',
      // Answers from the cache at once and reads git again behind it; ?fresh=1 waits for a new read (after an action, or Refresh).
      handle: remote(async ({ res, url }) => json(res, 200, await status.read(url.searchParams.get('fresh') === '1'))),
    },
    {
      method: 'POST',
      path: '/api/repos/order',
      handle: ({ res, body: b }) => {
        const o = b.order;
        if (o !== null && (!Array.isArray(o) || o.some((x) => typeof x !== 'string'))) throw new HttpError(400, 'bad_order', 'order must be a list of project names, top first, or null to go back to A to Z');
        const order = r.setRepoOrder(o ?? []);
        push();
        json(res, 200, { order, repos: r.repos.map((x) => x.name) });
      },
    },
    {
      method: 'POST',
      path: '/api/repos/git',
      handle: remote(({ res, body: b }) => {
        const op = String(b.op ?? '') as GitOp;
        if (!GIT_OPS.includes(op)) throw new HttpError(400, 'bad_op', `op must be one of ${GIT_OPS.join(', ')}`);
        const names = Array.isArray(b.repos) ? b.repos.map(String) : [];
        // One message for every project, or `messages`: each project's own (a project with none is committed only if it has nothing to commit).
        const each = b.messages && typeof b.messages === 'object' && !Array.isArray(b.messages) ? (b.messages as Record<string, unknown>) : null;
        const message: string | Record<string, string> = each ? Object.fromEntries(names.map((n) => [n, String(each[n] ?? b.message ?? '')])) : String(b.message ?? '');
        if (op === 'commit' && !(typeof message === 'string' ? message : Object.values(message).join('')).trim()) throw new HttpError(400, 'bad_message', 'a commit message is required');
        const { picked } = pickRepos(b);
        if (gitJobBusy()) throw new HttpError(409, 'busy', 'a bulk operation is already running, wait for it to finish');
        // update and sync: stash uncommitted changes (or skip the project), save conflicting local commits on a branch
        // and queue a task to reapply them (fix), and land another branch on the default branch first (merge).
        const opts = { dirty: b.dirty === 'skip' ? ('skip' as const) : ('stash' as const), fix: b.fix === true, merge: b.merge === true, onResult: reapply };
        // Runs in the background: the table polls /api/repos/git/job to show each project's step, progress and time left.
        json(res, 202, { op, job: startGitJob(picked, op, message, opts) });
      }),
    },
    {
      method: 'POST',
      path: '/api/repos/commit-message',
      handle: async ({ res, body: b }) => {
        // A draft for the Commit dialog: the model reads what changed and writes the message. Nothing is staged or committed.
        const { picked } = pickRepos(b);
        try {
          json(res, 200, await draftCommitMessage(r.registry, picked, AbortSignal.timeout(45_000)));
        } catch (e) {
          throw new HttpError(502, 'draft_failed', `could not write a message: ${oneLine(String((e as Error).message), 200)}`);
        }
      },
    },
    {
      method: 'POST',
      path: '/api/repos/commit-messages',
      handle: remote(async ({ res, body: b }) => {
        // One draft per project for the Commit dialog, each from that project's own changes. Nothing is staged or committed.
        const { picked } = pickRepos(b);
        try {
          json(res, 200, await draftCommitMessages(r.registry, picked, AbortSignal.timeout(60_000)));
        } catch (e) {
          throw new HttpError(502, 'draft_failed', `could not write the messages: ${oneLine(String((e as Error).message), 200)}`);
        }
      }),
    },
    {
      method: 'POST',
      path: '/api/repos/origin',
      handle: async ({ res, body: b }) => {
        // Follow a repository that was moved to an organization or renamed: origin is pointed at its new address.
        const repo = repoNamed(String(b.repo ?? ''));
        if (gitJobBusy()) throw new HttpError(409, 'busy', 'a bulk operation is already running, wait for it to finish');
        try {
          const moved = await moveOrigin(repo);
          r.log.add('info', `${repo.name}: origin now ${moved.to} (was ${moved.from})`);
          await r.refresh();
          // Optionally bring this clone's unpushed commits along: a plain push of the current branch, never forced.
          // The move is already done if it fails (for example when the new repository is archived).
          const pushed = b.push === true ? await projectOp(r.repos.find((x) => x.name === repo.name) ?? repo, 'push').catch((e) => ({ name: repo.name, ok: false, detail: (e as Error).message })) : null;
          push();
          json(res, 200, { ...moved, ...(pushed ? { push: { ok: pushed.ok, detail: pushed.detail } } : {}) });
        } catch (e) {
          throw new HttpError(409, 'move_failed', (e as Error).message);
        }
      },
    },
    {
      method: 'POST',
      path: '/api/repos/switch',
      handle: ({ res, body: b }) => {
        const name = String(b.repo ?? '');
        const key = String(b.key ?? '') as ProjectSwitch;
        if (!PROJECT_SWITCHES.includes(key)) throw new HttpError(400, 'bad_switch', `switch must be one of ${PROJECT_SWITCHES.join(', ')}`);
        if (typeof b.on !== 'boolean') throw new HttpError(400, 'bad_switch', 'on must be true or false');
        repoNamed(name);
        const switches = r.setProjectSwitch(name, key, b.on);
        push();
        json(res, 200, { repo: name, switches });
      },
    },
    {
      method: 'POST',
      path: '/api/repos/facts',
      handle: ({ res }) => {
        // Read every project's CI, deployment and pull requests again now. A pass already running is joined.
        if (!r.facts.busy && now() - r.facts.lastPassAt < REFRESH_GAP_MS) throw new HttpError(429, 'too_soon', 'the projects were just checked; try again in a few seconds');
        const pass = r.facts.refresh(r.repos);
        push();
        void pass.then(push, () => undefined);
        json(res, 202, { ok: true });
      },
    },
  ];
}
