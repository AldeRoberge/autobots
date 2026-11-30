import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCookie, sessionCookie, sessionOk, signSession } from '../src/session.ts';

const T0 = Date.UTC(2026, 0, 1);

test('a session signed with the token verifies until it expires', () => {
  const s = signSession('tok', T0, 60);
  assert.equal(sessionOk('tok', s, T0), true);
  assert.equal(sessionOk('tok', s, T0 + 59_000), true);
  assert.equal(sessionOk('tok', s, T0 + 60_000), false, 'expired');
});

test('a session does not verify under another token, so changing the token signs everyone out', () => {
  assert.equal(sessionOk('other', signSession('tok', T0), T0), false);
});

test('a session never holds the token, and tampering or junk is rejected without throwing', () => {
  const s = signSession('secret-token', T0);
  assert.ok(!s.includes('secret-token') && !Buffer.from(s.split('.')[1]!, 'base64url').toString().includes('secret-token'));
  const [h, b, sig] = s.split('.');
  const later = Buffer.from(JSON.stringify({ sub: 'autobots', iat: 0, exp: 9e9 })).toString('base64url');
  for (const bad of [`${h}.${later}.${sig}`, `${h}.${b}`, `${h}.${b}.${sig}.x`, '', '...', 'not a token', 'secret-token']) assert.equal(sessionOk('secret-token', bad, T0), false, bad);
  assert.equal(sessionOk('', s, T0), false, 'no token, no session');
});

test('sessionCookie is HttpOnly, SameSite=Strict and lasts a year', () => {
  const c = sessionCookie('tok', T0);
  assert.match(c, /^ab_session=[\w-]+\.[\w-]+\.[\w-]+; Path=\/; Max-Age=31536000; HttpOnly; SameSite=Strict$/);
});

test('readCookie finds one cookie among several and decodes it', () => {
  assert.equal(readCookie('a=1; ab_session=x.y.z; b=2', 'ab_session'), 'x.y.z');
  assert.equal(readCookie('ab_token=a%20b', 'ab_token'), 'a b');
  assert.equal(readCookie('ab_token=%E0%A4%A', 'ab_token'), '%E0%A4%A', 'bad escapes are kept as they are');
  assert.equal(readCookie('xab_session=1', 'ab_session'), undefined);
  assert.equal(readCookie(undefined, 'ab_session'), undefined);
});
