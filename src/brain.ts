import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRaw } from './git.ts';
import type { OpHandle } from './ops.ts';
import { ReplyError, extractList, extractObject } from './reply.ts';
import type { Runner } from './runner.ts';
import type { Goal, Idea, Opinion, Repo } from './types.ts';
import { newId, now, oneLine, projectOn, repoRank, replyText, tail } from './util.ts';

export { replyText };
export { extractJson, extractList, extractObject, ReplyError } from './reply.ts';

/** Plain-text completion with failover. `prefer` rotates which provider answers first. */
async function ask(r: Runner, system: string, user: string, signal: AbortSignal, prefer?: number): Promise<{ text: string; provider: string }> {
  const { message, provider } = await r.registry.chat([{ role: 'system', content: system }, { role: 'user', content: user }], [], signal, undefined, prefer);
  return { text: replyText(message.content), provider };
}

/** Replies that did not parse are kept here (under the data folder), newest REPLIES_KEPT of them. */
export const REPLIES_DIR = 'replies';
const REPLIES_KEPT = 50;

/** Keep a reply that could not be read, so the failure can be diagnosed. Returns its path under the data folder, or null. */
export function saveBadReply(r: Runner, label: string, provider: string, err: ReplyError): string | null {
  const home = r.cfg?.home;
  if (!home) return null;
  try {
    const dir = join(home, REPLIES_DIR);
    mkdirSync(dir, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${label.replace(/[^\w.-]+/g, '_').slice(0, 60)}-${provider.replace(/[^\w.-]+/g, '_')}.txt`;
    writeFileSync(join(dir, name), `label: ${label}\nprovider: ${provider}\nerror: ${err.message}\nlength: ${err.raw.length}\n\n${err.raw}`);
    const old = readdirSync(dir).filter((f) => f.endsWith('.txt')).sort();
    for (const f of old.slice(0, Math.max(0, old.length - REPLIES_KEPT))) rmSync(join(dir, f), { force: true });
    return `${REPLIES_DIR}/${name}`;
  } catch {
    return null; // diagnostics must never break the work
  }
}

/**
 * Ask for JSON and read it with `parse`. A reply that does not parse is saved and logged, then asked
 * once more of the next provider, told what went wrong. Throws the last error when both fail.
 */
export async function askJson<T>(
  r: Runner,
  label: string,
  system: string,
  user: string,
  signal: AbortSignal,
  prefer: number | undefined,
  parse: (text: string) => T,
): Promise<{ value: T; provider: string }> {
  const tried: string[] = [];
  let last: ReplyError | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const retry = last
      ? `\n\nYour previous reply could not be read (${last.message}). Reply again with only the JSON value: no prose, no code fence, line breaks inside strings written as \\n and quotes inside strings written as \\".`
      : '';
    const { text, provider } = await ask(r, system, user + retry, signal, attempt ? (prefer ?? 0) + 1 : prefer);
    try {
      return { value: parse(text), provider };
    } catch (e) {
      if (!(e instanceof ReplyError)) throw e;
      last = e;
      tried.push(provider);
      const saved = saveBadReply(r, label, provider, e);
      r.log.add('warn', `${label}: ${provider} sent a reply that could not be read (${e.message})${saved ? `; saved as ${saved}` : ''}: ${oneLine(e.raw, 160)}`);
    }
  }
  throw new ReplyError(`${last!.message} (${tried.join(', then ')})`, last!.raw);
}

/** What a model needs to know about a repo: read from the default branch, never the dirty working tree. */
export async function repoContext(repo: Repo): Promise<string> {
  const ref = repo.hasOrigin ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
  const ls = (await gitRaw(repo.path, ['ls-tree', '--name-only', ref])).stdout.split('\n').filter(Boolean).slice(0, 60);
  const parts = [`Repo: ${repo.name}`, `Top-level: ${ls.join(', ')}`];
  for (const f of ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'README.md']) {
    if (!ls.includes(f)) continue;
    const c = (await gitRaw(repo.path, ['show', `${ref}:${f}`])).stdout;
    parts.push(`--- ${f} ---\n${tail(c.slice(0, f === 'README.md' ? 1500 : 1800), 1800)}`);
  }
  const log = (await gitRaw(repo.path, ['log', '-8', '--format=%s', ref])).stdout.trim();
  if (log) parts.push(`Recent commits:\n${log}`);
  return parts.join('\n');
}

// ───────────────────────── chat box: goal → per-repo plan ─────────────────────────

interface Plan {
  applies: boolean | string;
  reason: string;
  title?: string;
  prompt?: string;
}

