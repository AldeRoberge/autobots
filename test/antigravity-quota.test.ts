import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { Accounts } from '../src/accounts.ts';
import { parseCommandLine, parseListeningPorts, parseQuotaSummary, parseUserStatus, readAntigravity, type LanguageServer } from '../src/antigravity.ts';

const RESET = '2026-12-04T10:00:00Z';

describe('Antigravity quota', () => {
  it('reads the quota summary: one window per bucket, a missing fraction next to a reset meaning none left', () => {
    const w = parseQuotaSummary({
      groups: [
        { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', remaining: { remainingFraction: 0.75 }, resetTime: RESET }, { bucketId: 'gemini-weekly', remainingFraction: 0.4, resetTime: RESET }] },
        { displayName: 'Claude and GPT models', buckets: [{ bucketId: '3p-weekly', remaining: { case: 'remainingFraction', value: 0.1 }, resetTime: RESET }, { bucketId: '3p-5h', resetTime: RESET }] },
      ],
    });
    assert.deepEqual(w, [
      { label: 'Gemini · 5-hour', usedPercent: 25, resetsAt: Date.parse(RESET) },
      { label: 'Gemini · weekly', usedPercent: 60, resetsAt: Date.parse(RESET) },
      { label: 'Claude and GPT · weekly', usedPercent: 90, resetsAt: Date.parse(RESET) },
      { label: 'Claude and GPT · 5-hour', usedPercent: 100, resetsAt: Date.parse(RESET) },
    ]);
  });
  it('falls back to per-model numbers from the user status, the most used model of each family deciding', () => {
    const s = parseUserStatus({
      userStatus: {
        email: 'me@x.com',
        planStatus: { planInfo: { planName: 'Pro', monthlyPromptCredits: 50000 }, availablePromptCredits: 1200 },
        cascadeModelConfigData: { clientModelConfigs: [
          { label: 'Gemini 3.8 Flash', quotaInfo: { remainingFraction: 0.9, resetTime: RESET } },
          { label: 'Gemini 4 Argon', quotaInfo: { remainingFraction: 0.5, resetTime: RESET } },
          { label: 'Claude Sonnet 5.5', quotaInfo: { resetTime: RESET } },
          { label: 'No quota here' },
        ] },
      },
    });
    assert.equal(s.email, 'me@x.com');
    assert.equal(s.plan, 'Pro');
    assert.deepEqual(s.credits, { available: 1200, monthly: 50000 });
    assert.deepEqual(s.windows, [{ label: 'Gemini', usedPercent: 50, resetsAt: Date.parse(RESET) }, { label: 'Claude and GPT', usedPercent: 100, resetsAt: Date.parse(RESET) }]);
  });
  it('finds the token and ports of the running app, on Windows, macOS and Linux', () => {
    assert.deepEqual(parseCommandLine('"C:\\Users\\me\\AppData\\Local\\Programs\\Antigravity\\resources\\app\\extensions\\antigravity\\bin\\language_server_windows_x64.exe" --enable_lsp --csrf_token 1f2e-ab --extension_server_port 52011'), { csrf: '1f2e-ab', extensionPort: 52011 });
    assert.equal(parseCommandLine('/usr/bin/language_server --csrf_token x'), null, 'another app\'s language server is not ours');
    assert.deepEqual(parseListeningPorts('  TCP    127.0.0.1:52013    0.0.0.0:0    LISTENING    4321\r\n  TCP    127.0.0.1:52014    0.0.0.0:0    LISTENING    999\r\n', 4321), [52013]);
    assert.deepEqual(parseListeningPorts('language_ 4321 me 12u IPv4 0x1 0t0 TCP 127.0.0.1:52015 (LISTEN)\n', 4321), [52015]);
    assert.deepEqual(parseListeningPorts('LISTEN 0 4096 127.0.0.1:52016 0.0.0.0:* users:(("language_server",pid=4321,fd=12))\n', 4321), [52016]);
  });
  it('asks each port until one answers, and says when the app is closed', async () => {
    const servers: LanguageServer[] = [{ pid: 1, csrf: 'tok', ports: [1000, 2000] }];
    const calls: string[] = [];
    const call = async (port: number, method: string, csrf: string, secure: boolean) => {
      calls.push(`${port}:${method}:${secure ? 's' : 'p'}`);
      assert.equal(csrf, 'tok');
      if (port !== 2000) throw new Error('ECONNREFUSED');
      if (method === 'GetUserStatus') return { userStatus: { email: 'me@x.com', planStatus: { planInfo: { planName: 'Pro' } } } };
      return { groups: [{ displayName: 'Gemini models', buckets: [{ bucketId: 'gemini-weekly', remainingFraction: 0.5, resetTime: RESET }] }] };
    };
    const got = await readAntigravity(async () => servers, call);
    assert.deepEqual(got, { email: 'me@x.com', plan: 'Pro', windows: [{ label: 'Gemini · weekly', usedPercent: 50, resetsAt: Date.parse(RESET) }] });
    assert.deepEqual(calls.slice(0, 3), ['1000:GetUserStatus:s', '1000:GetUserStatus:p', '2000:GetUserStatus:s']);
    assert.equal(await readAntigravity(async () => [], call), null);
  });

  const dirs: string[] = [];
  after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  it('shows up as an account, and keeps its last numbers, marked, once the app is closed', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autobots-ag-'));
    dirs.push(home);
    let open = true;
    const a = new Accounts({ home, userHome: join(home, 'nobody'), env: {}, fetch: (async () => { throw new Error('no network'); }) as typeof fetch, antigravity: async () => (open ? { email: 'me@x.com', plan: 'Pro', windows: [{ label: 'Gemini · weekly', usedPercent: 40, resetsAt: Date.parse(RESET) }] } : null) });
    await a.poll();
    let ag = a.list().find((x) => x.provider === 'antigravity')!;
    assert.deepEqual([ag.id, ag.label, ag.source, ag.status], ['antigravity:local', 'me@x.com', 'local', 'ok']);
    open = false;
    await a.poll();
    ag = a.list().find((x) => x.provider === 'antigravity')!;
    assert.equal(ag.status, 'error');
    assert.match(ag.error!, /closed/);
    assert.equal(ag.windows[0]!.usedPercent, 40, 'the last numbers stay');
    const never = new Accounts({ home, userHome: join(home, 'nobody'), env: {}, antigravity: async () => null });
    await never.poll();
    assert.equal(never.list().filter((x) => x.provider === 'antigravity').length, 0, 'not installed: no account at all');
  });
});
