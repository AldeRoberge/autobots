import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { namedRepos } from '../src/brain.ts';
import type { Runner } from '../src/runner.ts';

const fake = (names: string[]) => ({ repos: names.map((name) => ({ name })) }) as unknown as Runner;

describe('namedRepos', () => {
  it('matches whole folder names, case-insensitively', () => {
    const r = fake(['autobots', 'app', 'my-site']);
    assert.deepEqual(namedRepos(r, 'Fix the typo in Autobots').map((x) => x.name), ['autobots']);
    assert.deepEqual(namedRepos(r, 'make the login page work in my-site, please').map((x) => x.name), ['my-site']);
  });
  it('does not match a name inside a longer word', () => {
    const r = fake(['app']);
    assert.deepEqual(namedRepos(r, 'add a README to the application'), []);
    assert.deepEqual(namedRepos(r, 'add a README to my-app'), []);
  });
  it('returns nothing when no repo is named', () => {
    assert.deepEqual(namedRepos(fake(['autobots']), 'ensure all projects have a LICENSE'), []);
  });
});
