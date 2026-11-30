import { readFileSync } from 'node:fs';

/**
 * The coding-agent CLIs autobots can install and drive, from scripts/harnesses.json: the one list the installer, the
 * first-run guide, the fleet scan and both install scripts share (see that file's $comment).
 */
export interface Harness {
  /** The name the install scripts know the tool by (their -Only / --only value). */
  name: string;
  /** The command autobots runs. */
  command: string;
  label: string;
  /** How the install scripts install it. */
  install: 'npm' | 'native' | 'uv';
  /** Its npm package, when it has one. */
  npm?: string;
  /** install-harnesses.sh cannot install it (it reports it as "install it yourself"). */
  windowsOnly?: boolean;
  /** How the fleet scan names it and spots it among running processes. */
  process?: { name: string; pattern: string };
}

export const HARNESSES_FILE = new URL('../scripts/harnesses.json', import.meta.url);

export const HARNESSES: readonly Harness[] = (JSON.parse(readFileSync(HARNESSES_FILE, 'utf8')) as { harnesses: Harness[] }).harnesses;

export function harnessNamed(name: string): Harness {
  const h = HARNESSES.find((x) => x.name === name);
  if (!h) throw new Error(`scripts/harnesses.json has no "${name}"`);
  return h;
}
