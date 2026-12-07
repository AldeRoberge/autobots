#!/usr/bin/env node
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Accounts, signIn } from './accounts.ts';
import { readSubscriptions } from './subscriptions.ts';
import { subscriptionsView, UsageMail } from './usagemail.ts';
import { CodeIndex } from './codeindex.ts';
import { loadConfig, loadEnv } from './config.ts';
import { addInstallDirsToPath } from './installer.ts';
import { localAgents } from './fleet.ts';
import { toast } from './notify.ts';
import { describeRepos, describeRuns, describeSpend, describeProviders, describeUsage, describeWhy, type CliState } from './report.ts';
import { discoverRepos } from './discover.ts';
import { onboard } from './onboard-cli.ts';
import { serveMcp } from './mcp.ts';
import { Registry } from './providers/registry.ts';
import { lmStudioGateFromEnv } from './lmstudio-gate.ts';
import { Runner } from './runner.ts';
import { startServer } from './server.ts';
import { Log, Store } from './store.ts';
import { localTools } from './tools.ts';
import { run, which } from './util.ts';

loadEnv();
process.on('unhandledRejection', (e) => console.error('unhandled rejection (continuing):', e));
process.on('uncaughtException', (e) => console.error('uncaught exception (continuing):', e));
const [cmd = 'help', ...rest] = process.argv.slice(2);
const flag = (n: string) => {
  const i = rest.indexOf(`--${n}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

const VERSION: string | undefined = (() => {
  try {
    return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }).version;
  } catch {
    return undefined;
  }
})();

const HELP = `autobots${VERSION ? ` ${VERSION}` : ''} - a 24/7 runner that turns tasks into verified, delivered code changes across your repos.

Usage:
  autobots <command> [options]

Commands:
  start                  The one command to run: first-run setup if needed, then the runner, then the dashboard in your browser
                         (--no-setup skips setup; -o, --open opens the browser, which is the default;
                         --no-open does not open it, even with --open)
  up                     Start the runner and its dashboard server
  open                   Open the dashboard in your browser (it must already be running)
  add <repo> "<task>"    Queue a task for a repo; the task text may be given as several words
  goal "<goal>"          Ask autobots to plan a goal across your repos (watch progress in the dashboard)
  tasks [--all]          List tasks; delivered and cancelled tasks are hidden unless --all is given
  approve <id>           Move an inbox task to the queue
  cancel <id>            Cancel a task (stops it if it is running)
  retry <id>             Queue a blocked or cancelled task again
  priority <id> <1|2|3>  Set a task's priority: 1 high, 2 normal, 3 low (not for running or finished tasks)
  why <id>               Every attempt at a task and why it ended that way
  logs <id|latest> [-f]  A task's log lines from the runner's event log; -f, --follow keeps printing new ones (Ctrl+C to stop)
  runs [n]               The latest attempts (default 20)
  repos                  The projects found, their branch and delivery
  spend                  This month's spend against the caps
  usage                  AI account usage, with estimated trends
  ai                     The model providers and their state
  agents                 Other AI agents running on this computer
  search "<query>"      Search the local code index (indexes first if needed); --repo <name> limits it to one repo
  signin <claude|codex>  Sign in to a Claude or ChatGPT account in the browser so its usage is tracked (saved in data/tokens.json)
  mcp                    Serve the code search tools over MCP (stdio); the claude and codex engines start this themselves
  onboard [--check]      First-run setup: check node and git, get a coding engine, pick your projects, add keys,
                         queue a first task (--check only prints the checklist)
  doctor                 Check node, git, gh, engines, providers, plugins and repo roots, then exit

npm scripts (run from the autobots folder):
  npm start              Same as "start"
  npm run up             Same as "up"
  npm run dev            Like "up", restarting when source files change
  npm run onboard        Same as "onboard"
  npm run doctor         Same as "doctor"

Options:
  -h, --help             Show this help and exit (also shown when no command is given)
  -v, --version          Print the version and exit
  --home <dir>           Use this data directory instead of the configured one
  --port <n>             Use this port for the dashboard server instead of the configured one

Examples:
  npm start
  autobots up
  autobots add my-app "fix the failing login test"
  autobots goal "keep all dependencies up to date"
  autobots tasks --all
  autobots doctor
`;

/** Prints a friendly usage error to stderr and marks the process as failed. */
function usageError(problem: string, usage?: string) {
  console.error(`autobots: ${problem}`);
  if (usage) console.error(`Usage: ${usage}`);
  console.error('Run "autobots --help" for more.');
  process.exitCode = 1;
}

async function boot() {
  const home = flag('home');
  const port = flag('port');
  const cfg = loadConfig(home, port ? { port: Number(port) } : {});
  const store = new Store(cfg.home);
  const log = new Log(cfg.home);
  const registry = new Registry(cfg.home, cfg.disabledProviders);
  registry.lmGate = lmStudioGateFromEnv(); // LM Studio's model switching, when its `lms` CLI is installed
  registry.onStat = (id, stat) => store.recordStat(id, stat);
  const runner = new Runner(cfg, store, log, registry);
  runner.accounts = new Accounts({ home: cfg.home, onChange: () => (store.emit('change'), void runner.usageMail?.check()), onAlert: toast, openUrl: openBrowser });
  // Usage emails for the Subscriptions tab: only to the one address set there, and only once a mail server is set.
  const host = cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host;
  runner.usageMail = new UsageMail({
    home: cfg.home,
    view: () => subscriptionsView(cfg.home, runner.accounts?.list() ?? []),
    readFile: () => readSubscriptions(cfg.home),
    dashboardUrl: `http://${host}:${cfg.port}/#usage`,
    log: (level, msg) => log.add(level, msg),
  });
  return { cfg, store, log, registry, runner };
}

