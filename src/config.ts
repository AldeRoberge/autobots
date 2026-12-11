import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Deliver, DeployConfig } from './types.ts';
import { DEFAULT_LOCAL, readLocalLimits, type LocalLimits } from './providers/localgate.ts';
import { expandHome } from './util.ts';

export interface CustomEngine {
  command: string;
  args: string[];
}
export interface McpServerConfig {
  command: string;
  args: string[];
  env?: Record<string, string>;
}
export interface RepoConfig {
  ignore?: boolean;
  verify?: string[];
  deliver?: Deliver;
  engines?: string[];
  ci?: boolean;
  /** false = scouts leave this repo alone. */
  scout?: boolean;
  /** Start this to screenshot the result: { command, url, waitMs? }. Run inside the finished worktree. */
  preview?: { command: string; url: string; waitMs?: number };
  /** How this repo deploys after a merge to its default branch. See deployConfig(). */
  deploy?: { workflow?: string; dispatch?: boolean; command?: string; healthUrl?: string; timeoutMinutes?: number; maxFixes?: number };
}
export interface ScoutConfig {
  repoHours: number;
  gapMin: number;
  /** Scout tasks per rolling 24 hours. A safety cap: 0 stops new scout tasks, and values above SCOUT_MAX_PER_DAY_CEILING are clamped to it. */
  maxPerDay: number;
  autoQueue: boolean;
}
export interface Config {
  scout: ScoutConfig;
  home: string;
  roots: string[];
  deliver: Deliver;
  concurrency: number;
  perRepo: number;
  /** Repos a goal is planned for at once (one model call each). */
  planners: number;
  maxAttempts: number;
  engineTimeoutMs: number;
  verifyTimeoutMs: number;
  pollMs: number;
  retryBlockedMin: number;
  autoqueue: boolean;
  ci: boolean;
  port: number;
  /** Name shown for this computer in every dashboard. */
  name: string;
  /** 127.0.0.1 by default. Anything else requires `token`. */
  host: string;
  /** One shared secret (env AUTOBOTS_TOKEN). The browser stores it once; there is no sign-in flow. */
  token: string;
  /** Other computers running autobots; their state is merged into this dashboard. */
  peers: { name: string; url: string; token?: string; /** true when it was found on the network rather than typed in */ auto?: boolean }[];
  /** Computers you removed from the list: they are not added again when they are found on the network. */
  ignoredPeers: string[];
  /** Announce this computer on the local network and add the ones found there (needs a non-loopback host and a token). */
  discovery: boolean;
  /** Provider plugin ids to leave alone. */
  disabledProviders: string[];
  engines: { order: string[]; custom: Record<string, CustomEngine> };
  repos: Record<string, RepoConfig>;
  /** Local code search for every engine: an index of all repos, served to CLI engines as an MCP server. */
  codeIndex: boolean;
  /** How hard local models may push this computer: one queue for all of them (see src/providers/localgate.ts). */
  localModels: LocalLimits;
  /** Every 30 minutes, cancel vague, duplicate and stale auto-found tasks and suggest tasks from TODO/FIXME notes. */
  orchestrator: boolean;
  /**
   * Watch for fixes made outside autobots (a copied prompt pasted into another AI): commits and pull requests that carry
   * `Autobots-Task: <id>` are checked and close their task. Every 5 minutes, only for repos with open tasks.
   */
  outsideFixes: boolean;
  /** Extra MCP servers (name → how to start it) handed to the claude and codex engines. */
  mcpServers: Record<string, McpServerConfig>;
  /** Push a read-only copy of the dashboard to the hosted Worker (docs/hosting.md). Empty url = off. */
  publish: PublishConfig;
  /** POSTed to when a task finishes, fails or needs you (src/webhook.ts). Env AUTOBOTS_NOTIFY_WEBHOOK. Empty = off. */
  notifyWebhook: string;
  /** First-run setup: set once the user finishes (or skips) the Setup wizard. `at` is an ISO date, '' while not done. */
  onboarding: { done: boolean; at: string };
  /** true when config.json has a `roots` list the user (or the Setup wizard) chose, false when roots are the built-in default. */
  rootsChosen: boolean;
}
export interface PublishConfig {
  /** The Worker's base URL, e.g. https://example.com/autobots. Env AUTOBOTS_PUBLISH_URL. */
  url: string;
  /** The Worker's INGEST_TOKEN. Env AUTOBOTS_PUBLISH_TOKEN. */
  token: string;
  /** Shortest gap between two pushes. */
  minGapMs: number;
}

/** The highest `scout.maxPerDay` a config file can set, so a typo cannot let scouts run unbounded. */
export const SCOUT_MAX_PER_DAY_CEILING = 500;

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

