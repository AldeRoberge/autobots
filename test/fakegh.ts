import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * Put a fake `gh` first on PATH. It answers by the longest route that prefixes its arguments (joined by spaces),
 * and records every call. POSIX only: src code spawns plain `gh` without a shell, which on Windows finds only gh.exe.
 */
export interface FakeGh {
  calls(): string[];
  restore(): void;
}
export type GhRoutes = Record<string, { code?: number; stdout?: string; stderr?: string }>;

export const canFakeGh = process.platform !== 'win32';

export function fakeGhOnPath(routes: GhRoutes): FakeGh {
  const dir = mkdtempSync(join(tmpdir(), 'autobots-gh-'));
  const log = join(dir, 'calls.log');
  writeFileSync(join(dir, 'routes.json'), JSON.stringify(routes));
  const script = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2).join(' ');
appendFileSync(${JSON.stringify(log)}, args + '\\n');
const routes = JSON.parse(readFileSync(join(__dirname, 'routes.json'), 'utf8'));
const key = Object.keys(routes).filter((k) => args.startsWith(k)).sort((a, b) => b.length - a.length)[0];
const r = key === undefined ? { code: 1, stderr: 'fake gh: no route for ' + args } : routes[key];
if (r.stdout) process.stdout.write(r.stdout);
if (r.stderr) process.stderr.write(r.stderr);
process.exitCode = r.code ?? 0;
`;
  // .cjs next to a package.json-free temp dir: `require` works whatever the repo's module type is.
  writeFileSync(join(dir, 'gh.cjs'), script);
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nexec node "${join(dir, 'gh.cjs')}" "$@"\n`);
  chmodSync(join(dir, 'gh'), 0o755);
  const saved = process.env.PATH ?? '';
  process.env.PATH = dir + delimiter + saved;
  return {
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []),
    restore: () => {
      process.env.PATH = saved;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
