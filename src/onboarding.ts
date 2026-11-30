import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { saveConfigKeys } from './config.ts';
import { candidateScanRoots, driveRoots, scanForRepos, suggestRoots, type RootSuggestion } from './discover.ts';
import type { Runner } from './runner.ts';

/**
 * First-run setup, shared by the dashboard's Setup tab and `autobots onboard`:
 * what is ready, what is missing, a background scan for git clones, and saving the chosen project folders.
 */

export type StepStatus = 'ok' | 'todo' | 'warn';
export interface OnboardingStep {
  id: 'folders' | 'engines' | 'providers' | 'accounts';
  label: string;
  status: StepStatus;
  detail: string;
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
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function onboardingStatus(r: Runner): OnboardingView {
  const { cfg } = r;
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
  const steps = [folders, eng, prov, acc];
  const nothingRuns = !readyEngines.length && !keyed.length;
  return { needs: !cfg.onboarding.done && (folders.status === 'todo' || nothingRuns), done: cfg.onboarding.done, steps, roots: cfg.roots, rootsChosen: cfg.rootsChosen, repos: r.repos.length };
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
