import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { CodeIndex } from './codeindex.ts';
import { PROJECT_ROOT, type Config } from './config.ts';
import { ProviderError, type ChatMessage } from './providers/types.ts';
import type { Registry } from './providers/registry.ts';
import { localTools, toFunctionDefs } from './tools.ts';
import { oneLine, run, tail, which } from './util.ts';

export interface EngineRun {
  ok: boolean;
  out: string;
  /** Set when the engine hit a usage/rate limit: do not count the attempt, pause the engine until then. */
  limitUntil?: number;
  timedOut?: boolean;
  aborted?: boolean;
}
export interface RunCtx {
  cwd: string;
  /** Name of the repo being worked on, when known. */
  repo?: string;
  prompt: string;
  timeoutMs: number;
  signal: AbortSignal;
  onData: (s: string) => void;
}
export interface Engine {
  name: string;
  /** null when ready, otherwise the reason it cannot run (shown in the UI). */
  unavailable(): string | null;
  run(ctx: RunCtx): Promise<EngineRun>;
}

const LIMIT = /usage limit (reached|exceeded)|rate limit (reached|exceeded|hit)|you('ve| have) hit your .{0,30}limit|quota (exceeded|reached)|too many requests|credit balance is too low|limit will reset/i;

// ───────────────────────── local MCP tools ─────────────────────────

export interface McpServerSpec {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** The MCP servers every CLI engine gets: autobots' own code-search server plus any the user configured. */
export function mcpServers(cfg: Config): Record<string, McpServerSpec> {
  const out: Record<string, McpServerSpec> = {};
  if (cfg.codeIndex) out.autobots = { command: process.execPath, args: [join(PROJECT_ROOT, 'src', 'cli.ts'), 'mcp', '--home', cfg.home] };
  for (const [name, s] of Object.entries(cfg.mcpServers)) out[name] = s;
  return out;
}

/** Claude Code reads MCP servers from a JSON file. Rewritten on every run so config changes apply at once. */
function claudeArgs(cfg: Config): string[] {
  const servers = mcpServers(cfg);
  const names = Object.keys(servers);
  const base = ['-p', '--permission-mode', 'acceptEdits'];
  if (!names.length) return base;
  const file = join(cfg.home, 'mcp.json');
  try {
    mkdirSync(cfg.home, { recursive: true });
    writeFileSync(file, JSON.stringify({ mcpServers: servers }, null, 2));
  } catch {
    return base;
  }
  // Headless mode cannot ask for approval, so the servers the user (or autobots) configured are allowed up front.
  return [...base, '--mcp-config', file, '--allowedTools', ...names.map((n) => `mcp__${n}`)];
}

/** Codex takes MCP servers as `-c` config overrides; JSON strings and arrays are valid TOML here. */
function codexArgs(cfg: Config): string[] {
  const out: string[] = [];
  for (const [name, s] of Object.entries(mcpServers(cfg))) {
    out.push('-c', `mcp_servers.${name}.command=${JSON.stringify(s.command)}`, '-c', `mcp_servers.${name}.args=${JSON.stringify(s.args)}`);
    if (s.env && Object.keys(s.env).length) out.push('-c', `mcp_servers.${name}.env=${JSON.stringify(s.env)}`);
  }
  return out;
}

function cliEngine(name: string, command: string, argv: string[] | (() => string[])): Engine {
  return {
    name,
    unavailable: () => (which(command) ? null : `\`${command}\` is not installed or not on PATH`),
    async run(ctx) {
      const exe = which(command);
      if (!exe) return { ok: false, out: `${command} not found` };
      const args = typeof argv === 'function' ? argv() : argv;
      const r = await run(exe, args, { cwd: ctx.cwd, input: ctx.prompt, timeoutMs: ctx.timeoutMs, signal: ctx.signal, onData: ctx.onData });
      const ok = r.code === 0 && !r.timedOut && !r.aborted;
      const limited = !ok && LIMIT.test(tail(r.out, 4000));
      return { ok, out: r.out, timedOut: r.timedOut, aborted: r.aborted, ...(limited ? { limitUntil: Date.now() + 30 * 60_000 } : {}) };
    },
  };
}

// ───────────────────────── tool-calling agent over provider plugins ─────────────────────────

function fn(name: string, description: string, props: string[]) {
  const properties = Object.fromEntries(props.map((k) => [k, { type: 'string' }]));
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required: props } } };
}
const TOOLS = [
  fn('list_dir', 'List files in a directory (relative path, "." for root).', ['path']),
  fn('read_file', 'Read a text file.', ['path']),
  fn('write_file', 'Create or overwrite a file with full content.', ['path', 'content']),
  fn('replace_in_file', 'Replace one exact, unique occurrence of old with new in a file.', ['path', 'old', 'new']),
  fn('run', 'Run a project command (npm, node, pnpm, yarn, python, pytest, go, cargo, dotnet, tsc, git status/diff). No pipes or chaining.', ['command']),
  fn('finish', 'Call when the task is complete.', ['summary']),
];

const SAFE_CMD = /^(npm|pnpm|yarn|pytest|go|cargo|dotnet|tsc|git)\b/;
const SAFE_GIT = /^git (status|diff|log|show)\b/;

