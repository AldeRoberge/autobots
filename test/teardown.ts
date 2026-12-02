import { rmSync } from 'node:fs';
import type { Runner } from '../src/runner.ts';

/**
 * Stop a runner the test made and let its background git and gh work finish. On Windows a folder cannot be deleted
 * while a process runs inside it, so removing a test's projects too early fails with EBUSY.
 */
export async function settle(runner: Runner, timeoutMs = 20_000): Promise<void> {
  await runner.stop();
  const until = Date.now() + timeoutMs;
  while (runner.facts.busy && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
}

/**
 * Remove a test's temp folder, retrying for about 20 seconds while Windows still has a file in it open (EPERM or EBUSY).
 * If it is still locked after that, say so and leave the folder: a leftover temp folder must not fail the test run.
 */
export function removeTemp(dir: string, timeoutMs = 20_000): void {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if ((code !== 'EPERM' && code !== 'EBUSY') || Date.now() > until) {
        if (code === 'EPERM' || code === 'EBUSY') console.warn(`could not remove temp folder ${dir}: still locked (${code})`);
        else throw e;
        return;
      }
      const wait = Date.now() + 100;
      while (Date.now() < wait) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}
