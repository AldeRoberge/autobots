import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { checkBasics, guidesFor, npmInstallAdvice, OS_NAME, platformOf, STARTER_TASKS, pickStarter, type BasicCheck, type EngineGuide, type Platform } from './firstrun.ts';
import { applyRoots, markDone, onboardingStatus, Scans, validateRoots, type OnboardingView } from './onboarding.ts';
import type { Runner } from './runner.ts';
import { which } from './util.ts';

/**
 * The terminal side of first-run setup: `autobots onboard`, and `autobots start` on a computer where setup was never
 * finished. Every step can be skipped with Enter, nothing is permanent, and each failure says what to do next.
 * All the advice comes from firstrun.ts and onboarding.ts, which the dashboard's Setup tab uses too.
 */

const MARK = { ok: 'OK  ', warn: 'OPT ', todo: 'TODO' } as const;

export function printChecklist(v: OnboardingView, out: (s: string) => void = console.log) {
  out('Setup checklist');
  for (const s of v.steps) out(`  ${MARK[s.status]}  ${s.label.padEnd(15)} ${s.detail}`);
  if (v.next) out(`\nNext: ${v.next}`);
}

/** One answer from the terminal. `secret` hides what is typed (API keys). */
async function askTerminal(question: string, secret = false): Promise<string> {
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

/** Runs a command with the terminal attached, so the user sees its progress and can answer its prompts. */
function runAttached(cmd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    let out = '';
    // stdout stays on the terminal; stderr is copied so a failure can be explained (EACCES, network).
    const child = spawn(cmd, args, { stdio: ['inherit', 'inherit', 'pipe'], shell: win });
    child.stderr?.on('data', (b: Buffer) => {
      const s = b.toString('utf8');
      out = (out + s).slice(-8000);
      process.stderr.write(s);
    });
    child.on('error', (e) => resolve({ ok: false, out: `${out}\n${e.message}` }));
    child.on('close', (code) => resolve({ ok: code === 0, out }));
  });
}

export interface OnboardIO {
  ask: (question: string, secret?: boolean) => Promise<string>;
  say: (line: string) => void;
  /** Shows progress on one line (a scan's count). */
  progress?: (line: string) => void;
}

export interface OnboardOptions {
  interactive: boolean;
  serverRunning: boolean;
  /** Queues the first task for real (through the running server, or straight into the state file). Returns its id. */
  queueTask?: (repo: string, prompt: string) => Promise<string>;
  /** Installs an npm package globally. Tests pass a fake. */
  installPackage?: (pkg: string) => Promise<{ ok: boolean; out: string }>;
  /** Runs an engine's sign-in with the terminal attached. Tests pass a fake. */
  runSignIn?: (guide: EngineGuide) => Promise<void>;
  /** Re-checks whether a command is on PATH after an install. */
  find?: (cmd: string) => string | null;
  /** Tasks already in the real state (the wizard looks around with a throwaway one). */
  tasksSoFar?: number;
  basics?: BasicCheck[];
  platform?: Platform;
  io?: OnboardIO;
  /** What the closing line tells the user to run: "npm start" for the one-command path, nothing when `start` goes on to start it. */
  startHint?: string | null;
}

const yes = (a: string, def: boolean) => (a === '' ? def : /^y/i.test(a));

class Wizard {
  private tasks = 0;
  private r: Runner;
  private o: OnboardOptions;
  private io: OnboardIO;
  private platform: Platform;
  constructor(r: Runner, o: OnboardOptions, io: OnboardIO, platform: Platform) {
    this.r = r;
    this.o = o;
    this.io = io;
    this.platform = platform;
    this.tasks = o.tasksSoFar ?? 0;
  }

  view(): OnboardingView {
    return onboardingStatus(this.r, { tasks: this.tasks, platform: this.platform, ...(this.o.basics ? { basics: this.o.basics } : {}) });
  }