async function runTool(cwd: string, name: string, a: Record<string, string>, signal: AbortSignal): Promise<string> {
  const root = resolve(cwd);
  const abs = (p: string) => {
    const r = resolve(root, p || '.');
    if (r !== root && !r.startsWith(root + sep)) throw new Error('path escapes the repo');
    if (['.git', 'node_modules'].includes(relative(root, r).split(sep)[0] ?? '')) throw new Error('that folder is off limits');
    return r;
  };
  switch (name) {
    case 'list_dir': {
      const d = abs(a.path ?? '.');
      return readdirSync(d)
        .filter((n) => n !== '.git' && n !== 'node_modules')
        .map((n) => (statSync(join(d, n)).isDirectory() ? n + '/' : n))
        .join('\n');
    }
    case 'read_file':
      return tail(readFileSync(abs(a.path ?? ''), 'utf8'), 24_000);
    case 'write_file': {
      const f = abs(a.path ?? '');
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, a.content ?? '');
      return `wrote ${a.path}`;
    }
    case 'replace_in_file': {
      const f = abs(a.path ?? '');
      const src = readFileSync(f, 'utf8');
      const old = a.old ?? '';
      const n = old ? src.split(old).length - 1 : 0;
      if (n !== 1) throw new Error(`expected exactly 1 match, found ${n}`);
      writeFileSync(f, src.replace(old, () => a.new ?? ''));
      return `edited ${a.path}`;
    }
    case 'run': {
      const c = (a.command ?? '').trim();
      if (!SAFE_CMD.test(c) || /[;&|<>`$()\n]|--output|\binstall\b|\b(add|publish)\b/.test(c) || (c.startsWith('git') && !SAFE_GIT.test(c))) throw new Error('command not allowed');
      const r = await run(c, [], { cwd: root, shell: true, timeoutMs: 180_000, signal });
      return tail(r.out, 8000) + `\n[exit ${r.code}]`;
    }
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

function apiEngine(reg: Registry): Engine {
  return {
    name: 'api',
    unavailable: () => reg.unavailable(),
    async run(ctx) {
      const messages: ChatMessage[] = [
        {
          role: 'system',
          content:
            'You are an autonomous coding agent working in a git checkout. Inspect with list_dir/read_file, edit with replace_in_file or write_file, verify with run when the repo has tests, then call finish. Make the smallest correct change. Never run git add, commit or push: autobots stages, commits and delivers your edits itself. Do not edit TASKS.md or TODO.md.',
        },
        { role: 'user', content: ctx.prompt },
      ];
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.timeoutMs)]);
      const log = (s: string) => ctx.onData(s + '\n');
      let edits = 0;
      let nudged = false;
      for (let step = 0; step < 60; step++) {
        let message: ChatMessage;
        try {
          ({ message } = await reg.chat(messages, TOOLS, signal, log));
        } catch (e) {
          if (signal.aborted) return { ok: false, out: 'stopped', aborted: ctx.signal.aborted, timedOut: !ctx.signal.aborted };
          const pe = e as ProviderError;
          // Every provider failed: pause this engine for the shortest hold, do not burn the task's attempts.
          return { ok: false, out: `all providers failed: ${pe.message}`, limitUntil: Date.now() + Math.min(pe.holdMs ?? 600_000, 15 * 60_000) };
        }
        messages.push({ role: 'assistant', content: message.content ?? null, ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}) });
        if (message.content) log(oneLine(message.content, 300));
        if (!message.tool_calls?.length) {
          if (edits > 0) return { ok: true, out: message.content ?? 'done' };
          if (nudged) return { ok: false, out: 'model made no edits' };
          nudged = true;
          messages.push({ role: 'user', content: 'Use the tools to make the change, then call finish.' });
          continue;
        }
        for (const c of message.tool_calls) {
          let result: string;
          try {
            const args = JSON.parse(c.function.arguments || '{}') as Record<string, string>;
            log(`→ ${c.function.name} ${oneLine(args.path ?? args.command ?? '', 80)}`);
            if (c.function.name === 'finish') return { ok: edits > 0, out: args.summary ?? 'done' };
            result = await runTool(ctx.cwd, c.function.name, args, signal);
            if (c.function.name === 'write_file' || c.function.name === 'replace_in_file') edits++;
          } catch (e) {
            result = `error: ${(e as Error).message}`;
          }
          messages.push({ role: 'tool', tool_call_id: c.id, content: tail(result, 8000) });
        }
      }
      return { ok: false, out: 'step limit reached' };
    },
  };
}

export function buildEngines(cfg: Config, reg: Registry): Map<string, Engine> {
  const m = new Map<string, Engine>();
  m.set('claude', cliEngine('claude', 'claude', ['-p', '--permission-mode', 'acceptEdits']));
  m.set('codex', cliEngine('codex', 'codex', ['exec', '--sandbox', 'workspace-write', '-']));
  m.set('api', apiEngine(reg));
  for (const [name, c] of Object.entries(cfg.engines.custom)) m.set(name, cliEngine(name, c.command, c.args));
  return m;
}
