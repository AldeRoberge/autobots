import type { Route } from './http.ts';

// An OpenAPI 3.1 description built from the live route table, so it can never drift from the code.
// Served at GET /api/openapi.json and written to docs/openapi.json by `npm run openapi`.

/** `/^\/api\/tasks\/([^/]+)\/log$/` becomes `/api/tasks/{p1}/log`; a pattern with no closing `$` is a prefix and gets `/{rest}`. */
export function openApiPath(path: string | RegExp): string {
  if (typeof path === 'string') return path;
  let src = path.source.replace(/^\^/, '');
  const prefix = !src.endsWith('$');
  src = src.replace(/\$$/, '');
  let out = '';
  let n = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '\\') { out += src[i + 1] === '/' ? '/' : src[i + 1]; i++; continue; }
    if (c === '(') {
      // Skip the whole group, character classes and nesting included.
      let depth = 1;
      let inClass = false;
      for (i++; i < src.length && depth > 0; i++) {
        const d = src[i]!;
        if (d === '\\') i++;
        else if (inClass) { if (d === ']') inClass = false; }
        else if (d === '[') inClass = true;
        else if (d === '(') depth++;
        else if (d === ')') depth--;
      }
      i--;
      out += `{p${++n}}`;
      continue;
    }
    out += c;
  }
  return prefix ? `${out.replace(/\/$/, '')}/{rest}` : out;
}

export function buildOpenApi(routes: readonly Route[], version: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    const p = openApiPath(r.path);
    const params = [...p.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
    const op: Record<string, unknown> = {
      operationId: `${r.method.toLowerCase()}${p.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ?? '').toUpperCase())}`,
      tags: [p.split('/')[1] === 'api' ? (p.split('/')[2] ?? 'api') : (p.split('/')[1] ?? 'root')],
      responses: { '200': { description: 'OK' }, '401': { description: 'Token required' } },
    };
    if (params.length) op.parameters = params;
    if (r.method === 'POST') op.requestBody = { content: { 'application/json': { schema: { type: 'object' } } } };
    (paths[p] ??= {})[r.method.toLowerCase()] = op;
  }
  return {
    openapi: '3.1.0',
    info: { title: 'autobots', version, description: 'The local autobots HTTP API. Send the access token as `Authorization: Bearer <token>`; POSTs from a browser also need `x-autobots: 1`.', license: { name: 'MIT', identifier: 'MIT' } },
    servers: [{ url: 'http://127.0.0.1:4790' }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    security: [{ bearer: [] }],
    paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b))),
  };
}