type Partialish = Partial<Omit<Config, 'engines' | 'localModels'>> & {
  /** Seconds and minutes in the file; read by readLocalLimits. */
  localModels?: unknown;
  engineTimeoutMinutes?: number;
  verifyTimeoutMinutes?: number;
  pollSeconds?: number;
  engines?: Partial<Config['engines']>;
  publish?: Partial<PublishConfig> & { minGapSeconds?: number };
  scout?: Partial<ScoutConfig>;
};

/**
 * Project folders from env AUTOBOTS_ROOTS (separated like PATH: `:` on Linux and macOS, `;` on Windows), or null when unset.
 * Used by the Docker image, where the repos are mounted at a fixed place. `roots` in config.json still wins.
 */
export function envRoots(env: NodeJS.ProcessEnv = process.env): string[] | null {
  const list = (env.AUTOBOTS_ROOTS ?? '').split(delimiter).map((r) => r.trim()).filter(Boolean);
  return list.length ? list.map((r) => resolve(r)) : null;
}

export function defaults(home: string): Config {
  return {
    home,
    roots: envRoots() ?? [dirname(PROJECT_ROOT)],
    deliver: 'merge',
    concurrency: 8,
    perRepo: 4,
    planners: 8,
    maxAttempts: 2,
    engineTimeoutMs: 20 * 60_000,
    verifyTimeoutMs: 10 * 60_000,
    pollMs: 5_000,
    retryBlockedMin: 60,
    autoqueue: true,
    ci: true,
    port: 4790,
    scout: { repoHours: 6, gapMin: 10, maxPerDay: 30, autoQueue: true },
    name: process.env.AUTOBOTS_NAME || hostname(),
    host: '127.0.0.1',
    token: process.env.AUTOBOTS_TOKEN ?? '',
    peers: [],
    ignoredPeers: [],
    discovery: true,
    disabledProviders: [],
    engines: { order: ['claude', 'codex', 'antigravity', 'bionic', 'api'], custom: {} },
    repos: {},
    codeIndex: true,
    localModels: DEFAULT_LOCAL,
    orchestrator: true,
    outsideFixes: true,
    mcpServers: {},
    publish: { url: process.env.AUTOBOTS_PUBLISH_URL ?? '', token: process.env.AUTOBOTS_PUBLISH_TOKEN ?? '', minGapMs: 2 * 60_000 },
    notifyWebhook: process.env.AUTOBOTS_NOTIFY_WEBHOOK ?? '',
    onboarding: { done: false, at: '' },
    rootsChosen: false,
  };
}

/**
 * Merge `patch` into `<home>/config.json` (top-level keys only), keeping everything else the user wrote.
 * Written through a temp file and a rename, so a crash never leaves half a file. Throws when the existing file is not valid JSON.
 */
