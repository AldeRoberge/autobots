import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { Machine, parseNvidiaSmi, parseSystemctl, parseWindowsServices, reason, repoFromServiceName, startCommand } from '../src/machine.ts';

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

test('the command that starts a runner service, and only for a runner service name', () => {
  assert.deepEqual(startCommand('linux', 'actions.runner.a-b.box'), ['systemctl', ['start', 'actions.runner.a-b.box.service']]);
  assert.deepEqual(startCommand('linux', 'actions.runner.a-b.box', true), ['sudo', ['-n', 'systemctl', 'start', 'actions.runner.a-b.box.service']]);
  assert.deepEqual(startCommand('darwin', 'actions.runner.a-b.box'), ['launchctl', ['start', 'actions.runner.a-b.box']]);
  assert.match(startCommand('win32', 'actions.runner.a-b.box')![1].at(-1)!, /^Start-Service -Name 'actions\.runner\.a-b\.box'/);
  assert.match(startCommand('win32', 'actions.runner.a-b.box', true)![1].at(-1)!, /-Verb RunAs/);
  assert.equal(startCommand('win32', "actions.runner.a'; rm -rf /"), null);
  assert.equal(startCommand('linux', 'sshd'), null);
  assert.equal(reason("Start-Service : Service 'x (x)' cannot be started due to the following error: Cannot open x service on computer '.'.\nAt line:1 char:1\n+ Start-Service x\n    + CategoryInfo : OpenError"), "Service 'x (x)' cannot be started due to the following error: Cannot open x service on computer '.'.");
});

/** A fake computer with one stopped runner: `start` decides what each start command answers. */
function fakeRunnerBox(start: (args: string[]) => { ok: boolean; all?: string }, stays = true) {
  let running = false;
  const calls: string[][] = [];
  const m = new Machine(tmpdir(), async (file, args) => {
    if (file === 'systemctl' && args[0] === 'list-units') return { ok: true, out: `actions.runner.a-b.box.service loaded ${running ? 'active' : 'inactive'} x\n` };
    if (file === 'systemctl' || file === 'sudo') {
      calls.push([file, ...args]);
      const r = start([file, ...args]);
      if (r.ok && stays) running = true;
      return { out: '', ...r };
    }
    return { ok: false, out: '' };
  }, 'linux');
  return { m, calls };
}
const settle = async (m: Machine) => {
  for (let i = 0; i < 100 && m.get()?.runners[0]?.start?.state === 'starting'; i++) await new Promise((r) => setTimeout(r, 50));
  return m.get()!.runners[0]!;
};

test('starting a runner: started once it shows running, tried again with rights when refused', async () => {
  const ok = fakeRunnerBox(() => ({ ok: true }));
  await ok.m.collect();
  assert.throws(() => ok.m.startRunner('actions.runner.nope.box'), /no runner service/);
  let changes = 0;
  assert.equal(ok.m.startRunner('actions.runner.a-b.box', () => changes++).state, 'starting');
  assert.throws(() => ok.m.startRunner('actions.runner.a-b.box'), /already starting/);
  const r = await settle(ok.m);
  assert.equal(r.running, true);
  assert.equal(r.start?.state, 'started');
  assert.ok(changes >= 2);

  const denied = fakeRunnerBox((a) => (a[0] === 'sudo' ? { ok: false, all: 'sudo: a password is required' } : { ok: false, all: 'Failed to start x: Interactive authentication required.' }));
  await denied.m.collect();
  denied.m.startRunner('actions.runner.a-b.box');
  const d = await settle(denied.m);
  assert.deepEqual(denied.calls.map((c) => c[0]), ['systemctl', 'sudo']);
  assert.equal(d.start?.state, 'failed');
  assert.match(d.start!.message!, /administrator rights/);
});

test('a runner that stops right after starting is reported, not called started', async () => {
  const box = fakeRunnerBox(() => ({ ok: true }), false);
  await box.m.collect();
  box.m.startRunner('actions.runner.a-b.box');
  const r = await settle(box.m);
  assert.equal(r.start?.state, 'failed');
  assert.match(r.start!.message!, /stopped again/);
});
