// Drafts a commit message from what changed in the selected projects, so the Commit button can offer one
// instead of an empty box. Read-only: it only looks at the working tree; nothing is staged or committed here.

import { gitRaw } from './git.ts';
import { raceChat } from './ask.ts';
import type { Registry } from './providers/registry.ts';
import type { ChatMessage } from './providers/types.ts';
import type { Repo } from './types.ts';
import { oneLine, tail } from './util.ts';

const PER_REPO_DIFF = 7000;
const TOTAL_DIFF = 16000;

const SYSTEM = `You write git commit messages.
You get what changed in one or more projects: file status, a diff summary and the start of the diff, plus recent commit subjects to match their style.
Reply with ONLY the commit message, no quotes, no markdown fence, no preamble.
Format: a subject line of at most 72 characters in the imperative mood ("Add", "Fix", "Rename"), no trailing period. If the change has several distinct parts, a blank line then up to 5 short "- " bullet points saying what and why. Describe what actually changed; never invent anything not in the diff.
When several projects changed, write one message that covers them all.`;

/** What changed in one clone, as text for the model. Empty when the tree is clean. */
async function changesOf(repo: Repo, budget: number): Promise<string> {
  const status = (await gitRaw(repo.path, ['status', '--porcelain'], 30_000)).stdout.trimEnd();
  if (!status.trim()) return '';
  // HEAD may not exist yet in a brand new repository: fall back to the index and the working tree.
  const hasHead = (await gitRaw(repo.path, ['rev-parse', '--verify', '-q', 'HEAD'], 15_000)).code === 0;
  const base = hasHead ? ['HEAD'] : [];
  const stat = (await gitRaw(repo.path, ['diff', ...base, '--stat=100', '--no-color'], 30_000)).stdout.trim();
  const diff = (await gitRaw(repo.path, ['diff', ...base, '--no-color', '--unified=1', '--no-ext-diff'], 30_000)).stdout;
  const log = hasHead ? (await gitRaw(repo.path, ['log', '-5', '--format=%s'], 15_000)).stdout.trim() : '';
  return [
    `PROJECT ${repo.name}`,
    `Status (M modified, A added, D deleted, ?? new file):\n${tail(status, 1500)}`,
    stat ? `Diff summary:\n${tail(stat, 1500)}` : '',
    diff ? `Diff (cut to fit):\n${diff.slice(0, Math.max(500, budget))}` : '',
    log ? `Recent commit subjects:\n${log}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The model may wrap the message in a fence or quotes despite the instructions. */
export function cleanMessage(text: string): string {
  let t = text.trim().replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim();
  if (/^(["'`]).*\1$/s.test(t)) t = t.slice(1, -1).trim();
  t = t.replace(/^(commit message|message)\s*:\s*/i, '').trim();
  // The server keeps 500 characters; stay under it and do not end mid-line.
  if (t.length > 480) t = t.slice(0, 480).replace(/\n[^\n]*$/, '').trim() || t.slice(0, 480);
  return t;
}

const SYSTEM_EACH = SYSTEM.replace(/\nWhen several projects changed[^\n]*$/, '\nYou get one project: write the message for that project alone.');
/** How many projects are drafted at once; each draft already asks two providers, so keep this low. */
const DRAFT_PARALLEL = 4;

export interface CommitDrafts {
  /** Project name -> its own message, for each project that has changes. */
  messages: Record<string, string>;
  /** Projects with nothing to commit. */
  clean: string[];
  /** Projects that have changes but whose draft failed, with why. The caller can type those by hand. */
  failed: Record<string, string>;
  provider: string;
}

/** One commit message per project, each written from that project's own changes. Throws only when every project that has changes fails to draft. */
export async function draftCommitMessages(reg: Registry, repos: Repo[], signal: AbortSignal): Promise<CommitDrafts> {
  const out: CommitDrafts = { messages: {}, clean: [], failed: {}, provider: '' };
  let next = 0;
  const work = async () => {
    while (next < repos.length) {
      const repo = repos[next++]!;
      try {
        const changes = await changesOf(repo, PER_REPO_DIFF);
        if (!changes) { out.clean.push(repo.name); continue; }
        const messages: ChatMessage[] = [
          { role: 'system', content: SYSTEM_EACH },
          { role: 'user', content: changes },
        ];
        const { message, provider } = await raceChat(reg, messages, 2, signal);
        const text = cleanMessage(message.content ?? '');
        if (!text) throw new Error(`no message came back (${oneLine(provider, 40)})`);
        out.messages[repo.name] = text;
        out.provider = provider;
      } catch (e) {
        out.failed[repo.name] = oneLine(String((e as Error).message ?? e), 160);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(DRAFT_PARALLEL, repos.length) }, work));
  // Clean projects are an answer, not an error (the dialog asks about one project at a time); only a total failure throws.
  if (Object.keys(out.failed).length && !Object.keys(out.messages).length) throw new Error(Object.values(out.failed)[0]!);
  return out;
}

/** One commit message for everything that changed in the given projects. Throws when nothing changed or no model answers. */
export async function draftCommitMessage(reg: Registry, repos: Repo[], signal: AbortSignal): Promise<{ message: string; provider: string }> {
  const budget = Math.floor(Math.min(PER_REPO_DIFF, TOTAL_DIFF / Math.max(1, repos.length)));
  const parts = (await Promise.all(repos.map((x) => changesOf(x, budget)))).filter(Boolean);
  if (!parts.length) throw new Error('nothing has changed in the selected projects');
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: parts.join('\n\n----\n\n') },
  ];
  const { message, provider } = await raceChat(reg, messages, 2, signal);
  const text = cleanMessage(message.content ?? '');
  if (!text) throw new Error(`no message came back (${oneLine(provider, 40)})`);
  return { message: text, provider };
}