/** Best effort: the URL is printed too, so a failure here only means opening it by hand. */
function openBrowser(url: string) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  void run(cmd as string, args as string[], { timeoutMs: 10_000 }).catch(() => {});
}

type Booted = Awaited<ReturnType<typeof boot>>;

/** Is an autobots dashboard already answering on this port? */
function serverUp(port: number): Promise<boolean> {
  return fetch(`http://127.0.0.1:${port}/api/summary`, { signal: AbortSignal.timeout(1500) }).then((r) => r.status > 0, () => false);
}

/** Start the runner and its dashboard, and stop both cleanly on Ctrl+C. */
async function startUp({ cfg, runner }: Booted, o: { open: boolean }) {
  // Started from a desktop launcher, a service or an old terminal, PATH may miss the folders the engine installers use.
  addInstallDirsToPath();
  let srv;
  try {
    srv = await startServer(runner);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'EADDRINUSE') throw new Error(`port ${cfg.port} is already in use by another program. Close it, or start autobots on another port: npm start -- --port 4791`);
    throw e;
  }
  runner.start();
  runner.usageMail?.start();
  const url = `http://${cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host}:${srv.port}`;
  console.log(`autobots · ${cfg.name} · ${url}${cfg.token ? '  (token required)' : ''}`);
  console.log(`Dashboard: ${url}   Press Ctrl+C to stop.`);
  if (!cfg.onboarding.done) console.log('First time here? The dashboard opens on its Setup tab; or run "npm run onboard" in another terminal.');
  if (o.open) openBrowser(url);
  const bye = async () => {
    console.log('stopping, finishing the state write…');
    await runner.stop();
    await srv.close();
    process.exit(0);
  };
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
}

/**
 * First-run setup. It looks around with throwaway state like doctor, so booting cannot queue anything; config and keys
 * go to the real data folder, and the first task goes through the running server or straight into the real state.
 */
async function runOnboard({ cfg, registry }: Booted, o: { serverRunning: boolean; interactive: boolean; startHint?: string | null }): Promise<boolean> {
  const runner = new Runner(cfg, new Store(mkdtempSync(join(tmpdir(), 'ab-onboard-'))), new Log(), registry);
  await runner.boot();
  const queueTask = async (repo: string, prompt: string) => {
    if (o.serverRunning) return ((await api('/api/tasks', { repo, prompt })) as { id: string }).id;
    const store = new Store(cfg.home);
    const real = new Runner(cfg, store, new Log(cfg.home), registry);
    real.repos = runner.repos;
    const t = real.add({ repo, prompt });
    store.flush();
    if (!t) throw new Error('that task is already queued');
    return t.id;
  };
  const tasksSoFar = new Store(cfg.home).state.tasks.length;
  return onboard(runner, { ...o, queueTask, tasksSoFar });
}

