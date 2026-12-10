import { gitRaw } from './git.ts';
import type { Source, Status, Task } from './types.ts';
import { DAY } from './util.ts';

/**
 * Keeps the task list worth running. Two jobs, both rules rather than a model, so every decision names its rule:
 *  1. triage: cancel waiting tasks nobody should spend an attempt on (duplicates, vague, bloated, stale, floods);
 *  2. discovery: suggest tasks from TODO / FIXME / HACK / XXX notes in the code. Suggestions wait in the inbox.
 * Only tasks autobots found by itself (task files, scouts, its own suggestions) are ever cancelled, and only while
 * they wait. A task you added, a goal, a CI or deploy fix is flagged with a note at most. Retry undoes a cancel.
 */

export type Rule = 'duplicate' | 'vague' | 'bloated' | 'stale' | 'flood';
export interface Decision {
  id: string;
  action: 'cancel' | 'flag';
  rule: Rule;
  reason: string;
}
export interface TriageOptions {
  now: number;
  /** Waiting longer than this without starting: stale. */
  staleMs?: number;
  /** Most auto-found waiting tasks kept per repo. */
  floodCap?: number;
  maxPromptChars?: number;
  maxListItems?: number;
}

const WAITING: Status[] = ['inbox', 'queued'];
/** Sources the orchestrator may cancel: things autobots found by itself. */
export const AUTO_SOURCES = new Set<Source>(['file', 'scout', 'todo']);

const GENERIC = /^(please )?(improve|clean ?up|refactor|optimi[sz]e|fix( all)?( the)?( bugs?| issues?| errors?)?|make (it |things )?better|update|enhance|polish|review|tidy( up)?)( the| this)?( code(base)?| repo(sitory)?| project| everything| stuff| things)?\.?$/i;
const SWEEPING = /\b(rewrite|rebuild|re-?architect|migrate|overhaul|refactor)\b[^.\n]{0,60}\b(everything|entire|whole|all (of )?the|the whole|every)\b/i;

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2);

/** Jaccard similarity of the words longer than two letters, 0..1. */
export function similarity(a: string, b: string): number {
  const x = new Set(words(a));
  const y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

const listItems = (p: string) => p.split('\n').filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(l)).length;

function judge(t: Task, o: Required<TriageOptions>): Omit<Decision, 'id' | 'action'> | null {
  const body = t.prompt.trim();
  const rest = body.startsWith(t.title) ? body.slice(t.title.length).trim() : body;
  if (GENERIC.test(t.title.trim()) && rest.length < 40) return { rule: 'vague', reason: `"${t.title.trim().slice(0, 60)}" does not say what to change, so an attempt would be a guess.` };
  if (words(body).length < 2) return { rule: 'vague', reason: 'The task is one word, too little to act on.' };
  if (body.length > o.maxPromptChars) return { rule: 'bloated', reason: `The prompt is ${body.length} characters, more than one attempt can do well. Split it into smaller tasks.` };
  const items = listItems(body);
  if (items > o.maxListItems) return { rule: 'bloated', reason: `It lists ${items} separate items. One attempt cannot do them all well; split it.` };
  if (SWEEPING.test(body)) return { rule: 'bloated', reason: 'It asks for a sweeping rewrite of everything. Name one part to change.' };
  if (o.now - t.created > o.staleMs) return { rule: 'stale', reason: `It waited ${Math.round((o.now - t.created) / DAY)} days without starting.` };
  return null;
}

export function triage(tasks: readonly Task[], opts: TriageOptions): Decision[] {
  const o: Required<TriageOptions> = { staleMs: 30 * DAY, floodCap: 15, maxPromptChars: 6000, maxListItems: 12, ...opts };
  const out = new Map<string, Decision>();
  // A task that already ran once is being worked on, and one you retried by hand (it has an epoch) is yours: leave both alone.
  const open = tasks.filter((t) => WAITING.includes(t.status) && !t.attempts.length && t.epoch === undefined);
  const decide = (t: Task, d: Omit<Decision, 'id' | 'action'>) => {
    if (!out.has(t.id)) out.set(t.id, { id: t.id, action: AUTO_SOURCES.has(t.source) ? 'cancel' : 'flag', ...d });
  };
  for (const t of open) {
    const j = judge(t, o);
    if (j) decide(t, j);
  }
  // Duplicates within a repo: the higher priority (1 is highest), then the older, stays.
  const kept: Task[] = [];
  for (const t of [...open].sort((a, b) => a.priority - b.priority || a.created - b.created)) {
    if (out.has(t.id)) continue;
    const twin = kept.find((k) => k.repo === t.repo && (similarity(k.title, t.title) >= 0.8 || similarity(k.prompt, t.prompt) >= 0.85));
    if (twin) decide(t, { rule: 'duplicate', reason: `Same as "${twin.title.slice(0, 60)}" (${twin.id}).` });
    else kept.push(t);
  }
  // A flood of auto-found tasks buries the real ones: keep the best few per repo.
  const byRepo = new Map<string, Task[]>();
  for (const t of kept) if (AUTO_SOURCES.has(t.source)) byRepo.set(t.repo, [...(byRepo.get(t.repo) ?? []), t]);
  for (const list of byRepo.values()) for (const t of list.slice(o.floodCap)) decide(t, { rule: 'flood', reason: `More than ${o.floodCap} auto-found tasks wait in this project; this one ranks lowest.` });
  return [...out.values()];
}

