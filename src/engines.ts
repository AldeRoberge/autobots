import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path';
import type { CodeIndex } from './codeindex.ts';
import { PROJECT_ROOT, type Config, type McpServerConfig } from './config.ts';
import { ProviderError, type ChatMessage } from './providers/types.ts';
import type { Registry } from './providers/registry.ts';
import { localTools, toFunctionDefs } from './tools.ts';
import { oneLine, run, tail, which } from './util.ts';

export interface EngineRun {
  ok: boolean;
  out: string;
  /** Set when the engine hit a usage/rate limit: do not count the attempt, pause the engine until then. */
  limitUntil?: number;
  /** The CLI asked to sign in (and tried to open a browser). Autobots stopped it; the engine is paused until someone signs in. */
  loginNeeded?: boolean;
  timedOut?: boolean;
  aborted?: boolean;
}
export interface RunCtx {
  cwd: string;
  /** Name of the repo being worked on, when known. */
  repo?: string;
  prompt: string;
  /** A model for engines that take one (claude, codex); others ignore it. */
  model?: string;
  timeoutMs: number;
  /** A chat turn, not a task: answer the person; edits are optional and no change is not a failure. */
  chat?: boolean;
  signal: AbortSignal;
  onData: (s: string) => void;
  /** Tokens one model call used, for engines that know (the built-in agent). */
  onUsage?: (u: { model: string; in: number; out: number }) => void;
}
export interface Engine {
  name: string;
  /** The CLI this engine runs, when it is one (lets the dashboard offer to install it). */
  command?: string;
  /** null when ready, otherwise the reason it cannot run (shown in the UI). */
  unavailable(): string | null;
  run(ctx: RunCtx): Promise<EngineRun>;
}

/**
 * Shell commands the claude engine may run unattended (acceptEdits alone blocks all of them), so it can run the repo's own
 * checks. Deliberately no git add/commit/push (autobots does those) and no installs/publishes.
 */
const ALLOWED_COMMANDS = [
  'npm run', 'npm test', 'npx tsc', 'node --test',
  'pnpm run', 'pnpm test', 'yarn run', 'yarn test',
  'pytest', 'python -m pytest',
  'go test', 'go vet', 'go build',
  'cargo test', 'cargo check', 'cargo build',
  'dotnet test', 'dotnet build',
  'git status', 'git diff', 'git log', 'git show',
];
// On Windows Claude Code runs commands through its PowerShell tool, elsewhere through Bash: allow both, or the rule silently does nothing.
export const CLAUDE_ALLOWED_TOOLS = ALLOWED_COMMANDS.flatMap((c) => [`Bash(${c}:*)`, `PowerShell(${c}:*)`]);

