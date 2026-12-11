import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// The version the app reports: package.json is the one source, read the same way as the CLI does.
export function appVersion(): string {
  return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }).version ?? '0.0.0';
}

export interface BuildInfo {
  /** Short commit hash of the code that is running, or '' outside a git checkout. */
  commit: string;
  /** UTC ISO time of that commit: this app has no build step, so the commit is the build. */
  builtAt: string;
}

let cached: BuildInfo | undefined;
/** Read once: the stamp of the checkout the server started from. Stale-server checks compare it with the repo. */
export function buildInfo(): BuildInfo {
  if (cached) return cached;
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%h %cI'], { cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
    const [commit = '', date = ''] = out.split(' ');
    cached = { commit, builtAt: date ? new Date(date).toISOString() : '' };
  } catch {
    cached = { commit: '', builtAt: '' };
  }
  return cached;
}

// What GET /api/health returns. Uptime is measured from the moment the server started.
export function healthInfo(startedAt: number, now: number = Date.now(), version: string = appVersion(), build: BuildInfo = buildInfo()) {
  return { status: 'ok', version, commit: build.commit, builtAt: build.builtAt, startedAt: new Date(startedAt).toISOString(), uptimeSeconds: Math.max(0, Math.floor((now - startedAt) / 1000)) };
}
