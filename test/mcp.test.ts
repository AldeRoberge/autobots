import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, test } from 'node:test';
import { serveMcp } from '../src/mcp.ts';
import type { LocalTool } from '../src/tools.ts';

const tools: LocalTool[] = [
  { name: 'echo', description: 'Say it back', props: { text: { type: 'string', description: 'what to say' } }, required: ['text'], run: (a) => `you said ${String(a.text)}` },
  { name: 'boom', description: 'Always fails', props: {}, required: [], run: async () => { throw new Error('it broke'); } },
];

/** Send each line to a fresh server, close input, and collect the JSON replies. */
async function session(lines: string[]): Promise<Record<string, unknown>[]> {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', (b: Buffer) => (text += b.toString('utf8')));
  const done = serveMcp(tools, input, output, { name: 'test', version: '9.9.9' });
  for (const l of lines) input.write(l + '\n');
  input.end();
  await done;
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
}

const req = (id: number | undefined, method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, ...(params ? { params } : {}) });

describe('serveMcp', () => {
  test('initialize echoes the asked protocol version and names the server', async () => {
    const [a, b] = await session([req(1, 'initialize', { protocolVersion: '2024-11-05' }), req(2, 'initialize')]);
    assert.deepEqual(a, { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'test', version: '9.9.9' } } });
    assert.equal((b!.result as { protocolVersion: string }).protocolVersion, '2025-06-18');
  });

  test('lists tools with their input schema and answers ping', async () => {
    const [list, ping] = await session([req(1, 'tools/list'), req(2, 'ping')]);
    const t = (list!.result as { tools: { name: string; description: string; inputSchema: unknown }[] }).tools;
    assert.deepEqual(t.map((x) => x.name), ['echo', 'boom']);
    assert.deepEqual(t[0]!.inputSchema, { type: 'object', properties: tools[0]!.props, required: ['text'] });
    assert.deepEqual(ping, { jsonrpc: '2.0', id: 2, result: {} });
  });

  test('calls a tool, and a tool failure is a result the model can read', async () => {
    const [ok, bad] = await session([req(1, 'tools/call', { name: 'echo', arguments: { text: 'hi' } }), req(2, 'tools/call', { name: 'boom' })]);
    assert.deepEqual(ok!.result, { content: [{ type: 'text', text: 'you said hi' }] });
    assert.deepEqual(bad!.result, { content: [{ type: 'text', text: 'error: it broke' }], isError: true });
  });

  test('protocol errors: unknown tool, unknown method, bad JSON; notifications get no reply', async () => {
    const out = await session([req(1, 'tools/call', { name: 'nope' }), req(undefined, 'notifications/initialized'), '', 'not json', req(2, 'resources/list')]);
    // A parse error is answered at once, ahead of requests still queued, so compare without order.
    const byId = (m: Record<string, unknown>) => String(m.id);
    assert.deepEqual([...out].sort((x, y) => byId(x).localeCompare(byId(y))), [
      { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'unknown tool nope' } },
      { jsonrpc: '2.0', id: 2, error: { code: -32601, message: 'method not found: resources/list' } },
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } },
    ]);
  });

  test('answers requests in the order they arrived even when a tool is slow', async () => {
    const slow: LocalTool = { name: 'slow', description: '', props: {}, required: [], run: () => new Promise((r) => setTimeout(() => r('slow'), 50)) };
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (b: Buffer) => (text += b.toString('utf8')));
    const done = serveMcp([slow], input, output);
    input.write(req(1, 'tools/call', { name: 'slow' }) + '\n' + req(2, 'ping') + '\n');
    input.end();
    await done;
    assert.deepEqual(text.split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { id: number }).id), [1, 2]);
  });
});
