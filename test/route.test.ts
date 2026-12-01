import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
  });
});