export function saveConfigKeys(home: string, patch: Record<string, unknown>): void {
  mkdirSync(home, { recursive: true });
  const f = join(home, 'config.json');
  let file: Record<string, unknown> = {};
  if (existsSync(f)) {
    try {
      const v: unknown = JSON.parse(readFileSync(f, 'utf8'));
      if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
      file = v as Record<string, unknown>;
    } catch {
      throw new Error('config.json is not valid JSON, so the change could not be saved; fix or delete the file');
    }
  }
  const tmp = `${f}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...file, ...patch }, null, 2) + '\n');
  renameSync(tmp, f);
}

/** Load `<home>/config.json` over the defaults. Bad values fall back to defaults. */
export function loadConfig(home = process.env.AUTOBOTS_HOME ?? join(PROJECT_ROOT, 'data'), over: Partialish = {}): Config {
  mkdirSync(home, { recursive: true });
  const base = defaults(home);
  let file: Partialish = {};
  const p = join(home, 'config.json');
  if (existsSync(p)) {
    try {
      file = JSON.parse(readFileSync(p, 'utf8'));
    } catch (e) {
      console.warn(`config.json ignored: ${(e as Error).message}`);
    }
  }
  const m = { ...file, ...over };
  const num = (v: unknown, d: number, min = 1) => (typeof v === 'number' && v >= min ? v : d);
  return {
    ...base,
    roots: Array.isArray(m.roots) && m.roots.length ? m.roots.map((r) => resolve(expandHome(String(r)))) : base.roots,
    deliver: m.deliver && ['merge', 'pr', 'branch'].includes(m.deliver) ? m.deliver : base.deliver,
    concurrency: Math.min(num(m.concurrency, base.concurrency), 64),
    perRepo: Math.min(num(m.perRepo, base.perRepo), 16),
    planners: Math.min(num(m.planners, base.planners), 32),
    maxAttempts: num(m.maxAttempts, base.maxAttempts),
    engineTimeoutMs: num(m.engineTimeoutMinutes, 20) * 60_000,
    verifyTimeoutMs: num(m.verifyTimeoutMinutes, 10) * 60_000,
    pollMs: m.pollMs ?? num(m.pollSeconds, 5) * 1000,
    retryBlockedMin: num(m.retryBlockedMin, base.retryBlockedMin, 0),
    autoqueue: m.autoqueue ?? base.autoqueue,
    ci: m.ci ?? base.ci,
    port: typeof m.port === 'number' && m.port >= 0 ? m.port : base.port,
    scout: {
      repoHours: num(m.scout?.repoHours, base.scout.repoHours, 0),
      gapMin: num(m.scout?.gapMin, base.scout.gapMin, 0),
      maxPerDay: Math.min(Math.floor(num(m.scout?.maxPerDay, base.scout.maxPerDay, 0)), SCOUT_MAX_PER_DAY_CEILING),
      autoQueue: typeof m.scout?.autoQueue === 'boolean' ? m.scout.autoQueue : base.scout.autoQueue,
    },
    name: m.name || base.name,
    // env AUTOBOTS_HOST wins over the file: a container must listen on 0.0.0.0 even when it reuses a data folder written by a desktop install.
    host: process.env.AUTOBOTS_HOST || m.host || base.host,
    token: m.token || base.token,
    peers: Array.isArray(m.peers) ? m.peers.filter((p) => p && p.url && p.name) : [],
    ignoredPeers: Array.isArray(m.ignoredPeers) ? m.ignoredPeers.filter((x): x is string => typeof x === 'string') : [],
    discovery: typeof m.discovery === 'boolean' ? m.discovery : base.discovery,
    disabledProviders: Array.isArray(m.disabledProviders) ? m.disabledProviders : [],
    engines: {
      order: m.engines?.order ?? base.engines.order,
      custom: m.engines?.custom ?? {},
    },
    repos: m.repos ?? {},
    codeIndex: m.codeIndex ?? base.codeIndex,
    localModels: readLocalLimits(m.localModels),
    orchestrator: typeof m.orchestrator === 'boolean' ? m.orchestrator : base.orchestrator,
    outsideFixes: typeof m.outsideFixes === 'boolean' ? m.outsideFixes : base.outsideFixes,
    publish: {
      url: (typeof m.publish?.url === 'string' && m.publish.url ? m.publish.url : base.publish.url).replace(/\/+$/, ''),
      token: typeof m.publish?.token === 'string' && m.publish.token ? m.publish.token : base.publish.token,
      // Workers KV free plan allows 1,000 writes a day, so never push more often than once a minute.
      minGapMs: Math.max(60, num(m.publish?.minGapSeconds, base.publish.minGapMs / 1000)) * 1000,
    },
    mcpServers: Object.fromEntries(
      Object.entries(m.mcpServers ?? {}).filter(([n, s]) => /^[\w-]+$/.test(n) && s && typeof s.command === 'string' && Array.isArray(s.args ?? [])).map(([n, s]) => [n, { ...s, args: s.args ?? [] }]),
    ),
    notifyWebhook: typeof m.notifyWebhook === 'string' && m.notifyWebhook ? m.notifyWebhook : base.notifyWebhook,
    onboarding: { done: m.onboarding?.done === true, at: typeof m.onboarding?.at === 'string' ? m.onboarding.at : '' },
    rootsChosen: (Array.isArray(m.roots) && m.roots.length > 0) || envRoots() !== null,
  };
}

/** Load KEY=VALUE pairs from `.env` into process.env (never overrides). */
export function loadEnv(file = join(PROJECT_ROOT, '.env')) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && m[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2]!.replace(/^["']|["']$/g, '');
  }
}

/** A repo's `deploy` setting, checked. null when it is missing or names nothing to run or watch. */
export function deployConfig(rc: RepoConfig['deploy']): DeployConfig | null {
  if (!rc || typeof rc !== 'object') return null;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const workflow = str(rc.workflow);
  const command = str(rc.command);
  const healthUrl = str(rc.healthUrl) && /^https?:\/\//i.test(rc.healthUrl!) ? rc.healthUrl!.trim() : undefined;
  if (!workflow && !command && !healthUrl) return null;
  const mins = typeof rc.timeoutMinutes === 'number' && rc.timeoutMinutes > 0 ? rc.timeoutMinutes : 30;
  const fixes = typeof rc.maxFixes === 'number' && rc.maxFixes >= 0 ? Math.min(Math.floor(rc.maxFixes), 5) : 2;
  return {
    ...(workflow ? { workflow, dispatch: rc.dispatch === true } : {}),
    ...(command ? { command } : {}),
    ...(healthUrl ? { healthUrl } : {}),
    timeoutMs: mins * 60_000,
    maxFixes: fixes,
  };
}
