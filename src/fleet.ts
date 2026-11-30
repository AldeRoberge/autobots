import { HARNESSES } from './harnesses.ts';
import { run } from './util.ts';

// Other AI agents running on this computer, whether or not autobots started them. Only names and counts
// are kept: command lines can hold prompts and paths, so they are read and thrown away.

export interface LocalAgent {
  name: string;
  processes: number;
}

const KNOWN: readonly [string, RegExp][] = [
  // The harnesses autobots installs (scripts/harnesses.json), then other agents it only watches for.
  ...HARNESSES.flatMap((h): [string, RegExp][] => (h.process ? [[h.process.name, new RegExp(h.process.pattern, 'i')]] : [])),
  ['Cursor', /\bcursor(-agent)?(\.exe)?\b/i],
  ['LM Studio', /\blm ?studio(\.exe)?\b/i],
  ['Bionic', /\bbionic(\.exe)?\b/i],
];

/** `names` is one process name per line. */
export function matchAgents(names: string): LocalAgent[] {
  const lines = names.split(/\r?\n/).filter(Boolean);
  return KNOWN.map(([name, re]) => ({ name, processes: lines.filter((l) => re.test(l)).length })).filter((a) => a.processes > 0);
}

export async function localAgents(): Promise<LocalAgent[]> {
  const r = process.platform === 'win32' ? await run('tasklist', ['/fo', 'csv', '/nh'], { timeoutMs: 15_000 }) : await run('ps', ['-A', '-o', 'comm='], { timeoutMs: 15_000 });
  if (r.code !== 0) return [];
  return matchAgents(process.platform === 'win32' ? r.stdout.split(/\r?\n/).map((l) => l.split('","')[0]!.replace(/^"/, '')).join('\n') : r.stdout);
}