  /** Step 1. Returns false when something required is missing: the rest cannot work without it. */
  basics(): boolean {
    const { say } = this.io;
    say(`\nStep 1 of 6 · The basics (${OS_NAME[this.platform]})`);
    const checks = this.o.basics ?? checkBasics({ platform: this.platform });
    for (const c of checks) say(`  ${c.ok ? 'OK  ' : c.required ? 'NEED' : 'OPT '}  ${c.label.padEnd(11)} ${c.detail}${c.ok ? '' : `\n        How: ${c.fix}`}`);
    const missing = checks.filter((c) => c.required && !c.ok);
    if (missing.length) {
      say(`\n${missing.map((c) => c.label).join(' and ')} ${missing.length === 1 ? 'is' : 'are'} needed before autobots can work. Install ${missing.length === 1 ? 'it' : 'them'} with the line above, open a new terminal, and run this again.`);
      return false;
    }
    return true;
  }

  /** Step 2: find or get a coding engine. */
  async engines(): Promise<void> {
    const { say, ask } = this.io;
    say('\nStep 2 of 6 · A coding engine');
    say('Autobots hands each task to a coding agent CLI that writes the change. One ready engine is enough.');
    const status = this.r.engineStatus().filter((e) => ['claude', 'codex', 'antigravity'].includes(e.name));
    for (const e of status) say(`  ${e.ready ? 'ready  ' : 'missing'}  ${e.name}${e.ready ? '' : `: ${e.reason ?? 'not ready'}`}`);
    if (status.some((e) => e.ready)) {
      say('You have a ready engine. Good to go.');
      return;
    }
    const guides = guidesFor(this.platform);
    for (const g of guides) {
      const installed = !!(this.o.find ?? which)(g.command);
      if (!installed && g.npm && this.o.installPackage) {
        if (!yes(await ask(`Install ${g.label} now with npm (npm install -g ${g.npm})? [${g === guides[0] ? 'Y/n' : 'y/N'}] `), g === guides[0])) {
          say(`  To install it later: ${g.install[this.platform]}`);
          continue;
        }
        say(`  Installing ${g.label}…`);
        const res = await this.o.installPackage(g.npm);
        if (!res.ok || !(this.o.find ?? which)(g.command)) {
          say(`  ${g.label} did not install. ${res.ok ? `npm finished, but "${g.command}" is not on PATH yet: open a new terminal and run this again.` : npmInstallAdvice(res.out, g.npm, this.platform)}`);
          continue;
        }
        say(`  ${g.label} is installed.`);
      } else if (!installed) {
        say(`  ${g.label}: ${g.install[this.platform]}`);
        continue;
      }
      say(`  Sign in: ${g.signIn}.`);
      if (this.o.runSignIn && yes(await ask(`  Sign in to ${g.label} now? [Y/n] `), true)) {
        if (g.name === 'claude') say('  Claude Code opens. Finish the sign-in, then type /exit to come back here.');
        await this.o.runSignIn(g);
      }
      return;
    }
    say('No engine yet. That is fine: you can add an API key in step 4 and autobots can work through it, or come back later.');
  }

