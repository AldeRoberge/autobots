import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { appVersion, healthInfo } from '../src/health.ts';

describe('health', () => {
  it('reports ok, the package version and uptime in whole seconds', () => {
    const started = Date.parse('2026-12-09T12:00:00.000Z');
    const info = healthInfo(started, started + 61_900, '9.9.9');
    assert.equal(info.status, 'ok');
    assert.equal(info.version, '9.9.9');
    assert.equal(info.startedAt, '2026-12-09T12:00:00.000Z');
    assert.equal(info.uptimeSeconds, 61);
  });

  it('never reports negative uptime', () => {
    assert.equal(healthInfo(1_000, 0, '1.0.0').uptimeSeconds, 0);
  });

  it('reads the version from package.json', () => {
    assert.match(appVersion(), /^\d+\.\d+\.\d+/);
  });
});
