// Drafts a pull request title and description for a task's delivered change, so the Draft PR text button can offer one
// to paste. Read-only: it reads the task's branch and asks a model; nothing is pushed or opened here.

import { raceChat } from './ask.ts';
import type { Registry } from './providers/registry.ts';
import type { ChatMessage } from './providers/types.ts';
import { taskDiff, type DiffFile } from './taskdiff.ts';
import type { Repo, Task } from './types.ts';
import { oneLine } from './util.ts';

const PROMPT_CHARS = 3000;
const PATCH_CHARS = 12_000;
const TITLE_CHARS = 200;
const BODY_CHARS = 6000;
/** The marker autobots looks for in a pull request to tell which task it fixes (see the fix prompt in the task panel). */
const marker = (id: string) => `Autobots-Task: ${id}`;

const SYSTEM = `You write GitHub pull request titles and descriptions.
You get the request the change was made for, a diff stat and the start of the diff.
Reply with ONLY the pull request text: the first line is the title, then a blank line, then the description. No quotes, no markdown fence, no preamble.
The title is at most 72 characters in the imperative mood ("Add", "Fix", "Rename"), with no trailing period.
The description is short markdown: a sentence or two on what changed and why, then up to 5 "- " bullets for distinct parts. Describe only what the diff shows. Never invent tests, results or reasons that are not in the request or the diff.`;

export interface PrText {
  title: string;
  body: string;
}

/** The model may wrap the text in a fence, a label or JSON despite the instructions. Returns what is left, trimmed to GitHub-safe sizes. */
export function cleanPrText(text: string): PrText {
  let t = text.trim().replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim();
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t) as { title?: unknown; body?: unknown };
      if (typeof j.title === 'string') return finish(j.title, typeof j.body === 'string' ? j.body : '');
    } catch {
      /* not JSON after all: read it as plain text */
    }
  }
  t = t.replace(/^(pull request )?title\s*:\s*/i, '');
  const lines = t.split('\n');
  const first = lines.findIndex((l) => l.trim());
  if (first < 0) return { title: '', body: '' };
  const title = lines[first]!.replace(/^#+\s*/, '');
  const body = lines.slice(first + 1).join('\n').replace(/^\s*(description|body)\s*:\s*/i, '');
  return finish(title, body);
}

function finish(title: string, body: string): PrText {
  const cleanTitle = oneLine(title.replace(/^["'`]|["'`]$/g, '').trim(), TITLE_CHARS);
  let b = body.trim();
  if (b.length > BODY_CHARS) b = b.slice(0, BODY_CHARS).replace(/\n[^\n]*$/, '').trim();
  return { title: cleanTitle, body: b };
}

/** The per-file part of the prompt: its status and counts, then as much of its patch as the budget allows. */
function promptOf(task: Task, files: DiffFile[]): string {
  const stat = files.map((f) => `${f.path} | ${f.status === 'binary' ? 'binary' : `+${f.additions} -${f.deletions}`}${f.status === 'added' ? ' (new file)' : f.status === 'deleted' ? ' (deleted)' : ''}`).join('\n');
  let patch = '';
  for (const f of files) {
    if (!f.patch) continue;
    const piece = `--- ${f.path}\n${f.patch}\n`;
    if (patch.length + piece.length > PATCH_CHARS) {
      patch += piece.slice(0, Math.max(0, PATCH_CHARS - patch.length));
      break;
    }
    patch += piece;
  }
  return [
    `REQUEST\n${task.prompt.trim().slice(0, PROMPT_CHARS) || task.title}`,
    `DIFF STAT\n${stat}`,
    patch ? `DIFF (cut to fit)\n${patch}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export type PrTextResult = PrText & { provider: string; reason?: string };

/**
 * Pull request title and description for a task's change, written by the model from the request and the diff.
 * A task with no branch or no change gives an empty result with a reason, and asks no model. Throws when a model
 * answers with no usable title.
 */
export async function draftPrText(reg: Registry, repo: Repo | undefined, task: Task, signal: AbortSignal): Promise<PrTextResult> {
  const diff = await taskDiff(repo, task);
  if (!diff.files.length) return { title: '', body: '', provider: '', reason: diff.reason ?? 'there is no change to describe' };
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: promptOf(task, diff.files) },
  ];
  const { message, provider } = await raceChat(reg, messages, 2, signal);
  const text = cleanPrText(message.content ?? '');
  if (!text.title) throw new Error(`no title came back (${oneLine(provider, 40)})`);
  // Autobots recognises the task by this line in the pull request, so it is always there.
  const body = text.body.includes(marker(task.id)) ? text.body : `${text.body}\n\n${marker(task.id)}`.trim();
  return { title: text.title, body, provider };
}
