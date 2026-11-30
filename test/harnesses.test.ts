import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ENGINE_GUIDES } from '../src/firstrun.ts';
import { matchAgents } from '../src/fleet.ts';
import { HARNESSES } from '../src/harnesses.ts';
import { harnessFor, installable } from '../src/installer.ts';

// scripts/harnesses.json is the one list of coding-agent CLIs. These tests keep every reader of it, and the bash
// script's own copy (it runs before Node.js is installed, so it cannot read JSON), in agreement.

const script = (name: string) => readFileSync(new URL(`../scripts/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('the manifest is well formed', () => {
  const names = HARNESSES.map((h) => h.name);
  assert.equal(new Set(names).size, names.length, 'names are unique');
  assert.equal(new Set(HARNESSES.map((h) => h.command)).size, names.length, 'commands are unique');
  for (const h of HARNESSES) {
    assert.ok(['npm', 'native', 'uv'].includes(h.install), `${h.name}: install`);
    if (h.install === 'npm') assert.ok(h.npm, `${h.name}: an npm install needs its package`);
    if (h.process) new RegExp(h.process.pattern, 'i');
  }
});

test('install-harnesses.sh lists the same tools as the manifest', () => {
  const table = script('install-harnesses.sh').match(/^HARNESSES='([^']*)'/m);
  assert.ok(table, 'the HARNESSES table is in install-harnesses.sh');
  const rows = table[1]!.split('\n').map((l) => l.split('|'));
  // The script's last column: an npm package, "manual" for what it cannot install, else the name of its install function.
  const how = (h: (typeof HARNESSES)[number]) => (h.windowsOnly ? 'manual' : h.install === 'npm' ? `npm:${h.npm}` : h.name);
  const want = HARNESSES.map((h) => [h.name, h.command, h.label, how(h)].join('|')).sort();
  assert.deepEqual(rows.map((r) => r.join('|')).sort(), want);
  // Every non-npm, non-manual tool needs its own install function in the script.
  for (const h of HARNESSES.filter((x) => !x.windowsOnly && x.install !== 'npm')) assert.match(script('install-harnesses.sh'), new RegExp(`^install_${h.name}\\(\\)`, 'm'), h.name);
});

test('install-harnesses.ps1 reads the manifest and knows how to install every tool in it', () => {
  const ps = script('install-harnesses.ps1');
  assert.match(ps, /Join-Path \$PSScriptRoot 'harnesses\.json'/);
  const block = ps.slice(ps.indexOf('$howTo = @{'), ps.indexOf('\n}', ps.indexOf('$howTo = @{')));
  const entries = Object.fromEntries([...block.matchAll(/^ {2}(\w+)\s*=\s*@\{(.*)\}\s*$/gm)].map((m) => [m[1]!, m[2]!]));
  assert.deepEqual(Object.keys(entries).sort(), HARNESSES.map((h) => h.name).sort());
  for (const h of HARNESSES) {
    if (h.install !== 'npm') assert.match(entries[h.name]!, /Install = .*Update = /, `${h.name} needs its own Install and Update`);
    assert.match(entries[h.name]!, /Icon = 0x[0-9A-F]+/i, `${h.name} needs an icon`);
  }
});

test('the installer maps every command to its script name', () => {
  for (const h of HARNESSES) {
    assert.equal(harnessFor(h.command), h.name);
    const missing = { PATH: '' };
    assert.equal(installable(h.command, 'win32', missing), true, h.name);
    assert.equal(installable(h.command, 'linux', missing), !h.windowsOnly, h.name);
  }
});

test('the fleet scan spots every harness that has a process pattern', () => {
  for (const h of HARNESSES.filter((x) => x.process)) assert.deepEqual(matchAgents(`${h.command}.exe`), [{ name: h.process!.name, processes: 1 }], h.name);
});

test('the first-run guides agree with the manifest', () => {
  for (const g of ENGINE_GUIDES) {
    const h = HARNESSES.find((x) => x.name === g.name);
    assert.ok(h, `${g.name} is in scripts/harnesses.json`);
    assert.equal(g.label, h.label);
    assert.equal(g.command, h.command);
    assert.equal(g.npm, h.npm);
    for (const line of Object.values(g.install)) if (line?.startsWith('npm install')) assert.ok(line.includes(h.npm!), `${g.name}: ${line}`);
  }
});
