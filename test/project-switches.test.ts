import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Council, GOALS_OFF, createGoal } from '../src/brain.ts';
import { loadConfig } from '../src/config.ts';
import { Ops } from '../src/ops.ts';
import { builtin } from '../src/providers/builtin.ts';
import { Registry } from '../src/providers/registry.ts';
import { PROJECT_PAUSED, Runner } from '../src/runner.ts';
import { startServer } from '../src/server.ts';
import { removeTemp, settle } from './teardown.ts';
import { Log, Store } from '../src/store.ts';
import type { Idea, Repo, State } from '../src/types.ts';
import { projectOn } from '../src/util.ts';

delete process.env.AUTOBOTS_TOKEN;
type Json = any;

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore', env: ENV });

/** A roots dir holding git repos with one commit each. Each repo has a TODO.md with one open item. */
function makeRoots(base: string, names: string[]) {
  const root = join(base, 'roots');
  for (const n of names) {
    const d = join(root, n);
    mkdirSync(d, { recursive: true });
    git(d, 'init', '-b', 'main');
    writeFileSync(join(d, 'README.md'), `# ${n}\n`);
    writeFileSync(join(d, 'TODO.md'), `- [ ] Add a dark mode to ${n}\n`);
    git(d, 'add', '.');
    git(d, 'commit', '-m', 'init');
  }
  return root;
}

async function boot(base: string, root: string) {
  const keyless = builtin.filter((b) => b.keyless).map((b) => b.id);
  // No engine at all: a queued task must never actually run in these tests.
  const cfg = loadConfig(join(base, 'home'), { roots: [root], disabledProviders: keyless, engines: { order: ['none'], custom: {} } });
  cfg.port = 0;
  const store = new Store(cfg.home);
  const registry = new Registry(cfg.home, cfg.disabledProviders);
  await registry.load();
  const runner = new Runner(cfg, store, new Log(cfg.home), registry);
  store.mutate((s) => void (s.paused = true));
  return runner;
}

describe('projectOn', () => {
  it('is on for every switch until it is set to false', () => {
    assert.equal(projectOn({}, 'alpha', 'ideas'), true);
    assert.equal(projectOn({ projects: {} }, 'alpha', 'ideas'), true);
    assert.equal(projectOn({ projects: { alpha: { goals: false } } }, 'alpha', 'ideas'), true);
    assert.equal(projectOn({ projects: { alpha: { ideas: false } } }, 'alpha', 'ideas'), false);
    assert.equal(projectOn({ projects: { alpha: { ideas: false } } }, 'beta', 'ideas'), true);
  });
});

