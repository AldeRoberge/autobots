import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { AccountSnapshot } from '../src/accounts.ts';
import type { Sample } from '../src/history.ts';
import { sanitize } from '../src/publish.ts';
import { buildMessage, encodeHeader, sendMail } from '../src/smtp.ts';
import { activeSmtp, buildSubscriptions, parseSubscriptions, projectFleet, sanitizeSubscriptions, smtpFromUrl, windowStat, writeSubscriptions, type SubscriptionsFile } from '../src/subscriptions.ts';
import { emptyState, planMails, readMailState, UsageMail } from '../src/usagemail.ts';

const H = 3_600_000;
const D = 24 * H;
// A Wednesday, 12:00 local.
const NOW = new Date(2026, 11, 2, 12, 0, 0).getTime();

function acct(id: string, email: string, weekUsed: number | null, resetsIn = 3 * D, extra: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    id, provider: 'claude', label: email, plan: 'Max', status: 'ok', error: null, fetchedAt: NOW, source: 'api',
    windows: [{ label: '5-hour', usedPercent: 20, resetsAt: NOW + 2 * H }, { label: '7-day', usedPercent: weekUsed, resetsAt: NOW + resetsIn }],
    ...extra,
  };
}
const file = (over: Partial<SubscriptionsFile> = {}): SubscriptionsFile => ({ ...parseSubscriptions({ expected: ['a@x.com', 'b@x.com', 'c@x.com'], email: { to: 'me@x.com' } }), ...over });
const noEnv = {} as NodeJS.ProcessEnv;

describe('subscriptions settings', () => {
  it('keeps valid, unique, lower-cased addresses and sane email settings', () => {
    const f = parseSubscriptions({ expected: ['A@x.com', 'a@x.com', 'nope', { email: 'b@x.com' }], email: { to: 'two@x.com, three@x.com', thresholds: [90, 50, 50, 0, 120], digest: 'hourly', digestHour: 30 } });
    assert.deepEqual(f.expected, [{ provider: 'claude', email: 'a@x.com' }, { provider: 'claude', email: 'b@x.com' }]);
    assert.equal(f.email.to, '', 'a list of addresses is refused: usage mail goes to one address');
    assert.deepEqual(f.email.thresholds, [50, 90]);
    assert.equal(f.email.digest, 'daily');
    assert.equal(f.email.digestHour, 8);
  });
  it('reads other providers from { provider, email }, keeping the same address apart per provider', () => {
    const f = parseSubscriptions({ expected: ['a@x.com', { provider: 'Cursor', email: 'a@x.com' }, { provider: 'codex', email: 'c@x.com' }, { provider: 'antigravity', email: 'g@x.com' }, { provider: 'openai', email: 'o@x.com' }, { provider: 'cursor', email: 'A@x.com' }] });
    assert.deepEqual(f.expected, [
      { provider: 'claude', email: 'a@x.com' }, { provider: 'cursor', email: 'a@x.com' }, { provider: 'codex', email: 'c@x.com' }, { provider: 'antigravity', email: 'g@x.com' },
    ]);
  });
  it('reads AUTOBOTS_SMTP_URL ahead of the file', () => {
    assert.deepEqual(smtpFromUrl('smtps://me%40x.com:p%40ss@smtp.x.com:465'), { host: 'smtp.x.com', port: 465, security: 'tls', user: 'me@x.com', pass: 'p@ss', from: 'me@x.com' });
    assert.equal(smtpFromUrl('smtp://u:p@mail.x.com')!.security, 'starttls');
    assert.equal(smtpFromUrl('https://x.com'), null);
    const f = file({ smtp: { host: 'file.x.com', port: 465, security: 'tls', user: '', pass: '', from: 'me@x.com' } });
    assert.equal(activeSmtp(f, { AUTOBOTS_SMTP_URL: 'smtps://u:p@env.x.com' }).source, 'env');
    assert.equal(activeSmtp(f, noEnv).smtp!.host, 'file.x.com');
  });
});