/** Fan a goal out across every repo. One small, parallel LLM judgement per repo; the result is a task tree. */
export async function planGoal(r: Runner, goal: Goal, signal: AbortSignal) {
  const queue = goal.items.filter((it) => it.state === 'planning');
  const total = queue.length;
  await r.ops.run({ kind: 'plan', title: `Plan the goal "${oneLine(goal.text, 70)}"`, step: `deciding for ${total} project${total === 1 ? '' : 's'}`, root: true }, (op) => planIn(r, goal, queue, total, op, signal));
}

async function planIn(r: Runner, goal: Goal, queue: Goal['items'], total: number, op: OpHandle, signal: AbortSignal) {
  const progress = () => {
    const left = goal.items.filter((it) => it.state === 'planning').length;
    op.step(`${total - left} of ${total} project${total === 1 ? '' : 's'} decided`);
  };
  const worker = async (i: number) => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const repo = r.repos.find((x) => x.name === item!.repo);
      const upd = (f: (it: Goal['items'][number]) => void) => r.store.mutate(() => f(item!));
      if (!repo) {
        upd((it) => ((it.state = 'error'), (it.reason = 'repo not found')));
        continue;
      }
      try {
        await r.ops.run({ kind: 'plan', title: `Plan the change for ${repo.name}`, project: repo.name, step: 'reading the project' }, async (mine) => {
          const ctx = await repoContext(repo);
          mine.step('asking a model whether this project needs a change');
          const { value: p } = await askJson(
            r,
            `goal plan for ${repo.name}`,
            'You plan code changes for ONE git repository so an autonomous coding agent can carry them out. Reply with a single JSON object only: no prose, no code fence. Inside strings, write line breaks as \\n and quotes as \\".',
            `GOAL from the owner (applies to many repos): "${goal.text}"\n\n${ctx}\n\nDecide if this repo needs a change for the goal. If it already satisfies the goal, or the goal does not make sense for this repo, applies=false.\nReply: {"applies":boolean,"reason":"one sentence","title":"short imperative title","prompt":"precise, self-contained instructions for the coding agent: which files, what to add, how to confirm"}`,
            signal,
            i,
            (text) => extractObject<Plan>(text, ['applies']),
          );
          // A model that writes "false" as a string still means false.
          if ((p.applies !== true && p.applies !== 'true') || !p.prompt) {
            upd((it) => ((it.state = 'skipped'), (it.reason = oneLine(p.reason || 'not needed', 160))));
            return;
          }
          const t = r.add({ repo: repo.name, prompt: `${p.title ?? goal.text}\n\n${p.prompt}`, priority: 2, source: 'goal', key: `goal:${goal.id}:${repo.name}` });
          if (t) r.store.mutate(() => void (t.goal = goal.id));
          upd((it) => {
            it.state = 'task';
            it.reason = oneLine(p.reason, 160);
            if (t) it.taskId = t.id;
          });
        });
      } catch (e) {
        upd((it) => ((it.state = 'error'), (it.reason = oneLine(String((e as Error).message), 160))));
      }
      progress();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(r.cfg.planners, queue.length)) }, (_, i) => worker(i)));
  r.store.mutate(() => void (goal.status = 'active'));
  const n = goal.items.filter((i) => i.state === 'task').length;
  r.log.add('ok', `goal planned: ${n} change(s) across ${goal.items.length} repos — "${oneLine(goal.text, 60)}"`);
}

/** Why a goal skipped a project whose goals switch is off. */
export const GOALS_OFF = 'goals are turned off for this project';

export function createGoal(r: Runner, text: string): Goal {
  if (!text.trim()) throw new Error('say what you want done');
  const reason = r.registry.unavailable();
  if (reason) throw new Error(`cannot plan without a provider: ${reason}`);
  // Projects with goals turned off are listed as skipped, so the goal card says why nothing was planned there.
  const items: Goal['items'] = r.repos.map((x) => (projectOn(r.store.state, x.name, 'goals') ? { repo: x.name, state: 'planning' } : { repo: x.name, state: 'skipped', reason: GOALS_OFF }));
  const goal: Goal = { id: newId(), text: text.trim(), created: now(), status: 'planning', items };
  r.store.mutate((s) => void s.goals.unshift(goal));
  const ac = new AbortController();
  void planGoal(r, goal, ac.signal).catch((e) => {
    r.store.mutate(() => ((goal.status = 'failed'), (goal.error = oneLine(String(e.message), 200))));
    r.log.add('err', `goal planning failed: ${oneLine(String(e.message), 120)}`);
  });
  return goal;
}

// ───────────────────────── chat box: which project is this about ─────────────────────────