// ───────────────────────── discovery ─────────────────────────

export interface CodeNote {
  file: string;
  line: number;
  text: string;
}

// Folders that hold other people's code (a Unity Assets/Plugins asset, vendored libs, dependency caches) or build output:
// a TODO there is not the project's own.
const SKIP_FILE = /(^|\/)(node_modules|dist|build|vendor|\.git|tests?|__tests__|fixtures?|testdata|plugins?|third[ _-]?party|externals?|extern|deps|dependencies|bower_components|site-packages|\.?venv|pods|carthage|obj|bin|target|library|temp|\.vs|\.gradle)\/|\.(test|spec)\.[a-z]+$|_test\.(go|py)$|\.(lock|min\.js|map|svg|png|jpg|md)$|package-lock\.json$|(^|\/)CHANGELOG/i;

/** True when the line has a comment starting with TODO/FIXME/HACK/XXX outside any quoted string. */
export function isNoteComment(line: string): boolean {
  for (const m of line.matchAll(/(\/\/|\/\*|<!--|#|--|^\s*\*)\s*.{0,3}?\b(TODO|FIXME|HACK|XXX)\b/g)) {
    const before = line.slice(0, m.index);
    if (!['"', "'", '`'].some((q) => (before.split(q).length - 1) % 2 === 1)) return true;
  }
  return false;
}

export function parseGrep(output: string): CodeNote[] {
  const notes: CodeNote[] = [];
  for (const raw of output.split('\n')) {
    const m = /^(.+?):(\d+):(.*)$/.exec(raw);
    if (!m || SKIP_FILE.test(m[1]!)) continue;
    const text = m[3]!.trim();
    if (isNoteComment(text)) notes.push({ file: m[1]!, line: Number(m[2]), text: text.slice(0, 160) });
  }
  return notes;
}

/** Notes in the files git tracks on the repo's default branch (the user's working tree is never read). */
export async function findCodeNotes(path: string, ref: string): Promise<CodeNote[]> {
  // `\b` is a GNU regex extension; macOS's git regex treats it differently, so match the word end portably.
  const r = await gitRaw(path, ['grep', '-n', '-I', '-E', '(TODO|FIXME|HACK|XXX)([^A-Za-z0-9_]|$)', ref, '--']);
  if (r.code !== 0) return [];
  // `git grep <ref>` prefixes every line with "<ref>:".
  return parseGrep(r.stdout.split('\n').map((l) => (l.startsWith(ref + ':') ? l.slice(ref.length + 1) : l)).join('\n'));
}

export interface Proposal {
  file: string;
  title: string;
  prompt: string;
  priority: 1 | 2 | 3;
}

/** One suggestion per file with at least `minNotes` notes (or any FIXME), most notes first. */
export function proposeFromNotes(notes: readonly CodeNote[], max = 3, minNotes = 3): Proposal[] {
  const byFile = new Map<string, CodeNote[]>();
  for (const n of notes) byFile.set(n.file, [...(byFile.get(n.file) ?? []), n]);
  return [...byFile.entries()]
    .filter(([, list]) => list.length >= minNotes || list.some((n) => /\bFIXME\b/.test(n.text)))
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([file, list]) => {
      const title = `Resolve the ${list.length} TODO/FIXME ${list.length === 1 ? 'note' : 'notes'} in ${file}`;
      const lines = list.slice(0, 12).map((n) => `- line ${n.line}: ${n.text}`).join('\n');
      return {
        file,
        title,
        prompt: `${title}\n\nThese notes are in ${file} (found by searching the code, not confirmed as still needed):\n${lines}\n\nFor each note: if the fix is clear and small, make it and delete the note. If it needs a decision or a larger change, leave it and say why in your final message. Do not add features, and do not touch other files unless a fix needs it.`,
        priority: list.some((n) => /\bFIXME\b/.test(n.text)) ? 2 : 3,
      };
    });
}
