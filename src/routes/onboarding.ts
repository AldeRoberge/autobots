import { HttpError, json, type Route } from '../http.ts';
import { applyRoots, markDone, onboardingStatus, validateRoots } from '../onboarding.ts';
import { expandHome } from '../util.ts';
import type { ServerCtx } from './context.ts';

// First-run setup: what is ready, scanning for projects, picking the project folders.
export function onboardingRoutes(s: ServerCtx): Route[] {
  const { r, cfg, scans, push } = s;
  return [
    { method: 'GET', path: '/api/onboarding', handle: ({ res }) => json(res, 200, onboardingStatus(r)) },
    {
      method: 'GET',
      path: '/api/onboarding/scan',
      handle: ({ res, url }) => {
        const id = url.searchParams.get('id');
        json(res, 200, { scan: scans.view(id ? Number(id) : undefined) });
      },
    },
    {
      method: 'POST',
      path: '/api/onboarding/scan',
      handle: ({ res, body: b }) => {
        const mode = String(b.mode ?? 'common');
        if (mode !== 'common' && mode !== 'folder' && mode !== 'drive') throw new HttpError(400, 'bad_mode', 'mode must be "common", "folder" or "drive"');
        try {
          const job = scans.start(mode, { path: expandHome(String(b.path ?? '').trim()), roots: cfg.roots, onChange: push });
          json(res, 202, { id: job.id });
        } catch (e) {
          throw new HttpError(400, 'bad_path', (e as Error).message);
        }
      },
    },
    {
      method: 'POST',
      path: '/api/onboarding/scan/cancel',
      handle: ({ res }) => {
        scans.cancel();
        json(res, 200, { ok: true });
      },
    },
    {
      method: 'POST',
      path: '/api/onboarding/roots',
      handle: async ({ res, body: b }) => {
        let roots: string[];
        try {
          roots = validateRoots(b.roots);
        } catch (e) {
          throw new HttpError(400, 'bad_roots', (e as Error).message);
        }
        let repos: number;
        try {
          repos = await applyRoots(r, roots);
        } catch (e) {
          throw new HttpError(500, 'save_failed', (e as Error).message);
        }
        r.log.add('info', `project folders set: ${roots.join(', ')} (${repos} projects)`);
        push();
        json(res, 200, { roots, repos });
      },
    },
    {
      method: 'POST',
      path: '/api/onboarding/done',
      handle: ({ res }) => {
        try {
          markDone(r);
        } catch (e) {
          throw new HttpError(500, 'save_failed', (e as Error).message);
        }
        push();
        json(res, 200, { ok: true });
      },
    },
  ];
}
