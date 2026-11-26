import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { toFunctionDefs, type LocalTool } from './tools.ts';

/**
 * A minimal Model Context Protocol server over stdio (newline-delimited JSON-RPC 2.0).
 * It only serves tools, which is all the engines need. Stdout carries protocol messages only.
 */

const PROTOCOL = '2025-06-18';

interface Req {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

export function serveMcp(tools: LocalTool[], input: Readable = process.stdin, output: Writable = process.stdout, info = { name: 'autobots', version: '0.1.0' }): Promise<void> {
  const defs = toFunctionDefs(tools).map((d) => ({ name: d.function.name, description: d.function.description, inputSchema: d.function.parameters }));
  const send = (m: unknown): void => void output.write(JSON.stringify(m) + '\n');
  const reply = (id: Req['id'], result: unknown) => send({ jsonrpc: '2.0', id, result });
  const fail = (id: Req['id'], code: number, message: string) => send({ jsonrpc: '2.0', id, error: { code, message } });

  async function handle(r: Req) {
    const isNote = r.id === undefined;
    switch (r.method) {
      case 'initialize': {
        const asked = typeof r.params?.protocolVersion === 'string' ? r.params.protocolVersion : PROTOCOL;
        return reply(r.id, { protocolVersion: asked, capabilities: { tools: {} }, serverInfo: info });
      }
      case 'ping':
        return reply(r.id, {});
      case 'tools/list':
        return reply(r.id, { tools: defs });
      case 'tools/call': {
        const name = String(r.params?.name ?? '');
        const tool = tools.find((t) => t.name === name);
        if (!tool) return fail(r.id, -32602, `unknown tool ${name}`);
        try {
          const text = await tool.run((r.params?.arguments as Record<string, unknown>) ?? {});
          return reply(r.id, { content: [{ type: 'text', text }] });
        } catch (e) {
          // Tool failures are results the model can read and correct, not protocol errors.
          return reply(r.id, { content: [{ type: 'text', text: `error: ${(e as Error).message}` }], isError: true });
        }
      }
      default:
        if (!isNote) fail(r.id, -32601, `method not found: ${r.method}`);
    }
  }

  return new Promise((done) => {
    const rl = createInterface({ input });
    let pending = Promise.resolve();
    rl.on('line', (line) => {
      if (!line.trim()) return;
      let req: Req;
      try {
        req = JSON.parse(line) as Req;
      } catch {
        return fail(null, -32700, 'parse error');
      }
      pending = pending.then(() => handle(req)).catch((e) => void fail(req.id ?? null, -32603, String((e as Error).message ?? e)));
    });
    rl.on('close', () => void pending.then(() => done()));
  });
}
