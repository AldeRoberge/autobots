import { taskContext } from './assistant.ts';
import { calculate, formatNumber, readWebPage, webSearch } from './asktools.ts';
import { words } from './codeindex.ts';
import { explainFailures, failureReason } from './providers/explain.ts';
import { ProviderError, type ChatMessage, type Resolved } from './providers/types.ts';
import type { Registry } from './providers/registry.ts';
import type { Runner } from './runner.ts';
import { localTools, toFunctionDefs, type LocalTool } from './tools.ts';
import type { Task } from './types.ts';
import { oneLine, tail } from './util.ts';

/**
 * "Ask AI": plain-English questions about your code, projects, tasks and computers.
 *
 * Retrieval puts the relevant slice of everything autobots knows into the prompt (code index hits, matching tasks,
 * computers, projects, providers, recent activity). Tools let the model look further (search and read code, read a
 * task's log, search and read the web, calculate) and point at things on your screen (highlight_ui).
 * The question goes to several providers at once: the first answer is shown as soon as it lands, and in "smart" mode
 * the answers are then merged into one by the fastest model.
 */

export type AskMode = 'fast' | 'smart';
export interface AskTurn {
  role: 'user' | 'assistant';
  content: string;
}
/** Something the dashboard does on the model's behalf: open a view, a project or a task, and highlight text in it. */
export interface UiAction {
  view?: string;
  project?: string;
  task?: string;
  text?: string;
  note?: string;
}
export type AskEvent =
  | { type: 'plan'; mode: AskMode; providers: { id: string; name: string; model: string }[]; context: { code: number; tasks: number } }
  | { type: 'step'; provider: string; text: string }
  | { type: 'answer'; provider: string; name: string; model: string; text: string; ms: number; ui: UiAction[]; first: boolean }
  | { type: 'fail'; provider: string; message: string }
  | { type: 'merging'; provider: string; count: number }
  | { type: 'merged'; provider: string; text: string; ms: number; ui: UiAction[] }
  | { type: 'error'; message: string }
  | { type: 'done'; ms: number };

/** Live facts from the server's state view. Only the fields read here are typed; the view has more. */
export interface Snapshot {
  computers?: { name: string; self?: boolean; online?: boolean; error?: string; data?: { paused?: boolean; queued?: number; blocked?: number; delivered24h?: number; repos?: number; running?: { id: string; title: string; repo: string; engine?: string; step?: string; branch?: string }[]; machine?: { os?: string; cpu?: { usagePercent: number | null; cores?: number }; memory?: { totalBytes: number; usedBytes: number }; disk?: { totalBytes: number; freeBytes: number } | null; gpus?: { name: string; usagePercent: number | null }[] } | null } }[];
  repos?: { name: string; defaultBranch?: string; open?: number; github?: boolean; remote?: string; switches?: Record<string, boolean>; deliver?: string }[];
  providers?: { id: string; name: string; model: string; health: { status: string; latencyMs?: number } }[];
  engines?: { name: string; ready: boolean; reason?: string | null }[];
  goals?: { text: string; status: string; planned?: number; done?: number }[];
  ideas?: { repo: string; title: string; status: string; vetoed?: unknown }[];
  activity?: { t: number; level: string; msg: string }[];
}

