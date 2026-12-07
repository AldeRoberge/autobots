import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fromAnthropic, fromImagen, toAnthropic, toImagen, untranslatable } from '../src/providers/wire.ts';

describe('Anthropic translation', () => {
  it('lifts system text out and keeps images as base64 or URL sources', () => {
    const body = toAnthropic([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }] },
      { role: 'assistant', content: 'ok' },
    ], 'claude-haiku-4-5');
    assert.deepEqual(body, {
      model: 'claude-haiku-4-5',
      max_tokens: 4096,
      system: 'Be brief.',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }] },
        { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
      ],
    });
  });

  it('names what cannot be translated', () => {
    assert.equal(untranslatable([{ role: 'assistant', content: null, tool_calls: [{}] }]), 'tool calls');
    assert.equal(untranslatable([{ role: 'tool', content: 'x' }]), 'tool calls');
    assert.equal(untranslatable([{ role: 'user', content: [{ type: 'input_audio' }] }]), 'content part input_audio');
    assert.equal(untranslatable([{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image_url', image_url: { url: 'https://a/b.png' } }] }]), null);
  });

  it('joins the answer text and reads the token counts', () => {
    const out = fromAnthropic({ content: [{ type: 'text', text: 'Hel' }, { type: 'text', text: 'lo' }], usage: { input_tokens: 5, output_tokens: 2 } });
    assert.deepEqual(out, { message: { role: 'assistant', content: 'Hello' }, tokensIn: 5, tokensOut: 2 });
  });
});

describe('Imagen translation', () => {
  it('clamps the count to 1..4 and maps the size to an aspect ratio', () => {
    assert.deepEqual(toImagen('a fox', 9, '1792x1024'), { instances: [{ prompt: 'a fox' }], parameters: { sampleCount: 4, aspectRatio: '16:9' } });
    assert.deepEqual(toImagen('x', 0), { instances: [{ prompt: 'x' }], parameters: { sampleCount: 1 } });
  });

  it('returns the images as b64_json, and refuses an answer with none', () => {
    const out = fromImagen({ predictions: [{ bytesBase64Encoded: 'aGk=', mimeType: 'image/png' }] });
    assert.deepEqual(out.data, [{ b64_json: 'aGk=', mime_type: 'image/png' }]);
    assert.throws(() => fromImagen({ predictions: [] }), /no image/);
  });
});
