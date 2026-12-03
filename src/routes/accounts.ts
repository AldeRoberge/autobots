import { HttpError, json, type Route } from '../http.ts';
import { installBusy, startInstall } from '../installer.ts';
import { parseLimits, readLimits, writeLimits } from '../spend.ts';
import { STATS_CAP, summarizeStats } from '../store.ts';
import { now } from '../util.ts';
import { isEmail, parseSmtp, parseSubscriptions, readSubscriptions, SUB_PROVIDERS, subProvider, writeSubscriptions } from '../subscriptions.ts';
import type { ServerCtx } from './context.ts';

// The Providers tab: subscription accounts, spend caps, model providers (keys, models, probes) and installing engines.
export function accountRoutes(s: ServerCtx): Route[] {
  const { r, cfg, store, push } = s;
  const accounts = () => {
    if (!r.accounts) throw new HttpError(409, 'no_accounts', 'account tracking is not running');
    return r.accounts;
  };
  return [
    {
      method: 'GET',
      path: /^\/api\/providers\/([\w-]+)\/models$/,
      handle: async ({ res, params }) => {
        try {
          json(res, 200, await r.registry.models(params[0]!));
        } catch (e) {
          throw new HttpError(502, 'models_unavailable', `could not list models: ${(e as Error).message}`);
        }
      },
    },
    {
      method: 'GET',
      path: /^\/api\/providers\/([\w-]+)\/stats$/,
      handle: ({ res, params: [id] }) => {
        const log = store.state.providerStats?.[id!] ?? [];
        json(res, 200, { id, cap: STATS_CAP, log, summary: summarizeStats(log, now()) });
      },
    },
    {
      method: 'POST',
      path: '/api/accounts/refresh',
      handle: async ({ res }) => {
        await r.accounts?.poll();
        push();
        json(res, 200, { accounts: r.accounts?.list() ?? [] });
      },
    },
    {
      method: 'POST',
      path: '/api/accounts/signin',
      handle: async ({ res, body: b }) => {
        const provider = String(b.provider ?? '');
        if (provider !== 'claude' && provider !== 'codex') throw new HttpError(400, 'bad_provider', 'provider must be "claude" or "codex"');
        const acc = accounts();
        let started;
        try {
          started = await acc.beginSignIn(provider);
        } catch (e) {
          throw new HttpError(409, 'signin_failed', String((e as Error).message));
        }
        started.done.then(
          () => r.log.add('info', `${provider} account added`),
          (e) => r.log.add('warn', `${provider} sign-in failed: ${(e as Error).message}`),
        );
        json(res, 202, { url: started.url });
      },
    },
    {
      method: 'POST',
      path: '/api/accounts/cursor',
      handle: async ({ res, body: b }) => {
        const acc = accounts();
        try {
          const who = await acc.addCursor(String(b.cookie ?? ''));
          r.log.add('info', `cursor account added: ${who}`);
          push();
          json(res, 201, { ok: true, label: who });
        } catch (e) {
          throw new HttpError(400, 'bad_cookie', String((e as Error).message));
        }
      },
    },
    {
      method: 'POST',
      path: '/api/accounts/remove',
      handle: async ({ res, body: b }) => {
        const acc = accounts();
        try {
          await acc.remove(String(b.id ?? ''));
          push();
          json(res, 200, { ok: true });
        } catch (e) {
          throw new HttpError(400, 'bad_account', String((e as Error).message));
        }
      },
    },
    // ── the Subscriptions tab: which accounts you pay for, and where usage emails go ──
    {
      method: 'POST',
      path: '/api/subscriptions/expected',
      handle: ({ res, body: b }) => {
        // {"expected": [{"provider": "cursor", "email": "you@example.com"}, ...]} replaces the whole list;
        // {"emails": ["you@example.com", ...]} (the first format) lists Claude accounts only.
        const usage = 'send {"expected": [{"provider": "claude", "email": "you@example.com"}, ...]}';
        let items: { provider: string; email: string }[];
        if (Array.isArray(b.expected)) {
          if (b.expected.some((e: unknown) => !e || typeof e !== 'object' || typeof (e as Record<string, unknown>).email !== 'string')) throw new HttpError(400, 'bad_emails', usage);
          items = (b.expected as Record<string, unknown>[]).map((e) => ({ provider: String(e.provider ?? 'claude').toLowerCase(), email: String(e.email) }));
        } else if (Array.isArray(b.emails) && b.emails.every((e: unknown) => typeof e === 'string')) {
          items = (b.emails as string[]).map((email) => ({ provider: 'claude', email }));
        } else throw new HttpError(400, 'bad_emails', usage);
        const badProvider = items.filter((e) => !subProvider(e.provider)).map((e) => e.provider);
        if (badProvider.length) throw new HttpError(400, 'bad_provider', `not a subscription provider: ${[...new Set(badProvider)].join(', ')} (use ${SUB_PROVIDERS.join(', ')})`);
        const bad = items.map((e) => e.email.trim()).filter((e) => e && !isEmail(e));
        if (bad.length) throw new HttpError(400, 'bad_emails', `not an email address: ${bad.join(', ')}`);
        const f = readSubscriptions(cfg.home);
        f.expected = parseSubscriptions({ expected: items.filter((e) => e.email.trim()) }).expected;
        writeSubscriptions(cfg.home, f);
        r.log.add('info', `subscriptions: watching ${f.expected.length} account${f.expected.length === 1 ? '' : 's'}`);
        push();
        json(res, 200, { expected: f.expected });
      },
    },
    {
      method: 'POST',
      path: '/api/subscriptions/email',
      handle: ({ res, body: b }) => {
        const to = typeof b.to === 'string' ? b.to.trim() : '';
        if (to && !isEmail(to)) throw new HttpError(400, 'bad_email', 'send to one address, like you@example.com');
        const f = readSubscriptions(cfg.home);
        const next = parseSubscriptions({ ...f, email: { ...f.email, ...b, to } });
        f.email = next.email;
        writeSubscriptions(cfg.home, f);
        r.log.add('info', `usage emails ${f.email.enabled && f.email.to ? 'on' : 'off'}`); // never the address
        push();
        void r.usageMail?.check();
        json(res, 200, { email: f.email });
      },
    },
    {
      method: 'POST',
      path: '/api/subscriptions/smtp',
      handle: ({ res, body: b }) => {
        const f = readSubscriptions(cfg.home);
        if (b.clear === true) f.smtp = null;
        else {
          // An empty password keeps the saved one, so the form never has to show it.
          const pass = typeof b.pass === 'string' && b.pass ? b.pass : (f.smtp?.pass ?? '');
          const smtp = parseSmtp({ ...b, pass });
          if (!smtp) throw new HttpError(400, 'bad_smtp', 'send {"host": "smtp.example.com", "port": 465, "security": "tls", "user": "...", "pass": "...", "from": "you@example.com"}');
          if (!isEmail(smtp.from)) throw new HttpError(400, 'bad_smtp', 'the From address must be an email address');
          f.smtp = smtp;
        }
        writeSubscriptions(cfg.home, f);
        r.log.add('info', f.smtp ? `mail server set: ${f.smtp.host}:${f.smtp.port}` : 'mail server removed');
        push();
        json(res, 200, { ok: true });
      },
    },
    {
      method: 'POST',
      path: '/api/subscriptions/test-email',
      handle: async ({ res }) => {
        if (!r.usageMail) throw new HttpError(409, 'no_mailer', 'usage emails are not running');
        try {
          const sent = await r.usageMail.test();
          push();
          json(res, 200, sent);
        } catch (e) {
          push();
          throw new HttpError(502, 'mail_failed', (e as Error).message);
        }
      },
    },
    {
      method: 'POST',
      path: '/api/limits',
      handle: ({ res, body: b }) => {
        const caps = b.monthlyUsd;
        if (!caps || typeof caps !== 'object' || Array.isArray(caps) || Object.values(caps).some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0)) throw new HttpError(400, 'bad_limits', 'monthlyUsd must map provider names (or "total") to amounts in USD, e.g. {"total": 100, "claude": 50}');
        if (b.warnPercent !== undefined && (typeof b.warnPercent !== 'number' || b.warnPercent <= 0 || b.warnPercent > 100)) throw new HttpError(400, 'bad_limits', 'warnPercent must be between 1 and 100');
        const limits = parseLimits({ monthlyUsd: caps, warnPercent: b.warnPercent ?? readLimits(cfg.home).warnPercent });
        writeLimits(cfg.home, limits);
        r.log.add('info', `spend caps set: ${Object.entries(limits.monthlyUsd).map(([k, v]) => `${k} $${v}`).join(', ') || 'none'}`);
        push();
        json(res, 200, limits);
      },
    },
    {
      method: 'POST',
      path: '/api/engines/install',
      handle: ({ res, body: b }) => {
        const name = String(b.engine ?? '');
        const engine = r.engines.get(name);
        if (!engine) throw new HttpError(404, 'no_engine', `no engine named "${name}"`);
        if (!r.engineStatus().find((e) => e.name === name)?.installable) throw new HttpError(409, 'not_installable', `${name} is already installed, or autobots does not know how to install it on this computer; install the tool yourself`);
        if (installBusy()) throw new HttpError(409, 'busy', 'another install is already running, wait for it to finish');
        const job = startInstall(name, engine.command, (j) => {
          if (j.state !== 'running') {
            r.log.add(j.state === 'done' ? 'info' : 'warn', j.state === 'done' ? `${j.label} installed` : `${j.label} install failed: ${j.message}`);
            // The engine is ready now: let waiting tasks start.
            if (j.state === 'done') void r.tick();
          }
          push();
        });
        push();
        json(res, 202, { job });
      },
    },
    {
      method: 'POST',
      path: /^\/api\/providers\/([\w-]+)\/model$/,
      handle: ({ res, params, body: b }) => {
        if (typeof b.model !== 'string') throw new HttpError(400, 'bad_model', 'send {"model": "id"}, or an empty string to go back to the default');
        try {
          r.registry.setModel(params[0]!, b.model);
        } catch (e) {
          throw new HttpError(400, 'bad_model', (e as Error).message);
        }
        push();
        json(res, 200, { ok: true });
      },
    },
    {
      method: 'POST',
      path: /^\/api\/providers\/([\w-]+)\/key$/,
      handle: async ({ res, params: [id], body: b }) => {
        if (typeof b.var !== 'string' || typeof b.value !== 'string') throw new HttpError(400, 'bad_key', 'send {"var": "NAME", "value": "the key"}, or an empty value to remove it');
        try {
          r.registry.setKey(id!, b.var, b.value);
        } catch (e) {
          throw new HttpError(400, 'bad_key', (e as Error).message);
        }
        r.log.add('info', `${id}: ${b.value.trim() ? `${b.var} saved` : `${b.var} removed`}`); // never the value
        // Test what was just saved, so the answer is "works" or why not, not just "saved".
        if (b.value.trim()) await r.registry.probe(id);
        push();
        void r.tick();
        const p = r.registry.list().find((x) => x.id === id);
        json(res, 200, { ok: true, health: p?.health ?? null, missing: p?.missing ?? [] });
      },
    },
    {
      method: 'POST',
      path: /^\/api\/providers\/([\w-]+)\/probe$/,
      handle: async ({ res, params: [id] }) => {
        await r.registry.probe(id);
        push();
        // Return the measured result so the UI can say whether the provider actually works.
        const p = r.registry.list().find((x) => x.id === id);
        json(res, 200, { ok: true, health: p?.health ?? null });
      },
    },
  ];
}
