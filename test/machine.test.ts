import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { Machine, parseNvidiaSmi, parseSystemctl, parseWindowsServices, repoFromServiceName } from '../src/machine.ts';

test('nvidia-smi rows; [N/A] readings are null', () => {
  assert.deepEqual(parseNvidiaSmi('NVIDIA GeForce RTX 4090, 37, 51, 20480, 24564\nbad line\nTesla, [N/A], 40, 1, 2\n'), [
    { name: 'NVIDIA GeForce RTX 4090', usagePercent: 37, tempC: 51, memUsedMB: 20480, memTotalMB: 24564 },
    { name: 'Tesla', usagePercent: null, tempC: 40, memUsedMB: 1, memTotalMB: 2 },
  ]);
});

test('runner services on Windows and Linux, with the repo read from the service name', () => {
  assert.equal(repoFromServiceName('actions.runner.AldeRoberge-autobots.pc1'), 'AldeRoberge/autobots');
  assert.equal(repoFromServiceName('actions.runner.myorg.pc1'), null);
  assert.equal(repoFromServiceName('sshd'), null);
  assert.deepEqual(parseWindowsServices('{"Name":"actions.runner.a-b.pc","Status":"Running"}'), [{ name: 'actions.runner.a-b.pc', repo: 'a/b', running: true }]);
  assert.deepEqual(parseWindowsServices('[{"Name":"other","Status":"Running"},{"Name":"actions.runner.a-b.x","Status":"Stopped"}]').map((r) => r.running), [false]);
  assert.deepEqual(parseWindowsServices('not json'), []);
  assert.deepEqual(parseSystemctl('actions.runner.a-b.box.service loaded active running GitHub Actions Runner\nactions.runner.a-c.box.service loaded inactive dead x\n'), [
    { name: 'actions.runner.a-b.box', repo: 'a/b', running: true },
    { name: 'actions.runner.a-c.box', repo: 'a/c', running: false },
  ]);
});

test('a reading: memory and disk measured, CPU after the second reading, GPUs and runners from the commands', async () => {
  let calls = 0;
  const m = new Machine(tmpdir(), async (file) => {
    calls++;
    return file === 'nvidia-smi' ? { ok: true, out: 'GPU, 10, 40, 100, 200\n' } : { ok: true, out: process.platform === 'win32' ? '[]' : '' };
  });
  const a = await m.collect();
  assert.ok(a.memory.totalBytes > 0 && a.memory.usedBytes > 0);
  assert.ok(a.disk && a.disk.freeBytes > 0);
  assert.equal(a.gpus[0]!.name, 'GPU');
  assert.equal(a.cpu.usagePercent, null);
  const before = calls;
  await new Promise((r) => setTimeout(r, 50));
  const b = await m.collect();
  assert.equal(calls, before, 'slow readings are kept for a minute');
  assert.ok(b.cpu.usagePercent == null || (b.cpu.usagePercent >= 0 && b.cpu.usagePercent <= 100));
});
