import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FactsCollector,
  ciFromRuns,
  deployFromDeployment,
  deployFromRuns,
  deployFromTasks,
  errorFromLog,
  failedJob,
  isDeployRun,
  newestDeploy,
  packageVersion,
  parseFirstTag,
  parsePulls,
  parseRelease,
  parseRuns,
  pickAnnotation,
  projectView,
  type GhResult,
  type ProjectFacts,
} from '../src/projects.ts';
import type { Repo, Task } from '../src/types.ts';

const T = Date.parse('2026-11-20T12:00:00Z');
const iso = (minAgo: number) => new Date(T - minAgo * 60_000).toISOString();

/** One workflow run as GitHub's REST API returns it. */
function ghRun(id: number, name: string, status: string, conclusion: string | null, minAgo: number, path = `.github/workflows/${name.toLowerCase()}.yml`) {
  return { id, name, path, status, conclusion, html_url: `https://github.com/o/r/actions/runs/${id}`, updated_at: iso(minAgo), run_started_at: iso(minAgo + 3), display_title: `commit ${id}` };
}

describe('parseRuns', () => {
  it('reads runs newest first and skips malformed ones', () => {
    const runs = parseRuns({
      workflow_runs: [ghRun(1, 'CI', 'completed', 'success', 60), ghRun(2, 'CI', 'completed', 'failure', 10), { id: 3 }, { id: 4, status: 'completed', html_url: 'http://insecure' }, null],
    });
    assert.deepEqual(runs.map((r) => r.id), [2, 1]);
    assert.equal(runs[0]!.name, 'CI');
    assert.equal(runs[0]!.at, T - 10 * 60_000);
    assert.equal(runs[0]!.title, 'commit 2');
  });
  it('is empty for anything that is not a runs listing (Actions off, 404 body)', () => {
    assert.deepEqual(parseRuns(null), []);
    assert.deepEqual(parseRuns({ message: 'Not Found' }), []);
    assert.deepEqual(parseRuns([1, 2]), []);
  });
});

describe('isDeployRun', () => {
  it('matches deploy-like names and files, and the configured workflow', () => {
    assert.equal(isDeployRun({ name: 'Deploy to Pages', path: '.github/workflows/pages.yml' }), true);
    assert.equal(isDeployRun({ name: 'pages build and deployment', path: 'dynamic/pages/pages-build-deployment' }), true);
    assert.equal(isDeployRun({ name: 'Release', path: '.github/workflows/release.yml' }), true);
    assert.equal(isDeployRun({ name: 'CI', path: '.github/workflows/ci.yml' }), false);
    assert.equal(isDeployRun({ name: 'Ship it', path: '.github/workflows/ship.yml' }, 'ship.yml'), true);
    assert.equal(isDeployRun({ name: 'Ship it', path: '.github/workflows/ship.yml' }, 'Ship it'), true);
  });
});

describe('ciFromRuns', () => {
  it('passes when the latest run of every workflow passed, even if an older one failed', () => {
    const ci = ciFromRuns(parseRuns({ workflow_runs: [ghRun(3, 'CI', 'completed', 'success', 5), ghRun(2, 'CI', 'completed', 'failure', 50), ghRun(1, 'Lint', 'completed', 'success', 70)] }));
    assert.equal(ci?.state, 'passing');
    assert.deepEqual(ci?.workflows.map((w) => `${w.name}:${w.conclusion}`), ['CI:success', 'Lint:success']);
  });
  it('fails when any workflow last failed, and names that run', () => {
    const ci = ciFromRuns(parseRuns({ workflow_runs: [ghRun(3, 'CI', 'completed', 'success', 5), ghRun(2, 'Lint', 'completed', 'timed_out', 50)] }));
    assert.equal(ci?.state, 'failing');
    assert.equal(ci?.failing?.workflow, 'Lint');
    assert.equal(ci?.failing?.runId, 2);
    assert.equal(ci?.failing?.url, 'https://github.com/o/r/actions/runs/2');
  });
  it('leaves deploy workflows to the deploy column', () => {
    assert.equal(ciFromRuns(parseRuns({ workflow_runs: [ghRun(1, 'Deploy', 'completed', 'failure', 5)] })), null);
    const ci = ciFromRuns(parseRuns({ workflow_runs: [ghRun(2, 'Deploy', 'completed', 'failure', 5), ghRun(1, 'CI', 'completed', 'success', 9)] }));
    assert.equal(ci?.state, 'passing');
  });
  it('is running when a run is in progress and nothing finished has failed', () => {
    const ci = ciFromRuns(parseRuns({ workflow_runs: [ghRun(2, 'CI', 'in_progress', null, 1), ghRun(1, 'CI', 'completed', 'success', 60)] }));
    assert.equal(ci?.state, 'running');
    assert.equal(ci?.running, 1);
  });
  it('ignores cancelled and skipped runs, and is null with no runs at all', () => {
    const ci = ciFromRuns(parseRuns({ workflow_runs: [ghRun(2, 'CI', 'completed', 'cancelled', 1), ghRun(1, 'CI', 'completed', 'failure', 60)] }));
    assert.equal(ci?.state, 'failing');
    assert.equal(ciFromRuns([]), null);
  });
});