async function api(path: string, body?: unknown) {
  const { cfg } = await boot();
  const url = `http://127.0.0.1:${cfg.port}${path}`;
  try {
    const r = await fetch(url, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-autobots': '1', ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const j = (await r.json()) as { error?: { message: string } };
    if (!r.ok) throw new Error(j.error?.message ?? `HTTP ${r.status}`);
    return j;
  } catch (e) {
    if ((e as Error).cause) throw new Error(`autobots is not running on port ${cfg.port}. Start it with: npm run up`);
    throw e;
  }
}

async function main() {
  if (['--help', '-h', 'help'].includes(cmd) || rest.includes('--help')) {
    console.log(HELP);
    return;
  }
  if (['--version', '-v', 'version'].includes(cmd)) {
    console.log(VERSION ? `autobots ${VERSION}` : 'autobots (version unknown)');
    return;
  }

  switch (cmd) {
    case 'up': {
      await startUp(await boot(), { open: false });
      break;
    }
    case 'open': {
      // Opens the dashboard of a running autobots. Nothing is started here.
      const { cfg } = await boot();
      const url = `http://127.0.0.1:${cfg.port}`;
      openBrowser(url);
      console.log((await serverUp(cfg.port))
        ? `Opening the autobots dashboard: ${url}`
        : `Opening ${url}, but autobots is not running on port ${cfg.port}. Start it with: npm start`);
      return;
    }
    case 'start': {
      // The one command a new user runs: setup the first time (in a terminal), then the runner, then the dashboard in the browser.
      const b = await boot();
      const url = `http://127.0.0.1:${b.cfg.port}`;
      // --open / -o asks for the default, so only --no-open matters; it wins because "npm start" always passes --open.
      const open = !rest.includes('--no-open');
      if (await serverUp(b.cfg.port)) {
        console.log(`autobots is already running: ${url}`);
        if (open) openBrowser(url);
        return;
      }
      if (!b.cfg.onboarding.done && process.stdin.isTTY && !rest.includes('--no-setup')) {
        const ok = await runOnboard(b, { serverRunning: false, interactive: true, startHint: null });
        if (!ok) {
          process.exitCode = 1;
          return;
        }
        console.log('\nStarting autobots…');
      }
      await startUp(b, { open });
      break;
    }
    case 'add': {
      const [repo, ...p] = rest;
      if (!repo || !p.length) return usageError('add needs a repo and a task.', 'autobots add <repo> "<task>"');
      const r = (await api('/api/tasks', { repo, prompt: p.join(' ') })) as { id: string };
      console.log(`queued ${r.id}`);
      break;
    }
    case 'goal': {
      if (!rest.length) return usageError('goal needs a description of what you want done.', 'autobots goal "<goal>"');
      const r = (await api('/api/goals', { text: rest.join(' ') })) as { id: string };
      console.log(`planning goal ${r.id}: watch it in the dashboard`);
      break;
    }
    case 'tasks': {
      const s = (await api('/api/state')) as { tasks: { id: string; status: string; repo: string; title: string; phase?: string }[] };
      for (const t of s.tasks.filter((t) => !['delivered', 'cancelled'].includes(t.status) || rest.includes('--all'))) console.log(`${t.id}  ${t.status.padEnd(9)} ${t.repo.padEnd(20)} ${t.title}${t.phase ? `  [${t.phase}]` : ''}`);
      break;
    }
    case 'approve':
    case 'cancel':
    case 'retry': {
      const [id] = rest;
      if (!id) return usageError(`${cmd} needs a task id.`, `autobots ${cmd} <id>`);
      await api(`/api/tasks/${encodeURIComponent(id)}/${cmd}`, {});
      console.log(`${cmd === 'approve' ? 'approved' : cmd === 'cancel' ? 'cancelled' : 'queued again'} ${id}`);
      break;
    }
    case 'priority': {
      const [id, p] = rest;
      if (!id || !['1', '2', '3'].includes(p ?? '')) return usageError('priority needs a task id and 1, 2 or 3.', 'autobots priority <id> <1|2|3>');
      await api(`/api/tasks/${encodeURIComponent(id)}/priority`, { priority: Number(p) });
      console.log(`priority of ${id} set to ${p}`);
      break;
    }
    case 'repos':
    case 'runs':
    case 'spend':
    case 'ai':
    case 'usage': {
      const s = (await api('/api/state')) as unknown as CliState;
      const lines = cmd === 'repos' ? describeRepos(s) : cmd === 'runs' ? describeRuns(s, Number(rest[0]) || 20) : cmd === 'spend' ? describeSpend(s) : cmd === 'ai' ? describeProviders(s) : describeUsage(s);
      console.log(lines.join('\n'));
      break;
    }
    case 'why': {
      const [id] = rest;
      if (!id) return usageError('why needs a task id.', 'autobots why <id>');
      console.log(describeWhy((await api('/api/state')) as unknown as CliState, id).join('\n'));
      break;
    }
    case 'logs': {
      const follow = rest.includes('--follow') || rest.includes('-f');
      const id = rest.find((w, i) => !w.startsWith('-') && rest[i - 1] !== '--home' && rest[i - 1] !== '--port');
      if (!id) return usageError('logs needs a task id (or "latest").', 'autobots logs <id|latest> [--follow|-f]');
      const cfg = loadConfig(flag('home'));
      const tasks = new Store(cfg.home).state.tasks;
      const task = id === 'latest' ? [...tasks].sort((a, b) => b.updated - a.updated)[0] : tasks.find((t) => t.id === id) ?? tasks.find((t) => t.id.startsWith(id));
      if (!task) return usageError(id === 'latest' ? 'there are no tasks yet.' : `no task matches "${id}".`);
      const file = join(cfg.home, 'events.jsonl');
      const fmt = (line: string) => {
        try {
          const a = JSON.parse(line) as { t: number; level: string; msg: string; task?: string };
          return a.task === task.id ? `${new Date(a.t).toISOString()} ${a.level.padEnd(5)} ${a.msg}` : null;
        } catch {
          return null;
        }
      };
      let pos = 0;
      let partial = '';
      const drain = () => {
        if (!existsSync(file)) return;
        const buf = readFileSync(file);
        if (buf.length < pos) pos = 0; // file was replaced or truncated
        partial += buf.subarray(pos).toString('utf8');
        pos = buf.length;
        const lines = partial.split('\n');
        partial = lines.pop() ?? '';
        for (const l of lines) {
          const out = l && fmt(l);
          if (out) console.log(out);
        }
      };
      console.error(`logs for ${task.id} (${task.status}) ${task.title}`);
      drain();
      if (!follow) return;
      await new Promise<void>((resolve) => {
        setInterval(drain, 500);
        process.on('SIGINT', () => resolve());
      });
      return;
    }
    case 'agents': {
      const found = await localAgents();
      console.log(found.length ? found.map((a) => `${a.name.padEnd(14)} ${a.processes} process${a.processes === 1 ? '' : 'es'}`).join('\n') : 'No other AI agents are running on this computer.');
      return;
    }
    case 'mcp': {
      // stdout belongs to the protocol: nothing else may print there, so no boot() and no console.log.
      const cfg = loadConfig(flag('home'));
      const index = new CodeIndex(join(cfg.home, 'index.db'));
      const repos = () => discoverRepos(cfg).then((r) => r.map((x) => ({ name: x.name, path: x.path })));
      // Cold start: index in the background so the first tool calls are not blocked; changed files are picked up later.
      void repos().then((r) => index.indexAll(r)).catch((e) => { if (!/not open/.test((e as Error).message)) console.error('index failed:', (e as Error).message); });
      await serveMcp(localTools({ index, repos }));
      index.close();
      return;
    }
    case 'search': {
      const q = rest.filter((w, i) => !w.startsWith('--') && rest[i - 1] !== '--repo' && rest[i - 1] !== '--home').join(' ');
      if (!q) return usageError('search needs a query.', 'autobots search "<query>" [--repo <name>]');
      const cfg = loadConfig(flag('home'));
      const index = new CodeIndex(join(cfg.home, 'index.db'));
      const repos = (await discoverRepos(cfg)).map((x) => ({ name: x.name, path: x.path }));
      const r = await index.indexAll(repos);
      if (r.added || r.removed) console.error(`indexed: ${r.added} files updated, ${r.removed} removed`);
      const repo = flag('repo');
      const out = await localTools({ index, repos: () => repos }).find((t) => t.name === 'search_code')!.run({ query: q, ...(repo ? { repo } : {}) });
      console.log(out);
      index.close();
      return;
    }
    case 'signin': {
      const provider = rest[0];
      if (provider !== 'claude' && provider !== 'codex') return usageError('sign in to which account?', 'autobots signin claude|codex');
      const { cfg } = await boot();
      const slot = await signIn(provider, cfg.home, (url) => {
        console.log(`Open this page to sign in, then come back here:\n\n  ${url}\n`);
        openBrowser(url);
      });
      console.log(`Signed in. Saved as ${provider} account ${slot + 1} in ${join(cfg.home, 'tokens.json')}. The dashboard shows its usage within 5 minutes.`);
      return;
    }
    case 'onboard': {
      const b = await boot();
      const ok = await runOnboard(b, { serverRunning: await serverUp(b.cfg.port), interactive: !!process.stdin.isTTY && !rest.includes('--check') });
      if (!ok) process.exitCode = 1;
      return;
    }
    case 'doctor': {
      const { cfg, registry } = await boot();
      const runner = new Runner(cfg, new Store(mkdtempSync(join(tmpdir(), 'ab-doctor-'))), new Log(), registry); // throwaway state: doctor must not queue anything
      await runner.boot();
      const report = (status: 'OK' | 'MISSING' | 'ERROR', requirement: 'required' | 'optional', detail: string, fix = '') => {
        if (status !== 'OK' && requirement === 'required') process.exitCode = 1;
        const line = `${status.padEnd(7)} [${requirement}] ${detail}${status === 'OK' ? '' : ` | Fix: ${fix}`}`;
        console.log(line.replace(/\s*[\r\n]+\s*/g, ' '));
      };
      report(Number(process.versions.node.split('.')[0]) >= 22 ? 'OK' : 'ERROR', 'required', `node ${process.versions.node}`, 'Install Node 22.18 or newer.');
      report(which('git') ? 'OK' : 'MISSING', 'required', 'git on PATH', 'Install Git and put it on PATH.');
      const gh = which('gh');
      report(gh ? 'OK' : 'MISSING', 'optional', 'gh on PATH (CI tasks and pull requests)', 'Install GitHub CLI and put gh on PATH.');
      if (gh) report((await run('gh', ['auth', 'status'], { timeoutMs: 15000 })).code === 0 ? 'OK' : 'ERROR', 'optional', 'gh authentication', 'Run gh auth login.');
      for (const [name, engine] of runner.engines) {
        const reason = engine.unavailable();
        const command = reason?.match(/^`([^`]+)` is not installed/)?.[1];
        const status = !reason ? 'OK' : /not installed|has no key|no provider has a key/.test(reason) ? 'MISSING' : 'ERROR';
        report(status, 'optional',
          `engine ${name}${reason ? `: ${reason}` : ''}`,
          command ? `Install ${command} and put it on PATH.` : 'Configure a usable provider for this engine.');
      }
      await runner.registry.probe();
      for (const p of runner.registry.list()) {
        const { status, lastError } = p.health;
        const fix = status === 'disabled' ? `Remove ${p.id} from disabledProviders in config.json to enable it.`
          : status === 'no-key' ? `Set ${p.missing.join(', ')} in the environment, .env or data/keys.json.`
          : lastError?.kind === 'auth' ? 'Check or replace the provider key.'
          : lastError?.kind === 'quota' ? 'Check the provider quota and replenish credits.'
          : 'Check the provider endpoint and configuration.';
        report(status === 'ok' ? 'OK' : status === 'no-key' ? 'MISSING' : 'ERROR', 'optional',
          `provider ${p.id}: ${status}${lastError ? ` (${lastError.kind})` : ''}`, fix);
      }
      for (const e of runner.registry.loadErrors) report('ERROR', 'optional', `plugin ${e.file}: ${e.message}`, 'Correct the plugin file.');
      report(cfg.roots.every((r) => existsSync(r)) ? 'OK' : 'MISSING', 'required', `roots: ${cfg.roots.join(', ')}`, 'Set roots in config.json to existing directories.');
      report(runner.repos.length > 0 ? 'OK' : 'MISSING', 'required', `${runner.repos.length} repos found`, 'Point roots at directories containing Git clones.');
      report('OK', 'optional', cfg.codeIndex ? 'code index and MCP tools on' : 'code index off');
      report('OK', 'optional', `data: ${cfg.home}`);
      break;
    }
    default:
      usageError(`unknown command "${cmd}".`);
  }
}

main().catch((e) => {
  console.error(`autobots: ${(e as Error)?.message ?? String(e)}`);
  process.exitCode = 1;
});
