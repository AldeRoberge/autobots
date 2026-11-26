import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry } from '../src/providers/registry.ts';

function home(keys: unknown): string {
  const h = mkdtempSync(join(tmpdir(), 'autobots-model-'));
  writeFileSync(join(h, 'keys.json'), JSON.stringify(keys));
  return h;
}

test('a model picked in the UI is saved to keys.json, used by the provider, and can be cleared', async () => {
  const h = home({ groq: { vars: { GROQ_API_KEY: 'k' } } });
  try {
    const reg = new Registry(h);
    await reg.load();
    const def = reg.list().find((p) => p.id === 'groq')!.model;

    reg.setModel('groq', ' my-model ');
    const picked = reg.list().find((p) => p.id === 'groq')!;
    assert.equal(picked.model, 'my-model');
    assert.equal(picked.modelOverridden, true);
    assert.equal(reg.usable().find((r) => r.id === 'groq')?.model, 'my-model');

    // The key survives, and a fresh registry sees the choice.
    const onDisk = JSON.parse(readFileSync(join(h, 'keys.json'), 'utf8')) as { groq: { vars: Record<string, string>; model?: string } };
    assert.equal(onDisk.groq.vars.GROQ_API_KEY, 'k');
    assert.equal(onDisk.groq.model, 'my-model');
    const again = new Registry(h);
    await again.load();
    assert.equal(again.list().find((p) => p.id === 'groq')!.model, 'my-model');

    reg.setModel('groq', '');
    const cleared = reg.list().find((p) => p.id === 'groq')!;
    assert.equal(cleared.model, def);
    assert.equal(cleared.modelOverridden, undefined);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test('setModel rejects unknown providers and control characters', async () => {
  const h = home({});
  try {
    const reg = new Registry(h);
    await reg.load();
    assert.throws(() => reg.setModel('nope', 'x'), /no provider/);
    assert.throws(() => reg.setModel('groq', 'bad\nid'), /not a valid model id/);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});
