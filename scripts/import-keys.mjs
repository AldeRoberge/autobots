#!/usr/bin/env node
// Import provider keys from a management-style inference-keys.json into this repo's data/keys.json.
//
// Input format (one entry per provider id):
//   { "groq": { "vars": { "GROQ_API_KEY": "..." }, "source": "...", "savedAtMs": 123 }, ... }
// Output: data/keys.json containing only { "<id>": { "vars": { ... } } }, merged with any existing file.
//
// Usage (from the repo root):  node scripts/import-keys.mjs <path-to-inference-keys.json>
// Key values are never printed. Only provider ids and variable names are shown.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = join(REPO, 'data');
const OUT = join(DATA, 'keys.json');
const ID = /^[a-z0-9_-]+$/;
const VAR = /^[A-Z0-9_]+$/;

function die(msg) {
  console.error(msg);
  process.exit(1);
}

const src = process.argv[2];
if (!src) die('usage: node scripts/import-keys.mjs <path-to-inference-keys.json>');
const srcPath = resolve(src);

// Error messages from JSON.parse can quote file content, so they are never printed here.
let input;
try {
  input = JSON.parse(readFileSync(srcPath, 'utf8'));
} catch (e) {
  if (e?.code === 'ENOENT') die(`file not found: ${srcPath}`);
  if (e instanceof SyntaxError) die(`not valid JSON: ${srcPath}`);
  die(`cannot read ${srcPath}: ${e?.code ?? 'unknown error'}`);
}
if (!input || typeof input !== 'object' || Array.isArray(input)) die(`expected a JSON object keyed by provider id: ${srcPath}`);

const imported = {};
const skipped = [];
for (const [id, entry] of Object.entries(input)) {
  const vars = entry && typeof entry === 'object' && entry.vars && typeof entry.vars === 'object' && !Array.isArray(entry.vars) ? entry.vars : null;
  const clean = {};
  if (ID.test(id) && vars) {
    for (const [name, value] of Object.entries(vars)) {
      if (VAR.test(name) && typeof value === 'string' && value.trim()) clean[name] = value.trim();
    }
  }
  if (Object.keys(clean).length) imported[id] = { vars: clean };
  else skipped.push(id);
}
if (!Object.keys(imported).length) die(`nothing importable in ${srcPath} (each entry needs "vars" with string values)`);

// Merge with the existing keys.json. An unreadable existing file stops the import instead of being overwritten.
let existing = {};
if (existsSync(OUT)) {
  try {
    existing = JSON.parse(readFileSync(OUT, 'utf8'));
  } catch {
    die(`existing ${OUT} is not valid JSON; fix or move it, then run again`);
  }
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) die(`existing ${OUT} is not a JSON object`);
}

const merged = { ...existing };
for (const [id, entry] of Object.entries(imported)) {
  const prev = merged[id] && typeof merged[id] === 'object' && merged[id].vars && typeof merged[id].vars === 'object' ? merged[id].vars : {};
  merged[id] = { vars: { ...prev, ...entry.vars } };
}

mkdirSync(DATA, { recursive: true });
writeFileSync(OUT, JSON.stringify(merged, null, 2) + '\n', { mode: 0o600 });

for (const [id, entry] of Object.entries(imported)) {
  console.log(`imported ${id}: ${Object.keys(entry.vars).join(', ')}`);
}
for (const id of skipped) console.log(`skipped ${id}: no usable vars`);
console.log(`wrote ${OUT}`);
