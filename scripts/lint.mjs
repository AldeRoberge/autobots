#!/usr/bin/env node
// Fast, dependency-free checks that run on every pull request (npm run lint). Type errors are `npm run typecheck`'s job;
// this catches what the compiler cannot:
//   - merge-conflict markers left in any tracked text file
//   - `.only(` in tests (it would silently skip the rest of the suite) and `debugger` statements
//   - syntax errors in plain JavaScript that tsc does not read (ui/*.js, scripts/**/*.mjs)
//   - JSON files that do not parse
//   - broken relative links in Markdown (docs/ and the root *.md files)
//   - config keys from src/config.ts that docs/configuration.md does not mention
// Trailing whitespace is reported as a warning only. Exit code 1 when anything else fails.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const warnings = [];
const err = (file, line, msg) => errors.push(`${file}${line ? `:${line}` : ''}  ${msg}`);
const warn = (file, line, msg) => warnings.push(`${file}${line ? `:${line}` : ''}  ${msg}`);
const posix = (p) => p.split(sep).join('/');

/** Tracked files (git ls-files), or a walk of the folder when git is missing or this is not a clone. */
function listFiles() {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status === 0 && r.stdout) return r.stdout.split('\0').filter(Boolean).filter((f) => existsSync(join(ROOT, f)));
  const out = [];
  const skip = new Set(['node_modules', '.git', 'data', 'dist', '.wrangler']);
  const walk = (dir) => {
    for (const d of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      if (skip.has(d.name)) continue;
      const p = dir ? `${dir}/${d.name}` : d.name;
      if (d.isDirectory()) walk(p);
      else if (d.isFile()) out.push(p);
    }
  };
  walk('');
  return out;
}

const TEXT = /\.(ts|js|mjs|cjs|css|html|md|json|ps1|bat|cmd|sh|toml|ya?ml|txt)$/i;
const files = listFiles().map(posix).filter((f) => TEXT.test(f) && !f.endsWith('package-lock.json'));
const read = (f) => readFileSync(join(ROOT, f), 'utf8');

// ---- every text file ----------------------------------------------------------------------------
for (const f of files) {
  const lines = read(f).split(/\r?\n/);
  lines.forEach((l, i) => {
    if (/^(<{7}|>{7})( |$)/.test(l) || l === '=======') {
      // A row of = is also a Markdown heading underline; only flag it next to the other markers.
      if (l !== '=======' || lines.some((x) => /^<{7} /.test(x))) err(f, i + 1, 'merge-conflict marker');
    }
    if (/[ \t]+$/.test(l) && !f.endsWith('.md')) warn(f, i + 1, 'trailing whitespace');
  });
}

// ---- code -------------------------------------------------------------------------------------------
for (const f of files.filter((f) => /\.(ts|js|mjs)$/.test(f) && !f.startsWith('scripts/lint.mjs'))) {
  read(f).split(/\r?\n/).forEach((l, i) => {
    if (f.startsWith('test/') && /\b(it|test|describe|suite)\.only\s*\(/.test(l)) err(f, i + 1, '.only( would skip the rest of the suite');
    if (/^\s*debugger\s*;?\s*$/.test(l)) err(f, i + 1, 'debugger statement');
  });
}

// Plain JavaScript that tsc does not cover: check that node can parse it.
for (const f of files.filter((f) => /^(ui\/.*\.js|scripts\/.*\.mjs)$/.test(f))) {
  const r = spawnSync(process.execPath, ['--check', join(ROOT, f)], { encoding: 'utf8' });
  if (r.status !== 0) err(f, 0, `does not parse:\n${(r.stderr || '').trim().split('\n').slice(0, 6).join('\n')}`);
}

// tsconfig files are JSON with comments, which tsc itself checks.
for (const f of files.filter((f) => f.endsWith('.json') && !/(^|\/)[jt]sconfig[^/]*\.json$/.test(f))) {
  try {
    JSON.parse(read(f));
  } catch (e) {
    err(f, 0, `not valid JSON: ${e.message}`);
  }
}

// ---- Markdown links -------------------------------------------------------------------------------
/** The heading anchors GitHub makes for a Markdown file: lowercase, punctuation dropped, spaces to dashes, repeats numbered. */
const anchorCache = new Map();
function anchors(abs) {
  if (anchorCache.has(abs)) return anchorCache.get(abs);
  const seen = new Map();
  const out = new Set();
  const text = readFileSync(abs, 'utf8').replace(/```[\s\S]*?```/g, '');
  for (const m of text.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = m[1].replace(/<[^>]+>/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  for (const m of text.matchAll(/<a\s+(?:name|id)="([^"]+)"/g)) out.add(m[1]);
  anchorCache.set(abs, out);
  return out;
}

const md = files.filter((f) => f.endsWith('.md') && (f.startsWith('docs/') || !f.includes('/')));
for (const f of md) {
  const text = read(f).replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, ' ')); // ignore links inside code blocks
  text.split('\n').forEach((l, i) => {
    for (const m of l.replace(/`[^`]*`/g, '').matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = m[1];
      if (/^(https?:|mailto:)/i.test(target)) continue;
      const [rawPath, hash] = target.split('#');
      const path = decodeURIComponent(rawPath);
      const abs = path ? resolve(join(ROOT, dirname(f)), path) : join(ROOT, f);
      if (!abs.startsWith(ROOT) || !existsSync(abs)) err(f, i + 1, `broken link: ${target}`);
      else if (hash && abs.endsWith('.md') && !anchors(abs).has(decodeURIComponent(hash).toLowerCase())) err(f, i + 1, `no heading for #${hash} in ${path || f}`);
    }
  });
}

// ---- the configuration reference covers every key ---------------------------------------------
const CONFIG_DOC = 'docs/configuration.md';
if (existsSync(join(ROOT, CONFIG_DOC))) {
  const doc = read(CONFIG_DOC);
  const { defaults } = await import(pathToFileURL(join(ROOT, 'src/config.ts')).href);
  const d = defaults('/tmp');
  // Internal fields, and fields whose file name differs from the in-memory one.
  const internal = new Set(['home', 'rootsChosen']);
  const fileName = { engineTimeoutMs: 'engineTimeoutMinutes', verifyTimeoutMs: 'verifyTimeoutMinutes', pollMs: 'pollSeconds' };
  const keys = [];
  for (const [k, v] of Object.entries(d)) {
    if (internal.has(k)) continue;
    const name = fileName[k] ?? k;
    keys.push(name);
    if (k === 'scout') for (const s of Object.keys(v)) keys.push(`scout.${s}`);
    if (k === 'publish') for (const s of Object.keys(v)) keys.push(`publish.${s === 'minGapMs' ? 'minGapSeconds' : s}`);
    if (k === 'engines') for (const s of Object.keys(v)) keys.push(`engines.${s}`);
  }
  for (const k of keys) if (!doc.includes(`\`${k}\``)) err(CONFIG_DOC, 0, `config key \`${k}\` (src/config.ts) is not documented`);
}

// ---- report -----------------------------------------------------------------------------------------
for (const w of warnings) console.log(`warn   ${w}`);
for (const e of errors) console.log(`error  ${e}`);
console.log(`lint: ${files.length} files, ${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}`);
if (errors.length) process.exitCode = 1;
