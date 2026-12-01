import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveConfigKeys } from './config.ts';

// Export and import of settings. A whitelist, on purpose: only plain values that hold no secret and run nothing. Tokens, keys,
// peers, the publish target, webhooks, custom engines, MCP servers and per-project commands are never written out or read back.

type Check = (v: unknown) => boolean;
const num: Check = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const bool: Check = (v) => typeof v === 'boolean';
const strings: Check = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const nums = (v: unknown, keys: string[], flags: string[] = []) =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, x]) => (keys.includes(k) && num(x)) || (flags.includes(k) && bool(x)));

const SAFE: Record<string, Check> = {
  deliver: (v) => v === 'merge' || v === 'pr' || v === 'branch',
  concurrency: num,
  perRepo: num,
  planners: num,
  maxAttempts: num,
  engineTimeoutMinutes: num,
  verifyTimeoutMinutes: num,
  retryBlockedMin: num,
  autoqueue: bool,
  ci: bool,
  codeIndex: bool,
  orchestrator: bool,
  outsideFixes: bool,
  disabledProviders: strings,
  scout: (v) => nums(v, ['repoHours', 'gapMin', 'maxPerDay'], ['autoQueue']),
  // Engine names only; a name that is not an engine on this computer is simply never used.
  engines: (v) => !!v && typeof v === 'object' && Object.keys(v).join() === 'order' && strings((v as { order: unknown }).order),
};

function readFile(home: string): Record<string, unknown> {
  const f = join(home, 'config.json');
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>) : {};
}

/** The safe part of config.json: what you set yourself, without defaults. */
export function exportSettings(home: string): Record<string, unknown> {
  const file = readFile(home);
  const out: Record<string, unknown> = {};
  for (const [k, ok] of Object.entries(SAFE)) {
    const v = k === 'engines' ? ((file.engines as { order?: unknown } | undefined)?.order ? { order: (file.engines as { order: unknown }).order } : undefined) : file[k];
    if (v !== undefined && ok(v)) out[k] = v;
  }
  return out;
}

/** Merges the safe keys of `input` into config.json and says which were taken and which refused. Takes effect after a restart. */
export function importSettings(home: string, input: unknown): { applied: string[]; ignored: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('that is not a settings file');
  const patch: Record<string, unknown> = {};
  const ignored: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    if (!Object.hasOwn(SAFE, k) || !SAFE[k]!(v)) ignored.push(k);
    else patch[k] = k === 'engines' ? { ...(readFile(home).engines as object | undefined), ...(v as object) } : v;
  }
  if (Object.keys(patch).length) saveConfigKeys(home, patch);
  return { applied: Object.keys(patch), ignored };
}
