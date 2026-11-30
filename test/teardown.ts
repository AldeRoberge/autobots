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

/** Remove a test's temp folder, retrying for about 20 seconds while Windows still has a file in it open. */
export function removeTemp(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