describe('deployments', () => {
  it('takes the newest finished deploy run, skipping cancelled ones', () => {
    const d = deployFromRuns(parseRuns({ workflow_runs: [ghRun(3, 'Deploy', 'completed', 'cancelled', 1), ghRun(2, 'Deploy', 'completed', 'failure', 30), ghRun(1, 'Deploy', 'completed', 'success', 90)] }));
    assert.deepEqual(d, { state: 'failed', at: T - 30 * 60_000, name: 'Deploy', source: 'workflow', url: 'https://github.com/o/r/actions/runs/2', reason: 'ended failure' });
  });
  it('reports a deploy run in progress as running', () => {
    assert.equal(deployFromRuns(parseRuns({ workflow_runs: [ghRun(2, 'Release', 'in_progress', null, 1)] }))?.state, 'running');
    assert.equal(deployFromRuns(parseRuns({ workflow_runs: [ghRun(1, 'CI', 'completed', 'success', 1)] })), null);
  });
  it('reads a GitHub deployment and its newest status', () => {
    const list = [{ id: 7, environment: 'production', created_at: iso(100) }];
    assert.deepEqual(deployFromDeployment(list, [{ state: 'success', created_at: iso(95), target_url: 'https://example.com/log' }]), { state: 'succeeded', at: T - 95 * 60_000, name: 'production', source: 'deployment', url: 'https://example.com/log' });
    assert.equal(deployFromDeployment(list, [{ state: 'error', created_at: iso(95), description: 'build broke' }])?.reason, 'build broke');
    assert.equal(deployFromDeployment(list, [])?.state, 'running');
    assert.equal(deployFromDeployment([], []), null);
    assert.equal(deployFromDeployment(list, [{ state: 'inactive', created_at: iso(1) }]), null);
  });
  it('reads the newest deploy autobots ran, ignoring superseded ones and other projects', () => {
    const tasks = [
      { repo: 'a', title: 'x', deploy: { state: 'succeeded', commit: 'aaaaaaaaaa', queuedAt: 1, endedAt: 100 } },
      { repo: 'a', title: 'y', deploy: { state: 'failed', commit: 'bbbbbbbbbb', queuedAt: 2, endedAt: 200, reason: 'health check failed', url: 'https://github.com/run' } },
      { repo: 'a', title: 'z', deploy: { state: 'superseded', commit: 'cccccccccc', queuedAt: 300 } },
      { repo: 'b', title: 'w', deploy: { state: 'running', commit: 'dddddddddd', queuedAt: 400 } },
      { repo: 'a', title: 'v' },
    ] as Pick<Task, 'repo' | 'deploy' | 'title'>[];
    assert.deepEqual(deployFromTasks(tasks, 'a'), { state: 'failed', at: 200, name: 'autobots deploy of bbbbbbb', source: 'autobots', url: 'https://github.com/run', reason: 'health check failed' });
    assert.equal(deployFromTasks(tasks, 'b')?.state, 'running');
    assert.equal(deployFromTasks(tasks, 'c'), null);
  });
  it('newestDeploy prefers a running deploy, then the newest', () => {
    const old = { state: 'succeeded' as const, at: 1, name: 'a', source: 'workflow' as const };
    const fresh = { state: 'failed' as const, at: 5, name: 'b', source: 'autobots' as const };
    const live = { state: 'running' as const, at: 2, name: 'c', source: 'deployment' as const };
    assert.equal(newestDeploy(old, fresh)?.name, 'b');
    assert.equal(newestDeploy(old, fresh, live)?.name, 'c');
    assert.equal(newestDeploy(null, undefined), null);
  });
});