describe('window projection', () => {
  it('uses the average since the week started when there is little history', () => {
    // 2 days into a 7-day window, 20% used: 10% a day, so 80% left lasts 8 days, past the reset in 5.
    const w = windowStat({ label: '7-day', usedPercent: 20, resetsAt: NOW + 5 * D }, [], NOW)!;
    assert.equal(w.rateBasis, 'cycle');
    assert.ok(Math.abs(w.ratePerHour! * 24 - 10) < 0.01);
    assert.equal(w.leftPercent, 80);
    assert.ok(Math.abs(w.pacePercent! - (200 / 7)) < 0.1);
    assert.equal(w.outBeforeReset, false);
    assert.equal(w.projectedAtReset, 70);
  });
  it('follows the last 24 hours once there are enough readings, and projects the run-out time', () => {
    const series: [number, number][] = [[NOW - 6 * H, 40], [NOW - 4 * H, 50], [NOW - 2 * H, 60], [NOW, 70]];
    const w = windowStat({ label: '7-day', usedPercent: 70, resetsAt: NOW + 2 * D }, series, NOW)!;
    assert.equal(w.rateBasis, 'recent');
    assert.equal(w.ratePerHour, 5);
    assert.equal(w.runsOutAt, NOW + 6 * H);
    assert.equal(w.outBeforeReset, true);
    assert.equal(w.projectedAtReset, 100);
  });
  it('treats a window whose reset passed as fresh, and a brand-new one as having no rate yet', () => {
    const fresh = windowStat({ label: '7-day', usedPercent: 95, resetsAt: NOW - 1 }, [], NOW)!;
    assert.equal(fresh.fresh, true);
    assert.equal(fresh.usedPercent, 0);
    assert.equal(fresh.ratePerHour, null);
    const young = windowStat({ label: '7-day', usedPercent: 3, resetsAt: NOW + 7 * D - 30 * 60_000 }, [], NOW)!;
    assert.equal(young.ratePerHour, null, 'half an hour in is too early to call a rate');
  });
  it('projects the fleet with each account refilling at its own reset', () => {
    const w = (used: number, rate: number, resetIn: number) => ({ ...windowStat({ label: '7-day', usedPercent: used, resetsAt: NOW + resetIn }, [], NOW)!, ratePerHour: rate });
    // a: 90% at 5/h → out in 2 h. b: 10% at 1/h, resets in 1 day: never out together before a refills in 3 days.
    let p = projectFleet([{ email: 'a', w: w(90, 5, 3 * D) }, { email: 'b', w: w(10, 1, D) }], NOW);
    assert.equal(p.firstOutEmail, 'a');
    assert.ok(p.firstOutAt! >= NOW + 2 * H && p.firstOutAt! <= NOW + 2.25 * H);
    assert.equal(p.allOutAt, null);
    // Both burning hard, resets far away: all out once the slower one empties (~10 h).
    p = projectFleet([{ email: 'a', w: w(90, 5, 5 * D) }, { email: 'b', w: w(50, 5, 5 * D) }], NOW);
    assert.ok(p.allOutAt! >= NOW + 10 * H && p.allOutAt! <= NOW + 10.25 * H);
  });
});

