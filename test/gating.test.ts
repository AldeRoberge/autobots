import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { allowed, fits, gateFrom } from '../src/gating.ts';
import type { Resolved } from '../src/providers/types.ts';

const prov = (id: string, extra: Partial<Resolved> = {}) =>
  ({ id, name: id, baseUrl: 'http://x', model: 'm', key: '', priority: 50, ...extra }) as Resolved;
const msgs = [{ role: 'user', content: 'hi' }];
const gate = (urgency: number) => ({ urgency, threshold: 100, priority: 50 });

describe('urgency gate', () => {
  it('below the threshold only local models answer', () => {
    const order = [prov('groq'), prov('lmstudio', { local: true }), prov('openai')];
    assert.deepEqual(allowed(order, msgs, [], gate(99)).map((p) => p.id), ['lmstudio']);
  });

  it('at the threshold every provider may answer, in the order given', () => {
    const order = [prov('lmstudio', { local: true }), prov('groq'), prov('openai')];
    assert.deepEqual(allowed(order, msgs, [], gate(100)).map((p) => p.id), ['lmstudio', 'groq', 'openai']);
  });

  it('refuses with the reason when no local model is ready', () => {
    assert.throws(() => allowed([prov('groq')], msgs, [], gate(0)), (e: { provider?: string; message: string }) =>
      e.provider === 'none' && /urgency 100 \(this request: 0\)/.test(e.message));
  });

  it('no gate means no restriction', () => {
    assert.deepEqual(allowed([prov('groq'), prov('openai')], msgs, [], undefined).map((p) => p.id), ['groq', 'openai']);
  });
});

describe('provider fit', () => {
  it('an Anthropic provider takes no tool calls', () => {
    assert.equal(fits(prov('anthropic', { wire: 'anthropic' }), msgs, [{ type: 'function' }]), false);
    assert.equal(fits(prov('groq'), msgs, [{ type: 'function' }]), true);
  });

  it('an Anthropic provider takes text and images, but not other content', () => {
    const anth = prov('anthropic', { wire: 'anthropic' });
    assert.equal(fits(anth, [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://a/b.png' } }] }], []), true);
    assert.equal(fits(anth, [{ role: 'user', content: [{ type: 'input_audio' }] }], []), false);
  });
});

describe('gateFrom', () => {
  it('reads the urgency header first, then the body', () => {
    assert.deepEqual(gateFrom({ 'x-vvd-urgency': '100' }, { urgency: 5 }, {}), { urgency: 100, threshold: 100, priority: 50 });
    assert.equal(gateFrom({}, { urgency: 60 }, {}).urgency, 60);
  });

  it('clamps urgency and reads the priority header', () => {
    assert.equal(gateFrom({ 'x-vvd-urgency': 'soon' }, {}, {}).urgency, 0);
    assert.equal(gateFrom({ 'x-vvd-urgency': '250' }, {}, {}).urgency, 100);
    assert.equal(gateFrom({ 'x-vvd-priority': '5' }, {}, {}).priority, 5);
  });

  it('the threshold comes from AUTOBOTS_UPGRADE_URGENCY', () => {
    assert.equal(gateFrom({}, {}, { AUTOBOTS_UPGRADE_URGENCY: '80' }).threshold, 80);
  });
});