/** One short line per project for the router: what it is, read from the default branch. Cached, since it runs on every submit. */
const blurbs = new Map<string, { at: number; text: string }>();
async function repoBlurb(repo: Repo): Promise<string> {
  const hit = blurbs.get(repo.path);
  if (hit && Date.now() - hit.at < 600_000) return hit.text;
  const ref = repo.hasOrigin ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
  let about = '';
  try {
    const pkg = (await gitRaw(repo.path, ['show', `${ref}:package.json`])).stdout;
    about = (JSON.parse(pkg) as { description?: string }).description ?? '';
  } catch { /* no package.json */ }
  if (!about) {
    try {
      const md = (await gitRaw(repo.path, ['show', `${ref}:README.md`])).stdout;
      about = md.split('\n').map((l) => l.trim()).find((l) => l && !/^[#!<[`|-]/.test(l)) ?? '';
    } catch { /* no README */ }
  }
  const text = `${repo.name}${repo.remote ? ` (${repo.remote})` : ''}${repo.ci ? ' [has CI]' : ''}${about ? `: ${oneLine(about, 140)}` : ''}`;
  blurbs.set(repo.path, { at: Date.now(), text });
  return text;
}

export interface Routing {
  repo: string | null;
  all: boolean;
  candidates: string[];
}

/**
 * Work out which project (or all of them) a sentence in the command box is about, by asking a model that is shown every project.
 * `fallback` is the word-matching answer, used when no model can answer so the box never blocks.
 */
export async function routeRequest(r: Runner, text: string, fallback: Routing, signal: AbortSignal): Promise<Routing> {
  const names = r.repos.map((x) => x.name);
  if (!text.trim() || !names.length || r.registry.unavailable()) return fallback;
  try {
    const list = (await Promise.all(r.repos.map(repoBlurb))).map((l) => `- ${l}`).join('\n');
    const { value: p } = await askJson(
      r,
      'route request',
      'You decide which of the owner\'s git projects a request is about. Reply with a single JSON object only: no prose, no code fence.',
      `PROJECTS:\n${list}\n\nREQUEST: "${text.trim().slice(0, 1500)}"\n\nDecide the scope:\n- The request names a project, or clearly describes only one (its topic, tech or purpose) → "repo" is that project's exact name.\n- The request is about every project, or about projects in general ("no project fails CI", "keep dependencies current") → "all":true.\n- It could be one of several → "repo":null and "candidates" lists up to 5 likely names, most likely first.\n- It says nothing that points to any project → "repo":null, "candidates":[].\nReply: {"repo":string|null,"all":boolean,"candidates":["…"]}`,
      signal,
      undefined,
      (t) => extractObject<{ repo?: unknown; all?: unknown; candidates?: unknown }>(t, ['all']),
    );
    const pick = (x: unknown) => names.find((n) => n.toLowerCase() === String(x ?? '').trim().toLowerCase()) ?? null;
    const all = p.all === true || p.all === 'true';
    const candidates = [...new Set((Array.isArray(p.candidates) ? p.candidates : []).map(pick).filter((n): n is string => !!n))];
    const repo = all ? null : pick(p.repo);
    if (repo && !candidates.includes(repo)) candidates.unshift(repo);
    return { repo, all, candidates };
  } catch (e) {
    if (signal.aborted) throw e;
    r.log.add('warn', `could not route "${oneLine(text, 50)}" with a model: ${oneLine(String((e as Error).message), 120)}; used word matching`);
    return fallback;
  }
}

// ───────────────────────── chat box: one project, with questions back ─────────────────────────

export interface IntakeAnswer {
  q: string;
  a: string;
}
export type IntakeResult = { questions: string[] } | { id: string; title: string; asked: boolean };
interface Intake {
  ready: boolean | string;
  questions?: unknown;
  title?: string;
  prompt?: string;
}

/**
 * Queue work for ONE project from a sentence. The model reads the project first and, when the request leaves something
 * only the owner can decide, asks up to three short questions instead of guessing (once: after answers, or with `skip`,
 * the task is queued). When no model can answer, the request is queued as written, so the box never blocks work.
 */
export async function intakeTask(r: Runner, o: { repo: string; text: string; answers?: IntakeAnswer[]; skip?: boolean }, signal: AbortSignal): Promise<IntakeResult> {
  if (!o.text.trim() || !r.repos.some((x) => x.name === o.repo) || o.skip || r.registry.unavailable()) return intakeIn(r, o, signal);
  return r.ops.run({ kind: 'plan', title: `Prepare a new task: "${oneLine(o.text, 60)}"`, project: o.repo, step: 'reading the project and asking a model', root: true }, () => intakeIn(r, o, signal));
}

async function intakeIn(r: Runner, o: { repo: string; text: string; answers?: IntakeAnswer[]; skip?: boolean }, signal: AbortSignal): Promise<IntakeResult> {
  const text = o.text.trim();
  if (!text) throw new Error('say what you want done');
  const repo = r.repos.find((x) => x.name === o.repo);
  if (!repo) throw new Error(`unknown project "${o.repo}"`);
  const answers = (o.answers ?? []).filter((x) => x.a?.trim()).map((x) => ({ q: oneLine(String(x.q), 200), a: oneLine(String(x.a), 600) }));
  const asked = answers.length > 0;
  const qa = answers.map((x) => `Q: ${x.q}\nA: ${x.a}`).join('\n');
  const queue = (title: string, prompt: string): IntakeResult => {
    const t = r.add({ repo: repo.name, prompt: `${title}\n\n${prompt}`, priority: 2, source: 'manual' });
    if (!t) throw new Error('that task already exists');
    return { id: t.id, title: t.title, asked };
  };
  const asWritten = () => queue(oneLine(text.split('\n')[0]!, 90), `${text}${qa ? `\n\nThe owner's answers to follow-up questions:\n${qa}` : ''}`);
  if (o.skip || r.registry.unavailable()) return asWritten();
  try {
    const { value: p } = await askJson(
      r,
      `intake for ${repo.name}`,
      'You take a request from the owner of ONE git repository and prepare it for an autonomous coding agent that cannot ask anything while it works. Reply with a single JSON object only: no prose, no code fence. Inside strings, write line breaks as \\n and quotes as \\".',
      `REQUEST: "${text}"\n${qa ? `\nThe owner already answered:\n${qa}\n` : ''}\n${await repoContext(repo)}\n\n${asked ? 'Ready is true now: write the task.' : 'If the request is clear enough to act on, ready=true. Ask only when a wrong guess would waste the work (which of several things is meant, a choice only the owner can make): 1 to 3 short questions, each answerable in a sentence, never about things the repo itself shows. Do not ask for permission or confirmation.'}\nReply: {"ready":boolean,"questions":["…"],"title":"short imperative title","prompt":"precise, self-contained instructions for the coding agent: which files, what to change, how to confirm"}`,
      signal,
      undefined,
      (t) => extractObject<Intake>(t, ['ready']),
    );
    const qs = Array.isArray(p.questions) ? p.questions.map((x) => oneLine(String(x), 240)).filter(Boolean).slice(0, 3) : [];
    if (!asked && (p.ready === false || p.ready === 'false') && qs.length) return { questions: qs };
    if (!p.prompt?.trim()) return asWritten();
    return queue(oneLine(p.title?.trim() || text.split('\n')[0]!, 90), p.prompt);
  } catch (e) {
    if (signal.aborted) throw e;
    r.log.add('warn', `could not prepare "${oneLine(text, 50)}" for ${repo.name}: ${oneLine(String((e as Error).message), 120)}; queued it as written`);
    return asWritten();
  }
}

// ───────────────────────── scouts: find → debate → pick ─────────────────────────

// Scouts think like the people who use the project, not like its janitors: features, flow, quality of life.
const PERSONAS = [
  { name: 'Product thinker', focus: 'new or better functionality: a capability users would want next, a feature that is half there, a workflow the project could support but does not.' },
  { name: 'UX designer', focus: 'the user experience: confusing screens or output, missing feedback, unclear errors, extra steps, things that look or feel broken to a user.' },
  { name: 'Power user', focus: 'quality of life for someone using this every day: shortcuts, sensible defaults, remembering choices, less waiting and fewer clicks, small delights.' },
];

/** Said to every scout and reviewer: the kind of idea wanted. */
const WANTED = 'Only propose changes a person using this project would notice and care about: functionality, user experience, quality of life. Do not propose housekeeping (.gitignore, linting, formatting, comments, docs or README edits, tests on their own, refactors, dependency bumps, CI, logging, types, config files). Each idea must say what the user will be able to do or see afterwards. Every idea must be doable entirely by an AI coding agent working alone in the repo: never propose anything that needs a person (reviews by native speakers or experts, user testing, visual checks by eye, manual QA, design sign-off, contacting anyone, creating accounts or content only a human can make).';

/** Ideas that need a person to carry out. Rejected without a debate: autobots only does what an agent can finish alone. */
export function humanIdea(text: string): string | null {
  const t = text.toLowerCase();
  const m = /\b(native speakers?|human (review|translators?|testers?)|user (testing|interviews?|research|feedback sessions?)|usability (test|study)\w*|manual(ly)? (qa|test\w*|review\w*|verif\w*|check\w*)|visually (verify|check|inspect|confirm)\w*|by eye|survey (users|customers)|ask (users|the team|stakeholders)|stakeholders?|design (review|sign-?off)|hire|contact (the|a|an)\b|have (someone|a person|a human))\b/.exec(t);
  return m ? `it needs a person ("${m[0]}"), and autobots only takes on work an agent can finish alone` : null;
}

/** Housekeeping ideas nobody using the project would notice. Rejected without a debate. */
export function choreIdea(text: string): string | null {
  const t = text.toLowerCase();
  const chore = /\.gitignore|\bgitignore\b|\beditorconfig\b|\b(lint|linter|linting|eslint|prettier|formatting|reformat)\b|\b(readme|changelog|license|docstrings?|jsdoc|comments?)\b|\b(unit tests?|test coverage|add(ing)? tests?)\b|\b(refactor\w*|dead code|unused (code|imports?|variables?))\b|\b(bump|upgrade|update)\b[^.\n]{0,30}\b(dependenc\w*|packages?|versions?)\b|\b(ci|github actions?|workflow file)\b|\b(type annotations?|typings|strict mode)\b/;
  const m = chore.exec(t.split('\n')[0] ?? '');
  return m ? `it is housekeeping ("${m[0]}"), not something a user would notice` : null;
}

/** Said to every scout and reviewer: kinds of change that are never worth their risk here. */
const NEVER = 'Never propose renaming, moving or deleting existing files or folders (even to "fix" spaces or casing), restructuring or reorganising the project, mass reformatting, major dependency upgrades, or changes to build, CI or deploy setup. Those break paths, imports, links and other people\'s setups for little gain.';

/** Ideas that rename, move or delete existing files or folders. Rejected without a debate, whatever the scores say. */
export function riskyIdea(text: string): string | null {
  const t = text.toLowerCase();
  const thing = String.raw`(file|folder|director(y|ies)|dir|path|module|package|project|repo)s?`;
  if (new RegExp(String.raw`\b(rename|renaming|renamed|move|moving|relocat\w*|restructur\w*|reorganis\w*|reorganiz\w*)\b[^.\n]{0,80}\b${thing}\b`).test(t) || new RegExp(String.raw`\b${thing}\b[^.\n]{0,40}\b(rename|renaming|move|moving)\b`).test(t)) return 'it renames or moves existing files or folders, which can break references';
  if (new RegExp(String.raw`\b(delete|deleting|remove|removing)\b[^.\n]{0,40}\b(folder|director(y|ies))\b`).test(t)) return 'it deletes folders';
  return null;
}

// Words that say nothing about what an idea is ("Add a …", "Let users …"), ignored when comparing titles.
const FILLER = new Set('a an the to for of in on at by and or with from into your their its this that it be is are can add make show let allow enable support new better users user people player players'.split(' '));
const titleWords = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((w) => w && !FILLER.has(w))
      .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)),
  );