describe('the subscriptions view', () => {
  it('lists every expected account, shows the missing ones as gaps and leaves them out of the totals', () => {
    const v = buildSubscriptions([acct('claude:0', 'A@x.com', 40), acct('claude:1', 'b@x.com', 60, 3 * D, { status: 'auth-required', error: 'Signed out' }), acct('claude:cli', 'extra@x.com', 20)], [], file(), NOW, noEnv);
    assert.deepEqual(v.subscriptions.map((s) => [s.email, s.state, s.expected]), [['a@x.com', 'live', true], ['b@x.com', 'needs-signin', true], ['c@x.com', 'not-linked', true], ['extra@x.com', 'live', false]]);
    assert.equal(v.fleet.counted, 3, 'the signed-out account keeps its last numbers; the unlinked one is not counted');
    assert.equal(v.fleet.usedPercent, 40);
    assert.ok(v.gaps.some((g) => g.kind === 'not-linked' && g.email === 'c@x.com'));
    assert.ok(v.gaps.some((g) => g.kind === 'needs-signin' && g.email === 'b@x.com'));
    assert.ok(v.gaps.some((g) => g.kind === 'no-smtp'));
    assert.equal(v.subscriptions[2]!.weekly, null, 'never a made-up 0%');
  });
  it('says slow down when well ahead of an even pace, and used up when every subscription is', () => {
    // 4 days left of 7 → an even pace is ~43% used; 80% used is far ahead.
    let v = buildSubscriptions([acct('claude:0', 'a@x.com', 80, 4 * D), acct('claude:1', 'b@x.com', 80, 4 * D)], [], file({ expected: [] }), NOW, noEnv);
    assert.equal(v.fleet.level, 'slow-down');
    assert.match(v.fleet.headline, /^Slow down/);
    v = buildSubscriptions([acct('claude:0', 'a@x.com', 100), acct('claude:1', 'b@x.com', 100, D)], [], file({ expected: [] }), NOW, noEnv);
    assert.equal(v.fleet.level, 'out');
    assert.equal(v.fleet.nextResetAt, NOW + D);
    v = buildSubscriptions([acct('claude:0', 'a@x.com', 10, 4 * D)], [], file({ expected: [] }), NOW, noEnv);
    assert.equal(v.fleet.level, 'ok');
  });
  it('draws the week from history and ends the line at the live reading', () => {
    const samples: Sample[] = [10, 20, 30].map((p, i) => ({ account: 'claude:0', window: '7-day', at: NOW - (3 - i) * H, usedPercent: p, resetsAt: NOW + 3 * D, source: 'api', fetchedAt: null }));
    const v = buildSubscriptions([acct('claude:0', 'a@x.com', 40)], samples, file(), NOW, noEnv);
    assert.deepEqual(v.subscriptions[0]!.series.map((p) => p[1]), [10, 20, 30, 40]);
    assert.equal(v.subscriptions[0]!.weekly!.rateBasis, 'recent');
  });
  it('judges Codex by its week, Cursor by its billing month and Antigravity by its hand-entered week, grouped by provider', () => {
    const codex: AccountSnapshot = { id: 'codex:cli', provider: 'codex', label: 'a@x.com', plan: 'Plus', status: 'ok', error: null, fetchedAt: NOW, source: 'cli',
      windows: [{ label: '5-hour', usedPercent: 10, resetsAt: NOW + 2 * H }, { label: 'Weekly', usedPercent: 30, resetsAt: NOW + 4 * D }] };
    const cursor: AccountSnapshot = { id: 'cursor:0', provider: 'cursor', label: 'a@x.com', plan: 'Pro', status: 'ok', error: null, fetchedAt: NOW, source: 'api',
      windows: [{ label: 'Billing cycle', usedPercent: 40, resetsAt: new Date(2026, 11, 17, 12).getTime() }] };
    const ag: AccountSnapshot = { id: 'antigravity', provider: 'antigravity', label: 'g@x.com', plan: 'Pro', status: 'ok', error: null, fetchedAt: NOW, source: 'manual',
      windows: [{ label: 'Weekly', usedPercent: 40, resetsAt: NOW + 3 * D }] };
    const openai: AccountSnapshot = { ...ag, id: 'openai-api', provider: 'openai', label: 'API spend' };
    const f = parseSubscriptions({ expected: ['a@x.com', { provider: 'cursor', email: 'a@x.com' }, { provider: 'antigravity', email: 'missing@x.com' }] });
    const v = buildSubscriptions([acct('claude:0', 'a@x.com', 20), codex, cursor, ag, openai], [], f, NOW, noEnv);
    assert.deepEqual(v.subscriptions.map((s) => [s.provider, s.email, s.state, s.period, s.weekly?.usedPercent ?? null]), [
      ['claude', 'a@x.com', 'live', 'week', 20], ['cursor', 'a@x.com', 'live', 'month', 40], ['antigravity', 'missing@x.com', 'not-linked', null, null],
      ['codex', 'a@x.com', 'live', 'week', 30], ['antigravity', 'g@x.com', 'live', 'week', 40],
    ], 'the same address on Claude and Cursor is two subscriptions; OpenAI API spend is not one');
    const cur = v.subscriptions[1]!.weekly!;
    // A month from Nov 17 to Dec 17: 15 of 30 days gone at noon on Dec 2.
    assert.equal(cur.startsAt, new Date(2026, 10, 17, 12).getTime());
    assert.equal(cur.pacePercent, 50);
    assert.equal(cur.rateBasis, 'cycle');
    assert.equal(v.subscriptions[3]!.session!.usedPercent, 10, 'Codex keeps its 5-hour window as the session bar');
    assert.equal(v.fleet.counted, 4);
    assert.equal(v.fleet.usedPercent, 32.5);
    assert.deepEqual(v.providers.map((p) => [p.provider, p.counted, p.total, p.expected, p.usedPercent]), [['claude', 1, 1, 1, 20], ['codex', 1, 1, 0, 30], ['cursor', 1, 1, 1, 40], ['antigravity', 1, 2, 1, 40]]);
    assert.equal(v.providers[2]!.headline, 'On track: 60% left across 1 Cursor subscription, and none runs out before it resets.');
    assert.ok(v.gaps.some((g) => g.kind === 'not-linked' && g.provider === 'antigravity' && /Antigravity app/.test(g.text)));
    const hosted = sanitizeSubscriptions(v);
    assert.deepEqual(hosted.subscriptions.map((s) => s.email), ['Claude subscription 1', 'Cursor subscription 1', 'Antigravity subscription 1', 'Codex subscription 1', 'Antigravity subscription 2']);
    assert.ok(!/@x\.com/.test(JSON.stringify(hosted)));
  });
  it('reads Antigravity from the app: the most used weekly quota decides, and an account with no address pairs with the listed one', () => {
    const ag: AccountSnapshot = { id: 'antigravity:local', provider: 'antigravity', label: 'Antigravity', plan: 'Pro', status: 'ok', error: null, fetchedAt: NOW, source: 'local',
      windows: [{ label: 'Gemini · 5-hour', usedPercent: 90, resetsAt: NOW + H }, { label: 'Gemini · weekly', usedPercent: 20, resetsAt: NOW + 3 * D }, { label: 'Claude and GPT · weekly', usedPercent: 55, resetsAt: NOW + 3 * D }] };
    const v = buildSubscriptions([ag], [], parseSubscriptions({ expected: [{ provider: 'antigravity', email: 'g@x.com' }] }), NOW, noEnv);
    assert.deepEqual(v.subscriptions.map((s) => [s.email, s.state, s.weekly?.label, s.session?.label]), [['g@x.com', 'live', 'Claude and GPT · weekly', 'Gemini · 5-hour']]);
    assert.equal(v.fleet.usedPercent, 55);
  });
  it('hides every address and the mail settings in the hosted copy', () => {
    const v = buildSubscriptions([acct('claude:0', 'a@x.com', 95, 4 * D)], [], file({ smtp: { host: 'smtp.x.com', port: 465, security: 'tls', user: 'me@x.com', pass: 'pw', from: 'me@x.com' } }), NOW, noEnv);
    const out = JSON.stringify(sanitize({ subscriptions: v }));
    assert.ok(!/@x\.com/.test(out), out);
    assert.ok(!out.includes('smtp.x.com'));
    assert.equal(sanitizeSubscriptions(v).subscriptions[0]!.email, 'Claude subscription 1');
  });
});

