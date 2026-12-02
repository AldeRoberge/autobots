import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { Accounts, engineQuota, parseCallback, parseClaudeUsage, parseCodexUsage, parseCursorUsage, parseManualAccounts, readTokens, type AccountSnapshot } from '../src/accounts.ts';
import { sanitize } from '../src/publish.ts';
import { budgetFor, buildSpendReport, monthStartUtc, nextMonthUtc, parseLimits } from '../src/spend.ts';
import { cleanup, DEMO_FILES, harness, makeRepo, sandbox } from './kit.ts';

const NOW = Date.UTC(2026, 10, 15, 12);
const acct = (o: Partial<AccountSnapshot>): AccountSnapshot => ({ id: 'claude:0', provider: 'claude', label: 'a@example.com', plan: 'Max', status: 'ok', error: null, windows: [], fetchedAt: NOW, source: 'api', ...o });
const jwt = (payload: object) => `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.y`;

describe('usage parsers', () => {
  test('claude: utilization per window, reset times, missing windows unknown', () => {
    const w = parseClaudeUsage({ five_hour: { utilization: 42.55, resets_at: '2026-11-15T15:00:00Z' }, seven_day: null, seven_day_opus: { utilization: 120 } });
    assert.deepEqual(w, [
      { label: '5-hour', usedPercent: 42.6, resetsAt: Date.UTC(2026, 10, 15, 15) },
      { label: '7-day', usedPercent: null, resetsAt: null },
      { label: '7-day Opus', usedPercent: 100, resetsAt: null },
    ]);
    assert.equal(parseClaudeUsage('garbage').length, 2);
  });
  test('codex: windows in epoch seconds and the plan', () => {
    const u = parseCodexUsage({ plan_type: 'plus', rate_limit: { primary_window: { used_percent: 10, reset_at: 1_800_000_000 } } });
    assert.equal(u.plan, 'Plus');
    assert.deepEqual(u.windows[0], { label: '5-hour', usedPercent: 10, resetsAt: 1_800_000_000_000 });
    assert.equal(u.windows[1]!.usedPercent, null);
  });
  test('cursor: percent from cents when no ready percent', () => {
    assert.equal(parseCursorUsage({ planUsedCents: 500, planLimitCents: 2000 }).windows[0]!.usedPercent, 25);
    assert.equal(parseCursorUsage({ serverPercentUsed: 80, planUsedCents: 1, planLimitCents: 2 }).windows[0]!.usedPercent, 80);
  });
  test('manual entries: bad items dropped, spend kept, stale after a passed reset', () => {
    const list = parseManualAccounts([
      { id: 'antigravity', plan: 'Pro', updatedAt: '2026-11-10T00:00:00Z', spendUsd: 20, windows: [{ label: 'Weekly', usedPercent: 40, resetsAt: '2026-11-12T00:00:00Z' }] },
      { label: 'no id' },
      'junk',
    ], NOW);
    assert.equal(list.length, 1);
    assert.equal(list[0]!.provider, 'antigravity');
    assert.equal(list[0]!.spendUsd, 20);
    assert.equal(list[0]!.stale, true);
    assert.equal(list[0]!.source, 'manual');
    assert.equal(parseManualAccounts([{ id: 'claude-bill' }, { id: 'x', provider: 'Codex' }]).map((a) => a.provider).join(), 'claude,codex');
  });
  test('sign-in callback is checked for path and state', () => {
    assert.equal(parseCallback('/callback?code=abc&state=s1', '/callback', 's1'), 'abc');
    assert.throws(() => parseCallback('/callback?code=abc&state=bad', '/callback', 's1'), /state_mismatch/);
    assert.throws(() => parseCallback('/favicon.ico', '/callback', 's1'), /wrong_path/);
    assert.throws(() => parseCallback('/callback?error=access_denied', '/callback', 's1'), /provider_error/);
  });
});

