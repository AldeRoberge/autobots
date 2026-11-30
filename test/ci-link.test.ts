import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ciVerdict, type GhRun } from '../src/projectstatus.ts';

const r = (workflowName: string, conclusion: string, url: string, over: Partial<GhRun> = {}): GhRun => ({ status: 'completed', conclusion, workflowName, headBranch: 'main', url, ...over });

describe('ciVerdict', () => {
  test('links to the failing run even when a passing workflow is listed first', () => {
    assert.deepEqual(ciVerdict([r('Deploy', 'success', 'pass'), r('CI', 'failure', 'fail')], 'main'), { ci: 'failure', ciUrl: 'fail' });
  });

  test('keeps the first failing run when several fail', () => {
    assert.deepEqual(ciVerdict([r('A', 'success', 'a'), r('B', 'timed_out', 'b'), r('C', 'failure', 'c')], 'main'), { ci: 'failure', ciUrl: 'b' });
  });

  test('links to the newest passing run when all pass', () => {
    assert.deepEqual(ciVerdict([r('CI', 'success', 'new'), r('CI', 'failure', 'old')], 'main'), { ci: 'success', ciUrl: 'new' });
  });

  test('ignores other branches and unfinished runs', () => {
    assert.deepEqual(ciVerdict([r('CI', 'failure', 'x', { headBranch: 'dev' }), r('CI', '', 'y', { status: 'in_progress' })], 'main'), { ci: 'none', ciUrl: null });
  });
});