describe('usage emails', () => {
  const mailFile = file({ smtp: { host: 'smtp.x.com', port: 465, security: 'tls', user: 'me@x.com', pass: 'pw', from: 'me@x.com' }, email: { ...file().email, digest: 'off', perAccount: false } });
  const view = (used: number, f = mailFile) => buildSubscriptions([acct('claude:0', 'a@x.com', used), acct('claude:1', 'b@x.com', used)], [], f, NOW, noEnv);

  it('warns once when all subscriptions pass a threshold, with the highest one crossed, and re-arms after a reset', () => {
    let st = emptyState();
    let p = planMails(view(55), st, NOW, 'http://d');
    assert.deepEqual(p.mails.map((m) => m.subject), ["Slow down: you've used 55% of all your subscriptions"]);
    assert.equal(p.mails[0]!.to, 'me@x.com');
    for (const k of p.mails[0]!.keys) st.fired[k] = NOW;
    assert.equal(planMails(view(60), st, NOW, 'http://d').mails.length, 0, 'not twice');
    p = planMails(view(92), st, NOW, 'http://d');
    assert.deepEqual(p.mails.map((m) => m.keys), [['threshold:50', 'threshold:75', 'threshold:90']]);
    for (const k of p.mails[0]!.keys) st.fired[k] = NOW;
    // Use drops back after the weeks reset: every threshold more than 10 points above re-arms.
    st = { ...st, fired: planMails(view(30), st, NOW, 'http://d').fired };
    assert.deepEqual(Object.keys(st.fired), []);
  });
  it('tells about one account that runs out early, once per cycle', () => {
    const samples: Sample[] = [40, 50, 60].map((p, i) => ({ account: 'claude:0', window: '7-day', at: NOW - (3 - i) * 2 * H, usedPercent: p, resetsAt: NOW + 3 * D, source: 'api', fetchedAt: null }));
    const v = buildSubscriptions([acct('claude:0', 'a@x.com', 70), acct('claude:1', 'b@x.com', 5)], samples, { ...mailFile, email: { ...mailFile.email, thresholds: [], perAccount: true } }, NOW, noEnv);
    const p = planMails(v, emptyState(), NOW, 'http://d');
    assert.deepEqual(p.mails.map((m) => m.kind), ['account-pace']);
    assert.match(p.mails[0]!.subject, /^a@x\.com runs out/);
  });
  it('names the provider and its cycle when a Cursor account runs out', () => {
    const cursor: AccountSnapshot = { id: 'cursor:0', provider: 'cursor', label: 'a@x.com', plan: 'Pro', status: 'ok', error: null, fetchedAt: NOW, source: 'api',
      windows: [{ label: 'Billing cycle', usedPercent: 100, resetsAt: NOW + 5 * D }] };
    const v = buildSubscriptions([acct('claude:0', 'a@x.com', 10), cursor], [], { ...mailFile, email: { ...mailFile.email, thresholds: [], perAccount: true } }, NOW, noEnv);
    const p = planMails(v, emptyState(), NOW, 'http://d');
    assert.deepEqual(p.mails.map((m) => [m.subject, m.keys[0]]), [['a@x.com (Cursor) has used its whole Cursor month', `out:cursor:a@x.com:${NOW + 5 * D}`]]);
  });
  it('sends the daily digest once a day, after the chosen hour', () => {
    const f = { ...mailFile, email: { ...mailFile.email, thresholds: [], digest: 'daily' as const, digestHour: 8 } };
    const p = planMails(view(10, f), emptyState(), NOW, 'http://d');
    assert.deepEqual(p.mails.map((m) => m.kind), ['digest']);
    assert.match(p.mails[0]!.html!, /a@x\.com/);
    assert.equal(planMails(view(10, f), { ...emptyState(), digestDay: '2026-12-02' }, NOW, 'http://d').mails.length, 0);
    const early = new Date(2026, 11, 2, 7, 0).getTime();
    assert.equal(planMails(view(10, f), emptyState(), early, 'http://d').mails.length, 0);
  });

  const homes: string[] = [];
  after(() => homes.forEach((h) => rmSync(h, { recursive: true, force: true })));
  it('sends through the mailer, remembers what went out across restarts, and backs off after a failure', async () => {
    const home = mkdtempSync(join(tmpdir(), 'autobots-mail-'));
    homes.push(home);
    writeSubscriptions(home, mailFile);
    const sent: string[] = [];
    let fail = false;
    let used = 55;
    let now = NOW;
    const mk = () => new UsageMail({ home, view: () => view(used), readFile: () => mailFile, dashboardUrl: 'http://d', log: () => {}, env: noEnv, now: () => now, send: async (_s, m) => { if (fail) throw new Error('boom'); sent.push(`${m.to}|${m.subject}`); } });
    await mk().check();
    assert.deepEqual(sent, ["me@x.com|Slow down: you've used 55% of all your subscriptions"]);
    await mk().check(); // a restart
    assert.equal(sent.length, 1);
    fail = true;
    used = 80;
    await mk().check();
    assert.equal(sent.length, 1);
    assert.equal(readMailState(home).log.at(-1)!.ok, false);
    fail = false;
    now += 10 * 60_000;
    await mk().check();
    assert.equal(sent.length, 1, 'waits 30 minutes after a failure');
    now += 30 * 60_000;
    await mk().check();
    assert.equal(sent.length, 2);
    assert.ok(JSON.parse(readFileSync(join(home, 'usage-mail.json'), 'utf8')).fired['threshold:75']);
  });
});

