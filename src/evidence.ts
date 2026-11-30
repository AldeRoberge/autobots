import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { run, sleep, which } from './util.ts';

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
];

/** Commands Chromium-based browsers install on PATH (Windows, Linux package names, Snap and Flatpak-free installs). */
const ON_PATH = ['msedge', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser'];

/** A Chromium-based browser that can take headless screenshots, or null. CHROME_PATH wins when it points at a file. */
export const findBrowser = (): string | null => {
  const own = process.env.CHROME_PATH;
  if (own && existsSync(own)) return own;
  for (const c of ON_PATH) {
    const p = which(c);
    if (p) return p;
  }
  return BROWSERS.find((p) => existsSync(p)) ?? null;
};

/**
 * Start the repo's preview server inside the finished worktree and take a headless screenshot.
 * Returns the PNG file name under `<home>/evidence`, or null with a reason (screenshots never fail a task).
 */
export async function capture(
  home: string,
  name: string,
  pv: { command: string; url: string; waitMs?: number },
  cwd: string,
  signal: AbortSignal,
): Promise<{ file?: string; skipped?: string }> {
  const browser = findBrowser();
  if (!browser) return { skipped: 'no Chrome, Edge or Chromium found for screenshots (set CHROME_PATH to use another one)' };
  const dir = join(home, 'evidence');
  mkdirSync(dir, { recursive: true });
  const file = `${name}.png`;
  const out = join(dir, file);
  const server = new AbortController();
  const stop = () => server.abort();
  signal.addEventListener('abort', stop, { once: true });
  const proc = run(pv.command, [], { cwd, shell: true, signal: server.signal });
  try {
    const deadline = Date.now() + (pv.waitMs ?? 25_000);
    let up = false;
    while (Date.now() < deadline && !signal.aborted) {
      try {
        const r = await fetch(pv.url, { signal: AbortSignal.timeout(2000) });
        if (r.status < 500) {
          up = true;
          break;
        }
      } catch {
        /* not up yet */
      }
      await sleep(500);
    }
    if (!up) return { skipped: `preview did not answer at ${pv.url}` };
    await run(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=1280,900', '--virtual-time-budget=4000', `--screenshot=${out}`, pv.url], { timeoutMs: 45_000, signal });
    return existsSync(out) && statSync(out).size > 1000 ? { file } : { skipped: 'browser produced no screenshot' };
  } finally {
    signal.removeEventListener('abort', stop);
    server.abort();
    await proc;
  }
}
