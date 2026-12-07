#!/usr/bin/env node
// npm run handoff -- <command>: manage the handoff files in handoffs/ (pending/, working/, done/). See handoffs/README.md.
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/handoffs.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const branch = () => spawnSync('git', ['branch', '--show-current'], { cwd: ROOT, encoding: 'utf8' }).stdout?.trim() || '';
process.exitCode = runCli(process.argv.slice(2), join(ROOT, 'handoffs'), { owner: branch });
