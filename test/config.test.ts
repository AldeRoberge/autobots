import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { loadConfig, SCOUT_MAX_PER_DAY_CEILING } from '../src/config.ts';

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
