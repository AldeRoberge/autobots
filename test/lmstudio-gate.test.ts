import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LmStudioGate, type LmsResult } from '../src/lmstudio-gate.ts';
import { ProviderError } from '../src/providers/types.ts';

// The LM Studio gate with a fake `lms`: records the commands, and feeds memory readings in order.

const ok: LmsResult = { code: 0, stdout: '', stderr: '' };
const load = (model: string) => ['load', model, '--gpu', 'max', '--context-length', '8192', '--parallel', '1', '-y'];

function gate(over: Partial<ConstructorParameters<typeof LmStudioGate>[0]> = {}) {
  const calls: string[][] = [];
  let sleeps = 0;
  const g = new LmStudioGate({
    cli: 'lms',
    run: async (args) => {
      calls.push(args);
      return ok;
    },
    freeRamMb: () => 99_999,
    freeVramMb: () => null,
    sleep: async () => {
      sleeps++;
    },
    idleMs: 0,
    ...over,
  });
  return { g, calls, sleeps: () => sleeps };
}

describe('LM Studio gate', () => {
  it('loads the requested model once and remembers it', async () => {
    const { g, calls } = gate();
    await g.prepare('qwen');
    await g.prepare('qwen');
    assert.deepEqual(calls, [load('qwen')]);
    assert.equal(g.loaded, 'qwen');
  });

  it('unloads the loaded model before it loads another', async () => {
    const { g, calls } = gate();
    await g.prepare('a');
    await g.prepare('b');
    assert.deepEqual(calls, [load('a'), ['unload', '--all'], load('b')]);
    assert.equal(g.loaded, 'b');
  });

  it('waits for memory to free up before it loads', async () => {
    const readings = [100, 100, 99_999];
    const { g, calls, sleeps } = gate({ freeRamMb: () => readings.shift() ?? 99_999, minFreeRamMb: 4000 });
    await g.prepare('qwen');
    assert.equal(sleeps(), 2);
    assert.deepEqual(calls, [load('qwen')]);
  });

  it('gives up when memory never frees, and loads nothing', async () => {
    const { g, calls } = gate({ freeRamMb: () => 100, minFreeRamMb: 4000, maxWaitMs: 0 });
    await assert.rejects(g.prepare('qwen'), (e: unknown) => e instanceof ProviderError && e.kind === 'timeout' && /not enough memory/.test(e.message));
    assert.deepEqual(calls, []);
    assert.equal(g.loaded, null);
  });

  it('a failed load is an error, and nothing is marked loaded', async () => {
    const { g } = gate({ run: async () => ({ code: 1, stdout: '', stderr: 'boom' }) });
    await assert.rejects(g.prepare('x'), (e: unknown) => e instanceof ProviderError && /lms load failed: boom/.test(e.message));
    assert.equal(g.loaded, null);
  });

  it('after the quiet time the model is unloaded', async () => {
    const { g, calls } = gate({ idleMs: 20 });
    await g.prepare('a');
    g.touch();
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(calls.at(-1), ['unload', '--all']);
    assert.equal(g.loaded, null);
  });
});