/**
 * The idea you vetoed that `title` repeats, if any: the same title, or nearly the same words
 * ("Add an undo keyboard shortcut" repeats a vetoed "Undo shortcut"). Scouts' proposals that repeat a veto are refused.
 */
export function vetoedMatch(title: string, vetoed: readonly Pick<Idea, 'title'>[]): Pick<Idea, 'title'> | undefined {
  const a = titleWords(title);
  return vetoed.find((v) => {
    const b = titleWords(v.title);
    if (!a.size || !b.size) return title.trim().toLowerCase() === v.title.trim().toLowerCase();
    const both = [...a].filter((w) => b.has(w)).length;
    const small = Math.min(a.size, b.size);
    // Nearly the same words, or every word of a two-word-or-longer title found in the other.
    return both / (a.size + b.size - both) >= 0.6 || (small >= 2 && both === small);
  });
}

/** Ideas you vetoed for one project, newest first. */
export const vetoedIdeas = (ideas: readonly Idea[], repo: string) => ideas.filter((i) => i.repo === repo && i.vetoed).sort((a, b) => b.vetoed!.at - a.vetoed!.at);

/** Score and accept an idea from its reviews: value counts, risk counts more, and any reviewer seeing real risk vetoes it. */
export function judge(reviews: Pick<Opinion, 'value' | 'risk' | 'effort'>[]): { score: number; ok: boolean } {
  const v = reviews.filter((o) => o.value !== undefined);
  if (v.length < 2) return { score: 0, ok: false };
  const avg = (k: 'value' | 'risk' | 'effort') => v.reduce((a, o) => a + (o[k] ?? 0), 0) / v.length;
  const maxRisk = Math.max(...v.map((o) => o.risk ?? 10));
  const score = Math.round((avg('value') - 1.2 * avg('risk') - 0.3 * avg('effort')) * 10) / 10;
  return { score, ok: score >= 2.5 && avg('value') >= 6 && avg('risk') <= 3 && maxRisk <= 5 && avg('effort') <= 7 };
}

