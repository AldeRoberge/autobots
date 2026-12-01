import type { Task } from './types.ts';
import { failuresIn } from './verify.ts';

/** What a blocked task needs from you, and why: shown as "Needs you to <to>" with <why> under it. */
export interface Ask {
  to: string;
  why: string;
}

const tries = (n: number) => (n > 1 ? `after ${n} attempts` : 'on its only attempt');
const listOf = (xs: string[], max = 3) => xs.slice(0, max).join(', ') + (xs.length > max ? ` and ${xs.length - max} more` : '');

/**
 * Turn the reason a task got blocked into the concrete thing you have to do about it. Uses what the last attempt
 * recorded (the failing check command, whether the base already fails it, the failing tests) so the ask is specific.
 */
export function askFor(t: Task): Ask | null {
  const ask = derive(t);
  return ask && { to: ask.to, why: ask.why[0]!.toUpperCase() + ask.why.slice(1) };
}

function derive(t: Task): Ask | null {
  if (t.status !== 'blocked') return null;
  const a = t.attempts.at(-1);
  const reason = (t.note || a?.reason || '').trim();
  const n = t.attempts.filter((x) => x.outcome === a?.outcome).length || t.attempts.length;
  const engine = a?.engine || 'the engine';

  if (a?.outcome === 'no-change' || /without changing any code/.test(reason)) {
    return {
      to: 'decide whether to retry or drop this task',
      why: `${engine} finished ${tries(n)} without changing any code. The work may already be done, or the task may be too vague to act on. Reword it and retry, or cancel it.`,
    };
  }

  // The repo's checks. Prefer what the attempt recorded; older attempts only have it in the detail text.
  const detail = a?.detail ?? '';
  const head = /^`([^`]+)` (timed out|exited \d+)/.exec(detail);
  const check = a?.failedCheck ?? head?.[1];
  if (/checks failed/.test(reason) || (a?.outcome === 'verify-failed' && check)) {
    const cmd = check ? `\`${check}\`` : 'the checks';
    const tests = failuresIn(detail);
    const failing = tests.length ? ` Failing: ${listOf(tests)}.` : '';
    if (a?.preexisting === true || /already fails on/.test(reason)) {
      return { to: `fix ${cmd} on the main branch of ${t.repo}`, why: `${cmd} already fails there without this change, so no work can merge until it passes.${failing}` };
    }
    if (head?.[2] === 'timed out') {
      return { to: `look at why ${cmd} times out`, why: `${cmd} ran past the time limit ${tries(n)}. It may hang, or need a longer verify timeout.` };
    }
    if (a?.preexisting === false || /this change broke/.test(reason)) {
      return { to: `look at why this change breaks ${cmd}`, why: `${cmd} passes without the change and fails with it, ${tries(n)}.${failing} Fix it by hand on the branch, or reword the task and retry.` };
    }
    return { to: check ? `look at the failing check ${cmd}` : 'look at the failing checks', why: `${cmd} failed ${tries(n)}${head ? ` (${head[2]})` : ''}.${failing} Open the task to read the log.` };
  }

  if (/installing the dependencies failed/.test(reason)) {
    return { to: `fix the dependency install for ${t.repo}`, why: `installing packages failed ${tries(n)}, so the checks never ran. Try the install yourself to see the error.` };
  }
  if (/looks like a secret/.test(reason)) {
    return { to: 'check the change for a leaked secret', why: 'it adds something shaped like an API key or private key, so it was not shipped. Remove it or confirm it is safe, then retry.' };
  }
  if (/conflict markers/.test(reason)) {
    return { to: 'clean up conflict markers in the change', why: 'the change contains <<<<<<< or >>>>>>> lines, so it was not shipped.' };
  }
  if (/said it created/.test(reason)) {
    return { to: 'check what the engine actually did', why: `${reason.replace(/^the engine/, engine)}. Its report does not match the change.` };
  }
  if (/could not push the branch/.test(reason)) {
    return { to: `check that this computer can push to ${t.repo}`, why: `pushing the branch failed ${tries(n)}. Git credentials or branch protection may be blocking it.` };
  }
  if (/ timed out$/.test(reason)) {
    return { to: 'split this task or give it more time', why: `${reason} ${tries(n)}. The task may be too big for one run.` };
  }
  if (a?.outcome === 'engine-error' && / failed$/.test(reason)) {
    return { to: `check that ${engine} works on this computer`, why: `${reason} ${tries(n)}. Open the task to see its output.` };
  }
  if (a?.outcome === 'engine-error' && /could not answer|at its limit|times in a row/.test(reason)) {
    return {
      to: `retry on another engine, or fix ${engine}`,
      why: `${reason.replace(/[.!?]+$/, '')}. The task itself never ran to the end. Use "Retry with…" to pick a different engine, or open Providers to see why ${engine} is failing.`,
    };
  }
  if (/unexpected error/.test(reason)) {
    return { to: 'look at the error in the task log', why: `Autobots hit an ${reason}, ${tries(n)}.` };
  }
  return { to: 'look at what went wrong', why: reason ? `${reason}${/[.!?]$/.test(reason) ? '' : '.'}` : 'the task stopped without a reason. Open it to read the log.' };
}