const LIMIT =/usage limit (reached|exceeded)|rate limit (reached|exceeded|hit)|you('ve| have) hit your .{0,30}limit|quota (exceeded|reached)|too many requests|credit balance is too low|limit will reset/i;

/**
 * A CLI that is not signed in prints a login URL and opens the browser, then waits. Run unattended, that would reopen
 * the sign-in page on every attempt, so it is recognised, stopped at once and the engine is paused for LOGIN_HOLD_MS.
 */
export const LOGIN_NEEDED = /^authentication required\b[^\n]*\b(log|sign) ?in\b|accounts\.google\.com\/o\/oauth2\/(v2\/)?auth\?\S*client_id=/im;
/**
 * How long a not-signed-in engine is left alone. Short, because checking again is harmless (see `authProbe`): once you
 * sign in from a terminal the engine is back within this long, without a restart.
 */
export const LOGIN_HOLD_MS = 20 * 60_000;
/** What a CLI's quiet "am I signed in?" command prints when you are not. */
export const NOT_SIGNED_IN = /\b(please )?sign ?in\b|\blog ?in (required|first)\b|not (signed|logged) in|authentication required|"loggedIn":\s*false/i;
const SIGNED_IN_TTL = 10 * 60_000;

// ───────────────────────── local MCP tools ─────────────────────────

type McpServerSpec = McpServerConfig;

/** The MCP servers every CLI engine gets: autobots' own code-search server plus any the user configured. */
export function mcpServers(cfg: Config): Record<string, McpServerSpec> {
  const out: Record<string, McpServerSpec> = {};
  if (cfg.codeIndex) out.autobots = { command: process.execPath, args: [join(PROJECT_ROOT, 'src', 'cli.ts'), 'mcp', '--home', cfg.home] };
  for (const [name, s] of Object.entries(cfg.mcpServers)) out[name] = s;
  return out;
}

/** Claude Code reads MCP servers from a JSON file. Rewritten on every run so config changes apply at once. */
export function claudeArgs(cfg: Config, model?: string): string[] {
  const servers = mcpServers(cfg);
  const names = Object.keys(servers);
  const base = ['-p', '--permission-mode', 'acceptEdits', ...(model ? ['--model', model] : [])];
  // The allowlist goes in a settings file, not argv: patterns contain spaces and parentheses, which a Windows .cmd shim mangles.
  try {
    mkdirSync(cfg.home, { recursive: true });
    const settings = join(cfg.home, 'claude-settings.json');
    writeFileSync(settings, JSON.stringify({ permissions: { allow: CLAUDE_ALLOWED_TOOLS } }, null, 2));
    base.push('--settings', settings);
  } catch {
    /* without it the engine just cannot run shell checks */
  }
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

/**
 * A TOML value for a codex `-c key=value` override. Strings are TOML literal strings ('...') where possible:
 * no double quotes and no escapes, so Windows paths survive the cmd.exe shim that runs codex.cmd, which strips
 * double quotes (codex then read `args` as the bare string "[C:\\...,mcp,...]" and refused to start).
 */
export function tomlValue(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : tomlValue(k)}=${tomlValue(x)}`).join(',')}}`;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v ?? '');
  return /['\r\n]/.test(s) ? JSON.stringify(s) : `'${s}'`;
}

/** Codex takes MCP servers as `-c` config overrides, written as TOML values. */
export function codexArgs(cfg: Config, model?: string): string[] {
  const out: string[] = model ? ['-m', model] : [];
  for (const [name, s] of Object.entries(mcpServers(cfg))) {
    out.push('-c', `mcp_servers.${name}.command=${tomlValue(s.command)}`, '-c', `mcp_servers.${name}.args=${tomlValue(s.args ?? [])}`);
    if (s.env && Object.keys(s.env).length) out.push('-c', `mcp_servers.${name}.env=${tomlValue(s.env)}`);
  }
  return out;
}

/** Progress of the one automatic Claude Code install per process: undefined until tried. */
let claudeInstall: { state: 'installing' } | { state: 'failed'; why: string } | { state: 'done' } | undefined;

/** Put `dir` on this process's PATH (a global install lands in a folder the running process may not have on it). */
function addToPath(dir: string) {
  const parts = (process.env.PATH ?? '').split(delimiter);
  if (dir && !parts.some((p) => p.toLowerCase() === dir.toLowerCase())) process.env.PATH = [dir, ...parts].join(delimiter);
}

/**
 * Install Claude Code (`npm install -g @anthropic-ai/claude-code`) when `claude` is not on PATH, then make it findable
 * without a restart. Tried once per process: a failure is reported in the Engines list instead of retried in a loop.
 */
export async function ensureClaude(log: (msg: string) => void = () => {}): Promise<void> {
  if (which('claude') || claudeInstall) return;
  const npm = which('npm');
  if (!npm) {
    claudeInstall = { state: 'failed', why: 'npm is not on PATH, so Claude Code cannot be installed automatically' };
    return;
  }
  claudeInstall = { state: 'installing' };
  log('installing Claude Code (npm install -g @anthropic-ai/claude-code)');
  const r = await run(npm, ['install', '-g', '@anthropic-ai/claude-code'], { timeoutMs: 10 * 60_000 });
  // The global bin folder is the npm prefix on Windows and <prefix>/bin elsewhere.
  const prefix = await run(npm, ['prefix', '-g'], { timeoutMs: 30_000 });
  const p = prefix.stdout.trim().split(/\r?\n/).pop()?.trim() ?? '';
  if (p) addToPath(process.platform === 'win32' ? p : join(p, 'bin'));
  if (which('claude')) {
    claudeInstall = { state: 'done' };
    log('Claude Code installed; run `claude` once to sign in if it asks');
  } else {
    claudeInstall = { state: 'failed', why: `automatic install failed: ${oneLine(tail(r.out, 400), 160)}` };
    log(`Claude Code install failed: ${oneLine(tail(r.out, 400), 160)}`);
  }
}

// Windows caps a command line at 32767 characters. Keep the start (the task) and the end (the latest failure details).
const MAX_PROMPT_ARG = 30_000;

/**
 * Antigravity CLI takes the prompt as the value of `-p`, not on stdin. Its own print timeout is short, so it gets ours.
 * Nobody can answer an approval prompt in a headless run, so prompts are skipped and its terminal sandbox is turned on.
 */
export function antigravityArgs(prompt: string, timeoutMs: number): string[] {
  const half = MAX_PROMPT_ARG / 2;
  const p = prompt.length > MAX_PROMPT_ARG ? `${prompt.slice(0, half)}\n…\n${prompt.slice(-half)}` : prompt;
  return ['--sandbox', '--dangerously-skip-permissions', '--print-timeout', `${Math.ceil(timeoutMs / 1000)}s`, '-p', p];
}

/**
 * A short failed run whose output says the CLI is signed out. A fallback for when the pre-run probe could not tell and no login page
 * was seen: only a short failed run counts, so a long run whose output merely mentions authentication is not mistaken for it.
 */
export function signedOutRun(ok: boolean, out: string): boolean {
  return !ok && out.length < 4000 && /authentication required|not (signed|logged) in|please (sign|log) in/i.test(out);
}

/** `argv` as a function gets the run, for tools that take the prompt as an argument (`stdin: false`). */
function cliEngine(name: string, command: string, argv: string[] | ((ctx: RunCtx) => string[]), stdin = true, extraDirs: string[] = [], authProbe?: string[]): Engine {
  // `extraDirs` are where the tool's own installer puts it, so a runner started before it was added to PATH still finds it.
  const find = () => which(command) ?? (extraDirs.length ? which(command, { ...process.env, PATH: [process.env.PATH, ...extraDirs].filter(Boolean).join(delimiter) }) : null);
  // `authProbe` is a quiet command that fails with "please sign in" when the CLI is signed out (agy: `models`, claude: `auth status`, codex: `login status`). Asking it first means
  // a signed-out CLI is never started for real, so it never gets the chance to open the browser's sign-in page.
  let signedInAt = 0;
  const signedOut = async (exe: string, cwd: string, signal: AbortSignal): Promise<boolean> => {
    if (!authProbe || Date.now() - signedInAt < SIGNED_IN_TTL) return false;
    const r = await run(exe, authProbe, { cwd, input: '', timeoutMs: 20_000, signal });
    if (r.aborted || r.timedOut) return false; // could not tell: let the real run find out
    if (r.code !== 0 && (NOT_SIGNED_IN.test(r.out) || LOGIN_NEEDED.test(r.out))) return true;
    if (r.code === 0) signedInAt = Date.now();
    return false;
  };
  return {
    name,
    command,
    unavailable: () => {
      if (find()) return null;
      if (command === 'claude' && claudeInstall?.state === 'installing') return 'installing Claude Code…';
      if (command === 'claude' && claudeInstall?.state === 'failed') return `\`claude\` is not installed or not on PATH (${claudeInstall.why})`;
      return `\`${command}\` is not installed or not on PATH`;
    },
    async run(ctx) {
      const exe = find();
      if (!exe) return { ok: false, out: `${command} not found` };
      const args = typeof argv === 'function' ? argv(ctx) : argv;
      if (await signedOut(exe, ctx.cwd, ctx.signal)) return { ok: false, out: `${command} is not signed in`, loginNeeded: true, limitUntil: Date.now() + LOGIN_HOLD_MS };
      // Stop the run the moment the CLI asks to sign in, instead of letting it wait for a login nobody is there to do.
      const stop = new AbortController();
      let seen = '';
      let login = false;
      const onData = (s: string) => {
        ctx.onData(s);
        if (login) return;
        seen = (seen + s).slice(-2000);
        if (LOGIN_NEEDED.test(seen)) {
          login = true;
          stop.abort();
        }
      };
      const r = await run(exe, args, { cwd: ctx.cwd, input: stdin ? ctx.prompt : '', timeoutMs: ctx.timeoutMs, signal: AbortSignal.any([ctx.signal, stop.signal]), onData });
      if (login && !ctx.signal.aborted) return { ok: false, out: r.out, loginNeeded: true, limitUntil: Date.now() + LOGIN_HOLD_MS };
      const ok = r.code === 0 && !r.timedOut && !r.aborted;
      if (!ok) signedInAt = 0; // a failure may mean the login just expired: ask again before the next run
      // The probe passed (or could not tell) yet the run failed saying it is signed out: pause the engine like any other signed-out CLI.
      if (authProbe && !r.timedOut && !r.aborted && signedOutRun(ok, r.out)) {
        signedInAt = 0;
        return { ok: false, out: r.out, loginNeeded: true, limitUntil: Date.now() + LOGIN_HOLD_MS };
      }
      const limited = !ok && LIMIT.test(tail(r.out, 4000));
      return { ok, out: r.out, timedOut: r.timedOut, aborted: r.aborted, ...(limited ? { limitUntil: Date.now() + 30 * 60_000 } : {}) };
    },
  };
}

// ───────────────────────── tool-calling agent over provider plugins ─────────────────────────

function fn(name: string, description: string, props: string[], optional: string[] = []) {
  const properties = Object.fromEntries([...props, ...optional].map((k) => [k, { type: 'string' }]));
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required: props } } };
}
const TOOLS = [
  fn('list_dir', 'List files in a directory (relative path, "." for root).', ['path']),
  fn('read_file', 'Read a text file. Long files come back in parts: pass offset (1-based first line) and limit (number of lines) to read a specific part, and use the offset in the trailing note to continue.', ['path'], ['offset', 'limit']),
  fn('write_file', 'Create or overwrite a file with full content.', ['path', 'content']),
  fn('replace_in_file', 'Replace one exact, unique occurrence of old with new in a file.', ['path', 'old', 'new']),
  fn('run', 'Run a project command (npm, node, pnpm, yarn, python, pytest, go, cargo, dotnet, tsc, git status/diff). No pipes or chaining.', ['command']),
  fn('finish', 'Call when the task is complete.', ['summary']),
];