interface Proposal {
  title: string;
  prompt: string;
  why?: string;
}
interface Review {
  i: number;
  value: number;
  risk: number;
  effort: number;
  comment: string;
}

/**
 * Whether scouts may generate ideas for a project: not turned off in the config file (`repos.<name>.scout: false`)
 * nor with its "Generate ideas" switch on the Projects tab.
 */
export function scoutable(r: Runner, name: string): boolean {
  return r.cfg.repos?.[name]?.scout !== false && projectOn(r.store.state, name, 'ideas');
}

/** What one scout persona is doing right now, for the dashboard. */
export interface ScoutAgentLive {
  name: string;
  state: 'idle' | 'working' | 'done' | 'failed';
  doing: string;
  since: number;
  provider?: string;
}
export interface ScoutLive {
  /** Repo being scouted, or null when idle. */
  repo: string | null;
  stage: 'idle' | 'reading' | 'proposing' | 'reviewing' | 'picking';
  since: number;
  /** Why no pass is running, when idle. */
  waiting?: string;
  agents: ScoutAgentLive[];
}

export class Council {
  private busy = false;
  private lastRun = 0;
  private cur: { repo: string; stage: ScoutLive['stage']; since: number } | null = null;
  private agents = new Map<string, ScoutAgentLive>(PERSONAS.map((p) => [p.name, { name: p.name, state: 'idle', doing: 'waiting for the next pass', since: now() }]));
  private set(name: string, state: ScoutAgentLive['state'], doing: string, provider?: string) {
    this.agents.set(name, { name, state, doing, since: now(), ...(provider ? { provider } : {}) });
  }
  private stage(repo: string, stage: ScoutLive['stage'], step?: string) {
    this.cur = { repo, stage, since: now() };
    if (step) this.op?.step(step);
  }
  /** The scouting pass running now, listed on the Activity page. */
  private op?: OpHandle;

