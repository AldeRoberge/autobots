import assert from 'node:assert/strict';
import { request } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Ops, RECENT_CAP } from '../src/ops.ts';
import { startServer } from '../src/server.ts';
import { DEMO_FILES, cleanup, harness, makeRepo, sandbox, type Harness, type Sandbox } from './kit.ts';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(what: string, ok: () => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

// The Activity page lists exactly what is in flight: what it is, its project, when it started and its step.
describe('ops: the live list of operations', () => {
  it('lists an operation from start to end, with its project, start time and current step', () => {
    const ops = new Ops();
    let changes = 0;
    ops.on('change', () => changes++);
    const t0 = Date.now();
    const op = ops.start({ kind: 'ci', title: 'Check CI on GitHub', project: 'chess', step: 'reading the latest workflow runs' });
    const [live] = ops.list();
    assert.equal(ops.list().length, 1);
    assert.equal(live!.kind, 'ci');
    assert.equal(live!.title, 'Check CI on GitHub');
    assert.equal(live!.project, 'chess');
    assert.equal(live!.step, 'reading the latest workflow runs');
    assert.equal(live!.depth, 0);
    assert.ok(live!.startedAt >= t0 && live!.startedAt <= Date.now());

    op.step('fetching the failed log of "test"');
    op.project('Hexalt');
    assert.equal(ops.list()[0]!.step, 'fetching the failed log of "test"');
    assert.equal(ops.list()[0]!.project, 'Hexalt');
    op.step('fetching the failed log of "test"'); // unchanged: no extra push
    assert.equal(changes, 3);

    op.end('failed', 'gh is not signed in');
    op.end('ok'); // a second end does nothing
    assert.deepEqual(ops.list(), []);
    const [done] = ops.recent();
    assert.equal(done!.outcome, 'failed');
    assert.equal(done!.note, 'gh is not signed in');
    assert.equal(done!.step, 'fetching the failed log of "test"');
    assert.ok(done!.endedAt >= done!.startedAt);
    assert.equal(changes, 4);
  });

  it('nests work started inside an operation under it, inheriting its project and task', async () => {
    const ops = new Ops();
    let inner: ReturnType<Ops['list']> = [];
    await ops.run({ kind: 'scout', title: 'Scout for ideas', project: 'Hexalt', step: 'proposing' }, async () => {
      await sleep(1);
      await ops.run({ kind: 'scout', title: 'UX designer proposes ideas', step: 'looking' }, async () => {
        await sleep(1);
        const call = ops.start({ kind: 'provider', title: 'Ask a model', step: 'waiting for Groq' });
        inner = ops.list();
        call.end();
      });
    });
    assert.deepEqual(inner.map((o) => [o.title, o.depth, o.project]), [
      ['Scout for ideas', 0, 'Hexalt'],
      ['UX designer proposes ideas', 1, 'Hexalt'],
      ['Ask a model', 2, 'Hexalt'],
    ]);
    assert.equal(inner[1]!.parent, inner[0]!.id);
    assert.equal(inner[2]!.parent, inner[1]!.id);
    assert.deepEqual(ops.recent().map((o) => o.title), ['Scout for ideas', 'UX designer proposes ideas', 'Ask a model']);
  });

  it('keeps top-level work top-level: root operations and work started from detached code', async () => {
    const ops = new Ops();
    let seen: ReturnType<Ops['list']> = [];
    await ops.run({ kind: 'merge', title: 'Merge', project: 'a', step: 's' }, async () => {
      const task = ops.start({ kind: 'task', title: 'Fix the board', project: 'b', step: 'starting', root: true });
      const scan = ops.detached(() => ops.start({ kind: 'scan', title: 'Scan for projects', step: 'looking' }));
      seen = ops.list();
      task.end();
      scan.end();
    });
    for (const o of seen) assert.equal(o.depth, 0, `${o.title} should be top-level`);
    assert.equal(seen.find((o) => o.kind === 'scan')!.project, undefined, 'a detached op does not inherit a project');
  });

  it('lists a child as top-level once its parent has ended', () => {
    const ops = new Ops();
    const parent = ops.start({ kind: 'plan', title: 'Plan', step: 's' });
    const child = ops.within(parent, () => ops.start({ kind: 'provider', title: 'Ask a model', step: 'waiting' }));
    assert.equal(ops.list()[1]!.depth, 1);
    parent.end();
    assert.deepEqual(ops.list().map((o) => [o.title, o.depth]), [['Ask a model', 0]]);
    child.end();
  });

  it('marks a thrown operation failed and an aborted one cancelled, and rethrows', async () => {
    const ops = new Ops();
    await assert.rejects(ops.run({ kind: 'deploy', title: 'Deploy', step: 's' }, async () => { throw new Error('host down'); }), /host down/);
    const abort = Object.assign(new Error('stopped'), { kind: 'aborted' });
    await assert.rejects(ops.run({ kind: 'provider', title: 'Ask a model', step: 's' }, async () => { throw abort; }));
    assert.deepEqual(ops.recent().map((o) => [o.outcome, o.note]), [['cancelled', 'stopped'], ['failed', 'host down']]);
  });

  it(`keeps only the last ${RECENT_CAP} finished operations, newest first`, () => {
    const ops = new Ops();
    for (let i = 0; i < RECENT_CAP + 5; i++) ops.start({ kind: 'scan', title: `scan ${i}`, step: 's' }).end();
    assert.equal(ops.recent().length, RECENT_CAP);
    assert.equal(ops.recent()[0]!.title, `scan ${RECENT_CAP + 4}`);
  });
});

/** GET a JSON route from the dashboard server. */
function getJson(port: number, path: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve(JSON.parse(body)));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('ops: what the runner reports while it works', () => {
  let sb: Sandbox;
  let h: Harness;
  before(async () => {
    sb = sandbox();
    const repo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
    h = await harness(sb, [repo.origin]);
  });
  after(async () => {
    await h?.close();
    cleanup(sb);
  });

  it('boot and the project scan show up as finished operations', () => {
    const titles = h.runner.ops.recent().map((o) => o.title);
    assert.ok(titles.includes('Start the runner'), titles.join(', '));
    assert.ok(titles.includes('Scan for projects'), titles.join(', '));
    const scan = h.runner.ops.recent().find((o) => o.title === 'Scan for projects')!;
    const boot = h.runner.ops.recent().find((o) => o.title === 'Start the runner')!;
    assert.equal(scan.parent, boot.id, 'the scan at start-up is part of starting the runner');
  });

  it('lists a running task with its project, task, step and start time, then moves it to "Just finished"', async () => {
    // Snapshot the live list each time it changes: the fake engine is quick, so this sees every step it takes.
    const seen: ReturnType<typeof h.runner.ops.list> = [];
    const snap = () => {
      const o = h.runner.ops.list().find((x) => x.kind === 'task' && x.step.startsWith('running '));
      if (o && !seen.length) seen.push(o);
    };
    h.runner.ops.on('change', snap);
    try {
      const t = h.runner.add({ repo: 'demo', prompt: 'Add a file FILE=done.txt' })!;
      await h.runner.drain();
      const [op] = seen;
      assert.ok(op, 'the task was listed while its engine ran');
      assert.equal(op.project, 'demo');
      assert.equal(op.task, t.id);
      assert.equal(op.title, t.title);
      assert.equal(op.detail, 'attempt 1 · fake');
      assert.equal(op.depth, 0);
      assert.ok(op.startedAt <= op.stepAt);

      assert.ok(!h.runner.ops.list().some((o) => o.id === op.id), 'gone from the live list');
      const done = h.runner.ops.recent().find((o) => o.id === op.id)!;
      assert.equal(done.outcome, 'ok', done.note);
      assert.match(done.note ?? '', /^delivered/);
    } finally {
      h.runner.ops.off('change', snap);
    }
  });

  it('serves the live list over the API and pushes it to the page as operations start and finish', async () => {
    const s = await startServer(Object.assign(h.runner, { cfg: Object.assign(h.runner.cfg, { port: 0 }) }));
    const frames: string[] = [];
    const sse = request({ host: '127.0.0.1', port: s.port, path: '/api/events' }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => frames.push(c));
    });
    sse.on('error', () => {});
    sse.end();
    const lastFrame = () => frames.join('').split('event: state').at(-1) ?? '';
    const liveIn = (frame: string, id: string) => (frame.split('"opsDone"')[0] ?? '').includes(`"id":"${id}"`);
    try {
      const op = h.runner.ops.start({ kind: 'ci', title: 'Check CI on GitHub', project: 'demo', step: 'reading the latest workflow runs', root: true });
      const api = await getJson(s.port, '/api/ops');
      const listed = api.ops.find((o: { id: string }) => o.id === op.id);
      assert.equal(listed?.project, 'demo');
      assert.equal(listed?.step, 'reading the latest workflow runs');
      const state = await getJson(s.port, '/api/state');
      assert.ok(state.ops.some((o: { id: string }) => o.id === op.id), 'the dashboard state lists it');
      await until('a pushed frame with the op', () => liveIn(lastFrame(), op.id), 5000);

      op.step('fetching the failed log of "test"');
      await until('a pushed frame with the new step', () => lastFrame().includes('fetching the failed log'), 5000);

      op.end('ok');
      await until('a pushed frame without it', () => lastFrame().includes('"opsDone"') && !liveIn(lastFrame(), op.id), 5000);
      assert.ok((await getJson(s.port, '/api/ops')).recent.some((o: { id: string }) => o.id === op.id), 'listed as just finished');
    } finally {
      sse.destroy();
      await s.close();
    }
  });
});