export const VIEWS = ['home', 'team', 'tasks', 'projects', 'branches', 'ideas', 'providers', 'stats', 'computers', 'activity', 'settings', 'ask'];

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'is', 'it', 'and', 'or', 'for', 'on', 'how', 'what', 'where', 'does', 'do', 'with', 'this', 'that', 'are', 'be', 'my', 'me', 'can', 'you', 'which', 'why', 'when', 'who', 'there', 'any', 'show', 'tell', 'about', 'from', 'has', 'have', 'was', 'were', 'did', 'all', 'our', 'we', 'its', 'should', 'would', 'could', 'please']);
const keywords = (s: string) => [...new Set(words(s).filter((w) => !STOP.has(w)))];
const GB = 1024 ** 3;
const ago = (t: number, now: number) => {
  const m = Math.round((now - t) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

/** Tasks most related to the question, plus everything running or blocked. */
export function relevantTasks(tasks: Task[], question: string, limit = 12): Task[] {
  const ks = keywords(question);
  const idHit = new Set((question.match(/\b[a-z0-9]{6,}\b/gi) ?? []).map((x) => x.toLowerCase()));
  const scored = tasks.map((t) => {
    const hay = `${t.repo} ${t.title} ${t.prompt.slice(0, 400)} ${t.note ?? ''}`.toLowerCase();
    let s = ks.reduce((n, k) => n + (hay.includes(k) ? (t.title.toLowerCase().includes(k) || t.repo.toLowerCase().includes(k) ? 2 : 1) : 0), 0);
    if (idHit.has(t.id.toLowerCase())) s += 20;
    if (t.status === 'running') s += 1.5;
    if (t.status === 'blocked') s += 1;
    return { t, s };
  });
  const recent = [...tasks].sort((a, b) => b.updated - a.updated).slice(0, 4);
  const picked = scored.filter((x) => x.s > 0).sort((a, b) => b.s - a.s || b.t.updated - a.t.updated).slice(0, limit).map((x) => x.t);
  for (const t of recent) if (picked.length < limit + 4 && !picked.includes(t)) picked.push(t);
  return picked;
}

const taskLine = (t: Task, now: number) => {
  const a = t.attempts.at(-1);
  return `- ${t.id} [${t.status}${t.merged ? ', merged' : ''}] ${t.repo}: ${oneLine(t.title, 120)} (${t.source}, updated ${ago(t.updated, now)}${a ? `, ${t.attempts.length} attempt(s), last on ${a.engine}${a.outcome ? ` → ${a.outcome}` : ''}` : ''})${t.note ? ` — ${oneLine(t.note, 140)}` : ''}`;
};

/** Everything retrieved for one question, as plain text for the system prompt. */
export function buildContext(o: { snapshot: Snapshot; tasks: Task[]; question: string; codeHits: { repo: string; path: string; start: number; end: number; text: string }[]; computer: string; page?: { view?: string; project?: string; task?: string }; now?: number }): string {
  const now = o.now ?? Date.now();
  const s = o.snapshot;
  const parts: string[] = [];
  const comps = (s.computers ?? []).map((c) => {
    const d = c.data;
    const m = d?.machine;
    const hw = m ? [m.cpu?.usagePercent != null ? `CPU ${Math.round(m.cpu.usagePercent)}%` : '', m.memory ? `RAM ${(m.memory.usedBytes / GB).toFixed(1)}/${(m.memory.totalBytes / GB).toFixed(0)} GB` : '', m.disk ? `disk ${(m.disk.freeBytes / GB).toFixed(0)} GB free` : '', ...(m.gpus ?? []).map((g) => `GPU ${g.name}${g.usagePercent != null ? ` ${g.usagePercent}%` : ''}`)].filter(Boolean).join(', ') : '';
    const run = (d?.running ?? []).map((a) => `    · agent on ${a.id} (${a.repo}: ${oneLine(a.title, 80)}) engine ${a.engine ?? '?'}${a.step ? `, step "${a.step}"` : ''}${a.branch ? `, branch ${a.branch}` : ''}`);
    return [`- ${c.name}${c.self ? ' (this computer)' : ''}: ${c.online ? 'online' : `offline${c.error ? ` (${c.error})` : ''}`}${d ? `, ${d.paused ? 'PAUSED, ' : ''}${d.running?.length ?? 0} running, ${d.queued ?? 0} queued, ${d.blocked ?? 0} blocked, ${d.delivered24h ?? 0} delivered in 24h, ${d.repos ?? '?'} projects` : ''}${hw ? `; ${hw}` : ''}`, ...run].join('\n');
  });
  if (comps.length) parts.push(`COMPUTERS (each runs an autobots orchestrator):\n${comps.join('\n')}`);
  const repos = (s.repos ?? []).map((r) => {
    const off = Object.entries(r.switches ?? {}).filter(([, v]) => v === false).map(([k]) => k);
    return `- ${r.name} (default branch ${r.defaultBranch ?? '?'}${r.github && r.remote ? `, GitHub ${r.remote}` : ''}, ${r.open ?? 0} open tasks${off.length ? `, switched off: ${off.join(', ')}` : ''})`;
  });
  if (repos.length) parts.push(`PROJECTS (${repos.length}, in the user's priority order):\n${repos.slice(0, 60).join('\n')}${repos.length > 60 ? `\n…and ${repos.length - 60} more` : ''}`);
  const tasks = relevantTasks(o.tasks, o.question);
  const counts = o.tasks.reduce<Record<string, number>>((m, t) => ((m[t.status] = (m[t.status] ?? 0) + 1), m), {});
  parts.push(`TASKS: ${o.tasks.length} in total (${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'}). Most relevant:\n${tasks.map((t) => taskLine(t, now)).join('\n') || '(none)'}`);
  const goals = (s.goals ?? []).slice(0, 5).map((g) => `- "${oneLine(g.text, 120)}" ${g.status}${g.planned != null ? ` (${g.done ?? 0}/${g.planned} done)` : ''}`);
  if (goals.length) parts.push(`RECENT GOALS:\n${goals.join('\n')}`);
  const ideas = (s.ideas ?? []).filter((i) => !i.vetoed).slice(0, 8).map((i) => `- ${i.repo}: ${oneLine(i.title, 100)} (${i.status})`);
  if (ideas.length) parts.push(`RECENT SCOUT IDEAS:\n${ideas.join('\n')}`);
  const prov = (s.providers ?? []).filter((p) => p.health.status !== 'no-key' && p.health.status !== 'disabled').map((p) => `${p.id} (${p.model}) ${p.health.status}${p.health.latencyMs ? ` ${p.health.latencyMs}ms` : ''}`);
  if (prov.length) parts.push(`MODEL PROVIDERS: ${prov.join('; ')}`);
  const eng = (s.engines ?? []).map((e) => `${e.name} ${e.ready ? 'ready' : `unavailable (${e.reason ?? '?'})`}`);
  if (eng.length) parts.push(`CODING ENGINES: ${eng.join('; ')}`);
  const act = (s.activity ?? []).slice(-15).map((a) => `- ${ago(a.t, now)} ${a.level}: ${oneLine(a.msg, 160)}`);
  if (act.length) parts.push(`RECENT ACTIVITY:\n${act.join('\n')}`);
  if (o.codeHits.length) parts.push(`CODE THAT MATCHES THE QUESTION (from the local code index; search for more with search_code):\n${o.codeHits.map((h) => `${h.repo}/${h.path}:${h.start}-${h.end}\n${h.text.length > 900 ? h.text.slice(0, 900) + '\n…' : h.text}`).join('\n---\n')}`);
  const pg = o.page;
  if (pg?.view) parts.push(`THE USER IS LOOKING AT: the "${pg.view}" view${pg.project ? ` of project ${pg.project}` : ''}${pg.task ? `, with task ${pg.task} open` : ''}.`);
  return `Now: ${new Date(now).toISOString()}. This dashboard runs on "${o.computer}".\n\n${parts.join('\n\n')}`;
}

const SYSTEM = `You are the assistant built into "autobots", a dashboard and 24/7 runner that turns tasks into verified code changes across the user's git repos, on several computers.
Answer the user's question in plain English. Be direct and specific; lead with the answer. Use short markdown (lists, \`code\`, **bold**, fenced code blocks) when it helps.
Ground every claim in the CONTEXT below or in tool results. When you are not sure, say so and say how to find out. Never invent task ids, file paths, numbers or URLs.
Tools:
- search_code / find_files / read_repo_file / list_repos: look through the user's code. Cite files as repo/path:line.
- list_tasks / get_task: task history, with a task's attempts and log.
- calculate: do any arithmetic with it instead of in your head.
- web_search / read_web_page: public, current information. Cite the URLs you used.
- highlight_ui: point at something on the user's screen (open a view, a project page or a task, and highlight text there). Use it when the user asks where something is, or when showing them helps.
Call tools only when the context does not already answer the question. Keep tool use short: a few calls, then answer.`;

export interface AskEnv {
  registry: Registry;
  runner?: Runner;
  tools: LocalTool[];
  snapshot: Snapshot;
  tasks: Task[];
  computer: string;
  codeHits: (q: string) => { repo: string; path: string; start: number; end: number; text: string }[];
}

/** Tools for one question. highlight_ui calls are recorded into `ui` rather than run on the server. */
export function askTools(env: { runner?: Runner; tasks: () => Task[]; code: LocalTool[] }, ui: UiAction[], signal: AbortSignal): LocalTool[] {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));
  return [
    ...env.code,
    {
      name: 'calculate',
      description: 'Evaluate an arithmetic expression exactly: + - * / % ^, parentheses, sqrt, abs, round(x, digits), floor, ceil, min, max, log (base 10, or log(x, base)), ln, exp, sin, cos, tan, pi, e. Example: "(1250 * 1.15) / 12".',
      props: { expression: { type: 'string', description: 'The expression to evaluate.' } },
      required: ['expression'],
      run: (a) => `${str(a.expression)} = ${formatNumber(calculate(str(a.expression)))}`,
    },
    {
      name: 'web_search',
      description: 'Search the web for current, public information. Returns titles, URLs and snippets. Read a result with read_web_page.',
      props: { query: { type: 'string', description: 'What to search for.' } },
      required: ['query'],
      async run(a) {
        const hits = await webSearch(str(a.query), signal);
        return hits.length ? hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet}`).join('\n') : 'no results';
      },
    },
    {
      name: 'read_web_page',
      description: 'Read a public web page as plain text (first ~12,000 characters).',
      props: { url: { type: 'string', description: 'Full http(s) URL.' } },
      required: ['url'],
      run: (a) => readWebPage(str(a.url), signal),
    },
    {
      name: 'list_tasks',
      description: 'List autobots tasks, newest first, optionally filtered by status (inbox, queued, running, delivered, blocked, cancelled), project, or words in the title or request.',
      props: {
        status: { type: 'string', description: 'Only this status. Optional.' },
        repo: { type: 'string', description: 'Only this project. Optional.' },
        query: { type: 'string', description: 'Words to match in the title or request. Optional.' },
        limit: { type: 'number', description: 'Max results, default 20.' },
      },
      required: [],
      run(a) {
        const q = keywords(str(a.query));
        const now = Date.now();
        const list = env
          .tasks()
          .filter((t) => (!str(a.status) || t.status === str(a.status)) && (!str(a.repo) || t.repo.toLowerCase() === str(a.repo).toLowerCase()))
          .filter((t) => !q.length || q.some((k) => `${t.title} ${t.prompt.slice(0, 600)}`.toLowerCase().includes(k)))
          .sort((x, y) => y.updated - x.updated)
          .slice(0, Math.min(50, Number(a.limit) || 20));
        return list.length ? list.map((t) => taskLine(t, now)).join('\n') : 'no matching tasks';
      },
    },
    {
      name: 'get_task',
      description: "One task in full: request, attempts, engine and provider health, and the tail of its latest log.",
      props: { id: { type: 'string', description: 'Task id (or its first characters).' } },
      required: ['id'],
      run(a) {
        const id = str(a.id).toLowerCase();
        const t = env.tasks().find((x) => x.id.toLowerCase() === id) ?? env.tasks().find((x) => x.id.toLowerCase().startsWith(id));
        if (!t) throw new Error(`no task "${str(a.id)}"`);
        return env.runner ? tail(taskContext(env.runner, t), 9000) : taskLine(t, Date.now()) + `\n\nRequest:\n${tail(t.prompt, 3000)}`;
      },
    },
    {
      name: 'highlight_ui',
      description: `Show the user something on their screen. Opens a view (${VIEWS.join(', ')}), a project page (project) or a task (task id), then highlights the first element whose text contains "text". Give at least one of view, project, task or text.`,
      props: {
        view: { type: 'string', description: `One of: ${VIEWS.join(', ')}. Optional.` },
        project: { type: 'string', description: 'Project name to open its page. Optional.' },
        task: { type: 'string', description: 'Task id to open. Optional.' },
        text: { type: 'string', description: 'Visible text to highlight, e.g. a project name, a provider name or a button label. Optional.' },
        note: { type: 'string', description: 'A few words shown next to the highlight. Optional.' },
      },
      required: [],
      run(a) {
        const act: UiAction = {};
        const view = str(a.view).toLowerCase();
        if (view) {
          if (!VIEWS.includes(view)) throw new Error(`unknown view "${view}"; use one of ${VIEWS.join(', ')}`);
          act.view = view;
        }
        for (const k of ['project', 'task', 'text', 'note'] as const) if (str(a[k])) act[k] = oneLine(str(a[k]), 120);
        if (!act.view && !act.project && !act.task && !act.text) throw new Error('give a view, project, task or text');
        if (ui.length < 4) ui.push(act);
        return 'shown on the user\'s screen';
      },
    },
  ];
}

const cleanAnswer = (s: string) => s.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*?<\/think>/, '').trim();
const MAX_ROUNDS = 5;

/** One provider answering one question, with tool calls. Throws ProviderError. */
async function solve(reg: Registry, p: Resolved, base: ChatMessage[], tools: LocalTool[], signal: AbortSignal, step: (s: string) => void): Promise<string> {
  const defs = toFunctionDefs(tools);
  const msgs = [...base];
  for (let round = 0; round <= MAX_ROUNDS; round++) {
    // The last round offers no tools, so the model has to answer with what it has.
    const last = round === MAX_ROUNDS;
    if (last) msgs.push({ role: 'user', content: 'Answer now with what you have found; no more tool calls.' });
    const { message } = await reg.chat(msgs, last ? [] : defs, signal, () => {}, undefined, p.id);
    if (!message.tool_calls?.length) {
      const text = cleanAnswer(message.content ?? '');
      if (!text) throw new ProviderError('server', p.id, 'empty answer');
      return text;
    }
    msgs.push({ role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls });
    for (const c of message.tool_calls) {
      let result: string;
      try {
        const args = JSON.parse(c.function.arguments || '{}') as Record<string, unknown>;
        const t = tools.find((x) => x.name === c.function.name);
        if (!t) throw new Error(`unknown tool ${c.function.name}`);
        step(`${c.function.name} ${oneLine(String(args.query ?? args.expression ?? args.path ?? args.url ?? args.id ?? args.text ?? args.view ?? args.name ?? ''), 70)}`.trim());
        result = await t.run(args);
      } catch (e) {
        if (signal.aborted) throw new ProviderError('aborted', p.id, 'aborted');
        result = `error: ${(e as Error).message}`;
      }
      msgs.push({ role: 'tool', tool_call_id: c.id, content: tail(result, 8000) });
    }
  }
  throw new ProviderError('server', p.id, 'no answer after tool use');
}

const MERGE = `You are merging answers that several AI models gave to the same question. Write the single best answer:
keep what is correct and well supported, drop what is wrong or unsupported, resolve disagreements in favour of the answer backed by the context or tool results, and keep it concise.
Do not mention the models or that this is a merge. Use the same short markdown style. Answer only with the final answer.`;

/** Providers to ask: usable ones, best first, at most `n`. */
export function pickProviders(reg: Registry, n: number): Resolved[] {
  return reg.usable().slice(0, Math.max(1, n));
}

/**
 * Ask several providers at once and stream what happens through `emit`. `fast` stops at the first answer;
 * `smart` waits for the others (at most `graceMs` after the first) and merges them.
 */
export async function ask(env: AskEnv, turns: AskTurn[], o: { mode: AskMode; fanout: number; page?: { view?: string; project?: string; task?: string }; signal: AbortSignal; graceMs?: number }, emit: (e: AskEvent) => void): Promise<void> {
  const t0 = Date.now();
  const history = turns.filter((t) => t.content?.trim()).slice(-12).map((t) => ({ role: t.role, content: tail(t.content, 6000) }));
  const question = history.at(-1);
  if (!question || question.role !== 'user') throw new Error('say what you want to ask');
  const providers = pickProviders(env.registry, o.mode === 'fast' ? Math.max(2, o.fanout) : o.fanout);
  if (!providers.length) {
    emit({ type: 'error', message: env.registry.unavailable() ?? 'no AI provider is available; add a key on the Providers tab' });
    emit({ type: 'done', ms: Date.now() - t0 });
    return;
  }
  // Retrieval: use the last two user turns, so a follow-up like "and on the other computer?" keeps its subject.
  const q = history.filter((t) => t.role === 'user').slice(-2).map((t) => t.content).join('\n');
  let codeHits: ReturnType<AskEnv['codeHits']> = [];
  try {
    codeHits = env.codeHits(q);
  } catch {
    /* no index yet */
  }
  const context = buildContext({ snapshot: env.snapshot, tasks: env.tasks, question: q, codeHits, computer: env.computer, ...(o.page ? { page: o.page } : {}) });
  emit({ type: 'plan', mode: o.mode, providers: providers.map((p) => ({ id: p.id, name: p.name, model: p.model })), context: { code: codeHits.length, tasks: env.tasks.length } });
  const base: ChatMessage[] = [{ role: 'system', content: `${SYSTEM}\n\nCONTEXT\n${context}` }, ...history];

  const stop = new AbortController();
  const signal = AbortSignal.any([o.signal, stop.signal]);
  const answers: { p: Resolved; text: string; ms: number; ui: UiAction[] }[] = [];
  let firstAt = 0;
  let wake = () => {};
  const runs = providers.map(async (p) => {
    const ui: UiAction[] = [];
    const tools = askTools({ ...(env.runner ? { runner: env.runner } : {}), tasks: () => env.tasks, code: env.tools }, ui, signal);
    const started = Date.now();
    try {
      const text = await solve(env.registry, p, base, tools, signal, (s) => emit({ type: 'step', provider: p.id, text: s }));
      const ms = Date.now() - started;
      const first = !answers.length;
      answers.push({ p, text, ms, ui });
      if (first) firstAt = Date.now();
      emit({ type: 'answer', provider: p.id, name: p.name, model: p.model, text, ms, ui, first });
      if (o.mode === 'fast') stop.abort();
    } catch (e) {
      if (!signal.aborted) emit({ type: 'fail', provider: p.id, message: failureReason(e, [p.key]) });
    } finally {
      wake();
    }
  });
  // Wait for every run, but no longer than graceMs after the first answer: a slow model must not hold the merge.
  const grace = o.graceMs ?? 15_000;
  await new Promise<void>((resolve) => {
    let settled = 0;
    let timer: NodeJS.Timeout | undefined;
    wake = () => {
      settled++;
      if (settled >= runs.length || stop.signal.aborted || o.signal.aborted) return resolve();
      if (firstAt && !timer) timer = setTimeout(resolve, Math.max(0, grace - (Date.now() - firstAt)));
    };
    o.signal.addEventListener('abort', () => resolve(), { once: true });
  });
  if (!stop.signal.aborted) stop.abort(); // stop the stragglers
  await Promise.allSettled(runs);

  if (!answers.length) {
    if (!o.signal.aborted) emit({ type: 'error', message: 'none of the models could answer. See the Providers tab for why.' });
  } else if (o.mode === 'smart' && answers.length >= 2 && !o.signal.aborted) {
    // The model that answered first is usually the fastest one: it merges.
    const by = answers[0]!.p;
    emit({ type: 'merging', provider: by.id, count: answers.length });
    const m0 = Date.now();
    try {
      const listed = answers.map((a, i) => `ANSWER ${i + 1}:\n${tail(a.text, 6000)}`).join('\n\n');
      const msgs: ChatMessage[] = [
        { role: 'system', content: `${MERGE}\n\nCONTEXT the models were given\n${tail(context, 12_000)}` },
        { role: 'user', content: `QUESTION:\n${question.content}\n\n${listed}` },
      ];
      const order = [by, ...providers.filter((p) => p.id !== by.id && answers.some((a) => a.p.id === p.id))];
      let text = '';
      for (const p of order) {
        try {
          const { message } = await env.registry.chat(msgs, [], AbortSignal.any([o.signal, AbortSignal.timeout(45_000)]), () => {}, undefined, p.id);
          text = cleanAnswer(message.content ?? '');
          if (text) {
            const ui = answers.flatMap((a) => a.ui).filter((u, i, all) => all.findIndex((x) => JSON.stringify(x) === JSON.stringify(u)) === i).slice(0, 4);
            emit({ type: 'merged', provider: p.id, text, ms: Date.now() - m0, ui });
            break;
          }
        } catch {
          /* try the next model */
        }
      }
      if (!text) emit({ type: 'fail', provider: by.id, message: 'merging failed; showing the first answer' });
    } catch {
      /* the first answer stays */
    }
  }
  emit({ type: 'done', ms: Date.now() - t0 });
}

/** The first good answer of several providers asked at once (losers are stopped). For quick one-shot questions. */
export async function raceChat(reg: Registry, messages: ChatMessage[], n: number, signal: AbortSignal): Promise<{ message: ChatMessage; provider: string }> {
  const ps = pickProviders(reg, n);
  if (!ps.length) throw new ProviderError('unknown', 'none', reg.unavailable() ?? 'no provider');
  const stop = new AbortController();
  const sig = AbortSignal.any([signal, stop.signal]);
  try {
    return await Promise.any(
      ps.map(async (p) => {
        const r = await reg.chat(messages, [], sig, () => {}, undefined, p.id);
        if (!r.message.content?.trim()) throw new ProviderError('server', p.id, 'empty answer');
        return r;
      }),
    );
  } catch (e) {
    if (signal.aborted) throw new ProviderError('aborted', 'none', 'aborted');
    // Promise.any's AggregateError says nothing by itself: name every provider tried and why each one failed.
    const errs = e instanceof AggregateError ? (e.errors as unknown[]) : [e];
    const main = errs.find((x): x is ProviderError => x instanceof ProviderError && x.kind !== 'aborted') ?? errs.find((x): x is ProviderError => x instanceof ProviderError);
    const why = explainFailures(ps.map((p, i) => ({ name: p.name, key: p.key, error: errs[i] ?? errs[0] })));
    throw new ProviderError(main?.kind ?? 'unknown', main?.provider ?? 'none', why, { ...(main?.status ? { status: main.status } : {}), ...(main?.retryAfterMs ? { retryAfterMs: main.retryAfterMs } : {}) });
  } finally {
    stop.abort();
  }
}

/** Code index hits for the question, for retrieval. */
export function codeHitsFor(r: Runner) {
  return (q: string) => (r.index ? r.index.search(q, { limit: 5 }).map((h) => ({ repo: h.repo, path: h.path, start: h.start, end: h.end, text: h.text })) : []);
}

/** Code tools when the index is up, none otherwise. */
export function codeTools(r: Runner): LocalTool[] {
  return r.index ? localTools({ index: r.index, repos: () => r.repos.map((x) => ({ name: x.name, path: x.path })) }) : [];
}
