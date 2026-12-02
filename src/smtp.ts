import net from 'node:net';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import type { SmtpSettings } from './subscriptions.ts';

/**
 * A small SMTP client: enough to send one message through Gmail, Outlook, Fastmail or any submission server, with no
 * dependency. TLS from the start on port 465 ('tls'), or STARTTLS on 587 ('starttls', refused if the server does not
 * offer it). Plain text ('none') is allowed only to a server on this computer, so a password never crosses a network
 * in the clear.
 */

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

const LOCAL = new Set(['localhost', '127.0.0.1', '::1']);

/** Header-safe: no line breaks, and non-ASCII as an RFC 2047 encoded word. */
export function encodeHeader(s: string): string {
  const clean = s.replace(/[\r\n]+/g, ' ');
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

const b64lines = (s: string) => Buffer.from(s, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');

/** The full message, CRLF line ends, both parts base64 so no line is too long and no dot needs stuffing. */
export function buildMessage(from: string, m: Mail, now = new Date()): string {
  const boundary = `ab-${randomBytes(12).toString('hex')}`;
  const domain = from.split('@')[1] || 'localhost';
  const head = [
    `From: Autobots <${from}>`,
    `To: <${m.to}>`,
    `Subject: ${encodeHeader(m.subject)}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(16).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
  ];
  if (!m.html) return [...head, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64lines(m.text), ''].join('\r\n');
  return [
    ...head,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64lines(m.text),
    `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64lines(m.html),
    `--${boundary}--`, '',
  ].join('\r\n');
}

/** Reads whole SMTP replies (the last line has a space after the code) off a socket. */
class Replies {
  private buf = '';
  private waiting: ((r: { code: number; text: string }) => void) | null = null;
  private failed: ((e: Error) => void) | null = null;
  private queue: { code: number; text: string }[] = [];
  private lines: string[] = [];
  attach(sock: net.Socket) {
    sock.setEncoding('utf8');
    sock.on('data', (d: string) => this.feed(d));
  }
  fail(e: Error) {
    this.failed?.(e);
  }
  private feed(d: string) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      this.lines.push(line);
      if (/^\d{3}(?: |$)/.test(line)) {
        const r = { code: Number(line.slice(0, 3)), text: this.lines.map((l) => l.slice(4)).join('\n') };
        this.lines = [];
        if (this.waiting) {
          const w = this.waiting;
          this.waiting = null;
          w(r);
        } else this.queue.push(r);
      }
    }
  }
  next(): Promise<{ code: number; text: string }> {
    const q = this.queue.shift();
    if (q) return Promise.resolve(q);
    return new Promise((resolve, reject) => {
      this.waiting = resolve;
      this.failed = reject;
    });
  }
}

export async function sendMail(s: SmtpSettings, m: Mail, o: { timeoutMs?: number; rejectUnauthorized?: boolean } = {}): Promise<void> {
  if (!s.from) throw new Error('no sender address: set "From" in the mail settings');
  if (s.security === 'none' && !LOCAL.has(s.host)) throw new Error('refusing to send without TLS to a server on another computer: choose TLS or STARTTLS');
  const timeoutMs = o.timeoutMs ?? 20_000;
  const tlsOpts = { servername: net.isIP(s.host) ? undefined : s.host, rejectUnauthorized: o.rejectUnauthorized ?? true };
  let sock: net.Socket = await new Promise((resolve, reject) => {
    const c: net.Socket = s.security === 'tls' ? tls.connect({ host: s.host, port: s.port, ...tlsOpts }, () => resolve(c)) : net.connect({ host: s.host, port: s.port }, () => resolve(c));
    c.once('error', reject);
    c.setTimeout(timeoutMs, () => c.destroy(new Error(`the mail server ${s.host}:${s.port} did not answer in time`)));
  });
  let replies = new Replies();
  replies.attach(sock);
  const onErr = (e: Error) => replies.fail(e);
  sock.on('error', onErr);
  sock.on('close', () => replies.fail(new Error('the mail server closed the connection')));

  const expect = async (ok: number[], what: string) => {
    const r = await replies.next();
    if (!ok.includes(r.code)) throw new Error(`the mail server refused ${what}: ${r.code} ${r.text.split('\n')[0]}`);
    return r;
  };
  const cmd = (line: string, ok: number[], what: string) => {
    sock.write(`${line}\r\n`);
    return expect(ok, what);
  };
  try {
    await expect([220], 'the connection');
    const me = 'autobots.localhost';
    let ehlo = await cmd(`EHLO ${me}`, [250], 'EHLO');
    if (s.security === 'starttls') {
      if (!/^STARTTLS\b/im.test(ehlo.text)) throw new Error(`${s.host} does not offer STARTTLS on port ${s.port}: use port 465 with TLS`);
      await cmd('STARTTLS', [220], 'STARTTLS');
      sock.removeAllListeners('data');
      sock.removeAllListeners('close');
      sock.off('error', onErr);
      sock = await new Promise((resolve, reject) => {
        const t: tls.TLSSocket = tls.connect({ socket: sock, ...tlsOpts }, () => resolve(t));
        t.once('error', reject);
      });
      replies = new Replies();
      replies.attach(sock);
      sock.on('error', (e) => replies.fail(e));
      sock.on('close', () => replies.fail(new Error('the mail server closed the connection')));
      ehlo = await cmd(`EHLO ${me}`, [250], 'EHLO');
    }
    if (s.user) {
      if (/^AUTH\b.*\bPLAIN\b/im.test(ehlo.text)) {
        await cmd(`AUTH PLAIN ${Buffer.from(`\0${s.user}\0${s.pass}`, 'utf8').toString('base64')}`, [235], 'the user name or password (for Gmail, use an app password)');
      } else {
        await cmd('AUTH LOGIN', [334], 'AUTH LOGIN');
        await cmd(Buffer.from(s.user, 'utf8').toString('base64'), [334], 'the user name');
        await cmd(Buffer.from(s.pass, 'utf8').toString('base64'), [235], 'the user name or password (for Gmail, use an app password)');
      }
    }
    await cmd(`MAIL FROM:<${s.from}>`, [250], 'the sender address');
    await cmd(`RCPT TO:<${m.to}>`, [250, 251], 'the recipient address');
    await cmd('DATA', [354], 'DATA');
    await cmd(`${buildMessage(s.from, m)}\r\n.`, [250], 'the message');
    sock.write('QUIT\r\n');
  } finally {
    sock.end();
    setTimeout(() => sock.destroy(), 1000).unref();
  }
}
