import { gitRaw } from './git.ts';
import type { Runner } from './runner.ts';
import type { Goal, Idea, Opinion, Repo } from './types.ts';
import { newId, now, oneLine, tail } from './util.ts';

/** Plain-text completion with failover. `prefer` rotates which provider answers first. */
async function ask(r: Runner, system: string, user: string, signal: AbortSignal, prefer?: number): Promise<{ text: string; provider: string }> {
  const { message, provider } = await r.registry.chat([{ role: 'system', content: system }, { role: 'user', content: user }], [], signal, undefined, prefer);
  return { text: message.content ?? '', provider };
}

/** First JSON value in a model reply (models wrap JSON in prose and code fences). */
export function extractJson<T>(text: string): T {
  const t = text.replace(/```(?:json)?/g, '');
  const start = t.search(/[[{]/);
  if (start < 0) throw new Error('no JSON in reply');
  const open = t[start]!;
  const close = open === '{' ? '}' : ']';
  for (let end = t.lastIndexOf(close); end > start; end = t.lastIndexOf(close, end - 1)) {
    try {
      return JSON.parse(t.slice(start, end + 1)) as T;
    } catch {
      /* shrink */
    }
  }
  throw new Error('reply JSON did not parse');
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
  applies: boolean;
  reason: string;
  title?: string;
  prompt?: string;
}

/** Fan a goal out across every repo. One small, parallel LLM judgement per repo; the result is a task tree. */
export async function planGoal(r: Runner, goal: Goal, signal: AbortSignal) {
  const queue = [...goal.items];
  const worker = async (i: number) => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const repo = r.repos.find((x) => x.name === item!.repo);
      const upd = (f: (it: Goal['items'][number]) => void) => r.store.mutate(() => f(item!));
      if (!repo) {
        upd((it) => ((it.state = 'error'), (it.reason = 'repo not found')));
        continue;
      }
      try {
        const { text } = await ask(
          r,
          'You plan code changes for ONE git repository so an autonomous coding agent can carry them out. Reply with a single JSON object only.',
          `GOAL from the owner (applies to many repos): "${goal.text}"\n\n${await repoContext(repo)}\n\nDecide if this repo needs a change for the goal. If it already satisfies the goal, or the goal does not make sense for this repo, applies=false.\nReply: {"applies":boolean,"reason":"one sentence","title":"short imperative title","prompt":"precise, self-contained instructions for the coding agent: which files, what to add, how to confirm"}`,
          signal,
          i,
        );
        const p = extractJson<Plan>(text);
        if (!p.applies || !p.prompt) {
          upd((it) => ((it.state = 'skipped'), (it.reason = oneLine(p.reason || 'not needed', 160))));
          continue;
        }
        const t = r.add({ repo: repo.name, prompt: `${p.title ?? goal.text}\n\n${p.prompt}`, priority: 2, source: 'goal', key: `goal:${goal.id}:${repo.name}` });
        if (t) r.store.mutate(() => void (t.goal = goal.id));
        upd((it) => {
          it.state = 'task';
          it.reason = oneLine(p.reason, 160);
          if (t) it.taskId = t.id;
        });
      } catch (e) {
        upd((it) => ((it.state = 'error'), (it.reason = oneLine(String((e as Error).message), 160))));
      }
    }
  };
  await Promise.all([worker(0), worker(1), worker(2)]);
  r.store.mutate(() => void (goal.status = 'active'));
  const n = goal.items.filter((i) => i.state === 'task').length;
  r.log.add('ok', `goal planned: ${n} change(s) across ${goal.items.length} repos — "${oneLine(goal.text, 60)}"`);
}

export function createGoal(r: Runner, text: string): Goal {
  if (!text.trim()) throw new Error('say what you want done');
  const reason = r.registry.unavailable();
  if (reason) throw new Error(`cannot plan without a provider: ${reason}`);
  const goal: Goal = { id: newId(), text: text.trim(), created: now(), status: 'planning', items: r.repos.map((x) => ({ repo: x.name, state: 'planning' as const })) };
  r.store.mutate((s) => void s.goals.unshift(goal));
  const ac = new AbortController();
  void planGoal(r, goal, ac.signal).catch((e) => {
    r.store.mutate(() => ((goal.status = 'failed'), (goal.error = oneLine(String(e.message), 200))));
    r.log.add('err', `goal planning failed: ${oneLine(String(e.message), 120)}`);
  });
  return goal;
}

// ───────────────────────── scouts: find → debate → pick ─────────────────────────

const PERSONAS = [
  { name: 'Bug hunter', focus: 'real defects: crashes, wrong results, unhandled errors, race conditions, security holes.' },
  { name: 'Maintainer', focus: 'missing or weak tests, broken or absent docs, outdated dependencies, dead code, slow DX.' },
  { name: 'Product thinker', focus: 'small, concrete improvements a user of this project would notice.' },
];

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
  private stage(repo: string, stage: ScoutLive['stage']) {
    this.cur = { repo, stage, since: now() };
  }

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
    const eligible = r.repos.filter((x) => r.cfg.repos[x.name]?.scout !== false && !open(x.name));
    if (!eligible.length) return 'Every project already has an open scout task.';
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
      .filter((x) => r.cfg.repos[x.name]?.scout !== false && !open(x.name) && now() - (r.store.state.scoutedAt[x.name] ?? 0) > sc.repoHours * 3_600_000)
      .sort((a, b) => (r.store.state.scoutedAt[a.name] ?? 0) - (r.store.state.scoutedAt[b.name] ?? 0));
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
    const { r } = this;
    r.log.add('info', `scouts are reading ${repo.name}`);
    this.stage(repo.name, 'reading');
    for (const pe of PERSONAS) this.set(pe.name, 'working', `reading ${repo.name}`);
    const ctx = await repoContext(repo);
    this.stage(repo.name, 'proposing');
    const known = [...r.store.state.ideas.filter((i) => i.repo === repo.name).map((i) => i.title), ...r.store.state.tasks.filter((t) => t.repo === repo.name).map((t) => t.title)].slice(-25);

    // 1. propose
    const proposals: { by: number; p: Proposal }[] = [];
    await Promise.all(
      PERSONAS.map(async (pe, i) => {
        this.set(pe.name, 'working', `looking for ${pe.name === 'Bug hunter' ? 'bugs' : pe.name === 'Maintainer' ? 'upkeep work' : 'improvements'} in ${repo.name}`);
        try {
          const { text, provider } = await ask(
            r,
            `You are the "${pe.name}" on a team that improves software repos. You look for ${pe.focus} Propose only changes a coding agent can finish in one sitting, that are safe, small and verifiable. Reply with JSON only.`,
            `${ctx}\n\nAlready done or proposed (do not repeat): ${known.join(' | ') || 'none'}\n\nReply: {"ideas":[{"title":"short imperative","prompt":"precise instructions for the coding agent","why":"one sentence"}]} with at most 2 ideas. {"ideas":[]} if nothing is clearly worth doing.`,
            signal,
            i,
          );
          let n = 0;
          for (const p of extractJson<{ ideas: Proposal[] }>(text).ideas.slice(0, 2)) if (p.title && p.prompt) (proposals.push({ by: i, p }), n++);
          this.set(pe.name, 'done', n ? `proposed ${n} idea${n > 1 ? 's' : ''} for ${repo.name}` : `found nothing worth doing in ${repo.name}`, provider);
        } catch (e) {
          this.set(pe.name, 'failed', `could not propose for ${repo.name}: ${oneLine(String((e as Error).message), 80)}`);
          r.log.add('warn', `${pe.name} could not propose: ${oneLine(String((e as Error).message), 100)}`);
        }
      }),
    );
    if (!proposals.length) {
      r.log.add('info', `scouts found nothing worth doing in ${repo.name}`);
      return null;
    }
    const ideas: Idea[] = proposals.map(({ by, p }) => ({
      id: newId(),
      repo: repo.name,
      title: oneLine(p.title, 90),
      prompt: p.prompt,
      proposedBy: PERSONAS[by]!.name,
      created: now(),
      status: 'debating',
      opinions: [{ agent: PERSONAS[by]!.name, provider: '', text: p.why ?? 'proposed', }],
    }));
    r.store.mutate((s) => void s.ideas.unshift(...ideas));

    // 2. debate: every persona scores every idea it did not write
    this.stage(repo.name, 'reviewing');
    const listing = ideas.map((x, i) => `#${i}: ${x.title}\n${oneLine(x.prompt, 400)}`).join('\n\n');
    await Promise.all(
      PERSONAS.map(async (pe, pi) => {
        const mine = ideas.filter((x) => x.proposedBy !== pe.name).length;
        this.set(pe.name, 'working', `reviewing ${mine} proposal${mine === 1 ? '' : 's'} for ${repo.name}`);
        try {
          const { text, provider } = await ask(
            r,
            `You are the "${pe.name}" reviewing proposed changes to a repo. Be skeptical and honest: a bad change that ships is worse than no change. Reply with JSON only.`,
            `${ctx}\n\nProposals:\n${listing}\n\nScore each 1-10: value (benefit), risk (chance it breaks something), effort (size). Reply: [{"i":0,"value":7,"risk":2,"effort":3,"comment":"one sentence"}]`,
            signal,
            pi + 1,
          );
          for (const rv of extractJson<Review[]>(text)) {
            const idea = ideas[rv.i];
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

    this.stage(repo.name, 'picking');
    // 3. pick: reward value, punish risk harder than effort; refuse anything risky
    let best: Idea | null = null;
    for (const idea of ideas) {
      const v = idea.opinions.filter((o) => o.value !== undefined);
      if (v.length < 2) {
        idea.status = 'rejected';
        continue;
      }
      const avg = (k: 'value' | 'risk' | 'effort') => v.reduce((a, o) => a + (o[k] ?? 0), 0) / v.length;
      idea.score = Math.round((avg('value') - 0.7 * avg('risk') - 0.3 * avg('effort')) * 10) / 10;
      const ok = idea.score >= 2.5 && avg('risk') <= 5 && avg('effort') <= 7;
      idea.status = ok ? 'debating' : 'rejected';
      if (ok && (!best || idea.score > (best.score ?? 0))) best = idea;
    }
    r.store.mutate(() => {
      for (const i of ideas) if (i.status === 'debating' && i !== best) i.status = 'rejected';
    });
    if (!best) {
      r.log.add('info', `scouts debated ${ideas.length} idea(s) for ${repo.name}; none was good enough`);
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