describe('per-project switches', () => {
  let base: string;
  let root: string;
  let runner: Runner;
  let url: string;
  let close: () => Promise<void>;
  const state = async (): Promise<Json> => (await fetch(url + '/api/state')).json();
  const flip = (body: unknown) => fetch(url + '/api/repos/switch', { method: 'POST', headers: { 'x-autobots': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const onDisk = (): Json => JSON.parse(readFileSync(join(base, 'home', 'state.json'), 'utf8'));

  before(async () => {
    base = mkdtempSync(join(tmpdir(), 'autobots-switch-'));
    root = makeRoots(base, ['alpha', 'beta', 'gamma']);
    runner = await boot(base, root);
    const s = await startServer(runner);
    url = `http://127.0.0.1:${s.port}`;
    close = s.close;
  });
  after(async () => {
    await close();
    await settle(runner);
    removeTemp(base);
  });

  it('starts with every switch on, and stores nothing for them', async () => {
    await runner.refresh();
    const s = await state();
    for (const r of s.repos) assert.deepEqual(r.switches, { ideas: true, goals: true, files: true, ci: true, run: true, merge: true }, r.name);
    runner.store.flush();
    assert.equal(onDisk().projects, undefined);
  });

  it('gives each project its table cells, and checks them again on request', async () => {
    await runner.refresh();
    let s = await state();
    const alpha = s.repos.find((r: Json) => r.name === 'alpha');
    // A local repo: nothing to read from GitHub, so it says so instead of "unknown".
    assert.deepEqual([alpha.view.status.label, alpha.view.ci.label, alpha.view.deploy.label, alpha.view.prs.label], ['local', 'no CI', 'none', '—']);
    assert.deepEqual(s.facts, { at: null, busy: false });
    const post = () => fetch(url + '/api/repos/facts', { method: 'POST', headers: { 'x-autobots': '1', 'content-type': 'application/json' }, body: '{}' });
    const first = await post();
    assert.equal(first.status, 202);
    while (runner.facts.busy) await new Promise((r) => setTimeout(r, 20));
    s = await state();
    assert.equal(typeof s.facts.at, 'number');
    assert.ok(s.repos.every((r: Json) => typeof r.view.fetchedAt === 'number'));
    const again = await post();
    assert.equal(again.status, 429, 'a second check right after the first is refused');
  });

  it('turns a switch off and on, storing only what is off', async () => {
    const res = await flip({ repo: 'beta', key: 'ideas', on: false });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).switches.ideas, false);
    const s = await state();
    assert.equal(s.repos.find((r: Json) => r.name === 'beta').switches.ideas, false);
    assert.equal(s.repos.find((r: Json) => r.name === 'alpha').switches.ideas, true);
    runner.store.flush();
    assert.deepEqual(onDisk().projects, { beta: { ideas: false } });

    await flip({ repo: 'beta', key: 'ideas', on: true });
    runner.store.flush();
    assert.equal(onDisk().projects, undefined, 'a project with everything on leaves no trace');
  });

  it('keeps switches across a restart', async () => {
    await flip({ repo: 'gamma', key: 'goals', on: false });
    await flip({ repo: 'gamma', key: 'ci', on: false });
    runner.store.flush();
    const again = await boot(base, root);
    await again.refresh();
    assert.deepEqual(again.projectSwitches('gamma'), { ideas: true, goals: false, files: true, ci: false, run: true, merge: true });
    assert.deepEqual(again.projectSwitches('alpha'), { ideas: true, goals: true, files: true, ci: true, run: true, merge: true });
    await flip({ repo: 'gamma', key: 'goals', on: true });
    await flip({ repo: 'gamma', key: 'ci', on: true });
  });

  it('rejects unknown switches, bad values and unknown projects', async () => {
    for (const [body, status] of [[{ repo: 'alpha', key: 'nope', on: false }, 400], [{ repo: 'alpha', key: 'ideas', on: 'no' }, 400], [{ repo: 'alpha', key: 'ideas' }, 400], [{ repo: 'zeta', key: 'ideas', on: false }, 404]] as const) {
      const res = await flip(body);
      assert.equal(res.status, status, JSON.stringify(body));
    }
    assert.equal(runner.store.state.projects, undefined);
  });

  it('does not turn task files into tasks while "Task files" is off', async () => {
    const fileTasks = (name: string) => runner.store.state.tasks.filter((t) => t.source === 'file' && t.repo === name).length;
    const before = { alpha: fileTasks('alpha'), beta: fileTasks('beta') };
    await flip({ repo: 'alpha', key: 'files', on: false });
    for (const n of ['alpha', 'beta']) {
      writeFileSync(join(root, n, 'TODO.md'), `- [ ] Add a dark mode to ${n}\n- [ ] Remember the last tab in ${n}\n`);
      git(join(root, n), 'commit', '-am', 'more');
    }
    await runner.refresh();
    assert.equal(fileTasks('alpha'), before.alpha, 'nothing new from alpha');
    assert.equal(fileTasks('beta'), before.beta + 1, 'other projects still pick up their task files');

    await flip({ repo: 'alpha', key: 'files', on: true });
    await runner.refresh();
    assert.equal(fileTasks('alpha'), before.alpha + 1, 'the item is picked up once the switch is back on');
  });

  it('holds queued tasks of a paused project, and lets them go when "Run tasks" is back on', async () => {
    runner.store.mutate((s) => void (s.paused = false));
    try {
      const t = runner.add({ repo: 'gamma', prompt: 'Add a footer' })!;
      await flip({ repo: 'gamma', key: 'run', on: false });
      await runner.tick();
      assert.equal(t.status, 'queued');
      assert.equal(t.phase, PROJECT_PAUSED);
      const s = await state();
      assert.equal(s.tasks.find((x: Json) => x.id === t.id).phase, PROJECT_PAUSED, 'the dashboard says why it waits');

      await flip({ repo: 'gamma', key: 'run', on: true });
      await runner.tick();
      assert.equal(t.status, 'queued', 'no engine is configured in this test, so it waits for one');
      assert.notEqual(t.phase, PROJECT_PAUSED);
      runner.cancel(t);
    } finally {
      runner.store.mutate((s) => void (s.paused = true));
    }
  });
});

/** A fake runner for the scout loop and goal planning: no git, no providers. */
function fakeRunner(names: string[], projects: State['projects'], reply = '{"applies":false,"reason":"not needed"}') {
  const state = { tasks: [], ideas: [], goals: [], scouting: true, paused: false, scoutedAt: {}, projects } as unknown as State;
  const calls: string[] = [];
  const r = {
    store: { state, mutate: (fn: (s: State) => void) => fn(state) },
    ops: new Ops(),
    log: { add: () => {} },
    cfg: { scout: { repoHours: 6, gapMin: 0, maxPerDay: 12, autoQueue: false }, repos: {}, planners: 2 },
    repos: names.map((name) => ({ name, path: '/nonexistent/' + name, defaultBranch: 'main', hasOrigin: false }) as unknown as Repo),
    add: () => ({ id: 'task1' }),
    registry: {
      unavailable: () => null,
      chat: async (msgs: { content: string }[]) => {
        calls.push(msgs[1]!.content);
        return { message: { content: reply }, provider: 'fake' };
      },
    },
  } as unknown as Runner;
  return { r, state, calls };
}

describe('scouts and "Generate ideas"', () => {
  it('skips projects with idea generation off', async () => {
    const { r } = fakeRunner(['alpha', 'beta'], { alpha: { ideas: false } });
    const council = new Council(r);
    const seen: string[] = [];
    council.scout = async (repo: Repo) => (seen.push(repo.name), null as Idea | null);
    council.maybe();
    await new Promise((res) => setTimeout(res, 0));
    assert.deepEqual(seen, ['beta']);
  });

  it('starts no pass at all when every project has it off, and says why', async () => {
    const { r } = fakeRunner(['alpha', 'beta'], { alpha: { ideas: false }, beta: { ideas: false } });
    const council = new Council(r);
    const seen: string[] = [];
    council.scout = async (repo: Repo) => (seen.push(repo.name), null as Idea | null);
    council.maybe();
    await new Promise((res) => setTimeout(res, 0));
    assert.deepEqual(seen, []);
    assert.equal(council.live().waiting, 'Idea generation is turned off for every project.');
  });

  it('refuses a direct scout of a project with idea generation off, without asking a model', async () => {
    const { r, state, calls } = fakeRunner(['alpha'], { alpha: { ideas: false } });
    const picked = await new Council(r).scout(r.repos[0]!);
    assert.equal(picked, null);
    assert.equal(calls.length, 0);
    assert.equal(state.ideas.length, 0);
  });

  it('still honours scout: false in the config file', async () => {
    const { r } = fakeRunner(['alpha', 'beta'], undefined);
    (r.cfg.repos as Record<string, { scout?: boolean }>).beta = { scout: false };
    const council = new Council(r);
    const seen: string[] = [];
    council.scout = async (repo: Repo) => (seen.push(repo.name), null as Idea | null);
    council.maybe();
    await new Promise((res) => setTimeout(res, 0));
    assert.deepEqual(seen, ['alpha']);
  });
});

describe('goals and the "Goals" switch', () => {
  it('lists a project with goals off as skipped and never plans it', async () => {
    const { r, state, calls } = fakeRunner(['alpha', 'beta'], { beta: { goals: false } });
    const goal = createGoal(r, 'Add a dark mode');
    assert.deepEqual(goal.items.find((i) => i.repo === 'beta'), { repo: 'beta', state: 'skipped', reason: GOALS_OFF });
    for (let i = 0; i < 100 && goal.status === 'planning'; i++) await new Promise((res) => setTimeout(res, 10));
    assert.equal(goal.status, 'active');
    assert.equal(calls.length, 1, 'only alpha was planned');
    assert.equal(goal.items.find((i) => i.repo === 'alpha')!.state, 'skipped');
    assert.equal(goal.items.find((i) => i.repo === 'alpha')!.reason, 'not needed');
    assert.equal(state.goals.length, 1);
  });
});