  /** Step 3: where the git projects are. */
  async folders(): Promise<void> {
    const { say, ask } = this.io;
    const r = this.r;
    const scans = new Scans();
    let mode: 'common' | 'folder' | 'drive' = 'common';
    let path = '';
    say('\nStep 3 of 6 · Your projects');
    say('Autobots works on the git projects (folders with a .git inside) in the folders you pick here.');
    say(`Now: ${r.cfg.roots.join(', ')}  (${r.repos.length} project${r.repos.length === 1 ? '' : 's'} found)`);
    if (!yes(await ask(`Look for git projects on this computer? [${r.repos.length ? 'y/N' : 'Y/n'}] `), !r.repos.length)) return;
    for (;;) {
      say(mode === 'common' ? 'Looking in the usual places (home, Documents, Desktop, GitHub, source, code, …)…' : mode === 'drive' ? 'Scanning every drive: this can take a few minutes…' : `Looking in ${path}…`);
      const job = scans.start(mode, { path, roots: r.cfg.roots });
      while (scans.view(job.id)?.state === 'running') {
        this.io.progress?.(`  ${job.repos.length} projects in ${job.dirs} folders…`);
        await new Promise((res) => setTimeout(res, 300));
      }
      const done = scans.view(job.id)!;
      this.io.progress?.('');
      say(`  ${done.repos.length} project${done.repos.length === 1 ? '' : 's'} in ${done.dirs} folders${done.truncated ? ' (stopped at the limit)' : ''}.`);
      const sug = done.suggestions.slice(0, 15);
      if (sug.length) {
        say('\nFolders that hold projects:');
        sug.forEach((s, i) => say(`  ${String(i + 1).padStart(2)}. ${s.dir}  (${s.count}: ${s.sample.join(', ')}${s.count > s.sample.length ? ', …' : ''})`));
      } else say('No git projects found there. Type the folder where you keep your clones, or clone a project first (git clone <url>).');
      const a = await ask(`\nPick by number (e.g. 1,3), "all", a folder path to look in, "drive" to scan every drive, or Enter to ${sug.length ? 'use 1' : 'skip'}: `);
      if (!a && !sug.length) return;
      if (a === 'drive') {
        mode = 'drive';
        continue;
      }
      const choice = a || '1';
      const picked = choice === 'all' ? sug.map((s) => s.dir) : /^[\d,\s]+$/.test(choice) ? choice.split(/[,\s]+/).filter(Boolean).map((n) => sug[Number(n) - 1]?.dir).filter((d): d is string => !!d) : null;
      if (picked) {
        if (!picked.length) {
          say(`Pick a number from 1 to ${sug.length}.`);
          continue;
        }
        try {
          const n = await applyRoots(r, validateRoots(picked));
          say(`Saved ${picked.length} folder${picked.length === 1 ? '' : 's'}: ${n} project${n === 1 ? '' : 's'} found.`);
          return;
        } catch (e) {
          say(`Could not use that: ${(e as Error).message}`);
          continue;
        }
      }
      try {
        validateRoots([choice]);
        mode = 'folder';
        path = choice;
      } catch (e) {
        say(`${(e as Error).message}. Type a full path, like ${this.platform === 'win32' ? 'C:\\Users\\you\\code' : '~/code'}.`.replace('~', process.env.HOME ?? '~'));
        mode = 'common';
      }
    }
  }

