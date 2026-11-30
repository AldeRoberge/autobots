import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import { envRoots, loadConfig, SCOUT_MAX_PER_DAY_CEILING } from '../src/config.ts';

describe('scout.maxPerDay', () => {
  const homes: string[] = [];
  const home = (config?: unknown) => {
    const h = mkdtempSync(join(tmpdir(), 'autobots-cfg-'));
    homes.push(h);
    if (config !== undefined) writeFileSync(join(h, 'config.json'), JSON.stringify(config));
    return h;
  };
  after(() => homes.forEach((h) => rmSync(h, { recursive: true, force: true })));

  it('defaults to 30 scout tasks a day', () => {
    assert.equal(loadConfig(home()).scout.maxPerDay, 30);
  });

  it('takes the value from config.json and keeps the other scout defaults', () => {
    const cfg = loadConfig(home({ scout: { maxPerDay: 75 } }));
    assert.equal(cfg.scout.maxPerDay, 75);
    assert.deepEqual({ ...cfg.scout, maxPerDay: 0 }, { repoHours: 6, gapMin: 10, maxPerDay: 0, autoQueue: true });
  });

  it('allows 0 to stop new scout tasks', () => {
    assert.equal(loadConfig(home({ scout: { maxPerDay: 0 } })).scout.maxPerDay, 0);
  });

  it('stays a safety cap: huge values are clamped, bad ones fall back to the default', () => {
    assert.equal(loadConfig(home({ scout: { maxPerDay: 1e9 } })).scout.maxPerDay, SCOUT_MAX_PER_DAY_CEILING);
    assert.equal(loadConfig(home({ scout: { maxPerDay: '100' } })).scout.maxPerDay, 30);
    assert.equal(loadConfig(home({ scout: { maxPerDay: -5 } })).scout.maxPerDay, 30);
    assert.equal(loadConfig(home({ scout: { maxPerDay: 12.7 } })).scout.maxPerDay, 12);
  });
});

describe('container settings from the environment', () => {
  const homes: string[] = [];
  const keys = ['AUTOBOTS_HOST', 'AUTOBOTS_ROOTS', 'AUTOBOTS_NAME'] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const home = (config?: unknown) => {
    const h = mkdtempSync(join(tmpdir(), 'autobots-cfg-'));
    homes.push(h);
    if (config !== undefined) writeFileSync(join(h, 'config.json'), JSON.stringify(config));
    return h;
  };
  const restore = () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
  afterEach(restore);
  after(() => homes.forEach((h) => rmSync(h, { recursive: true, force: true })));

  it('reads AUTOBOTS_ROOTS as a PATH-style list and counts it as chosen', () => {
    process.env.AUTOBOTS_ROOTS = ['/repos', ' /more ', ''].join(delimiter);
    assert.deepEqual(envRoots(), [resolve('/repos'), resolve('/more')]);
    const cfg = loadConfig(home());
    assert.deepEqual(cfg.roots, [resolve('/repos'), resolve('/more')]);
    assert.equal(cfg.rootsChosen, true);
  });

  it('lets roots in config.json win over AUTOBOTS_ROOTS', () => {
    process.env.AUTOBOTS_ROOTS = '/repos';
    assert.deepEqual(loadConfig(home({ roots: ['/elsewhere'] })).roots, [resolve('/elsewhere')]);
  });

  it('is null when AUTOBOTS_ROOTS is unset or blank', () => {
    delete process.env.AUTOBOTS_ROOTS;
    assert.equal(envRoots(), null);
    assert.equal(envRoots({ AUTOBOTS_ROOTS: ' ' }), null);
  });

  it('lets AUTOBOTS_HOST win over host in config.json', () => {
    process.env.AUTOBOTS_HOST = '0.0.0.0';
    assert.equal(loadConfig(home({ host: '127.0.0.1' })).host, '0.0.0.0');
    delete process.env.AUTOBOTS_HOST;
    assert.equal(loadConfig(home({ host: '127.0.0.1' })).host, '127.0.0.1');
  });

  it('takes the computer name from AUTOBOTS_NAME', () => {
    process.env.AUTOBOTS_NAME = 'docker-box';
    assert.equal(loadConfig(home()).name, 'docker-box');
    assert.equal(loadConfig(home({ name: 'from-file' })).name, 'from-file');
  });
});