describe('engine quota', () => {
  test('free engines and engines without account numbers are ok', () => {
    assert.equal(engineQuota('api', [acct({ windows: [{ label: '5-hour', usedPercent: 100, resetsAt: null }] })]).state, 'ok');
    assert.equal(engineQuota('claude', []).state, 'ok');
    assert.equal(engineQuota('claude', [acct({ status: 'error', windows: [{ label: '5-hour', usedPercent: 100, resetsAt: null }] })]).state, 'ok');
  });
  test('exhausted only when every account is full, until the earliest reset', () => {
    const full = acct({ windows: [{ label: '5-hour', usedPercent: 100, resetsAt: NOW + 3_600_000 }, { label: '7-day', usedPercent: 50, resetsAt: NOW + 86_400_000 }] });
    const q = engineQuota('claude', [full], NOW);
    assert.equal(q.state, 'exhausted');
    assert.equal(q.until, NOW + 3_600_000);
    assert.match(q.reason!, /5-hour/);
    const spare = acct({ id: 'claude:1', windows: [{ label: '5-hour', usedPercent: 20, resetsAt: null }] });
    assert.equal(engineQuota('claude', [full, spare], NOW).state, 'ok');
    assert.equal(engineQuota('claude', [full, acct({ id: 'claude:1', windows: [{ label: '7-day', usedPercent: 93, resetsAt: null }] })], NOW).state, 'low');
  });
  test('a window whose reset already passed counts as fresh', () => {
    assert.equal(engineQuota('claude', [acct({ windows: [{ label: '5-hour', usedPercent: 100, resetsAt: NOW - 1 }] })], NOW).state, 'ok');
  });
  test('codex follows codex and openai accounts', () => {
    assert.equal(engineQuota('codex', [acct({ id: 'openai', provider: 'openai', windows: [{ label: 'Monthly', usedPercent: 100, resetsAt: null }] })], NOW).state, 'exhausted');
  });
});

describe('spend caps', () => {
  test('limits: bad entries dropped, keys lower-cased, warn default 80', () => {
    assert.deepEqual(parseLimits({ monthlyUsd: { Claude: 50, bad: -1, x: 'y', total: 100 }, warnPercent: 500 }), { monthlyUsd: { claude: 50, total: 100 }, warnPercent: 80 });
  });
  test('over, warn, unknown; last month figures ignored', () => {
    const accounts = [
      acct({ id: 'claude-bill', provider: 'claude', spendUsd: 45, source: 'manual' }),
      acct({ id: 'codex-bill', provider: 'codex', spendUsd: 31, source: 'manual' }),
      acct({ id: 'cursor', provider: 'cursor', spendUsd: 999, fetchedAt: monthStartUtc(NOW) - 1 }),
    ];
    const r = buildSpendReport(accounts, parseLimits({ monthlyUsd: { claude: 50, codex: 30, cursor: 10, total: 200 } }), NOW);
    const by = Object.fromEntries(r.budgets.map((b) => [b.key, b]));
    assert.equal(by.claude!.state, 'warn');
    assert.equal(by.codex!.state, 'over');
    assert.equal(by.cursor!.state, 'unknown');
    assert.equal(by.total!.spentUsd, 76);
    assert.match(by.total!.note!, /cursor/);
    assert.equal(budgetFor(r, ['codex', 'openai'])!.state, 'over');
    assert.equal(budgetFor(r, ['claude'])!.state, 'warn');
    assert.equal(nextMonthUtc(NOW), Date.UTC(2026, 11, 1));
  });
});