describe('CI error details', () => {
  it('finds the first failed job and step', () => {
    const jobs = { jobs: [{ id: 1, name: 'lint', conclusion: 'success', steps: [] }, { id: 2, name: 'test', conclusion: 'failure', steps: [{ name: 'Checkout', conclusion: 'success' }, { name: 'Run npm test', conclusion: 'failure' }] }] };
    assert.deepEqual(failedJob(jobs), { jobId: 2, job: 'test', step: 'Run npm test' });
    assert.equal(failedJob({ jobs: [] }), null);
    assert.equal(failedJob('nope'), null);
  });
  it('prefers an annotation that says what broke over "exit code 1"', () => {
    const anns = [
      { annotation_level: 'failure', message: 'Process completed with exit code 2.', path: '.github' },
      { annotation_level: 'warning', message: 'Node 16 is deprecated', path: '.github' },
      { annotation_level: 'failure', message: "Type 'string' is not assignable to type 'number'.", path: 'src/a.ts', start_line: 12 },
    ];
    assert.equal(pickAnnotation(anns), "src/a.ts:12: Type 'string' is not assignable to type 'number'.");
    assert.equal(pickAnnotation([anns[0]]), null);
  });
  it('picks the most telling line from a failed log', () => {
    const log = [
      'test\tRun npm test\t2026-11-20T12:00:01.000Z > node --test',
      'test\tRun npm test\t2026-11-20T12:00:02.000Z ok 1 - parses',
      'test\tRun npm test\t2026-11-20T12:00:03.000Z not ok 2 - maps the deploy column',
      'test\tRun npm test\t2026-11-20T12:00:03.100Z   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal',
      'test\tRun npm test\t2026-11-20T12:00:04.000Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    assert.equal(errorFromLog(log), 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal');
    assert.equal(errorFromLog('check\tTypecheck\t2026-11-20T12:00:01Z src/x.ts(3,7): error TS2322: Type mismatch.\ncheck\tTypecheck\t2026-11-20T12:00:02Z ##[error]Process completed with exit code 2.'), 'src/x.ts(3,7): error TS2322: Type mismatch.');
    assert.equal(errorFromLog('a\tb\t2026-11-20T12:00:01Z ##[error]Process completed with exit code 1.'), null);
    assert.equal(errorFromLog(''), null);
  });
});

describe('version and pull requests', () => {
  it('reads a release, a tag and package.json', () => {
    assert.equal(parseRelease({ tag_name: 'v2.1.0' }), 'v2.1.0');
    assert.equal(parseRelease({ message: 'Not Found' }), null);
    assert.equal(parseFirstTag([{ name: 'v0.3.0' }, { name: 'v0.2.0' }]), 'v0.3.0');
    assert.equal(parseFirstTag([]), null);
    assert.equal(packageVersion('{"name":"x","version":"1.4.2"}'), '1.4.2');
    assert.equal(packageVersion('{"name":"x"}'), null);
    assert.equal(packageVersion('not json'), null);
  });
  it('reads open pull requests, newest first', () => {
    const pulls = parsePulls([
      { number: 4, title: 'Old', html_url: 'https://github.com/o/r/pull/4', draft: false, user: { login: 'ann' }, updated_at: iso(500) },
      { number: 5, title: 'New', html_url: 'https://github.com/o/r/pull/5', draft: true, user: { login: 'bob' }, updated_at: iso(5) },
      { number: 6, html_url: 'javascript:alert(1)' },
    ]);
    assert.deepEqual(pulls.map((p) => [p.number, p.draft, p.author]), [[5, true, 'bob'], [4, false, 'ann']]);
  });
});

