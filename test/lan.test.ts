import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { broadcastTargets, encodeBeacon, isNonce, newNonce, parseBeacon, proofFor, proofOk } from '../src/lan.ts';

describe('beacons', () => {
  it('round-trips an announcement', () => {
    const b = { id: 'abc123', name: 'desktop', port: 4790 };
    assert.deepEqual(parseBeacon(encodeBeacon(b)), b);
  });
  it('ignores anything that is not an autobots announcement', () => {
    for (const bad of ['', 'hello', '{}', '[]', 'null', '{"autobots":1}', '{"autobots":1,"id":"x","port":0}', '{"autobots":1,"id":"x","port":70000}', '{"autobots":1,"id":"x","port":"4790"}', '{"autobots":2,"id":"x","port":4790}', 'x'.repeat(600)]) {
      assert.equal(parseBeacon(bad), null, JSON.stringify(bad.slice(0, 30)));
    }
  });
});

describe('proof of the shared token', () => {
  it('is accepted only for the same token and the same nonce', () => {
    const n = newNonce();
    assert.ok(isNonce(n));
    assert.ok(proofOk('secret', n, proofFor('secret', n)));
    assert.ok(!proofOk('other', n, proofFor('secret', n)));
    assert.ok(!proofOk('secret', newNonce(), proofFor('secret', n)));
    assert.ok(!proofOk('secret', n, undefined));
    assert.ok(!proofOk('secret', n, 'short'));
  });
  it('rejects nonces that are not hex', () => {
    assert.ok(!isNonce(''));
    assert.ok(!isNonce('../../etc'));
    assert.ok(!isNonce('a'.repeat(65)));
  });
});

describe('broadcastTargets', () => {
  it('adds each network\'s broadcast address and skips loopback and IPv6', () => {
    const t = broadcastTargets({
      Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', mac: '', internal: false, cidr: null }],
      VPN: [{ address: '10.8.3.9', netmask: '255.255.0.0', family: 'IPv4', mac: '', internal: false, cidr: null }],
      lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '', internal: true, cidr: null }],
      v6: [{ address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '', internal: false, cidr: null, scopeid: 0 }],
    } as never);
    assert.deepEqual(t.sort(), ['10.8.255.255', '192.168.1.255', '255.255.255.255'].sort());
  });
});
