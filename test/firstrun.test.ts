import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { checkBasics, ENGINE_GUIDES, guidesFor, installHint, npmInstallAdvice, pickStarter, platformOf, STARTER_TASKS, versionAtLeast, type BasicCheck } from '../src/firstrun.ts';
import { onboard, type OnboardIO } from '../src/onboard-cli.ts';
import { nextStep, onboardingStatus } from '../src/onboarding.ts';
import { cleanup, DEMO_FILES, harness, makeRepo, sandbox, type Sandbox } from './kit.ts';

const sandboxes: Sandbox[] = [];
const sb = () => {
  const s = sandbox();
  sandboxes.push(s);
  return s;
};
after(() => sandboxes.forEach(cleanup));

const allThere: BasicCheck[] = checkBasics({ platform: 'linux', nodeVersion: '24.0.0', find: (c) => `/usr/bin/${c}` });
const noGit: BasicCheck[] = checkBasics({ platform: 'linux', nodeVersion: '24.0.0', find: (c) => (c === 'git' ? null : `/usr/bin/${c}`) });

/** A terminal that answers from a script and records everything said. Throws if asked more than the script holds. */
function scripted(answers: string[]): OnboardIO & { lines: string[]; asked: string[] } {
  const lines: string[] = [];
  const asked: string[] = [];
  return {
    lines,
    asked,
    say: (l) => void lines.push(l),
    ask: async (q) => {
      asked.push(q);
      if (!answers.length) throw new Error(`unexpected question: ${q}`);
      return answers.shift()!;
    },
  };
}

describe('firstrun helpers', () => {
  it('compares Node versions', () => {
    assert.equal(versionAtLeast('22.18.0'), true);
    assert.equal(versionAtLeast('v22.18.1'), true);
    assert.equal(versionAtLeast('24.0.0'), true);
    assert.equal(versionAtLeast('22.17.9'), false);
    assert.equal(versionAtLeast('20.19.0'), false);
  });

  it('maps every platform, and treats unknown ones like Linux', () => {
    assert.equal(platformOf('win32'), 'win32');
    assert.equal(platformOf('darwin'), 'darwin');
    assert.equal(platformOf('freebsd'), 'linux');
  });

  it('has an install line for every basic tool on every platform', () => {
    for (const t of ['node', 'git', 'gh'] as const) for (const p of ['win32', 'darwin', 'linux'] as const) assert.ok(installHint(t, p).length > 10, `${t} on ${p}`);
    assert.match(installHint('git', 'win32'), /winget/);
    assert.match(installHint('git', 'darwin'), /xcode-select|brew/);
    assert.match(installHint('git', 'linux'), /apt/);
  });

  it('checks the basics and says how to fix what is missing', () => {
    const c = checkBasics({ platform: 'darwin', nodeVersion: '20.0.0', find: (cmd) => (cmd === 'gh' ? '/opt/gh' : null) });
    const node = c.find((x) => x.id === 'node')!;
    assert.equal(node.ok, false);
    assert.match(node.detail, /too old/);
    assert.match(node.fix, /brew install node/);
    const git = c.find((x) => x.id === 'git')!;
    assert.equal(git.ok, false);
    assert.equal(git.required, true);
    const gh = c.find((x) => x.id === 'gh')!;
    assert.equal(gh.ok, true);
    assert.equal(gh.fix, '');
  });

  it('offers Claude Code and Codex everywhere, and Antigravity only where it has an installer', () => {
    assert.deepEqual(guidesFor('linux').map((g) => g.name), ['claude', 'codex']);
    assert.deepEqual(guidesFor('darwin').map((g) => g.name), ['claude', 'codex']);
    assert.deepEqual(guidesFor('win32').map((g) => g.name), ['claude', 'codex', 'antigravity']);
    for (const g of ENGINE_GUIDES) assert.ok(g.signIn && g.docs.startsWith('https://'), g.name);
  });

  it('explains the usual npm install failures', () => {
    assert.match(npmInstallAdvice('npm ERR! code EACCES', '@openai/codex', 'linux'), /npm config set prefix/);
    assert.match(npmInstallAdvice('npm ERR! code EACCES', '@openai/codex', 'win32'), /setup\.bat/);
    assert.match(npmInstallAdvice('getaddrinfo ENOTFOUND registry.npmjs.org', 'x', 'linux'), /internet connection/);
    assert.match(npmInstallAdvice('something else', 'x', 'linux'), /npm install -g x/);
  });

  it('turns an answer into a first task', () => {
    assert.equal(pickStarter(''), null);
    assert.equal(pickStarter('1'), STARTER_TASKS[0]!.prompt);
    assert.equal(pickStarter(String(STARTER_TASKS.length + 1)), null);
    assert.equal(pickStarter(' fix the login page '), 'fix the login page');
  });
});

