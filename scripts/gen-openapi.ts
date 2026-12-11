// Writes docs/openapi.json from a running server (GET /api/openapi.json), so the committed file matches the code.
// Usage: node scripts/gen-openapi.ts [baseUrl]   (AUTOBOTS_TOKEN is sent when set)
import { writeFileSync } from 'node:fs';

const base = process.argv[2] ?? `http://127.0.0.1:${process.env.AUTOBOTS_PORT ?? 4790}`;
const token = process.env.AUTOBOTS_TOKEN;
const r = await fetch(`${base}/api/openapi.json`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
if (!r.ok) throw new Error(`${base} answered ${r.status}; start autobots first (node src/cli.ts up)`);
writeFileSync(new URL('../docs/openapi.json', import.meta.url), JSON.stringify(await r.json(), null, 2) + '\n');
console.log('wrote docs/openapi.json');