// ───────────── what the table shows ─────────────

const gh = { name: 'site', github: true, remote: 'o/site', defaultBranch: 'main' };
const local = { name: 'notes', github: false, defaultBranch: 'main' };
const facts = (over: Partial<ProjectFacts> = {}): ProjectFacts => ({ fetchedAt: T, ci: null, deploy: null, pulls: [], version: null, pushedAt: T - 60_000, ...over });

describe('projectView', () => {
  it('shows a failing workflow with its error line, a link to the run, and makes the project fail', () => {
    const v = projectView({
      repo: gh,
      local: null,
      facts: facts({
        ci: { state: 'failing', running: 0, workflows: [{ name: 'CI', conclusion: 'failure', url: 'https://github.com/o/site/actions/runs/9', at: T }], failing: { workflow: 'CI', runId: 9, url: 'https://github.com/o/site/actions/runs/9', at: T, title: 'Fix it', error: { job: 'test', step: 'Run npm test', message: 'not ok 2 - adds' } } },
      }),
    });
    assert.equal(v.ci.label, 'failing');
    assert.equal(v.ci.tone, 'bad');
    assert.equal(v.ci.detail, 'not ok 2 - adds');
    assert.equal(v.ci.url, 'https://github.com/o/site/actions/runs/9');
    assert.match(v.ci.tip, /Failed in test › Run npm test/);
    assert.equal(v.status.label, 'failing');
    assert.match(v.status.tip, /CI failing: CI/);
  });
  it('falls back to the failed job and step when no error line was read', () => {
    const v = projectView({ repo: gh, local: null, facts: facts({ ci: { state: 'failing', running: 0, workflows: [], failing: { workflow: 'CI', runId: 9, url: 'https://x.test/9', at: T, title: '', error: { job: 'build', step: 'Compile' } } } }) });
    assert.equal(v.ci.detail, 'build › Compile failed');
    const bare = projectView({ repo: gh, local: null, facts: facts({ ci: { state: 'failing', running: 0, workflows: [], failing: { workflow: 'CI', runId: 9, url: 'https://x.test/9', at: T, title: '' } } }) });
    assert.equal(bare.ci.detail, 'CI failed');
  });
  it('is healthy when CI passes and the last deploy succeeded', () => {
    const v = projectView({
      repo: gh,
      local: null,
      facts: facts({ ci: { state: 'passing', running: 0, workflows: [{ name: 'CI', conclusion: 'success', url: 'https://x.test/1', at: T }] }, deploy: { state: 'succeeded', at: T, name: 'Deploy', source: 'workflow', url: 'https://x.test/2' }, version: { value: 'v1.2.0', from: 'release' } }),
    });
    assert.deepEqual([v.status.label, v.ci.label, v.deploy.label, v.deploy.detail, v.deploy.url], ['healthy', 'passing', 'deployed', 'Deploy', 'https://x.test/2']);
    assert.equal(v.version, 'v1.2.0');
    assert.equal(v.pushedAt, T - 60_000);
  });
  it('fails the project on a failed deploy or an offline site, even when CI passes', () => {
    const passing = { state: 'passing' as const, running: 0, workflows: [{ name: 'CI', conclusion: 'success', url: 'https://x.test/1', at: T }] };
    const deployFailed = projectView({ repo: gh, local: null, facts: facts({ ci: passing, deploy: { state: 'failed', at: T, name: 'Deploy', source: 'workflow', reason: 'ended failure' } }) });
    assert.equal(deployFailed.status.label, 'failing');
    assert.equal(deployFailed.deploy.label, 'failed');
    assert.match(deployFailed.deploy.tip, /Reason: ended failure/);
    const offline = projectView({ repo: gh, local: null, facts: facts({ ci: passing, health: { state: 'offline', url: 'https://site.test/', detail: 'HTTP 503', at: T } }) });
    assert.equal(offline.status.label, 'offline');
    assert.match(offline.status.tip, /site offline \(HTTP 503\)/);
  });
  it("uses autobots' own deploy when it is newer than GitHub's", () => {
    const v = projectView({ repo: gh, local: { state: 'running', at: T, name: 'autobots deploy of abc1234', source: 'autobots' }, facts: facts({ deploy: { state: 'succeeded', at: T - 1e6, name: 'Deploy', source: 'workflow' } }) });
    assert.equal(v.deploy.label, 'deploying');
    assert.equal(v.deploy.detail, 'autobots deploy');
    assert.equal(v.status.label, 'deploying');
  });
  it('counts open pull requests and drafts, and links to them', () => {
    const pr = (n: number, draft: boolean) => ({ number: n, title: `PR ${n}`, url: `https://github.com/o/site/pull/${n}`, draft, author: 'ann', at: T });
    const v = projectView({ repo: gh, local: null, facts: facts({ pulls: [pr(1, false), pr(2, true)] }) });
    assert.deepEqual([v.prs.label, v.prs.count, v.prs.detail, v.prs.url], ['2', 2, '1 draft', 'https://github.com/o/site/pulls']);
    assert.match(v.prs.tip, /#2 PR 2 \(draft\) by ann/);
    const none = projectView({ repo: gh, local: null, facts: facts() });
    assert.deepEqual([none.prs.label, none.prs.count, none.prs.tone], ['0', 0, 'muted']);
  });
  it('says "no CI" and "none" when GitHub was read and there is nothing, not "unknown"', () => {
    const v = projectView({ repo: gh, local: null, facts: facts() });
    assert.equal(v.ci.label, 'no CI');
    assert.equal(v.deploy.label, 'none');
    assert.equal(v.status.label, 'quiet');
  });
  it('says "unknown", with the reason, only for what could not be read', () => {
    const partial = projectView({ repo: gh, local: null, facts: { fetchedAt: T, error: 'GitHub rate limit reached; facts resume on a later pass.', pulls: [] } });
    assert.equal(partial.ci.label, 'unknown');
    assert.match(partial.ci.tip, /rate limit/);
    assert.equal(partial.deploy.label, 'unknown');
    assert.equal(partial.prs.label, '0');
    assert.equal(partial.status.label, 'unknown');
    const noGh = projectView({ repo: gh, local: null, facts: undefined, ghProblem: 'gh is not installed' });
    assert.deepEqual([noGh.ci.label, noGh.deploy.label, noGh.prs.label, noGh.status.label], ['unknown', 'unknown', 'unknown', 'unknown']);
    assert.match(noGh.ci.tip, /gh is not installed/);
  });
  it('says "checking" before the first pass has read GitHub', () => {
    const v = projectView({ repo: gh, local: null, facts: undefined });
    assert.deepEqual([v.ci.label, v.deploy.label, v.prs.label, v.status.label], ['checking', 'checking', 'checking', 'checking']);
    assert.equal(v.fetchedAt, undefined);
  });
  it('shows a local-only project as local, with its autobots deploy when it has one', () => {
    const v = projectView({ repo: local, local: null, facts: { fetchedAt: T, version: { value: '0.2.0', from: 'package.json' } } });
    assert.deepEqual([v.status.label, v.ci.label, v.deploy.label, v.prs.label, v.prs.count, v.version], ['local', 'no CI', 'none', '—', null, '0.2.0']);
    const deployed = projectView({ repo: local, local: { state: 'succeeded', at: T, name: 'autobots deploy of abc', source: 'autobots' }, facts: undefined });
    assert.equal(deployed.deploy.label, 'deployed');
    assert.equal(deployed.status.label, 'healthy');
  });
});

// ───────────── collection with a fake gh ─────────────

const repo = (over: Partial<Repo> = {}): Repo => ({ name: 'site', path: '/nowhere', defaultBranch: 'main', hasOrigin: true, remote: 'o/site', github: true, deliver: 'merge', ci: true, ...over });
const ok = (body: unknown): GhResult => ({ code: 0, stdout: JSON.stringify(body), out: '' });
const fail = (msg: string): GhResult => ({ code: 1, stdout: '', out: msg });

/** A fake `gh`: answers by the first matching path prefix and records every call. */
function fakeGh(routes: [RegExp, GhResult | (() => GhResult)][]) {
  const calls: string[] = [];
  const exec = async (args: string[]): Promise<GhResult> => {
    const key = args[0] === 'api' ? args.at(-1)! : args.join(' ');
    calls.push(key);
    for (const [re, r] of routes) if (re.test(key)) return typeof r === 'function' ? r() : r;
    return fail('gh: Not Found (HTTP 404)');
  };
  return { exec, calls };
}

describe('FactsCollector', () => {
  const routes = (): [RegExp, GhResult | (() => GhResult)][] => [
    [/^repos\/o\/site$/, ok({ pushed_at: iso(30), html_url: 'https://github.com/o/site' })],
    [/actions\/runs\?branch=main/, ok({ workflow_runs: [ghRun(9, 'CI', 'completed', 'failure', 10), ghRun(8, 'Deploy', 'completed', 'success', 40)] })],
    [/actions\/runs\/9\/jobs/, ok({ jobs: [{ id: 77, name: 'test', conclusion: 'failure', steps: [{ name: 'Run npm test', conclusion: 'failure' }] }] })],
    [/check-runs\/77\/annotations/, ok([{ annotation_level: 'failure', message: 'Process completed with exit code 1.' }])],
    [/^run view 9 --log-failed/, ok('')],
    [/pulls\?state=open/, ok([{ number: 3, title: 'Add thing', html_url: 'https://github.com/o/site/pull/3', draft: false, user: { login: 'ann' }, updated_at: iso(2) }])],
    [/releases\/latest/, fail('gh: Not Found (HTTP 404)')],
    [/tags\?per_page=1/, ok([{ name: 'v0.4.0' }])],
  ];

  it('reads CI with its error, the deploy, pull requests and version, and reads a failed run only once', async () => {
    const g = fakeGh(routes());
    g.exec = ((orig) => async (args: string[]) => (args[0] === 'run' ? { code: 0, stdout: 'test\tRun npm test\t2026-11-20T12:00:00Z not ok 1 - works\n', out: '' } : orig(args)))(g.exec);
    let changes = 0;
    const c = new FactsCollector({ gh: g.exec, hasGh: () => true, now: () => T, localPackage: async () => null });
    c.on('change', () => changes++);
    await c.refresh([repo()]);
    const f = c.get('site')!;
    assert.equal(f.error, undefined);
    assert.equal(f.ci?.state, 'failing');
    assert.deepEqual(f.ci?.failing?.error, { job: 'test', step: 'Run npm test', message: 'not ok 1 - works' });
    assert.equal(f.deploy?.state, 'succeeded');
    assert.equal(f.deploy?.name, 'Deploy');
    assert.deepEqual(f.pulls?.map((p) => p.number), [3]);
    assert.deepEqual(f.version, { value: 'v0.4.0', from: 'tag' });
    assert.equal(f.pushedAt, T - 30 * 60_000);
    assert.equal(changes, 1);
    assert.equal(c.lastPassAt, T);

    const before = g.calls.length;
    await c.refresh([repo()]);
    const second = g.calls.slice(before);
    assert.ok(!second.some((k) => /jobs|annotations|log-failed/.test(k)), `the failed run's details are read once: ${second.join(', ')}`);
    assert.ok(!second.some((k) => /releases|tags/.test(k)), 'the version is not read again within 30 minutes');
    assert.deepEqual(c.get('site')!.ci?.failing?.error?.message, 'not ok 1 - works');
  });

  it('falls back to the GitHub deployments API when no deploy workflow ran', async () => {
    const r = routes(); // the routes above win: the first match answers
    const g = fakeGh([
      [/actions\/runs\?branch=main/, ok({ workflow_runs: [ghRun(1, 'CI', 'completed', 'success', 10)] })],
      [/deployments\?per_page=1/, ok([{ id: 5, environment: 'production', created_at: iso(60) }])],
      [/deployments\/5\/statuses/, ok([{ state: 'failure', created_at: iso(55), description: 'boom' }])],
      ...r,
    ]);
    const c = new FactsCollector({ gh: g.exec, hasGh: () => true, now: () => T, localPackage: async () => null });
    await c.refresh([repo()]);
    assert.deepEqual(c.get('site')!.deploy, { state: 'failed', at: T - 55 * 60_000, name: 'production', source: 'deployment', reason: 'boom' });
    assert.equal(c.get('site')!.ci?.state, 'passing');
  });

  it('keeps the last values and says why when GitHub stops answering, and stops calling it once rate-limited', async () => {
    let limited = false;
    const g = fakeGh(routes().map(([re, r]) => [re, () => (limited ? fail('gh: API rate limit exceeded for user (HTTP 403)') : typeof r === 'function' ? r() : r)]));
    const c = new FactsCollector({ gh: g.exec, hasGh: () => true, now: () => T, localPackage: async () => null, concurrency: 1 });
    await c.refresh([repo(), repo({ name: 'other', remote: 'o/other' })]);
    limited = true;
    const before = g.calls.length;
    await c.refresh([repo(), repo({ name: 'other', remote: 'o/other' })]);
    const f = c.get('site')!;
    assert.match(f.error ?? '', /rate limit/);
    assert.equal(f.ci?.state, 'failing', 'the last known CI stays');
    assert.match(c.get('other')!.error ?? '', /rate limit/);
    assert.equal(g.calls.length - before, 1, 'after the first rate-limit answer, no more GitHub calls this pass');
  });

  it('reads nothing from GitHub without gh, and the version of a local project from package.json', async () => {
    const g = fakeGh([]);
    const c = new FactsCollector({ gh: g.exec, hasGh: () => false, now: () => T, localPackage: async () => '{"version":"3.0.1"}' });
    await c.refresh([repo(), repo({ name: 'notes', github: false, remote: undefined, hasOrigin: false })]);
    assert.equal(g.calls.length, 0);
    assert.match(c.get('site')!.error ?? '', /not installed/);
    assert.match(c.ghProblem() ?? '', /gh auth login/);
    assert.deepEqual(c.get('notes')!.version, { value: '3.0.1', from: 'package.json' });
    assert.equal(c.get('notes')!.error, undefined);
  });

  it('checks the health URL of a project that deploys', async () => {
    const c = new FactsCollector({
      gh: fakeGh([]).exec,
      hasGh: () => true,
      now: () => T,
      localPackage: async () => null,
      fetch: (async (url: string) => new Response('down', { status: url.includes('bad') ? 503 : 200 })) as typeof fetch,
    });
    const dep = (healthUrl: string) => ({ healthUrl, timeoutMs: 1, maxFixes: 0 });
    await c.refresh([repo({ name: 'up', github: false, remote: undefined, deploy: dep('https://up.test/') }), repo({ name: 'down', github: false, remote: undefined, deploy: dep('https://bad.test/') })]);
    assert.deepEqual(c.get('up')!.health, { state: 'online', url: 'https://up.test/', detail: 'HTTP 200', at: T });
    assert.equal(c.get('down')!.health?.state, 'offline');
    assert.equal(projectView({ repo: { name: 'down', github: false, defaultBranch: 'main' }, local: null, facts: c.get('down') }).status.label, 'offline');
  });

  it('forgets projects that are gone and joins a pass already running', async () => {
    const g = fakeGh(routes());
    const c = new FactsCollector({ gh: g.exec, hasGh: () => true, now: () => T, localPackage: async () => null });
    const a = c.refresh([repo()]);
    const b = c.refresh([repo()]);
    assert.equal(a, b);
    assert.equal(c.busy, true);
    await a;
    assert.equal(c.busy, false);
    await c.refresh([]);
    assert.equal(c.get('site'), undefined);
  });
});
