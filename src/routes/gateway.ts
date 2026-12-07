import { randomBytes } from 'node:crypto';
import { json, type Call, type Route } from '../http.ts';
import { costUsd, readOverrides } from '../pricing.ts';
import { ProviderError, type ChatMessage } from '../providers/types.ts';
import { appName, dayOf, preview } from '../requests.ts';
import { buildGraph } from '../graph.ts';
import { join } from 'node:path';
import { CREDIT_PROVIDERS } from '../credits.ts';
import { anthropicPassthrough, geminiPassthrough, imageRoute, openaiPassthrough } from '../passthrough.ts';
import { appUsageReport, auditReport, costsReport, readJournalEntries, summaryReport } from '../reports.ts';
import type { ServerCtx } from './context.ts';
import { gateFrom } from '../gating.ts';
import { openapiDocument, SCALAR_HTML } from '../openapi.ts';
import { estimateMinutes, readSavings, summarizeSavings } from '../savings.ts';
import { appendLog, DAY } from '../util.ts';

// The OpenAI-compatible endpoint (what vvd-ai-proxy offered on /v1): any OpenAI SDK or curl can point at
// http://127.0.0.1:4790/v1 and every call goes through autobots' provider registry, with failover, and shows up on the
// Requests tab as it happens. Tag each caller with an `X-VVD-App: <name>` header (or `X-Autobots-App`).
// Auth is the server's token when one is set (`Authorization: Bearer <token>`); there is no x-autobots header here.

/** Which provider and model a `model` field asks for. */
export function routeModel(model: string, providerIds: string[]): { only?: string; model?: string } {
  const m = model.trim();
  if (!m || m === 'auto' || m === 'autobots') return {}; // the default chain, each provider's own model
  if (providerIds.includes(m)) return { only: m };
  const slash = m.indexOf('/');
  if (slash > 0 && providerIds.includes(m.slice(0, slash))) return { only: m.slice(0, slash), model: m.slice(slash + 1) };
  return { model: m }; // a model name, tried on each provider of the chain
}

/** Text of the last user message, for the Requests tab. Images are shown as [image]. */
export function lastUserText(messages: unknown[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown; content?: unknown };
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      return m.content.map((p: { type?: unknown; text?: unknown }) => (p?.type === 'text' ? String(p.text ?? '') : p?.type ? `[${String(p.type)}]` : '')).join(' ');
    }
    return undefined;
  }
  return undefined;
}

/** The answer as the OpenAI chat.completion object. */
export function completionBody(o: { id: string; created: number; model: string; message: ChatMessage; tokensIn?: number; tokensOut?: number }) {
  const toolCalls = o.message.tool_calls ?? [];
  const tokensIn = o.tokensIn ?? 0;
  const tokensOut = o.tokensOut ?? 0;
  return {
    id: o.id,
    object: 'chat.completion',
    created: o.created,
    model: o.model,
    choices: [{
      index: 0,
      message: { role: 'assistant', content: o.message.content ?? null, ...(toolCalls.length ? { tool_calls: toolCalls.map((t) => ({ ...t, type: 'function' })) } : {}) },
      finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
    }],
    usage: { prompt_tokens: tokensIn, completion_tokens: tokensOut, total_tokens: tokensIn + tokensOut },
  };
}

/**
 * The same answer as a stream of chat.completion.chunk objects. The answer is complete before this runs, so a failover
 * can never leave half a reply on the wire.
 */
export function streamChunks(o: { id: string; created: number; model: string; message: ChatMessage; tokensIn?: number; tokensOut?: number; includeUsage?: boolean }): object[] {
  const base = { id: o.id, object: 'chat.completion.chunk', created: o.created, model: o.model };
  const toolCalls = o.message.tool_calls ?? [];
  const chunks: object[] = [{ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }];
  if (o.message.content) chunks.push({ ...base, choices: [{ index: 0, delta: { content: o.message.content }, finish_reason: null }] });
  toolCalls.forEach((t, index) => {
    chunks.push({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index, id: t.id, type: 'function', function: { name: t.function.name, arguments: t.function.arguments } }] }, finish_reason: null }] });
  });
  chunks.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: toolCalls.length ? 'tool_calls' : 'stop' }] });
  if (o.includeUsage) {
    const tokensIn = o.tokensIn ?? 0;
    const tokensOut = o.tokensOut ?? 0;
    chunks.push({ ...base, choices: [], usage: { prompt_tokens: tokensIn, completion_tokens: tokensOut, total_tokens: tokensIn + tokensOut } });
  }
  return chunks;
}