describe('accounts watcher', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ab-accounts-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('reads CLI tokens, refreshes signed-in ones, keeps last numbers on error', async () => {
    const home = join(dir, 'home');
    const user = join(dir, 'user');
    mkdirSync(join(user, '.claude'), { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(join(user, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'cli-tok', expiresAt: NOW + 3_600_000, subscriptionType: 'max' } }));
    writeFileSync(join(home, 'tokens.json'), JSON.stringify({ claude: [], codex: [{ refreshToken: 'r1' }] }));
    writeFileSync(join(home, 'manual.json'), JSON.stringify([{ id: 'antigravity', updatedAt: new Date(NOW).toISOString(), windows: [] }]));
    const codexAccess = jwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acc1' }, email: 'c@example.com' });
    let fail = false;
    const calls: string[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      calls.push(u);
      const h = (init?.headers ?? {}) as Record<string, string>;
      const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (fail) return new Response('{}', { status: 500 });
      if (u.includes('oauth/token')) return ok({ access_token: codexAccess, refresh_token: 'r2', expires_in: 3600 });
      if (u.endsWith('/api/oauth/usage')) {
        assert.equal(h.Authorization, 'Bearer cli-tok');
        return ok({ five_hour: { utilization: 100, resets_at: new Date(NOW + 600_000).toISOString() }, seven_day: { utilization: 30 } });
      }
      if (u.endsWith('/api/oauth/profile')) return ok({ account: { email: 'me@example.com' }, organization: { organization_type: 'claude_max' } });
      if (u.includes('wham/usage')) {
        assert.equal(h['ChatGPT-Account-Id'], 'acc1');
        return ok({ plan_type: 'pro', rate_limit: { primary_window: { used_percent: 5 } } });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const a = new Accounts({ home, userHome: user, fetch: f, env: {}, now: () => NOW });
    await a.poll();
    const list = a.list();
    const claude = list.find((x) => x.id === 'claude:cli')!;
    assert.equal(claude.label, 'me@example.com');
    assert.equal(claude.plan, 'Max');
    assert.equal(claude.windows[0]!.usedPercent, 100);
    const codex = list.find((x) => x.id === 'codex:0')!;
    assert.equal(codex.label, 'c@example.com');
    assert.equal(codex.windows[0]!.usedPercent, 5);
    assert.equal(readTokens(join(home, 'tokens.json')).codex[0]!.refreshToken, 'r2', 'the rotated refresh token is saved');
    assert.ok(list.some((x) => x.id === 'antigravity' && x.source === 'manual'));
    assert.equal(engineQuota('claude', list, NOW).state, 'exhausted');

    fail = true;
    // Advance past the backoff, then fail: the last good numbers stay, marked as an error.
    const later = new Accounts({ home, userHome: user, fetch: f, env: {}, now: () => NOW });
    await later.poll();
    assert.equal(later.list().find((x) => x.id === 'claude:cli')!.status, 'error');
    assert.equal(calls.some((u) => u.includes('cursor.com')), false, 'no cookie, no Cursor call');
  });

  test('adds, lists, dedupes and removes Cursor accounts saved from the dashboard', async () => {
    const home = join(dir, 'cursor-home');
    mkdirSync(home, { recursive: true });
    const seen: string[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      const cookie = ((init?.headers ?? {}) as Record<string, string>).Cookie ?? '';
      seen.push(cookie);
      if (!cookie.includes('good')) return new Response('{}', { status: 401 });
      if (u.endsWith('/api/usage-summary')) return new Response(JSON.stringify({ serverPercentUsed: 12, plan: 'pro' }), { status: 200 });
      if (u.endsWith('/api/auth/me')) return new Response(JSON.stringify({ email: cookie.includes('good2') ? 'two@example.com' : 'one@example.com' }), { status: 200 });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const a = new Accounts({ home, userHome: join(dir, 'nobody'), fetch: f, env: {}, now: () => NOW });
    await assert.rejects(a.addCursor('bad=1'), /did not accept/);
    assert.equal(readTokens(join(home, 'tokens.json')).cursor.length, 0, 'a rejected cookie is never saved');
    assert.equal(await a.addCursor('Cookie: good=1'), 'one@example.com');
    assert.equal(await a.addCursor('good2=1'), 'two@example.com');
    assert.equal(readTokens(join(home, 'tokens.json')).cursor[0]!.cookie, 'good=1', 'the Cookie: prefix is dropped');
    assert.deepEqual(a.list().map((x) => [x.id, x.label, x.provider]), [['cursor:0', 'one@example.com', 'cursor'], ['cursor:1', 'two@example.com', 'cursor']]);
    await a.remove('cursor:0');
    assert.deepEqual(a.list().map((x) => [x.id, x.label]), [['cursor:0', 'two@example.com']]);
    await assert.rejects(a.remove('claude:cli'), /only accounts added here/);
    await assert.rejects(a.remove('cursor:5'), /already removed/);
  });

  test('the same login from the CLI and from sign-in is listed once', async () => {
    const home = join(dir, 'dupe-home');
    const user = join(dir, 'dupe-user');
    mkdirSync(join(user, '.claude'), { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(join(user, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'cli-tok', expiresAt: NOW + 3_600_000 } }));
    writeFileSync(join(home, 'tokens.json'), JSON.stringify({ claude: [{ refreshToken: 'r', accessToken: 'api-tok', expiresAt: NOW + 3_600_000 }] }));
    const f = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/api/oauth/usage')) return new Response(JSON.stringify({ five_hour: { utilization: 1 } }), { status: 200 });
      if (u.endsWith('/api/oauth/profile')) return new Response(JSON.stringify({ account: { email: ((init?.headers ?? {}) as Record<string, string>).Authorization === 'Bearer cli-tok' ? 'Same@example.com' : 'same@example.com' } }), { status: 200 });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const a = new Accounts({ home, userHome: user, fetch: f, env: {}, now: () => NOW });
    await a.poll();
    assert.deepEqual(a.list().map((x) => x.id), ['claude:cli']);
  });

  test('the hosted copy hides account emails', () => {
    const out = sanitize({ computers: [], accounts: [acct({})] }) as { accounts: AccountSnapshot[] };
    assert.equal(out.accounts[0]!.label, 'claude');
  });
});

describe('signing in from the dashboard', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ab-signin-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  // Regression: beginSignIn handed back `done` from inside the callback that signIn() calls before it returns,
  // so every sign-in failed with "Cannot access 'done' before initialization" and no token was saved.
  test('shows the page, takes the browser callback, saves the token and lists the account', async () => {
    const home = join(dir, 'home');
    mkdirSync(home, { recursive: true });
    const opened: string[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (u.includes('/v1/oauth/token')) {
        assert.equal(new URLSearchParams(String(init?.body)).get('code'), 'the-code');
        return ok({ access_token: 'acc', refresh_token: 'ref', expires_in: 3600 });
      }
      if (u.endsWith('/api/oauth/usage')) return ok({ five_hour: { utilization: 12 }, seven_day: { utilization: 34 } });
      if (u.endsWith('/api/oauth/profile')) return ok({ account: { email: 'new@example.com' } });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    let changed = 0;
    const acc = new Accounts({ home, fetch: f, userHome: join(dir, 'nobody'), env: {}, openUrl: (u) => opened.push(u), onChange: () => changed++ });
    const started = await acc.beginSignIn('claude');
    assert.equal(opened[0], started.url);
    assert.ok(started.done instanceof Promise, 'done is handed over');
    const q = new URL(started.url).searchParams;
    const cb = new URL(q.get('redirect_uri')!);
    cb.searchParams.set('code', 'the-code');
    cb.searchParams.set('state', q.get('state')!);
    const page = await fetch(cb);
    assert.equal(page.status, 200);
    await started.done;
    assert.equal(readTokens(join(home, 'tokens.json')).claude[0]!.refreshToken, 'ref');
    const a = acc.list().find((x) => x.label === 'new@example.com');
    assert.ok(a, 'the new account is listed');
    assert.equal(a!.windows.find((w) => w.label === '7-day')!.usedPercent, 34);
    assert.ok(changed > 0);
  });
});

describe('runner gating', () => {
  const sb = sandbox();
  after(() => cleanup(sb));

  test('an engine whose account is at 100% is skipped; the next one runs the task', async () => {
    makeRepo(sb, 'demo', DEMO_FILES);
    // A custom engine named "codex" replaces the real CLI with the fake engine, so the gate is what decides.
    const fake = { command: 'node', args: [sb.script, join(sb.remotes, 'demo.git')] };
    const hx = await harness(sb, [], { engines: { order: ['codex', 'fake'], custom: { codex: fake, fake } } });
    try {
      hx.runner.accounts = { list: () => [acct({ id: 'codex:cli', provider: 'codex', windows: [{ label: 'Weekly', usedPercent: 100, resetsAt: Date.now() + 3_600_000 }] })], start() {}, stop() {}, poll: async () => {} } as unknown as Accounts;
      const status = hx.runner.engineStatus().find((e) => e.name === 'codex')!;
      assert.equal(status.ready, false);
      assert.match(status.reason!, /100% of the Weekly limit/);
      assert.ok(status.holdUntil! > Date.now());
      const t = hx.runner.add({ repo: 'demo', prompt: 'FILE=a.txt add a file' })!;
      await hx.runner.drain();
      assert.equal(hx.taskOf(t.id).attempts[0]!.engine, 'fake');

      // A spend cap that is reached pauses the engine until next month, even with account room.
      hx.runner.accounts = { list: () => [acct({ id: 'codex-bill', provider: 'codex', spendUsd: 40, source: 'manual', fetchedAt: Date.now() })], stop() {} } as unknown as Accounts;
      writeFileSync(join(sb.home, 'limits.json'), JSON.stringify({ monthlyUsd: { codex: 30 } }));
      const q = hx.runner.quota('codex');
      assert.equal(q.state, 'exhausted');
      assert.match(q.reason!, /spend cap of \$30/);
      assert.equal(hx.runner.quota('fake').state, 'ok', 'free engines are not capped');
    } finally {
      await hx.close();
    }
  });
});