/** Most of a file one read_file call returns. Small local models have small context windows, so a read is a part, never the whole of a big file. */
export const READ_CHARS = 10_000;

/** Whole lines `offset` (1-based) to `offset+limit-1`, at most READ_CHARS, with a note saying what was left out and how to get it. */
export function readSlice(text: string, offset?: number, limit?: number): string {
  const lines = text.split('\n');
  const total = lines.length;
  const start = Number.isFinite(offset) && offset! >= 1 ? Math.floor(offset!) : 1;
  if (start > total) return `[the file has ${total} lines; offset ${start} is past the end]`;
  const want = Number.isFinite(limit) && limit! >= 1 ? Math.floor(limit!) : Infinity;
  let end = start - 1;
  let chars = 0;
  while (end < total && end - (start - 1) < want) {
    const add = lines[end]!.length + 1;
    if (chars + add > READ_CHARS && end >= start) break;
    chars += add;
    end++;
  }
  let body = lines.slice(start - 1, end).join('\n');
  if (body.length > READ_CHARS) body = body.slice(0, READ_CHARS) + '… [line cut]'; // one very long line (minified code)
  if (start === 1 && end === total) return body;
  return `${body}\n[lines ${start}-${end} of ${total}${end < total ? `; call read_file again with offset=${end + 1} for the next part` : ''}]`;
}

