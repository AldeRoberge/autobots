import { existsSync, readFileSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { ask, codeHitsFor, codeTools, type AskEvent, type AskTurn } from '../ask.ts';
import { HttpError, json, sendFile, type Route } from '../http.ts';
import { routeRequest } from '../brain.ts';
import { routeText } from '../route.ts';
import { healthInfo } from '../health.ts';
import { exportSettings, importSettings } from '../settingsfile.ts';
import { oneLine } from '../util.ts';
import type { ServerCtx } from './context.ts';

// The whole view, the live stream, screenshots, pausing, scouting and the Ask box.
export function coreRoutes(s: ServerCtx): Route[] {
  const { r, cfg, store } = s;
  return [
    { method: 'GET', path: '/api/state', handle: ({ res }) => json(res, 200, s.view()) },
    // Version and uptime for dashboards and keepalives (src/health.ts).
    { method: 'GET', path: '/api/health', handle: ({ res }) => json(res, 200, healthInfo(s.r.startedAt)) },
    // CHANGELOG.md as written, for the Changelog page and Settings > About.
    { method: 'GET', path: '/api/changelog', handle: ({ res }) => json(res, 200, { markdown: readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8') }) },
    // The non-secret, non-executable part of config.json (src/settingsfile.ts), to carry to another computer.
    { method: 'GET', path: '/api/settings/export', handle: ({ res }) => json(res, 200, exportSettings(cfg.home)) },
    {
      method: 'POST',
      path: '/api/settings/import',
      handle: ({ res, body: b }) => {
        try {
          json(res, 200, importSettings(cfg.home, b.settings));
        } catch (e) {
          throw new HttpError(400, 'bad_settings', oneLine(String((e as Error).message), 200));
        }
      },
    },
    { method: 'GET', path: '/api/summary', handle: ({ res }) => json(res, 200, s.summary()) },
    { method: 'GET', path: '/api/ops', handle: ({ res }) => json(res, 200, { now: Date.now(), ops: r.ops.list(), recent: r.ops.recent() }) },
    {
      method: 'GET',
      path: '/api/events',
      handle: ({ req, res }) => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write(`retry: 2000\nevent: state\ndata: ${JSON.stringify(s.view())}\n\n`);
        s.clients.add(res);
        req.on('close', () => s.clients.delete(res));
      },
    },
    {
      method: 'GET',
      path: /^\/evidence\/([\w.-]+\.png)$/,
      handle: ({ res, params }) => {
        const f = normalize(join(cfg.home, 'evidence', params[0]!));
        if (!f.startsWith(join(cfg.home, 'evidence') + sep) || !existsSync(f)) throw new HttpError(404, 'not_found', 'no such screenshot');
        sendFile(res, f, 'public, max-age=86400');
      },
    },
    // Which project is this sentence about? A model reads it against every project, so the command box needs no project picked first.
    // Plain word matching is only the fallback when no model answers.
    {
      method: 'POST',
      path: '/api/route',
      handle: async ({ res, body: b }) => {
        const text = String(b.text ?? '');
        const words = routeText(text, r.repos.map((x) => x.name));
        json(res, 200, await routeRequest(r, text, words, AbortSignal.timeout(20_000)).catch(() => words));
      },
    },
    {
      method: 'POST',
      path: '/api/runner',
      handle: ({ res, body: b }) => {
        store.mutate((st) => void (st.paused = !!b.paused));
        if (!b.paused) void r.tick();
        json(res, 200, { paused: store.state.paused });
      },
    },
    // Start one of this computer's self-hosted GitHub runner services. Answers at once; the progress and the outcome
    // show on that runner in the machine reading, so linked computers (whose forwarded calls time out) see it too.
    {
      method: 'POST',
      path: '/api/machine/runners/start',
      handle: ({ res, body: b }) => {
        try {
          json(res, 202, r.machine.startRunner(String(b.name ?? ''), s.push));
        } catch (e) {
          throw new HttpError(400, 'bad_runner', oneLine(String((e as Error).message), 200));
        }
      },
    },
    {
      method: 'POST',
      path: '/api/scout',
      handle: ({ res, body: b }) => {
        store.mutate((st) => void (st.scouting = !!b.on));
        json(res, 200, { scouting: store.state.scouting });
      },
    },
    {
      method: 'POST',
      path: '/api/orchestrate',
      handle: async ({ res }) => {
        const { decisions, suggested } = await r.orchestrate();
        s.push();
        json(res, 200, { decisions, suggested });
      },
    },
    {
      method: 'POST',
      path: '/api/ask',
      handle: async ({ res, body: b }) => {
        const turns = (Array.isArray(b.messages) ? b.messages : []).filter((x): x is AskTurn => !!x && (x.role === 'user' || x.role === 'assistant') && typeof x.content === 'string');
        if (turns.at(-1)?.role !== 'user' || !turns.at(-1)!.content.trim()) throw new HttpError(400, 'bad_question', 'say what you want to ask');
        const mode = b.mode === 'fast' ? 'fast' : 'smart';
        const fanout = Math.min(5, Math.max(1, Number(b.fanout) || 3));
        const pg = b.page && typeof b.page === 'object' ? (b.page as Record<string, unknown>) : {};
        const page = Object.fromEntries((['view', 'project', 'task'] as const).filter((k) => typeof pg[k] === 'string' && pg[k]).map((k) => [k, oneLine(String(pg[k]), 120)]));
        // Server-sent events over this POST: the page shows each answer the moment it lands.
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        const ac = new AbortController();
        res.on('close', () => ac.abort());
        const emit = (e: AskEvent) => {
          if (!res.writableEnded) res.write(`data: ${JSON.stringify(e)}\n\n`);
        };
        try {
          await ask(
            { registry: r.registry, runner: r, tools: codeTools(r), snapshot: s.view(), tasks: store.state.tasks, computer: cfg.name, codeHits: codeHitsFor(r) },
            turns,
            { mode, fanout, page, signal: AbortSignal.any([ac.signal, AbortSignal.timeout(150_000)]) },
            emit,
          );
        } catch (e) {
          emit({ type: 'error', message: oneLine(String((e as Error)?.message ?? e), 200) });
          emit({ type: 'done', ms: 0 });
        }
        res.end();
      },
    },
  ];
}
