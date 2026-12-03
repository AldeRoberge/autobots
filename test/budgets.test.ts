// @ts-nocheck: assertions read fields of results the test just built; the code under test is typed.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Budgets } from '../src/budgets.ts';
import { Credits, DEFAULT_WARN_USD } from '../src/credits.ts';

let dir: string;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'ab-budgets-'));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('Budgets', () => {
  it('falls back to "*" for apps without their own budget', () => {
    const b = new Budgets(join(dir, 'fallback', 'budgets.json'));
    b.set('*', 50, null);
    b.set('photo-metadata', 20, 2);
    assert.deepEqual(b.get('photo-metadata'), { monthly_usd: 20, daily_usd: 2 });
    assert.deepEqual(b.get('other-tool'), { monthly_usd: 50 });

    const inherited = b.status('other-tool', 0, 10);
    assert.equal(inherited.inherited, true);
    assert.equal(inherited.monthly_usd, 50);
    assert.equal(inherited.daily_usd, null);

    const own = b.status('photo-metadata', 0, 0);
    assert.equal(own.inherited, false);
  });

  it('returns none when there is no budget at all', () => {
    const b = new Budgets(join(dir, 'none', 'budgets.json'));
    const s = b.status('anything', 1, 1);
    assert.equal(s.state, 'none');
    assert.equal(s.ratio, 0);
    assert.equal(s.monthly_usd, null);
  });

  it('warns at 80 percent and is over at 100 percent', () => {
    const b = new Budgets(join(dir, 'thresholds', 'budgets.json'));
    b.set('app', 10, null);
    assert.equal(b.status('app', 0, 7.9).state, 'ok');
    assert.equal(b.status('app', 0, 8).state, 'warn');
    assert.equal(b.status('app', 0, 8).ratio, 0.8);
    assert.equal(b.status('app', 0, 9.99).state, 'warn');
    assert.equal(b.status('app', 0, 10).state, 'over');
    assert.equal(b.status('app', 0, 12.5).ratio, 1.25);
  });

  it('uses the highest ratio of the monthly and daily limits', () => {
    const b = new Budgets(join(dir, 'ratio', 'budgets.json'));
    b.set('app', 100, 2);
    const s = b.status('app', 2, 10);
    assert.equal(s.state, 'over');
    assert.equal(s.ratio, 1);
    assert.equal(s.spent_day, 2);
    assert.equal(s.spent_month, 10);
  });

  it('set(null) removes a budget', () => {
    const file = join(dir, 'remove', 'budgets.json');
    const b = new Budgets(file);
    b.set('app', 10, 1);
    assert.ok('app' in b.all());
    b.set('app', null, null);
    assert.equal('app' in b.all(), false);
    assert.deepEqual(b.get('app'), {});
    assert.equal(new Budgets(file).all().app, undefined);
  });

  it('round-trips through the file, creating the parent folder', () => {
    const file = join(dir, 'nested', 'deeper', 'budgets.json');
    const b = new Budgets(file);
    b.set('photo-metadata', 20, 2);
    b.set('*', 50, null);

    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(parsed, {
      'photo-metadata': { monthly_usd: 20, daily_usd: 2 },
      '*': { monthly_usd: 50 },
    });

    const reloaded = new Budgets(file);
    assert.deepEqual(reloaded.all(), {
      'photo-metadata': { monthly_usd: 20, daily_usd: 2 },
      '*': { monthly_usd: 50 },
    });
    assert.equal(reloaded.status('photo-metadata', 1, 16).state, 'warn');
  });

  it('does not throw when the file is missing or invalid', () => {
    const missing = new Budgets(join(dir, 'missing', 'nope.json'));
    assert.deepEqual(missing.all(), {});

    const broken = join(dir, 'broken.json');
    new Budgets(broken).set('x', 1, null);
    assert.doesNotThrow(() => new Budgets(join(dir, 'does-not-exist', 'a', 'b.json')));
  });
});

describe('Credits', () => {
  it('set then status gives the estimated remaining balance', () => {
    const c = new Credits(join(dir, 'credits-set', 'credits.json'));
    c.set('openai', 20, null);
    const s = c.status({ openai: 3 }).openai;
    assert.equal(s.state, 'ok');
    assert.equal(s.balance_usd, 20);
    assert.equal(s.remaining_usd, 17);
    assert.equal(s.spent_usd, 3);
    assert.equal(s.warn_usd, DEFAULT_WARN_USD);
    assert.equal(s.exhausted_at, null);
    assert.equal(typeof s.as_of, 'number');
  });

  it('reports low when remaining is at or below the warn threshold', () => {
    const c = new Credits(join(dir, 'credits-low', 'credits.json'));
    c.set('anthropic', 20, 5);
    assert.equal(c.status({ anthropic: 15 }).anthropic.state, 'low');
    assert.equal(c.status({ anthropic: 15 }).anthropic.remaining_usd, 5);
    assert.equal(c.status({ anthropic: 14.9 }).anthropic.state, 'ok');
  });

  it('reports empty when remaining reaches zero', () => {
    const c = new Credits(join(dir, 'credits-zero', 'credits.json'));
    c.set('groq', 10, null);
    assert.equal(c.status({ groq: 10 }).groq.state, 'empty');
    assert.equal(c.status({ groq: 12 }).groq.remaining_usd, -2);
  });

  it('mark exhausted, then a set clears the flag', () => {
    const file = join(dir, 'credits-exhausted', 'credits.json');
    const c = new Credits(file);
    c.markExhausted('openai');
    const flagged = c.status({}).openai;
    assert.equal(flagged.state, 'empty');
    assert.equal(typeof flagged.exhausted_at, 'number');
    assert.equal(c.status({}).anthropic.state, 'none');

    c.set('openai', 20, null);
    const cleared = c.status({}).openai;
    assert.equal(cleared.state, 'ok');
    assert.equal(cleared.exhausted_at, null);
    assert.equal(new Credits(file).get('openai').exhausted_at, null);
  });

  it('clearExhausted removes the flag without a new balance', () => {
    const c = new Credits(join(dir, 'credits-clear', 'credits.json'));
    c.markExhausted('mistral');
    assert.equal(c.status({}).mistral.state, 'empty');
    c.clearExhausted('mistral');
    assert.equal(c.status({}).mistral.state, 'none');
  });

  it('ignores unknown providers', () => {
    const c = new Credits(join(dir, 'credits-unknown', 'credits.json'));
    c.markExhausted('not-a-provider');
    assert.equal('not-a-provider' in c.status({}), false);
  });
});
