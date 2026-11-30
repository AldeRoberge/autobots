import { branchesView } from '../branches.ts';
import { draftCommitMessage, draftCommitMessages } from '../commitmsg.ts';
import { HttpError, json, type Route } from '../http.ts';
import { REFRESH_GAP_MS } from '../projects.ts';
import { gitJobBusy, gitJobView, moveOrigin, projectDetail, projectOp, projectStatus, startGitJob, type GitOp } from '../projectstatus.ts';
import type { ProjectSwitch, Repo } from '../types.ts';
import { PROJECT_SWITCHES, now, oneLine } from '../util.ts';
import type { ServerCtx } from './context.ts';

// Projects: their details, branches, bulk git operations, commit drafts, switches and GitHub facts.
export function repoRoutes(s: ServerCtx): Route[] {
  const { r, store, push } = s;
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
    { method: 'GET', path: '/api/repos/detail', handle: async ({ res, url }) => json(res, 200, await projectDetail(repoNamed(url.searchParams.get('name') ?? ''))) },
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
    { method: 'GET', path: '/api/repos/git/job', handle: ({ res }) => json(res, 200, { job: gitJobView(), now: now() }) },
    {
      method: 'GET',
      path: '/api/repos/status',
      handle: async ({ res }) => {
        const list = await Promise.all(r.repos.map((x) => projectStatus(x)));
        json(res, 200, { at: now(), repos: list });
      },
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
      handle: ({ res, body: b }) => {
        const op = String(b.op ?? '') as GitOp;
        if (!['fetch', 'pull', 'push', 'commit'].includes(op)) throw new HttpError(400, 'bad_op', 'op must be fetch, pull, push or commit');
        const names = Array.isArray(b.repos) ? b.repos.map(String) : [];
        // One message for every project, or `messages`: each project's own (a project with none is committed only if it has nothing to commit).
        const each = b.messages && typeof b.messages === 'object' && !Array.isArray(b.messages) ? (b.messages as Record<string, unknown>) : null;
        const message: string | Record<string, string> = each ? Object.fromEntries(names.map((n) => [n, String(each[n] ?? b.message ?? '')])) : String(b.message ?? '');
        if (op === 'commit' && !(typeof message === 'string' ? message : Object.values(message).join('')).trim()) throw new HttpError(400, 'bad_message', 'a commit message is required');
        const { picked } = pickRepos(b);
        if (gitJobBusy()) throw new HttpError(409, 'busy', 'a bulk operation is already running, wait for it to finish');
        // Runs in the background: the table polls /api/repos/git/job to show each project's step, progress and time left.
        json(res, 202, { op, job: startGitJob(picked, op, message) });
      },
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
      handle: async ({ res, body: b }) => {
        // One draft per project for the Commit dialog, each from that project's own changes. Nothing is staged or committed.
        const { picked } = pickRepos(b);
        try {
          json(res, 200, await draftCommitMessages(r.registry, picked, AbortSignal.timeout(60_000)));
        } catch (e) {
          throw new HttpError(502, 'draft_failed', `could not write the messages: ${oneLine(String((e as Error).message), 200)}`);
        }
      },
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
