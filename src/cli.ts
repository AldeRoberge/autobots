#!/usr/bin/env node
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, loadEnv } from './config.ts';
import { Registry } from './providers/registry.ts';
import { Runner } from './runner.ts';
import { startServer } from './server.ts';
import { Log, Store } from './store.ts';
import { run, which } from './util.ts';

loadEnv();
process.on('unhandledRejection', (e) => console.error('unhandled rejection (continuing):', e));
process.on('uncaughtException', (e) => console.error('uncaught exception (continuing):', e));
const [cmd = 'up', ...rest] = process.argv.slice(2);
const flag = (n: string) => {
  const i = rest.indexOf(`--${n}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

async function boot() {
  const home = flag('home');
  const port = flag('port');
  const cfg = loadConfig(home, port ? { port: Number(port) } : {});
  const store = new Store(cfg.home);
  const log = new Log(cfg.home);
  const registry = new Registry(cfg.home, cfg.disabledProviders);
  const runner = new Runner(cfg, store, log, registry);
  return { cfg, store, log, registry, runner };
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

switch (cmd) {
  case 'up': {
    const { cfg, runner } = await boot();
    const srv = await startServer(runner);
    runner.start();
    console.log(`autobots · ${cfg.name} · http://${cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host}:${srv.port}${cfg.token ? '  (token required)' : ''}`);
    const bye = async () => {
      console.log('stopping, finishing the state write…');
      await runner.stop();
      await srv.close();
      process.exit(0);
    };
    process.on('SIGINT', bye);
    process.on('SIGTERM', bye);
    break;
  }
  case 'add': {
    const [repo, ...p] = rest;
    if (!repo || !p.length) throw new Error('usage: autobots add <repo> "<what to do>"');
    const r = (await api('/api/tasks', { repo, prompt: p.join(' ') })) as { id: string };
    console.log(`queued ${r.id}`);
    break;
  }
  case 'goal': {
    if (!rest.length) throw new Error('usage: autobots goal "<what you want done across your repos>"');
    const r = (await api('/api/goals', { text: rest.join(' ') })) as { id: string };
    console.log(`planning goal ${r.id}: watch it in the dashboard`);
    break;
  }
  case 'tasks': {
    const s = (await api('/api/state')) as { tasks: { id: string; status: string; repo: string; title: string; phase?: string }[] };
    for (const t of s.tasks.filter((t) => !['delivered', 'cancelled'].includes(t.status) || rest.includes('--all'))) console.log(`${t.id}  ${t.status.padEnd(9)} ${t.repo.padEnd(20)} ${t.title}${t.phase ? `  [${t.phase}]` : ''}`);
    break;
  }
  case 'doctor': {
    const { cfg, registry } = await boot();
    const runner = new Runner(cfg, new Store(mkdtempSync(join(tmpdir(), 'ab-doctor-'))), new Log(), registry); // throwaway state: doctor must not queue anything
    await runner.boot();
    const ok = (b: boolean, s: string) => console.log(`${b ? 'ok  ' : 'FIX '} ${s}`);
    ok(Number(process.versions.node.split('.')[0]) >= 22, `node ${process.versions.node}`);
    ok(!!which('git'), 'git on PATH');
    const gh = which('gh');
    ok(!!gh, 'gh on PATH (CI tasks and pull requests)');
    if (gh) ok((await run('gh', ['auth', 'status'], { timeoutMs: 15000 })).code === 0, 'gh signed in');
    for (const [n, e] of runner.engines) ok(!e.unavailable(), `engine ${n}${e.unavailable() ? `: ${e.unavailable()}` : ''}`);
    await runner.registry.probe();
    for (const p of runner.registry.list()) ok(p.health.status === 'ok', `provider ${p.id}: ${p.health.status}${p.health.lastError ? ` (${p.health.lastError.kind})` : ''}${p.missing.length ? ` missing ${p.missing.join(',')}` : ''}`);
    for (const e of runner.registry.loadErrors) ok(false, `plugin ${e.file}: ${e.message}`);
    ok(cfg.roots.every((r) => existsSync(r)), `roots: ${cfg.roots.join(', ')}`);
    ok(runner.repos.length > 0, `${runner.repos.length} repos found`);
    console.log(`data: ${join(cfg.home)}`);
    process.exit(0);
  }
  default:
    console.log('autobots up | add <repo> "<task>" | goal "<goal>" | tasks [--all] | doctor');
}