describe('smtp', () => {
  it('encodes non-ASCII headers and builds a multipart message with no bare line breaks', () => {
    assert.equal(encodeHeader('plain'), 'plain');
    assert.match(encodeHeader('Déjà vu'), /^=\?UTF-8\?B\?/);
    assert.equal(encodeHeader('a\r\nBcc: x@y.z'), 'a Bcc: x@y.z');
    const msg = buildMessage('me@x.com', { to: 'you@x.com', subject: 's', text: 't', html: '<b>h</b>' });
    assert.ok(!/[^\r]\n/.test(msg));
    assert.match(msg, /multipart\/alternative/);
  });
  it('talks to a server: EHLO, AUTH, MAIL, RCPT, DATA', async () => {
    const got: string[] = [];
    let data = '';
    const srv = net.createServer((c) => {
      c.setEncoding('utf8');
      c.write('220 test ESMTP\r\n');
      let inData = false;
      let buf = '';
      c.on('data', (d: string) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (inData) {
            if (line === '.') { inData = false; c.write('250 queued\r\n'); } else data += line + '\n';
            continue;
          }
          got.push(line.split(' ')[0]!);
          if (line.startsWith('EHLO')) c.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
          else if (line.startsWith('AUTH PLAIN')) c.write(Buffer.from(line.slice(11), 'base64').toString() === '\0u\0p' ? '235 ok\r\n' : '535 no\r\n');
          else if (line.startsWith('DATA')) { inData = true; c.write('354 go\r\n'); }
          else if (line.startsWith('QUIT')) c.end('221 bye\r\n');
          else c.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    try {
      await sendMail({ host: '127.0.0.1', port, security: 'none', user: 'u', pass: 'p', from: 'me@x.com' }, { to: 'you@x.com', subject: 'Hello', text: 'body' });
      assert.deepEqual(got.slice(0, 5), ['EHLO', 'AUTH', 'MAIL', 'RCPT', 'DATA']);
      assert.match(data, /Subject: Hello/);
      await assert.rejects(sendMail({ host: '127.0.0.1', port, security: 'none', user: 'u', pass: 'wrong', from: 'me@x.com' }, { to: 'you@x.com', subject: 'x', text: 'y' }), /user name or password/);
      await assert.rejects(sendMail({ host: 'smtp.example.com', port: 25, security: 'none', user: '', pass: '', from: 'me@x.com' }, { to: 'y@x.com', subject: 'x', text: 'y' }), /without TLS/);
    } finally {
      srv.close();
    }
  });
});
