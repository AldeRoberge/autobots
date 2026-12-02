import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noPrReason, prBody } from '../src/openpr.ts';
import { exportSettings, importSettings } from '../src/settingsfile.ts';
import { postNews, statusWatcher, webhookUrl } from '../src/webhook.ts';
import type { Repo, Task } from '../src/types.ts';

const task = (over: Partial<Task> = {}): Task => ({ id: 't1', key: 'k', repo: 'demo', title: 'Fix it', prompt: 'secret request', priority: 2, source: 'human', status: 'queued', attempts: [], created: 0, updated: 0, blockedCount: 0, ...over } as Task);

describe('webhook', () => {
  it('tells only changes worth telling, and nothing on the first look', () => {
    const watch = statusWatcher();
    assert.deepEqual(watch([task({ status: 'delivered' })]), []);
    assert.deepEqual(watch([task({ status: 'delivered' })]), []);
    assert.deepEqual(watch([task({ status: 'running' })]), []);
    const [n] = watch([task({ status: 'blocked' })]);
    assert.equal(n!.text, 'demo: "Fix it" is blocked');
    assert.ok(!JSON.stringify(n).includes('secret request'));
  });

  it('accepts only http(s) addresses, posts JSON and survives a dead server', async () => {
    assert.equal(webhookUrl('file:///etc/passwd'), '');
    assert.equal(webhookUrl(' https://example.com/x '), 'https://example.com/x');
    let got = '';
    const server = http.createServer((req, res) => {
      req.on('data', (d) => (got += d));
      req.on('end', () => res.end());
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    const news = { event: 'task' as const, id: 't1', repo: 'demo', title: 'x', status: 'blocked' as const, text: 'x' };
    await postNews(url, news);
    assert.deepEqual(JSON.parse(got), news);
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    const errors: string[] = [];
    await postNews(url, news, (m) => errors.push(m));
    assert.equal(errors.length, 1);
  });
});

describe('settings export and import', () => {
  it('never carries secrets or commands, either way', () => {
    const home = mkdtempSync(join(tmpdir(), 'ab-set-'));
    try {
      const file = { concurrency: 3, token: 'TOKEN', peers: [{ url: 'u', token: 'p' }], publish: { token: 'x' }, notifyWebhook: 'https://h', mcpServers: { a: { command: 'c' } }, engines: { order: ['claude'], custom: { e: { command: 'rm', args: [] } } }, repos: { r: { verify: ['x'] } } };
      writeFileSync(join(home, 'config.json'), JSON.stringify(file));
      assert.deepEqual(exportSettings(home), { concurrency: 3, engines: { order: ['claude'] } });
      const r = importSettings(home, { maxAttempts: 4, deliver: 'nonsense', token: 'evil', engines: { order: ['codex'] }, repos: {} });
      assert.deepEqual(r, { applied: ['maxAttempts', 'engines'], ignored: ['deliver', 'token', 'repos'] });
      assert.deepEqual(importSettings(home, { engines: { custom: {} } }).applied, []);
      const saved = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
      assert.equal(saved.token, 'TOKEN');
      assert.deepEqual(saved.engines, { order: ['codex'], custom: file.engines.custom });
      assert.throws(() => importSettings(home, 'nope'));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('open PR', () => {
  const repo = { name: 'demo', hasOrigin: true, defaultBranch: 'main' } as Repo;
  const ready = task({ status: 'delivered', attempts: [{ n: 1, engine: 'e', startedAt: 0, branch: 'autobots/t1', delivered: 'branch' }] });
  it('is offered only for delivered work waiting on a branch', () => {
    assert.equal(noPrReason(repo, ready, true), null);
    assert.match(noPrReason(repo, task(), true)!, /no delivered branch/);
    assert.match(noPrReason({ ...repo, hasOrigin: false }, ready, true)!, /no origin/);
    assert.match(noPrReason(repo, ready, false)!, /gh/);
    assert.match(noPrReason(repo, { ...ready, attempts: [{ ...ready.attempts[0]!, prUrl: 'https://x' }] }, true)!, /already/);
  });
  it('keeps the task marker and the autobots co-author in the body, once', () => {
    const want = 'Text\n\nAutobots-Task: t1\nCo-authored-by: Autobots <autobots@localhost>';
    assert.equal(prBody('Text', 't1'), want);
    assert.equal(prBody('Text\n\nAutobots-Task: t1', 't1'), want);
    assert.equal(prBody(want, 't1'), want);
  });
});