/** An error in the shape OpenAI SDKs expect: { error: { message, type, code } }. */
function openAiError(res: Call['res'], status: number, message: string, type: string, code: string) {
  json(res, status, { error: { message, type, code } });
}

const newId = () => `chatcmpl-${randomBytes(9).toString('base64url')}`;

export function gatewayRoutes(s: ServerCtx): Route[] {
  const savingsFile = join(s.cfg.home, 'savings.jsonl');
  const { r, cfg, requests } = s;
  const overrides = readOverrides(cfg.home);
  // Previews of prompts and answers can be switched off for privacy: AUTOBOTS_LOG_PROMPTS=0.
  const previews = process.env.AUTOBOTS_LOG_PROMPTS !== '0';

  // ───── budgets, credits and reports, all read from the request journal ─────
  const journalFile = join(cfg.home, 'requests.jsonl');
  const loadEntries = (days: number) => readJournalEntries(journalFile, Date.now() - Math.max(1, Math.min(days, 366)) * 86_400_000);
  const clampDays = (v: string | null, dflt: number) => Math.max(1, Math.min(Number(v) || dflt, 365));
  /** Spend today and this month, per app, from the journal. */
  function budgetStates() {
    const entries = loadEntries(40);
    const today = dayOf(Date.now());
    const month = today.slice(0, 7);
    const day: Record<string, number> = {};
    const mon: Record<string, number> = {};
    for (const e of entries) {
      const c = e.costUsd ?? 0;
      const d = dayOf(e.startedAt);
      if (d === today) day[e.app] = (day[e.app] ?? 0) + c;
      if (d.startsWith(month)) mon[e.app] = (mon[e.app] ?? 0) + c;
    }
    const apps = new Set([...Object.keys(day), ...Object.keys(mon), ...Object.keys(s.budgets.all()).filter((a) => a !== '*')]);
    const out: Record<string, ReturnType<typeof s.budgets.status>> = {};
    for (const a of apps) out[a] = s.budgets.status(a, day[a] ?? 0, mon[a] ?? 0);
    return out;
  }
  /** Estimated credit left per provider: the declared balance minus what the journal measured since then. */
  function creditStates() {
    const entries = loadEntries(366);
    const spent: Record<string, number> = {};
    for (const p of CREDIT_PROVIDERS) {
      const asOf = (s.credits.get(p).as_of ?? 0) * 1000;
      if (!asOf) continue;
      spent[p] = entries.filter((e) => e.provider === p && e.startedAt >= asOf).reduce((sum, e) => sum + (e.costUsd ?? 0), 0);
    }
    return s.credits.status(spent);
  }
  const numOrNull = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : NaN);

  async function chat(c: Call) {
    const { res, req, body } = c;
    const model = typeof body.model === 'string' ? body.model : '';
    const messages = body.messages;
    if (!model) return openAiError(res, 400, 'the "model" field is required', 'invalid_request_error', 'missing_model');
    if (!Array.isArray(messages) || !messages.length) return openAiError(res, 400, 'the "messages" field must be a non-empty array', 'invalid_request_error', 'missing_messages');
    const stream = body.stream === true;
    const includeUsage = !!(body.stream_options as { include_usage?: unknown } | undefined)?.include_usage;
    const tools = Array.isArray(body.tools) ? body.tools : [];
    const want = routeModel(model, r.registry.list().map((p) => p.id));
    const gate = gateFrom(req.headers, body);
    const entry = requests.begin({
      app: appName(req.headers),
      model,
      stream,
      tools: tools.length > 0,
      ...(previews ? { preview: preview(lastUserText(messages)) } : {}),
    });
    const ac = new AbortController();
    // The caller hung up before the answer: stop the provider call too.
    res.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });
    try {
      const out = await r.registry.chat(messages as ChatMessage[], tools, ac.signal, (text) => requests.note(entry.id, text), undefined, want.only, want.model, { onAttempt: (ev) => requests.attempt(entry.id, ev) }, gate);
      const usedModel = out.use?.model ?? want.model ?? model;
      const tokensIn = out.use?.in;
      const tokensOut = out.use?.out;
      const cost = costUsd(out.provider, usedModel, tokensIn, tokensOut, overrides);
      const text = typeof out.message.content === 'string' ? out.message.content : undefined;
      const calls = out.message.tool_calls?.map((t) => t.function.name).join(', ');
      requests.finish(entry.id, {
        status: 'ok', provider: out.provider, usedModel, tokensIn, tokensOut, costUsd: cost,
        ...(previews && (text || calls) ? { reply: preview(text ?? `[tool call: ${calls}]`) } : {}),
      });
      // Time saved is estimated in the background by a fast model: it never delays the answer or fails it.
      if (text && process.env.AUTOBOTS_ESTIMATE !== '0') {
        const app = appName(req.headers);
        void estimateMinutes((m) => r.registry.chat(m as ChatMessage[], [], AbortSignal.timeout(60_000)), lastUserText(messages) ?? '', text)
          .then((minutes) => {
            if (minutes !== null) appendLog(savingsFile, JSON.stringify({ atMs: Date.now(), app, minutes }) + '\n');
          })
          .catch(() => {});
      }
      const payload = { id: newId(), created: Math.floor(Date.now() / 1000), model: usedModel, message: out.message, ...(tokensIn !== undefined ? { tokensIn } : {}), ...(tokensOut !== undefined ? { tokensOut } : {}) };
      const headers = { 'x-autobots-provider': out.provider, 'x-autobots-request-id': entry.id };
      if (!stream) return json(res, 200, completionBody(payload), headers);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', ...headers });
      for (const chunk of streamChunks({ ...payload, includeUsage })) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (e) {
      const err = e instanceof ProviderError ? e : new ProviderError('unknown', 'none', String((e as Error)?.message ?? e));
      const aborted = err.kind === 'aborted';
      requests.finish(entry.id, {
        status: aborted ? 'aborted' : 'error',
        ...(err.provider !== 'none' ? { provider: err.provider } : {}),
        error: { kind: err.kind, message: err.message.slice(0, 300) },
      });
      if (aborted || res.headersSent) return res.end();
      const noProvider = err.provider === 'none';
      const status = noProvider ? 503 : err.kind === 'context' ? 400 : err.kind === 'rate_limit' || err.kind === 'quota' ? 429 : 502;
      const code = noProvider ? 'no_provider' : err.kind;
      // A refused escalation says why (urgency); a plain "nothing is ready" gets the key hint.
      const text = noProvider && !/urgency/.test(err.message) ? 'no AI provider is ready: add a key in Settings' : err.message;
      return openAiError(res, status, text, 'autobots_error', code);
    }
  }

  return [
    { method: 'POST', path: '/v1/chat/completions', handle: chat },
    // The path vvd-ai-proxy used, so tools pointed at the proxy keep working when pointed here.
    { method: 'POST', path: '/ai/v1/chat/completions', handle: chat },
    { method: 'GET', path: '/api/savings', handle: ({ res, url }) => {
      const days = clampDays(url.searchParams.get('days'), 30);
      json(res, 200, summarizeSavings(readSavings(savingsFile), Date.now() - days * DAY, Number(process.env.AUTOBOTS_HUMAN_RATE_USD ?? 40)));
    } },
    { method: 'GET', path: '/openapi.json', handle: ({ res }) => json(res, 200, openapiDocument(process.env.npm_package_version ?? 'dev')) },
    { method: 'GET', path: '/docs', handle: ({ res }) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(SCALAR_HTML);
    } },
    {
      method: 'GET',
      path: '/v1/models',
      handle: ({ res }) => {
        const seen = new Set<string>();
        // Only providers that can answer: a key is set and the provider is not turned off.
        const data = r.registry.list().filter((p) => p.health.status !== 'disabled' && p.health.status !== 'no-key').flatMap((p) => {
          if (seen.has(p.model)) return [];
          seen.add(p.model);
          return [{ id: p.model, object: 'model', created: 0, owned_by: p.id }];
        });
        json(res, 200, { object: 'list', data });
      },
    },
    // Images and the provider passthroughs of vvd-ai-proxy: the raw body goes to the provider unchanged.
    { method: 'POST', path: '/ai/v1/images/generations', handle: ({ req, res, raw }) => imageRoute(req, res, r.registry, 'generations', raw) },
    { method: 'POST', path: '/ai/v1/images/edits', handle: ({ req, res, raw }) => imageRoute(req, res, r.registry, 'edits', raw) },
    // The health check the VVD launcher and tools call on vvd-ai-proxy: which providers have a key. Never a secret.
    {
      method: 'GET',
      path: '/health',
      handle: ({ res }) => {
        const checks = Object.fromEntries(r.registry.list().map((p) => [`${p.id}_key`, p.health.status !== 'no-key']));
        json(res, 200, { ok: true, status: 'ok', service: 'autobots', checks });
      },
    },
    { method: 'GET', path: /^\/openai\//, handle: ({ req, res, raw }) => openaiPassthrough(req, res, r.registry, raw) },
    { method: 'POST', path: /^\/openai\//, handle: ({ req, res, raw }) => openaiPassthrough(req, res, r.registry, raw) },
    { method: 'GET', path: /^\/anthropic\//, handle: ({ req, res, raw }) => anthropicPassthrough(req, res, r.registry, raw) },
    { method: 'POST', path: /^\/anthropic\//, handle: ({ req, res, raw }) => anthropicPassthrough(req, res, r.registry, raw) },
    { method: 'GET', path: /^\/gemini\//, handle: ({ req, res, raw }) => geminiPassthrough(req, res, r.registry, raw) },
    { method: 'POST', path: /^\/gemini\//, handle: ({ req, res, raw }) => geminiPassthrough(req, res, r.registry, raw) },
    // Budgets and credits. The proxy used PUT for these; POST is the same here.
    { method: 'GET', path: '/api/budgets', handle: ({ res }) => json(res, 200, { budgets: s.budgets.all(), status: budgetStates() }) },
    {
      method: 'POST',
      path: /^\/api\/budgets\/([^/]+)$/,
      handle: ({ res, params, body }) => {
        const monthly = numOrNull(body.monthly_usd), daily = numOrNull(body.daily_usd);
        if (Number.isNaN(monthly) || Number.isNaN(daily)) return json(res, 400, { error: { message: 'Corps JSON attendu : {monthly_usd, daily_usd}' } });
        s.budgets.set(decodeURIComponent(params[0]!), monthly, daily);
        json(res, 200, { budgets: s.budgets.all(), status: budgetStates() });
      },
    },
    { method: 'GET', path: '/api/credits', handle: ({ res }) => json(res, 200, { credits: creditStates(), note: 'Estimé : solde déclaré moins la dépense mesurée par autobots depuis. Les fournisseurs n\'exposent pas le solde réel.' }) },
    {
      method: 'POST',
      path: /^\/api\/credits\/([a-z0-9_-]+)$/i,
      handle: ({ res, params, body }) => {
        const provider = decodeURIComponent(params[0]!);
        if (!(CREDIT_PROVIDERS as readonly string[]).includes(provider)) return json(res, 404, { error: { message: `Fournisseur inconnu : ${provider}` } });
        const balance = numOrNull(body.balance_usd), warn = numOrNull(body.warn_usd);
        if (Number.isNaN(balance) || Number.isNaN(warn)) return json(res, 400, { error: { message: 'Corps JSON attendu : {balance_usd, warn_usd}' } });
        s.credits.set(provider, balance, warn);
        json(res, 200, { credits: creditStates() });
      },
    },
    { method: 'GET', path: '/api/costs', handle: ({ res, url }) => { const days = clampDays(url.searchParams.get('days'), 30); json(res, 200, costsReport(loadEntries(days), days, Date.now())); } },
    {
      method: 'GET',
      path: '/api/summary',
      handle: ({ res, url }) => {
        const days = clampDays(url.searchParams.get('days'), 1);
        json(res, 200, summaryReport({ entries: loadEntries(days), days, now: Date.now(), budgets: budgetStates(), credits: creditStates() }));
      },
    },
    { method: 'GET', path: /^\/api\/apps\/([^/]+)\/usage$/, handle: ({ res, params, url }) => { const days = clampDays(url.searchParams.get('days'), 7); json(res, 200, appUsageReport(loadEntries(days), decodeURIComponent(params[0]!), days, Date.now(), budgetStates())); } },
    { method: 'GET', path: '/api/audit', handle: ({ res }) => json(res, 200, auditReport(loadEntries(30), [])) },
    // Live state of the feed: the snapshot also carries each provider's slots (running, waiting, current limit).
    // The Carte: callers and providers as nodes, their traffic today as edges (ui/views/carte.js).
    { method: 'GET', path: '/api/graph', handle: ({ res }) => json(res, 200, buildGraph({ now: Date.now(), entries: requests.recent, active: requests.activeList(), providers: r.registry.list().map((p) => ({ id: p.id, name: p.name, model: p.model, status: p.health.status })), lanes: r.registry.lanesView() })) },
    { method: 'GET', path: '/api/requests', handle: ({ res }) => json(res, 200, { ...requests.snapshot(), lanes: r.registry.lanesView() }) },
    {
      // Live feed: `snapshot` once, then `start`, `note` and `done` for each request as it changes.
      method: 'GET',
      path: '/api/requests/stream',
      handle: ({ res }) => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' });
        const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        send('snapshot', { ...requests.snapshot(), lanes: r.registry.lanesView() });
        const onChange = (ev: { type: string; entry: unknown }) => send(ev.type, ev.entry);
        requests.on('change', onChange);
        const beat = setInterval(() => res.write(': keepalive\n\n'), 15_000);
        res.on('close', () => {
          clearInterval(beat);
          requests.off('change', onChange);
        });
      },
    },
  ];
}

