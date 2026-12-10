import { readFileSync } from 'node:fs';

// The version the app reports: package.json is the one source, read the same way as the CLI does.
export function appVersion(): string {
  return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }).version ?? '0.0.0';
}

// What GET /api/health returns. Uptime is measured from the moment the server started.
export function healthInfo(startedAt: number, now: number = Date.now(), version: string = appVersion()) {
  return { status: 'ok', version, startedAt: new Date(startedAt).toISOString(), uptimeSeconds: Math.max(0, Math.floor((now - startedAt) / 1000)) };
}
