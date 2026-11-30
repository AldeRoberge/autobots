import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { saveConfigKeys } from './config.ts';
import { candidateScanRoots, driveRoots, scanForRepos, suggestRoots, type RootSuggestion } from './discover.ts';
import { checkBasics, engineGuide, OS_NAME, platformOf, STARTER_TASKS, type BasicCheck, type Platform, type StarterTask } from './firstrun.ts';
import type { Runner } from './runner.ts';

/**
 * First-run setup, shared by the dashboard's Setup tab and `autobots onboard`:
 * what is ready, what is missing, a background scan for git clones, and saving the chosen project folders.
 */

export type StepStatus = 'ok' | 'todo' | 'warn';
export interface OnboardingStep {
  id: 'basics' | 'folders' | 'engines' | 'providers' | 'accounts' | 'firstTask';
  label: string;
  status: StepStatus;
  detail: string;
}
/** How to get one engine that is not ready yet, for this computer's operating system. */
export interface EngineHelp {
  name: string;
  label: string;
  /** Why it is not ready, in the engine's words. */
  reason: string;
  /** How to install it here; null when it is installed (then only sign-in is left) or has no install for this OS. */
  install: string | null;
  signIn: string;
  docs: string;
}
export interface OnboardingView {
  /** The dashboard should send a new user to the Setup tab: setup is not finished and nothing can run yet. */
  needs: boolean;
  done: boolean;
  steps: OnboardingStep[];
  roots: string[];
  /** false while roots are only the built-in default (the folder that holds autobots). */
  rootsChosen: boolean;
  repos: number;
  /** The operating system the advice is for. */
  platform: Platform;
  os: string;
  basics: BasicCheck[];
  engineHelp: EngineHelp[];
  /** The one thing to do next, as a sentence; null when everything is done. */
  next: string | null;
  /** Small, safe first tasks to offer. */
  starters: StarterTask[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * `opts.tasks` overrides the number of tasks ever queued (the terminal wizard works on a throwaway state);
 * `opts.basics` lets tests fake the installed tools.
 */
export function onboardingStatus(r: Runner, opts: { tasks?: number; basics?: BasicCheck[]; platform?: Platform } = {}): OnboardingView {
  const { cfg } = r;
  const platform = opts.platform ?? platformOf();
  const basics = opts.basics ?? checkBasics({ platform });
  const engines = r.engineStatus();
  const readyEngines = engines.filter((e) => e.ready);
  const providers = r.registry.list();
  const keyed = providers.filter((p) => p.health.status !== 'disabled' && p.missing.length === 0);
  const accounts = (r.accounts?.list() ?? []).filter((a) => a.status === 'ok');
  const missingRoots = cfg.roots.filter((d) => !isDir(d));
  const folders: OnboardingStep = r.repos.length
    ? { id: 'folders', label: 'Project folders', status: missingRoots.length ? 'warn' : 'ok', detail: `${plural(r.repos.length, 'project')} found in ${plural(cfg.roots.length, 'folder')}${cfg.rootsChosen ? '' : ' (default folder: the one that holds autobots)'}${missingRoots.length ? `; missing: ${missingRoots.join(', ')}` : ''}` }
    : { id: 'folders', label: 'Project folders', status: 'todo', detail: `No git projects found in ${cfg.roots.join(', ')}. Scan this computer or pick the folder that holds your clones.` };
  const eng: OnboardingStep = readyEngines.length
    ? { id: 'engines', label: 'AI engines', status: 'ok', detail: `Ready: ${readyEngines.map((e) => e.name).join(', ')}` }
    : { id: 'engines', label: 'AI engines', status: 'todo', detail: 'No coding engine is ready. Install and sign in to Claude Code, Codex or Antigravity, or add an API key below.' };
  const prov: OnboardingStep = keyed.length
    ? { id: 'providers', label: 'API keys', status: 'ok', detail: `${plural(keyed.length, 'provider')} with a key: ${keyed.slice(0, 5).map((p) => p.name).join(', ')}${keyed.length > 5 ? ', …' : ''}` }
    : { id: 'providers', label: 'API keys', status: readyEngines.length ? 'warn' : 'todo', detail: 'No provider has a key yet. Several have a free tier; add one to let autobots plan and answer questions.' };
  const acc: OnboardingStep = accounts.length
    ? { id: 'accounts', label: 'Subscriptions', status: 'ok', detail: `Signed in: ${accounts.map((a) => a.label).slice(0, 4).join(', ')}` }
    : { id: 'accounts', label: 'Subscriptions', status: 'warn', detail: 'Optional: sign in to Claude or ChatGPT to track subscription usage and spend.' };
  const missingRequired = basics.filter((b) => b.required && !b.ok);
  const missingOptional = basics.filter((b) => !b.required && !b.ok);
  const bas: OnboardingStep = missingRequired.length
    ? { id: 'basics', label: 'Basics', status: 'todo', detail: missingRequired.map((b) => `${b.detail}. Fix: ${b.fix}`).join(' ') }
    : missingOptional.length
      ? { id: 'basics', label: 'Basics', status: 'warn', detail: `Node and git are ready. ${missingOptional.map((b) => `${b.detail}. To add it: ${b.fix}`).join(' ')}` }
      : { id: 'basics', label: 'Basics', status: 'ok', detail: basics.map((b) => b.detail).join(', ') };
  const taskCount = opts.tasks ?? r.store.state.tasks.length;
  const first: OnboardingStep = taskCount
    ? { id: 'firstTask', label: 'First task', status: 'ok', detail: `${plural(taskCount, 'task')} queued so far` }
    : { id: 'firstTask', label: 'First task', status: 'todo', detail: r.repos.length ? 'Give autobots something small to do on one of your projects, to see it work end to end.' : 'Once a project folder is set, give autobots a small first task.' };
  const steps = [bas, folders, eng, prov, acc, first];
  const nothingRuns = !readyEngines.length && !keyed.length;
  const engineHelp: EngineHelp[] = readyEngines.length
    ? []
    : engines.flatMap((e) => {
        const g = engineGuide(e.name);
        if (!g) return [];
        const notInstalled = /not installed/.test(e.reason ?? '');
        const install = notInstalled ? g.install[platform] : null;
        if (notInstalled && !install) return [];
        return [{ name: g.name, label: g.label, reason: e.reason ?? 'not ready', install, signIn: g.signIn, docs: g.docs }];
      });
  return {
    needs: !cfg.onboarding.done && (folders.status === 'todo' || nothingRuns || bas.status === 'todo'),
    done: cfg.onboarding.done,
    steps,
    roots: cfg.roots,
    rootsChosen: cfg.rootsChosen,
    repos: r.repos.length,
    platform,
    os: OS_NAME[platform],
    basics,
    engineHelp,
    next: nextStep(steps, engineHelp),
    starters: STARTER_TASKS,
  };
}

/** The single most useful thing to do now, in the order that unblocks the most. */
export function nextStep(steps: OnboardingStep[], engineHelp: EngineHelp[] = []): string | null {
  const by = Object.fromEntries(steps.map((s) => [s.id, s])) as Record<OnboardingStep['id'], OnboardingStep | undefined>;
  if (by.basics?.status === 'todo') return `Install what is missing: ${by.basics.detail}`;
  if (by.folders?.status === 'todo') return 'Tell autobots where your git projects are: scan this computer or pick the folder that holds your clones.';
  if (by.engines?.status === 'todo' && by.providers?.status === 'todo') {
    const h = engineHelp[0];
    return h ? `Get a coding engine: ${h.install ? `install ${h.label} (${h.install}), then ` : ''}${h.signIn}. Or add a free API key.` : 'Get a coding engine ready, or add an API key.';
  }
  if (by.firstTask?.status === 'todo') return 'Queue a small first task and watch it on the dashboard.';
  return null;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Check a list of folders the user typed: absolute, existing directories, no duplicates. Throws a sentence for the first bad one. */
export function validateRoots(list: unknown): string[] {
  if (!Array.isArray(list) || !list.length) throw new Error('choose at least one folder');
  if (list.length > 50) throw new Error('that is too many folders (at most 50)');
  const out: string[] = [];
  for (const x of list) {
    if (typeof x !== 'string' || !x.trim()) throw new Error('every folder must be a path');
    const p = resolve(x.trim().replace(/^["']|["']$/g, ''));
    if (!isDir(p)) throw new Error(`"${p}" is not a folder that exists on this computer`);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** Save the project folders, use them now (no restart) and rescan. Returns the number of projects found. */
export async function applyRoots(r: Runner, roots: string[]): Promise<number> {
  saveConfigKeys(r.cfg.home, { roots });
  r.cfg.roots = roots;
  r.cfg.rootsChosen = true;
  await r.refresh();
  return r.repos.length;
}

/** Remember that setup was finished (or skipped), so the dashboard stops steering the user to it. */
export function markDone(r: Runner): void {
  const onboarding = { done: true, at: new Date().toISOString() };
  saveConfigKeys(r.cfg.home, { onboarding });
  r.cfg.onboarding = onboarding;
}

export type ScanMode = 'common' | 'folder' | 'drive';
export interface ScanJob {
  id: number;
  mode: ScanMode;
  state: 'running' | 'done' | 'cancelled';
  startedAt: number;
  /** Folders looked at so far. */
  dirs: number;
  repos: string[];
  suggestions: RootSuggestion[];
  /** The scan hit its time or count limit before it ran out of folders. */
  truncated: boolean;
  /** Where it is looking. */
  from: string[];
}

/** One background scan at a time: starting another cancels the one running. */
export class Scans {
  private seq = 0;
  private job: ScanJob | null = null;
  private ctl: AbortController | null = null;

  start(mode: ScanMode, opts: { path?: string; roots?: string[]; onChange?: () => void } = {}): ScanJob {
    this.ctl?.abort();
    let from: string[];
    let depth: number;
    let maxMs: number;
    let maxRepos = 2000;
    if (mode === 'folder') {
      const p = resolve((opts.path ?? '').trim().replace(/^["']|["']$/g, ''));
      if (!opts.path?.trim() || !isDir(p)) throw new Error(`"${opts.path ?? ''}" is not a folder that exists on this computer`);
      from = [p];
      depth = 4;
      maxMs = 60_000;
    } else if (mode === 'drive') {
      from = driveRoots();
      depth = 6;
      maxMs = 5 * 60_000;
      maxRepos = 5000;
    } else {
      from = candidateScanRoots(opts.roots ?? []);
      depth = 3;
      maxMs = 25_000;
    }
    const ctl = new AbortController();
    this.ctl = ctl;
    const job: ScanJob = { id: ++this.seq, mode, state: 'running', startedAt: Date.now(), dirs: 0, repos: [], suggestions: [], truncated: false, from };
    this.job = job;
    const sync = () => {
      job.suggestions = suggestRoots(job.repos);
      opts.onChange?.();
    };
    void scanForRepos(from, {
      maxDepth: depth,
      maxMs,
      maxRepos,
      signal: ctl.signal,
      onFound: (p) => {
        job.repos.push(p);
      },
      onProgress: (n) => {
        job.dirs = n;
      },
    })
      .then((res) => {
        job.dirs = res.dirs;
        job.truncated = res.truncated && !ctl.signal.aborted;
        job.state = ctl.signal.aborted ? 'cancelled' : 'done';
      })
      .catch(() => {
        job.state = 'done';
      })
      .finally(sync);
    return job;
  }

  /** The scan with this id (or the latest), with suggestions up to date. null when none has run or the id is stale. */
  view(id?: number): ScanJob | null {
    const j = this.job;
    if (!j || (id !== undefined && j.id !== id)) return null;
    if (j.state === 'running') j.suggestions = suggestRoots(j.repos);
    return j;
  }

  cancel(): void {
    this.ctl?.abort();
  }
}
