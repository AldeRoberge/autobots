import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { routeRequest } from '../src/brain.ts';
import { routeText } from '../src/route.ts';

const repos = ['Hexalt', 'hexalt-web', 'VVD', 'app', 'autobots'];

describe('routeText: which project is the sentence about', () => {
  it('knows "In Hexalt, …" is about Hexalt', () => {
    assert.equal(routeText('In Hexalt, ensure that the footer links work', repos).repo, 'Hexalt');
    assert.equal(routeText('Hexalt: add a dark mode toggle', repos).repo, 'Hexalt');
    assert.equal(routeText('Hexalt, add a dark mode toggle', repos).repo, 'Hexalt');
    assert.equal(routeText('please fix the header for the vvd project', repos).repo, 'VVD');
  });
  it('asks when no project is named', () => {
    const r = routeText('Add button to page', repos);
    assert.equal(r.repo, null);
    assert.equal(r.all, false);
    assert.deepEqual(r.candidates, []);
  });
  it('does not mistake a common word for a project', () => {
    assert.equal(routeText('Add a button to the app', repos).repo, null, 'a bare "app" is just a word');
    assert.equal(routeText('In app, add a button', repos).repo, 'app', 'but "in app" names it');
  });
  it('prefers the longest name and treats - _ and spaces alike', () => {
    assert.equal(routeText('In hexalt web, add a footer', repos).repo, 'hexalt-web');
    assert.equal(routeText('In hexalt_web add a footer', repos).repo, 'hexalt-web');
  });
  it('a bare mention of a long enough name still counts, but two names are ambiguous', () => {
    assert.equal(routeText('make autobots faster', repos).repo, 'autobots');
    const r = routeText('make autobots look like hexalt', repos);
    assert.equal(r.repo, null);
    assert.deepEqual(r.candidates, ['autobots', 'Hexalt']);
  });
  it('detects work meant for every project', () => {
    assert.equal(routeText('Ensure all projects have a version defined like V1.0.0', repos).all, true);
    assert.equal(routeText('Add a README to every repo that lacks one', repos).all, true);
    assert.equal(routeText('Add a README to Hexalt', repos).all, false);
    assert.equal(routeText('ensure no project fails CI', repos).all, true);
    assert.equal(routeText('fix any failing repo', repos).all, true);
    assert.equal(routeText('Update deps across all of my repos', repos).all, true);
    assert.equal(routeText('Add a button to the page', repos).all, false);
  });
});

describe('routeRequest: a model decides the project', () => {
  const fallback = { repo: null, all: false, candidates: [] };
  const runner = (reply: string | Error) =>
    ({
      repos: repos.map((name) => ({ name, path: `/nope/${name}`, defaultBranch: 'main', hasOrigin: false, github: false, deliver: 'pr', ci: true })),
      registry: {
        unavailable: () => null,
        chat: async () => {
          if (reply instanceof Error) throw reply;
          return { message: { content: reply }, provider: 'fake' };
        },
      },
      log: { add() {} },
    }) as never;
  const sig = () => AbortSignal.timeout(5000);

  it('takes "all" from the model', async () => {
    const r = await routeRequest(runner('{"repo":null,"all":true,"candidates":[]}'), 'ensure no project fails CI', fallback, sig());
    assert.equal(r.all, true);
    assert.equal(r.repo, null);
  });
  it('maps a project name case-insensitively and drops names that do not exist', async () => {
    const r = await routeRequest(runner('{"repo":"hexalt","all":false,"candidates":["VVD","ghost"]}'), 'fix the footer', fallback, sig());
    assert.equal(r.repo, 'Hexalt');
    assert.deepEqual(r.candidates, ['Hexalt', 'VVD']);
  });
  it('falls back to word matching when the model fails', async () => {
    const words = { repo: 'autobots', all: false, candidates: ['autobots'] };
    assert.deepEqual(await routeRequest(runner(new Error('down')), 'make autobots faster', words, sig()), words);
  });
});