// ── keeping the conversation inside the model's context window ──

const msgSize = (m: ChatMessage) => (m.content?.length ?? 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
export const conversationSize = (ms: ChatMessage[]) => ms.reduce((n, m) => n + msgSize(m), 0);
const clipHead = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[… ${s.length - n} more characters left out]` : s);

/** An old tool call's arguments with the bulky parts (file contents, edits) dropped, keeping which file or command it was about. */
function slimArgs(raw: string): string {
  try {
    const a = JSON.parse(raw || '{}') as Record<string, unknown>;
    const keep: Record<string, string> = {};
    for (const k of ['path', 'command', 'summary', 'query']) if (typeof a[k] === 'string') keep[k] = clipHead(a[k] as string, 120);
    return JSON.stringify({ ...keep, omitted: `${raw.length} characters of arguments` });
  } catch {
    return JSON.stringify({ omitted: `${raw.length} characters of arguments` });
  }
}

/**
 * Shrinks a conversation to about `budget` characters, oldest material first: old tool output, then old tool-call arguments,
 * then whatever is left (the newest `keep` messages are touched last). Never drops or reorders a message, so every tool call
 * still has its answer. The system prompt is kept as is and the task prompt is only cut as a last resort.
 */
export function compactMessages(messages: ChatMessage[], budget: number, keep = 4): ChatMessage[] {
  if (conversationSize(messages) <= budget) return messages;
  const out = messages.map((m) => ({ ...m }));
  const over = () => conversationSize(out) > budget;
  const recent = Math.max(2, out.length - keep);
  const pass = (from: number, to: number, f: (m: ChatMessage) => void) => {
    for (let i = from; i < to && over(); i++) f(out[i]!);
  };
  const omit = (m: ChatMessage) => {
    if (m.role === 'tool' && (m.content?.length ?? 0) > 200) m.content = `[earlier output left out to save context: ${m.content!.length} characters; call the tool again if you need it]`;
  };
  const slim = (m: ChatMessage) => {
    if (m.tool_calls) m.tool_calls = m.tool_calls.map((c) => (c.function.arguments.length > 300 ? { ...c, function: { ...c.function, arguments: slimArgs(c.function.arguments) } } : c));
  };
  pass(2, recent, omit);
  pass(2, recent, slim);
  const share = Math.max(500, Math.floor(budget / (keep * 2)));
  const clip = (m: ChatMessage) => {
    if (m.content && m.content.length > share) m.content = clipHead(m.content, share);
  };
  pass(2, recent, clip);
  pass(recent, out.length, (m) => {
    clip(m);
    slim(m);
  });
  // Last resort: the task itself, keeping its start (what to do) and its end (the latest failure details).
  const task = out[1];
  if (over() && task?.content) {
    const cap = Math.max(1000, Math.floor(budget / 3));
    if (task.content.length > cap) task.content = `${task.content.slice(0, cap / 2)}\n[… cut to fit the context window …]\n${task.content.slice(-cap / 2)}`;
  }
  return out;
}

// Characters, not tokens (about 4 per token). Start generous; every "too big" answer halves it, down to the floor.
/** "3.2k tokens" for a character count: what the live log shows, so a run that is filling its window is visible. */
const ktok = (chars: number) => `~${(chars / 4 / 1000).toFixed(1)}k tokens`;
const START_BUDGET = 80_000;
const MIN_BUDGET = 4_000;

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
      return readSlice(readFileSync(abs(a.path ?? ''), 'utf8'), a.offset === undefined ? undefined : Number(a.offset), a.limit === undefined ? undefined : Number(a.limit));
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

/** `only` pins the engine to one provider (e.g. the local bionic model) instead of the whole failover list. */
function apiEngine(reg: Registry, getIndex: () => CodeIndex | null, repos: () => { name: string; path: string }[], name = 'api', only?: string): Engine {
  return {
    name,
    unavailable: () => (only ? reg.unavailableFor(only) : reg.unavailable()),
    async run(ctx) {
      // Same tools the MCP server offers: code search across every local repo. Absent until the index is up.
      const index = getIndex();
      const local = index ? localTools({ index, repos, ...(ctx.repo ? { defaultRepo: ctx.repo } : {}) }) : [];
      const tools = [...TOOLS, ...toFunctionDefs(local)];
      const toolChars = JSON.stringify(tools).length; // the tool definitions ride along on every call
      let messages: ChatMessage[] = [
        {
          role: 'system',
          content:
            (ctx.chat
              ? 'You are chatting with a developer about the project in the current git checkout. Answer their last message directly and briefly. Only use the tools when you need them to answer, or when they ask for a change; for a greeting or a plain question, just reply and stop. Never run commands or edit files unless asked.'
              : 'You are an autonomous coding agent working in a git checkout.') +
            ' Inspect with list_dir/read_file, edit with replace_in_file or write_file, verify with run when the repo has tests, then call finish. Make the smallest correct change.' +
            ' read_file returns big files in parts (use its offset and limit to jump to the part you need) and your context window is small: read only what you need, never the same part twice.' +
            (local.length ? ' search_code finds relevant code across all of the user\'s local repos; use it before reading files, and read_repo_file to look at other repos.' : '') +
            ' Never run git add, commit or push: autobots stages, commits and delivers your edits itself. Do not edit TASKS.md or TODO.md.',
        },
        { role: 'user', content: ctx.prompt },
      ];
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.timeoutMs)]);
      const log = (s: string) => ctx.onData(s + '\n');
      let edits = 0;
      let nudged = false;
      let budget = START_BUDGET;
      for (let step = 0; step < 60; step++) {
        let message: ChatMessage;
        const before = conversationSize(messages);
        messages = compactMessages(messages, budget);
        if (conversationSize(messages) < before) log(`context compacted: ${ktok(before)} → ${ktok(conversationSize(messages))} (limit ${ktok(budget)})`);
        for (;;) {
          try {
            const answer = await reg.chat(messages, tools, signal, log, undefined, only);
            message = answer.message;
            if (answer.use) ctx.onUsage?.(answer.use);
            break;
          } catch (e) {
            if (signal.aborted) return { ok: false, out: 'stopped', aborted: ctx.signal.aborted, timedOut: !ctx.signal.aborted };
            const pe = e as ProviderError;
            if (pe.kind === 'context') {
              // The providers are fine, the conversation is too big for them. Trim it and ask again instead of giving up.
              const before = conversationSize(messages);
              const next = compactMessages(messages, Math.max(MIN_BUDGET, Math.floor(Math.min(budget, before) / 2)));
              if (budget > MIN_BUDGET && conversationSize(next) < before) {
                budget = Math.max(MIN_BUDGET, Math.floor(Math.min(budget, before) / 2));
                messages = next;
                log(`context window exceeded: trimmed earlier output (${ktok(before)} → ${ktok(conversationSize(next))}) and retrying`);
                continue;
              }
              // Nothing left to trim. This is the task's problem, not a provider outage: no hold, and the attempt counts.
              return { ok: false, out: `the task no longer fits any provider's context window, even after trimming the conversation (${before} characters): ${pe.message}` };
            }
            // Every provider failed: pause this engine for the shortest hold, do not burn the task's attempts.
            return { ok: false, out: `all providers failed: ${pe.message}`, limitUntil: Date.now() + Math.min(pe.holdMs ?? 600_000, 15 * 60_000) };
          }
        }
        messages.push({ role: 'assistant', content: message.content ?? null, ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}) });
        if (message.content) log(oneLine(message.content, 300));
        if (!message.tool_calls?.length) {
          if (edits > 0 || ctx.chat) return { ok: true, out: message.content ?? 'done' };
          if (nudged) return { ok: false, out: 'model made no edits' };
          nudged = true;
          messages.push({ role: 'user', content: 'Use the tools to make the change, then call finish.' });
          continue;
        }
        for (const c of message.tool_calls) {
          let result: string;
          try {
            const args = JSON.parse(c.function.arguments || '{}') as Record<string, string>;
            log(`→ ${c.function.name} ${oneLine(args.path ?? args.command ?? '', 80)}${args.offset !== undefined ? ` @${args.offset}${args.limit !== undefined ? `+${args.limit}` : ''}` : ''}  [context ${ktok(conversationSize(messages) + toolChars)}]`);
            if (c.function.name === 'finish') return { ok: edits > 0 || !!ctx.chat, out: args.summary ?? 'done' };
            const lt = local.find((t) => t.name === c.function.name);
            result = lt ? await lt.run(args) : await runTool(ctx.cwd, c.function.name, args, signal);
            if (c.function.name === 'write_file' || c.function.name === 'replace_in_file') edits++;
          } catch (e) {
            result = `error: ${(e as Error).message}`;
          }
          // read_file already cut itself to a part (from the start, with a note on how to continue); everything else keeps its end.
          messages.push({ role: 'tool', tool_call_id: c.id, content: c.function.name === 'read_file' && !result.startsWith('error:') ? result : tail(result, 8000) });
        }
      }
      return { ok: false, out: 'step limit reached' };
    },
  };
}

export function buildEngines(cfg: Config, reg: Registry, getIndex: () => CodeIndex | null = () => null, repos: () => { name: string; path: string }[] = () => []): Map<string, Engine> {
  const m = new Map<string, Engine>();
  m.set('claude', cliEngine('claude', 'claude', (ctx) => claudeArgs(cfg, ctx.model), true, [], ['auth', 'status']));
  m.set('codex', cliEngine('codex', 'codex', (ctx) => ['exec', '--sandbox', 'workspace-write', ...codexArgs(cfg, ctx.model), '-'], true, [], ['login', 'status']));
  m.set('antigravity', cliEngine('antigravity', 'agy', (ctx) => antigravityArgs(ctx.prompt, ctx.timeoutMs), false, process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'agy', 'bin')] : [], ['models']));
  m.set('bionic', apiEngine(reg, getIndex, repos, 'bionic', 'bionic'));
  m.set('api', apiEngine(reg, getIndex, repos));
  for (const [name, c] of Object.entries(cfg.engines.custom)) m.set(name, cliEngine(name, c.command, c.args));
  return m;
}