  /** Live view of the scouts: what each persona is doing, or why none is running. */
  live(): ScoutLive {
    const agents = [...this.agents.values()];
    if (this.cur) return { repo: this.cur.repo, stage: this.cur.stage, since: this.cur.since, agents };
    return { repo: null, stage: 'idle', since: this.lastRun, waiting: this.waiting(), agents };
  }

  /** The reason maybe() would not start a pass right now, in plain words. */
  private waiting(): string {
    const { r } = this;
    const sc = r.cfg.scout;
    if (!r.store.state.scouting) return 'Scouts are paused.';
    if (r.store.state.paused) return 'All work is paused.';
    if (r.registry.unavailable()) return 'Waiting for a working model provider.';
    const day = now() - 86_400_000;
    if (r.store.state.tasks.filter((t) => t.source === 'scout' && t.created > day).length >= sc.maxPerDay) return `Daily limit reached (${sc.maxPerDay} scout tasks in 24 hours).`;
    const gap = this.lastRun + sc.gapMin * 60_000 - now();
    if (gap > 0) return `Resting; next pass in about ${Math.ceil(gap / 60_000)} min.`;
    const open = (name: string) => r.store.state.tasks.some((t) => t.repo === name && ['queued', 'running', 'inbox'].includes(t.status) && t.source === 'scout');
    const eligible = r.repos.filter((x) => scoutable(r, x.name) && !open(x.name));
    if (!eligible.length) return r.repos.some((x) => scoutable(r, x.name)) ? 'Every project already has an open scout task.' : 'Idea generation is turned off for every project.';
    const next = Math.min(...eligible.map((x) => (r.store.state.scoutedAt[x.name] ?? 0) + sc.repoHours * 3_600_000));
    if (next > now()) return `Every project was scouted recently; next one due in about ${Math.ceil((next - now()) / 60_000)} min.`;
    return 'Starting shortly.';
  }
  private r: Runner;
  constructor(r: Runner) {
    this.r = r;
  }

  /** Called every tick. Cheap when there is nothing to do. */
  maybe() {
    const { r } = this;
    const sc = r.cfg.scout;
    if (this.busy || !r.store.state.scouting || r.store.state.paused) return;
    if (now() - this.lastRun < sc.gapMin * 60_000) return;
    if (r.registry.unavailable()) return;
    const day = now() - 86_400_000;
    if (r.store.state.tasks.filter((t) => t.source === 'scout' && t.created > day).length >= sc.maxPerDay) return;
    const open = (name: string) => r.store.state.tasks.some((t) => t.repo === name && ['queued', 'running', 'inbox'].includes(t.status) && t.source === 'scout');
    const candidates = r.repos
      .filter((x) => scoutable(r, x.name) && !open(x.name) && now() - (r.store.state.scoutedAt[x.name] ?? 0) > sc.repoHours * 3_600_000)
      // Your order first (higher projects get scouted first), then the one scouted longest ago.
      .sort((a, b) => repoRank(r.store.state.repoOrder, a.name) - repoRank(r.store.state.repoOrder, b.name) || (r.store.state.scoutedAt[a.name] ?? 0) - (r.store.state.scoutedAt[b.name] ?? 0));
    const repo = candidates[0];
    if (!repo) return;
    this.busy = true;
    this.lastRun = now();
    void this.scout(repo)
      .catch((e) => r.log.add('warn', `scouting ${repo.name} failed: ${oneLine(String(e.message), 120)}`))
      .finally(() => {
        r.store.mutate((s) => void (s.scoutedAt[repo.name] = now()));
        this.busy = false;
        this.cur = null;
      });
  }