describe('onboardingStatus for a newcomer', () => {
  it('puts missing basics first, and says how to get an engine on this OS', async () => {
    const s = sb();
    const h = await harness(s, []);
    try {
      h.runner.engineStatus = () => [
        { name: 'claude', ready: false, installable: false, reason: '`claude` is not installed or not on PATH', holdUntil: null, fails: 0, quota: { state: 'ok' } as never, inOrder: true },
      ];
      const v = onboardingStatus(h.runner, { basics: noGit, platform: 'linux' });
      assert.equal(v.steps[0]!.id, 'basics');
      assert.equal(v.steps[0]!.status, 'todo');
      assert.equal(v.needs, true);
      assert.match(v.next!, /^Install what is missing: git/);
      assert.equal(v.os, 'Linux');
      assert.equal(v.engineHelp[0]!.name, 'claude');
      assert.match(v.engineHelp[0]!.install!, /npm install -g @anthropic-ai\/claude-code/);
      const ok = onboardingStatus(h.runner, { basics: allThere, platform: 'linux' });
      assert.equal(ok.steps[0]!.status, 'ok');
      assert.equal(ok.steps.at(-1)!.id, 'firstTask');
    } finally {
      await h.close();
    }
  });

  it('nextStep follows the order that unblocks the most', () => {
    const step = (id: string, status: string) => ({ id, label: id, status, detail: '' }) as never;
    assert.match(nextStep([step('basics', 'ok'), step('folders', 'todo'), step('engines', 'todo')])!, /git projects/);
    assert.match(nextStep([step('folders', 'ok'), step('engines', 'todo'), step('providers', 'todo')], [{ name: 'codex', label: 'Codex CLI', reason: '', install: 'npm install -g @openai/codex', signIn: 'run "codex login"', docs: '' }])!, /install Codex CLI \(npm install -g @openai\/codex\), then run "codex login"/);
    assert.match(nextStep([step('folders', 'ok'), step('engines', 'ok'), step('firstTask', 'todo')])!, /first task/);
    assert.equal(nextStep([step('folders', 'ok'), step('engines', 'ok'), step('firstTask', 'ok')]), null);
  });
});

describe('the terminal wizard', () => {
  it('stops at once, with the fix, when git is missing', async () => {
    const s = sb();
    const h = await harness(s, []);
    try {
      const io = scripted([]);
      const ok = await onboard(h.runner, { interactive: true, serverRunning: false, basics: noGit, platform: 'linux', io });
      assert.equal(ok, false);
      assert.equal(io.asked.length, 0);
      assert.ok(io.lines.some((l) => /sudo apt install git/.test(l)));
      assert.equal(h.cfg.onboarding.done, false);
    } finally {
      await h.close();
    }
  });

  it('installs an engine, keeps the found projects, and queues a first task', async () => {
    const s = sb();
    makeRepo(s, 'demo', DEMO_FILES);
    const h = await harness(s, []);
    await h.runner.refresh();
    try {
      h.runner.engineStatus = () => [{ name: 'claude', ready: false, installable: false, reason: '`claude` is not installed or not on PATH', holdUntil: null, fails: 0, quota: { state: 'ok' } as never, inOrder: true }];
      let installed = false;
      const installs: string[] = [];
      const queued: { repo: string; prompt: string }[] = [];
      const io = scripted([
        '', // install Claude Code? default yes
        'n', // sign in now? no
        '', // look for projects? default no: one was found already
        'n', // add an API key? no
        '1', // project
        '1', // starter task: README
      ]);
      const ok = await onboard(h.runner, {
        interactive: true,
        serverRunning: false,
        basics: allThere,
        platform: 'linux',
        io,
        find: (c) => (c === 'claude' && installed ? '/usr/bin/claude' : null),
        installPackage: async (pkg) => {
          installs.push(pkg);
          installed = true;
          return { ok: true, out: '' };
        },
        runSignIn: async () => assert.fail('sign-in was declined'),
        queueTask: async (repo, prompt) => {
          queued.push({ repo, prompt });
          return 't1';
        },
      });
      assert.equal(ok, true);
      assert.deepEqual(installs, ['@anthropic-ai/claude-code']);
      assert.deepEqual(queued, [{ repo: 'demo', prompt: STARTER_TASKS[0]!.prompt }]);
      assert.ok(io.lines.some((l) => /Sign in: run "claude" once/.test(l)));
      assert.ok(io.lines.some((l) => /Queued task t1 on demo/.test(l)));
      assert.ok(io.lines.some((l) => /OK +First task/.test(l)), 'the closing checklist counts the queued task');
      assert.equal(h.cfg.onboarding.done, true);
    } finally {
      await h.close();
    }
  });

  it('turns a failed npm install into advice and moves on', async () => {
    const s = sb();
    const h = await harness(s, []);
    try {
      h.runner.engineStatus = () => [];
      const io = scripted(['', 'n', 'n', 'n']);
      await onboard(h.runner, {
        interactive: true,
        serverRunning: false,
        basics: allThere,
        platform: 'linux',
        io,
        find: () => null,
        installPackage: async () => ({ ok: false, out: 'npm ERR! code EACCES' }),
        queueTask: async () => assert.fail('no projects, so no task'),
      });
      assert.ok(io.lines.some((l) => /Claude Code did not install\. .*npm config set prefix/.test(l)));
      assert.ok(io.lines.some((l) => /To install it later: npm install -g @openai\/codex/.test(l)));
      assert.ok(io.lines.some((l) => /No projects yet/.test(l)));
    } finally {
      await h.close();
    }
  });

  it('only prints the checklist when not in a terminal', async () => {
    const s = sb();
    const h = await harness(s, []);
    try {
      const io = scripted([]);
      assert.equal(await onboard(h.runner, { interactive: false, serverRunning: false, basics: allThere, platform: 'darwin', io }), true);
      assert.ok(io.lines.some((l) => l === 'Setup checklist'));
      assert.ok(io.lines.some((l) => /^\nNext: /.test(l)));
      assert.equal(h.cfg.onboarding.done, false);
    } finally {
      await h.close();
    }
  });
});
