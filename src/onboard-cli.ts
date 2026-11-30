import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { applyRoots, markDone, onboardingStatus, Scans, validateRoots, type OnboardingView } from './onboarding.ts';
import type { Runner } from './runner.ts';

const MARK = { ok: 'OK  ', warn: 'OPT ', todo: 'TODO' } as const;

export function printChecklist(v: OnboardingView, out: (s: string) => void = console.log) {
  out('Setup checklist');
  for (const s of v.steps) out(`  ${MARK[s.status]}  ${s.label.padEnd(15)} ${s.detail}`);
}

/** One answer from the terminal. `secret` hides what is typed (API keys). */
async function ask(question: string, secret = false): Promise<string> {
  if (!secret) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return (await rl.question(question)).trim();
    } finally {
      rl.close();
    }
  }
  process.stdout.write(question);
  const rl = createInterface({ input: process.stdin, output: new Writable({ write: (_c, _e, cb) => cb() }), terminal: true });
  try {
    return (await rl.question('')).trim();
  } finally {
    rl.close();
    process.stdout.write('\n');
  }
}

const yes = (a: string, def: boolean) => (a === '' ? def : /^y/i.test(a));

async function scanStep(r: Runner, say: (s: string) => void) {
  const scans = new Scans();
  let mode: 'common' | 'folder' | 'drive' = 'common';
  let path = '';
  say('\n1/3  Project folders');
  say('Autobots works on the git projects inside your "roots" folders.');
  say(`Now: ${r.cfg.roots.join(', ')}  (${r.repos.length} projects found)`);
  if (!yes(await ask('Scan this computer for git projects? [Y/n] '), true)) return;
  for (;;) {
    say(mode === 'common' ? 'Looking in the usual places (Documents, Desktop, GitHub, source, code, …)…' : mode === 'drive' ? 'Scanning every drive: this can take a few minutes…' : `Looking in ${path}…`);
    const job = scans.start(mode, { path, roots: r.cfg.roots });
    while (scans.view(job.id)?.state === 'running') {
      process.stdout.write(`\r  ${job.repos.length} projects in ${job.dirs} folders…   `);
      await new Promise((res) => setTimeout(res, 300));
    }
    const done = scans.view(job.id)!;
    process.stdout.write(`\r  ${done.repos.length} projects in ${done.dirs} folders${done.truncated ? ' (stopped at the limit)' : ''}.   \n`);
    const sug = done.suggestions.slice(0, 15);
    if (sug.length) {
      say('\nFolders that hold projects:');
      sug.forEach((s, i) => say(`  ${String(i + 1).padStart(2)}. ${s.dir}  (${s.count}: ${s.sample.join(', ')}${s.count > s.sample.length ? ', …' : ''})`));
    } else say('No git projects found there.');
    const a = await ask(`\nNumbers to use (e.g. 1,3), "all", a folder path to scan, "drive" to scan every drive, or Enter to keep the current folders: `);
    if (!a) return;
    if (a === 'drive') {
      mode = 'drive';
      continue;
    }
    const picked = a === 'all' ? sug.map((s) => s.dir) : /^[\d,\s]+$/.test(a) ? a.split(/[,\s]+/).filter(Boolean).map((n) => sug[Number(n) - 1]?.dir).filter((d): d is string => !!d) : null;
    if (picked) {
      if (!picked.length) {
        say('Those numbers match nothing; try again.');
        continue;
      }
      try {
        const n = await applyRoots(r, validateRoots(picked));
        say(`Saved ${picked.length} folder${picked.length === 1 ? '' : 's'}: ${n} projects found.`);
        return;
      } catch (e) {
        say(`Could not use that: ${(e as Error).message}`);
        continue;
      }
    }
    mode = 'folder';
    path = a;
    try {
      validateRoots([a]);
    } catch (e) {
      say((e as Error).message);
      mode = 'common';
    }
  }
}

async function keysStep(r: Runner, say: (s: string) => void) {
  say('\n2/3  API keys');
  say('A key lets autobots plan work and answer questions; several providers have a free tier. Typing is hidden.');
  for (;;) {
    const open = r.registry.list().filter((p) => p.health.status === 'no-key');
    if (!open.length) {
      say('Every provider already has its key.');
      return;
    }
    open.forEach((p, i) => say(`  ${String(i + 1).padStart(2)}. ${p.name}${p.signup ? `  – get a key: ${p.signup}` : ''}`));
    const a = await ask('Number of the provider to add a key for, or Enter to skip: ');
    const p = open[Number(a) - 1];
    if (!a) return;
    if (!p) {
      say('Not on the list.');
      continue;
    }
    for (const v of p.missing) {
      const val = await ask(`  ${v}: `, true);
      if (!val) continue;
      try {
        r.registry.setKey(p.id, v, val);
      } catch (e) {
        say(`  ${(e as Error).message}`);
      }
    }
    await r.registry.probe(p.id);
    const h = r.registry.list().find((x) => x.id === p.id)?.health;
    say(h?.status === 'ok' ? `  ${p.name}: works.` : h?.lastError ? `  ${p.name}: saved, but the test failed (${h.lastError.kind}): ${h.lastError.message}` : `  ${p.name}: ${h?.status ?? 'unknown'}`);
  }
}

/** `autobots onboard`: print the checklist and, in a terminal, walk through the three setup steps. */
export async function onboard(r: Runner, opt: { interactive: boolean; serverRunning: boolean }): Promise<void> {
  const say = console.log;
  say(`autobots setup · data folder ${r.cfg.home}\n`);
  printChecklist(onboardingStatus(r), say);
  if (!opt.interactive) {
    say('\nRun "npm run onboard" in a terminal to fix these step by step, or open the dashboard\'s Setup tab.');
    return;
  }
  await scanStep(r, say);
  await keysStep(r, say);
  say('\n3/3  Subscriptions and engines');
  say('To track a Claude or ChatGPT subscription:   autobots signin claude   |   autobots signin codex');
  say(`To install the coding engines:              ${process.platform === 'win32' ? 'setup.bat' : './setup.sh'}   (or "Install now" on the dashboard's Providers tab)`);
  say('');
  printChecklist(onboardingStatus(r), say);
  markDone(r);
  say(opt.serverRunning ? '\nAutobots is running: restart it ("npm run up") so it picks up these changes.' : '\nAll set. Start autobots with:  npm run up');
}