  async scout(repo: Repo, signal = new AbortController().signal): Promise<Idea | null> {
    if (!scoutable(this.r, repo.name)) return null;
    return this.r.ops.run({ kind: 'scout', title: 'Scout for ideas', project: repo.name, step: 'reading the project', detail: `${PERSONAS.length} scouts`, root: true }, async (op) => {
      this.op = op;
      try {
        return await this.scoutIn(repo, signal);
      } finally {
        this.op = undefined;
      }
    });
  }

  private async scoutIn(repo: Repo, signal: AbortSignal): Promise<Idea | null> {
    const { r } = this;
    r.log.add('info', `scouts are reading ${repo.name}`);
    this.stage(repo.name, 'reading', 'reading the project');
    for (const pe of PERSONAS) this.set(pe.name, 'working', `reading ${repo.name}`);
    const ctx = await repoContext(repo);
    this.stage(repo.name, 'proposing', `${PERSONAS.length} scouts are proposing ideas`);
    const known = [...r.store.state.ideas.filter((i) => i.repo === repo.name && !i.vetoed).map((i) => i.title), ...r.store.state.tasks.filter((t) => t.repo === repo.name).map((t) => t.title)].slice(-25);
    // Your vetoes are listed in full, apart from `known`, so they are never cut off by its limit.
    const vetoes = () => vetoedIdeas(r.store.state.ideas, repo.name);
    const vetoNote = vetoes().length ? `\n\nVetoed by the project's owner. Never propose these again, nor anything close to them: ${vetoes().slice(0, 60).map((i) => i.title).join(' | ')}` : '';

    // 1. propose. Each persona's ideas are saved as soon as it replies, so the Ideas list matches
    // the "proposed N ideas" status instead of staying empty until the slowest persona is done.
    const ideas: Idea[] = [];
    await Promise.all(
      PERSONAS.map(async (pe, i) => {
        const looking = `looking for ${pe.name === 'UX designer' ? 'user experience' : pe.name === 'Power user' ? 'quality-of-life' : 'feature'} ideas`;
        this.set(pe.name, 'working', `${looking} in ${repo.name}`);
        try {
          const { value: proposals, provider } = await r.ops.run({ kind: 'scout', title: `${pe.name} proposes ideas`, step: looking }, () => askJson(
            r,
            `${pe.name} ideas for ${repo.name}`,
            `You are the "${pe.name}" on a team that improves software repos. You look for ${pe.focus} ${WANTED} Propose only changes a coding agent can finish in one sitting and that are safe. ${NEVER} Proposing nothing is a good answer. Reply with JSON only.`,
            `${ctx}\n\nAlready done or proposed (do not repeat): ${known.join(' | ') || 'none'}${vetoNote}\n\nReply: {"ideas":[{"title":"short imperative, in the user's terms","prompt":"precise instructions for the coding agent","why":"one sentence: what the user gains"}]} with at most 2 ideas. {"ideas":[]} if nothing is clearly worth doing.`,
            signal,
            i,
            (text) => extractList<Proposal>(text, 'ideas'),
          ));
          const mine: Idea[] = proposals
            .slice(0, 2)
            .filter((p) => p.title && p.prompt)
            .map((p) => ({
              id: newId(),
              repo: repo.name,
              title: oneLine(p.title, 90),
              prompt: p.prompt,
              proposedBy: pe.name,
              created: now(),
              status: 'debating',
              opinions: [{ agent: pe.name, provider: '', text: p.why ?? 'proposed' }],
            }));
          // Some ideas are refused outright, before anyone spends a review on them.
          for (const idea of mine) {
            const repeat = vetoedMatch(idea.title, vetoes());
            const why = (repeat ? `it repeats "${repeat.title}", which you vetoed` : null) ?? riskyIdea(`${idea.title}\n${idea.prompt}`) ?? humanIdea(`${idea.title}\n${idea.prompt}`) ?? choreIdea(idea.title);
            if (!why) continue;
            idea.status = 'rejected';
            idea.opinions.push({ agent: repeat ? 'Your veto' : 'Safety rule', provider: '', text: `Rejected: ${why}.` });
          }
          ideas.push(...mine);
          if (mine.length) r.store.mutate((s) => void s.ideas.unshift(...mine));
          const n = mine.length;
          this.set(pe.name, 'done', n ? `proposed ${n} idea${n > 1 ? 's' : ''} for ${repo.name}` : `found nothing worth doing in ${repo.name}`, provider);
        } catch (e) {
          this.set(pe.name, 'failed', `could not propose for ${repo.name}: ${oneLine(String((e as Error).message), 80)}`);
          r.log.add('warn', `${pe.name} could not propose: ${oneLine(String((e as Error).message), 100)}`);
        }
      }),
    );
    if (!ideas.length) {
      r.log.add('info', `scouts found nothing worth doing in ${repo.name}`);
      return null;
    }
    const live = ideas.filter((i) => i.status === 'debating');
    if (!live.length) {
      r.log.add('info', `scouts' ideas for ${repo.name} were all refused by the safety rules`);
      return null;
    }

    // 2. debate: every persona scores every idea it did not write
    this.stage(repo.name, 'reviewing', `${PERSONAS.length} scouts are reviewing ${live.length} idea${live.length === 1 ? '' : 's'}`);
    const listing = live.map((x, i) => `#${i}: ${x.title}\n${oneLine(x.prompt, 400)}`).join('\n\n');
    await Promise.all(
      PERSONAS.map(async (pe, pi) => {
        const mine = live.filter((x) => x.proposedBy !== pe.name).length;
        this.set(pe.name, 'working', `reviewing ${mine} proposal${mine === 1 ? '' : 's'} for ${repo.name}`);
        try {
          const { value: reviews, provider } = await r.ops.run({ kind: 'scout', title: `${pe.name} reviews ideas`, step: `scoring ${mine} proposal${mine === 1 ? '' : 's'}` }, () => askJson(
            r,
            `${pe.name} review for ${repo.name}`,
            `You are the "${pe.name}" reviewing proposed changes to a repo. Be skeptical and honest: a bad change that ships is worse than no change. Risk means anything that could break: renamed or moved paths, imports, links, scripts, other people's setups. Score a rename, move or restructure of existing files at risk 8 or more. Score anything an AI agent cannot finish alone (it needs native speakers, user testing, manual or visual checks) at value 1. Value means what a person using the project gains: score housekeeping a user would never notice at value 2 or less. ${WANTED} ${NEVER} Reply with JSON only.`,
            `${ctx}\n\nProposals:\n${listing}\n\nScore each 1-10: value (benefit), risk (chance it breaks something), effort (size). Reply: [{"i":0,"value":7,"risk":2,"effort":3,"comment":"one sentence"}]`,
            signal,
            pi + 1,
            (text) => extractList<Review>(text, 'reviews'),
          ));
          for (const rv of reviews) {
            const idea = live[Number(rv.i)];
            if (!idea || idea.proposedBy === pe.name) continue;
            const op: Opinion = { agent: pe.name, provider, text: oneLine(rv.comment ?? '', 200), value: clamp(rv.value), risk: clamp(rv.risk), effort: clamp(rv.effort) };
            r.store.mutate(() => void idea.opinions.push(op));
          }
          this.set(pe.name, 'done', `reviewed proposals for ${repo.name}`, provider);
        } catch (e) {
          this.set(pe.name, 'failed', `could not review for ${repo.name}: ${oneLine(String((e as Error).message), 80)}`);
          r.log.add('warn', `${pe.name} could not review: ${oneLine(String((e as Error).message), 100)}`);
        }
      }),
    );

    this.stage(repo.name, 'picking', 'picking the best idea');
    // 3. pick: reward value, punish risk harder than effort; refuse anything risky
    let best: Idea | null = null;
    for (const idea of live) {
      const { score, ok } = judge(idea.opinions);
      if (idea.opinions.some((o) => o.value !== undefined)) idea.score = score;
      idea.status = ok ? 'debating' : 'rejected';
      // Vetoed during the debate: it keeps its score but can never be picked.
      if (ok && !idea.vetoed && (!best || score > (best.score ?? 0))) best = idea;
    }
    r.store.mutate(() => {
      for (const i of ideas) if (i.status === 'debating' && i !== best) i.status = 'rejected';
    });
    if (!best) {
      r.log.add('info', `scouts debated ${ideas.length} idea(s) for ${repo.name}; none was good enough`);
      return null;
    }
    if (!scoutable(r, repo.name)) {
      // Turned off while the scouts were debating: queue nothing, and close the debate.
      r.store.mutate(() => {
        for (const i of ideas) if (i.status === 'debating') i.status = 'rejected';
      });
      r.log.add('info', `idea generation was turned off for ${repo.name} during the pass; nothing was queued`);
      return null;
    }
    const picked = best;
    const t = r.add({ repo: repo.name, prompt: `${picked.title}\n\n${picked.prompt}`, priority: 3, source: 'scout', key: `scout:${picked.id}`, status: r.cfg.scout.autoQueue ? 'queued' : 'inbox' });
    r.store.mutate(() => {
      picked.status = 'picked';
      if (t) {
        picked.taskId = t.id;
        t.ideaId = picked.id;
      }
    });
    r.log.add('ok', `scouts picked "${picked.title}" for ${repo.name} (score ${picked.score})`, t?.id);
    return picked;
  }
}

const clamp = (n: unknown) => Math.max(1, Math.min(10, Number(n) || 5));