  /** Step 4: API keys, optional when an engine is ready. */
  async keys(): Promise<void> {
    const { say, ask } = this.io;
    const r = this.r;
    say('\nStep 4 of 6 · API keys (optional)');
    say('A key lets autobots plan work and answer questions, and can run tasks without an engine CLI. Several providers have a free tier. Keys stay on this computer (data/keys.json); typing is hidden.');
    const engineReady = r.engineStatus().some((e) => e.ready && ['claude', 'codex', 'antigravity'].includes(e.name));
    if (!yes(await ask(`Add an API key now? [${engineReady ? 'y/N' : 'Y/n'}] `), !engineReady)) return;
    for (;;) {
      const open = r.registry.list().filter((p) => p.health.status === 'no-key');
      if (!open.length) {
        say('Every provider already has its key.');
        return;
      }
      open.forEach((p, i) => say(`  ${String(i + 1).padStart(2)}. ${p.name}${p.limits ? ` (${p.limits})` : ''}${p.signup ? `  get a key: ${p.signup}` : ''}`));
      const a = await ask('Number of the provider to add a key for, or Enter when done: ');
      if (!a) return;
      const p = open[Number(a) - 1];
      if (!p) {
        say(`Pick a number from 1 to ${open.length}.`);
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
      say(h?.status === 'ok' ? `  ${p.name}: works.` : h?.lastError ? `  ${p.name}: saved, but the test failed (${h.lastError.kind}): ${h.lastError.message}. Check the key on the provider's site; you can replace it on the dashboard's Providers tab.` : `  ${p.name}: ${h?.status ?? 'unknown'}`);
    }
  }

  /** Step 5: subscription tracking. Only says how; signing in opens a browser, which `autobots signin` does. */
  subscriptions(): void {
    const { say } = this.io;
    say('\nStep 5 of 6 · Subscriptions (optional)');
    say('Link a Claude or ChatGPT plan so the dashboard shows how much of it is used and can pause at a cap:');
    say('  npm run signin -- claude      or      npm run signin -- codex');
    say('(or "Sign in to Claude" on the dashboard\'s Setup tab)');
  }

  /** Step 6: queue a small first task so the user sees the whole loop on their own project. */
  async firstTask(): Promise<void> {
    const { say, ask } = this.io;
    const r = this.r;
    say('\nStep 6 of 6 · A first task');
    if (!this.o.queueTask) return;
    if (!r.repos.length) {
      say('No projects yet, so there is nothing to work on. Pick a project folder (step 3) and come back with: npm run onboard');
      return;
    }
    const list = r.repos.slice(0, 20);
    list.forEach((x, i) => say(`  ${String(i + 1).padStart(2)}. ${x.name}`));
    if (r.repos.length > list.length) say(`  … and ${r.repos.length - list.length} more (type a name)`);
    const ra = await ask('Which project? Number or name, Enter to skip: ');
    if (!ra) return;
    const repo = /^\d+$/.test(ra) ? list[Number(ra) - 1] : r.repos.find((x) => x.name.toLowerCase() === ra.toLowerCase());
    if (!repo) {
      say(`There is no project "${ra}". Skipping; add a task any time on the dashboard.`);
      return;
    }
    say('Ideas for a small, easy-to-review first task:');
    STARTER_TASKS.forEach((t, i) => say(`  ${i + 1}. ${t.title}`));
    for (let tries = 0; tries < 3; tries++) {
      const ta = await ask('Number, or describe your own task, Enter to skip: ');
      if (!ta) return;
      const prompt = pickStarter(ta);
      if (!prompt) {
        say(`Pick a number from 1 to ${STARTER_TASKS.length}, or type what you want done.`);
        continue;
      }
      try {
        const id = await this.o.queueTask(repo.name, prompt);
        this.tasks++;
        say(`Queued task ${id} on ${repo.name}. Autobots works on it in its own branch and shows each attempt on the dashboard; nothing is merged without passing its checks.`);
      } catch (e) {
        say(`Could not queue it: ${(e as Error).message}`);
      }
      return;
    }
  }
}

/** `autobots onboard`: print the checklist and, in a terminal, walk through the setup steps. Returns false when a required tool is missing. */
export async function onboard(r: Runner, opt: OnboardOptions): Promise<boolean> {
  const io: OnboardIO = opt.io ?? {
    ask: askTerminal,
    say: console.log,
    progress: (line) => process.stdout.write(`\r${line.padEnd(60)}${line ? '' : '\r'}`),
  };
  const platform = opt.platform ?? platformOf();
  const w = new Wizard(r, { installPackage: (pkg) => runAttached('npm', ['install', '-g', pkg]), runSignIn: async (g) => void (await runAttached(g.command, g.name === 'codex' ? ['login'] : [])), ...opt }, io, platform);
  io.say(`Welcome to autobots. Data folder: ${r.cfg.home}`);
  if (!opt.interactive) {
    io.say('');
    printChecklist(w.view(), io.say);
    io.say('\nRun "npm run onboard" in a terminal to fix these step by step, or open the dashboard\'s Setup tab.');
    return !w.view().basics.some((b) => b.required && !b.ok);
  }
  io.say('This takes a few minutes. Press Enter to accept the suggestion in [brackets]; every step can be skipped and changed later.');
  if (!w.basics()) return false;
  await w.engines();
  await w.folders();
  await w.keys();
  w.subscriptions();
  await w.firstTask();
  io.say('');
  printChecklist(w.view(), io.say);
  markDone(r);
  if (opt.serverRunning) io.say('\nAutobots is already running: restart it so it picks up these changes.');
  else if (opt.startHint !== null) io.say(`\nAll set. Start autobots with:  ${opt.startHint ?? 'npm start'}`);
  return true;
}
