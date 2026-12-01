import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ciStatus, failedLog } from '../src/ci.ts';
import type { Repo } from '../src/types.ts';
import { canFakeGh, fakeGhOnPath } from './fakegh.ts';
import { withoutGh } from './kit.ts';

const repo = (over: Partial<Repo> = {}): Repo => ({ name: 'site', path: process.cwd(), defaultBranch: 'main', hasOrigin: true, github: true, deliver: 'pr', ci: true, ...over });

const RUN_LIST = 'run list --branch main --limit 30 --json databaseId,conclusion,status,workflowName,url';
const runs = [
  { databaseId: 5, conclusion: '', status: 'in_progress', workflowName: 'CI', url: 'u5' },
  { databaseId: 4, conclusion: 'failure', status: 'completed', workflowName: 'CI', url: 'u4' },
  { databaseId: 3, conclusion: 'success', status: 'completed', workflowName: 'Deploy', url: 'u3' },
  { databaseId: 2, conclusion: 'success', status: 'completed', workflowName: 'CI', url: 'u2' },
];

describe('ciStatus', () => {
  test('is null for a repo that is not on GitHub, without asking gh', async () => {
    assert.equal(await ciStatus(repo({ github: false })), null);
  });

  test('is null when gh is not installed', async () => {
    const restore = withoutGh();
    try {
      assert.equal(await ciStatus(repo()), null);
    } finally {
      restore();
    }
  });

  test('keeps the newest finished run of each workflow on the default branch', { skip: !canFakeGh && 'fake gh needs a POSIX shell' }, async () => {
    const gh = fakeGhOnPath({ [RUN_LIST]: { stdout: JSON.stringify(runs) } });
    try {
      assert.deepEqual(await ciStatus(repo()), [
        { workflow: 'CI', runId: 4, conclusion: 'failure', url: 'u4' },
        { workflow: 'Deploy', runId: 3, conclusion: 'success', url: 'u3' },
      ]);
      assert.deepEqual(gh.calls(), [RUN_LIST]);
    } finally {
      gh.restore();
    }
  });

  test('asks about the repo default branch', { skip: !canFakeGh && 'fake gh needs a POSIX shell' }, async () => {
    const gh = fakeGhOnPath({ 'run list --branch trunk': { stdout: '[]' } });
    try {
      assert.deepEqual(await ciStatus(repo({ defaultBranch: 'trunk' })), []);
    } finally {
      gh.restore();
    }
  });

  test('is null when gh fails or answers with something that is not JSON', { skip: !canFakeGh && 'fake gh needs a POSIX shell' }, async () => {
    for (const r of [{ code: 1, stderr: 'HTTP 401' }, { stdout: 'not json' }]) {
      const gh = fakeGhOnPath({ [RUN_LIST]: r });
      try {
        assert.equal(await ciStatus(repo()), null);
      } finally {
        gh.restore();
      }
    }
  });
});

describe('failedLog', () => {
  test('returns the tail of the failed steps log', { skip: !canFakeGh && 'fake gh needs a POSIX shell' }, async () => {
    const long = 'x'.repeat(10_000) + '\nnot ok 1 - works\n';
    const gh = fakeGhOnPath({ 'run view 42 --log-failed': { stdout: long } });
    try {
      const log = await failedLog(repo(), 42);
      assert.ok(log.length <= 6100, `log is ${log.length} chars`);
      assert.match(log, /not ok 1 - works/);
      assert.deepEqual(gh.calls(), ['run view 42 --log-failed']);
    } finally {
      gh.restore();
    }
  });
});
