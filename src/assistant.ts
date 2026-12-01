import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Runner } from './runner.ts';
import type { ChatMessage } from './providers/types.ts';
import type { Task } from './types.ts';
import { oneLine, tail } from './util.ts';
import { raceChat } from './ask.ts';

/** What the assistant may propose. The user clicks to apply one; nothing runs on the model's say-so. */
export type ActionKind = 'retry' | 'retry_with_prompt' | 'retry_with_engine' | 'approve' | 'cancel' | 'probe_provider' | 'resume_runner';
export interface ProposedAction {
  type: ActionKind;
  label: string;
  /** retry_with_prompt: the full replacement request. */
  prompt?: string;
  /** retry_with_engine: engine name. probe_provider: provider id. */
  value?: string;
}
export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}
export interface AssistantReply {
  reply: string;
  actions: ProposedAction[];
  provider?: string;
}

const KINDS: ActionKind[] = ['retry', 'retry_with_prompt', 'retry_with_engine', 'approve', 'cancel', 'probe_provider', 'resume_runner'];

/** Everything the assistant knows about a task, as plain text. */
export function taskContext(r: Runner, t: Task): string {
  const { cfg, store } = r;
  const n = t.attempts.at(-1)?.n ?? 1;
  const f = join(cfg.home, 'runs', `${t.id}-${n}.log`);
  let log = '';
  try {
    if (existsSync(f)) log = readFileSync(f, 'utf8').replace(/\x01\d+\x02/g, '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  } catch {
    /* no log yet */
  }
  const attempts = t.attempts.map((a) => `- attempt ${a.n} on ${a.engine}: ${a.outcome ?? 'running'}${a.reason ? ` (${a.reason})` : ''}${a.verified != null ? `, checks ${a.verified ? 'passed' : 'failed'}` : ''}${a.detail ? `\n  detail: ${oneLine(a.detail, 700)}` : ''}`).join('\n');
  const engines = r.engineStatus().map((e) => `${e.name}: ${e.ready ? 'ready' : `unavailable (${e.reason ?? '?'})`}`).join('; ');
  const providers = r.registry.list().map((p) => `${p.id}: ${p.health.status}${p.health.lastError ? ` (${p.health.lastError.kind}: ${oneLine(p.health.lastError.message, 80)})` : ''}`).join('; ');
  return [
    `TASK ${t.id} in repo "${t.repo}" — status: ${t.status}${t.phase ? `, phase: ${t.phase}` : ''}`,
    t.note ? `Note: ${t.note}` : '',
    `Priority ${t.priority}, source ${t.source}, engine ${t.engine ?? 'auto'}, blocked ${t.blockedCount} time(s).`,
    `Runner paused: ${store.state.paused}`,
    `Request:\n${tail(t.prompt, 3000)}`,
    `Attempts:\n${attempts || '(none yet)'}`,
    `Engines: ${engines}`,
    `Model providers: ${providers}`,
    `Latest log (tail):\n${tail(log, 6000) || '(empty)'}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

const SYSTEM = `You are the troubleshooting assistant inside "autobots", a runner that turns tasks into verified code changes.
You see one task: its request, attempts, engine/provider health and the tail of its log.
Answer in plain, short language: what went wrong (or what is happening), why, and how to fix it. Do not invent facts that are not in the context; say when you cannot tell.
You may propose actions the user can click. Reply with ONLY a JSON object, no markdown fence:
{"reply": "<your answer, markdown-free plain text>", "actions": [{"type": "...", "label": "<short button text>", "prompt": "...", "value": "..."}]}
Action types:
- "retry": queue the task again unchanged (only for blocked/cancelled tasks).
- "retry_with_prompt": rewrite the request to be clearer/narrower and retry; put the FULL new request in "prompt".
- "retry_with_engine": retry on a different engine; "value" is the engine name (one of the listed engines).
- "approve": approve an inbox task.
- "cancel": cancel a task that is not finished.
- "probe_provider": re-test a model provider; "value" is its id.
- "resume_runner": un-pause the runner.
Propose 0-3 actions, only ones that fit the task's current status and that you actually recommend. If the task succeeded, propose none.`;

function parse(text: string): { reply: string; actions: unknown } {
  const m = /\{[\s\S]*\}/.exec(text);
  if (m) {
    try {
      const j = JSON.parse(m[0]) as { reply?: unknown; actions?: unknown };
      if (typeof j.reply === 'string') return { reply: j.reply, actions: j.actions };
    } catch {
      /* fall through: treat the whole text as the answer */
    }
  }
  return { reply: text.trim(), actions: [] };
}

/** Keep only well-formed actions that make sense for this task right now. */
export function validActions(r: Runner, t: Task, raw: unknown): ProposedAction[] {
  if (!Array.isArray(raw)) return [];
  const engines = new Set(r.engineStatus().map((e) => e.name));
  const providers = new Set(r.registry.list().map((p) => p.id));
  const out: ProposedAction[] = [];
  for (const x of raw as Record<string, unknown>[]) {
    const type = x?.type as ActionKind;
    if (!KINDS.includes(type)) continue;
    const label = oneLine(String(x.label ?? type), 40);
    const retryable = t.status === 'blocked' || t.status === 'cancelled';
    if (type === 'retry' && !retryable) continue;
    if (type === 'retry_with_prompt') {
      const prompt = String(x.prompt ?? '').trim();
      if (!retryable || !prompt) continue;
      out.push({ type, label, prompt });
    } else if (type === 'retry_with_engine') {
      const value = String(x.value ?? '');
      if (!retryable || !engines.has(value)) continue;
      out.push({ type, label, value });
    } else if (type === 'approve' && t.status !== 'inbox') continue;
    else if (type === 'cancel' && !['inbox', 'queued', 'running', 'blocked'].includes(t.status)) continue;
    else if (type === 'probe_provider') {
      const value = String(x.value ?? '');
      if (!providers.has(value)) continue;
      out.push({ type, label, value });
    } else if (type === 'resume_runner' && !r.store.state.paused) continue;
    else out.push({ type, label });
    if (out.length >= 3) break;
  }
  return out;
}

export async function askAssistant(r: Runner, t: Task, turns: ChatTurn[], signal: AbortSignal): Promise<AssistantReply> {
  const history = turns.slice(-12).map((m) => ({ role: m.role, content: tail(m.content, 4000) }));
  if (!history.length || history.at(-1)!.role !== 'user') throw new Error('say what you want to ask');
  const messages: ChatMessage[] = [{ role: 'system', content: `${SYSTEM}\n\n${taskContext(r, t)}` }, ...history];
  // Several providers at once, first good answer wins: one slow or dead model must not leave the panel on "Thinking…".
  const { message, provider } = await r.ops.run({ kind: 'assistant', title: 'Answer a question about a task', project: t.repo, task: t.id, step: 'asking up to 3 models at once', root: true }, () => raceChat(r.registry, messages, 3, signal));
  const { reply, actions } = parse(message.content ?? '');
  return { reply: reply || 'No answer came back. Try again.', actions: validActions(r, t, actions), provider };
}

/** The question the UI sends automatically when a task is opened, so the explanation is already there. */
export const OPENER = 'Why is this in its current state, what went wrong (if anything), and how do I fix it?';
