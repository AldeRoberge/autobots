// Handoff files: the notes agents leave in `handoffs/` so another agent can pick up a task.
//
// Every handoff lives in one of three folders, and the folder is its status:
//   handoffs/pending/  ready to be worked on; nobody holds it
//   handoffs/working/  claimed by one agent, which refreshes `keepalive:` while it works
//   handoffs/done/     finished
// Each file starts with a small front matter block that repeats the status and, while working, names the owner:
//   ---
//   status: working
//   owner: claude/project-thread-p8c1sy
//   claimed: 2026-12-03T04:15:00Z
//   keepalive: 2026-12-03T04:30:00Z
//   ---
// A working handoff whose keepalive is older than STALE_MINUTES is stale: its agent is presumed gone and anyone may
// claim it. `npm run handoff -- help` drives all of this; handoffs/README.md is the human-facing version.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export const STATUSES = ['pending', 'working', 'done'] as const;
export type Status = (typeof STATUSES)[number];
/** Minutes without a keepalive after which a working claim may be taken over. */
export const STALE_MINUTES = 30;
const NAME = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const NOT_HANDOFFS = new Set(['README.md', 'LOG.md', 'MEMORY.md', 'OPEN.md', 'TEMPLATE.md']);

export interface Handoff {
  status: Status;
  file: string;
  path: string;
  title: string;
  meta: Record<string, string>;
  checked: number;
  boxes: number;
  /** Minutes since the last keepalive (working only). */
  idle?: number;
  stale: boolean;
}

export class HandoffError extends Error {}

// ---- front matter --------------------------------------------------------------------------------

export function parse(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*?)\s*$/.exec(line);
    if (kv?.[1]) meta[kv[1]] = kv[2] ?? '';
  }
  return { meta, body: text.slice(m[0].length) };
}

const ORDER = ['status', 'owner', 'claimed', 'keepalive', 'completed'];

export function format(meta: Record<string, string | undefined>, body: string): string {
  const keys = Object.keys(meta).filter((k) => meta[k] !== undefined && meta[k] !== '');
  keys.sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  return `---\n${keys.map((k) => `${k}: ${meta[k]}`).join('\n')}\n---\n\n${body.replace(/^\s*\n/, '')}`;
}

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

// ---- reading ------------------------------------------------------------------------------------

function read(root: string, status: Status, file: string, now: Date): Handoff {
  const path = join(root, status, file);
  const { meta, body } = parse(readFileSync(path, 'utf8'));
  const title = /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? file;
  const checked = (body.match(/^\s*[-*] \[[xX]\]/gm) ?? []).length;
  const boxes = checked + (body.match(/^\s*[-*] \[ \]/gm) ?? []).length;
  let idle: number | undefined;
  if (status === 'working') {
    const t = Date.parse(meta.keepalive ?? '');
    idle = Number.isNaN(t) ? Infinity : Math.max(0, Math.floor((now.getTime() - t) / 60_000));
  }
  return { status, file, path, title, meta, checked, boxes, idle, stale: idle !== undefined && idle >= STALE_MINUTES };
}

export function list(root: string, now = new Date()): Handoff[] {
  const out: Handoff[] = [];
  for (const status of STATUSES) {
    const dir = join(root, status);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) if (f.endsWith('.md')) out.push(read(root, status, f, now));
  }
  return out;
}

/** Finds one handoff by file name, with or without `.md`, or by a unique part of it. */
export function find(root: string, name: string, now = new Date()): Handoff {
  const all = list(root, now);
  const want = basename(name).replace(/\.md$/, '');
  const exact = all.filter((h) => h.file === `${want}.md`);
  if (exact.length === 1) return exact[0]!;
  const loose = all.filter((h) => h.file.includes(want));
  if (loose.length === 1) return loose[0]!;
  if (!loose.length) throw new HandoffError(`no handoff matches "${name}"`);
  throw new HandoffError(`"${name}" matches ${loose.length} handoffs: ${loose.map((h) => h.file).join(', ')}`);
}

// ---- changing -----------------------------------------------------------------------------------

function write(root: string, h: Handoff, status: Status, meta: Record<string, string | undefined>): Handoff {
  const { body } = parse(readFileSync(h.path, 'utf8'));
  mkdirSync(join(root, status), { recursive: true });
  const to = join(root, status, h.file);
  if (to !== h.path) {
    if (existsSync(to)) throw new HandoffError(`${status}/${h.file} already exists`);
    renameSync(h.path, to);
  }
  writeFileSync(to, format({ ...meta, status }, body));
  return read(root, status, h.file, new Date(meta.keepalive ?? meta.completed ?? Date.now()));
}

export function slug(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').split('-').slice(0, 6).join('-');
}

/** Creates a pending handoff from the standard template, or a working one already claimed by `owner`. */
export function create(root: string, opts: { name: string; task?: string; owner?: string; now?: Date }): Handoff {
  const now = opts.now ?? new Date();
  const s = slug(opts.name);
  if (!s) throw new HandoffError('give the handoff a short name, e.g. "fix-safari-export"');
  const file = `${iso(now).slice(0, 10)}-${s}.md`;
  for (const st of STATUSES) if (existsSync(join(root, st, file))) throw new HandoffError(`${st}/${file} already exists`);
  const title = opts.name.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const body = `# ${title}

## Task
${opts.task ?? 'What was asked, and the goal behind it.'}

## Checklist
- [ ] First step

## Key decisions

## Files touched

## Next steps

## Open questions / blockers
None yet.
`;
  const status: Status = opts.owner ? 'working' : 'pending';
  mkdirSync(join(root, status), { recursive: true });
  const t = iso(now);
  const meta = opts.owner ? { status, owner: opts.owner, claimed: t, keepalive: t } : { status };
  writeFileSync(join(root, status, file), format(meta, body));
  return read(root, status, file, now);
}

/** Moves a pending handoff (or a stale working one) to working/ under `owner`. */
export function claim(root: string, name: string, owner: string, opts: { now?: Date; force?: boolean } = {}): Handoff {
  const now = opts.now ?? new Date();
  const h = find(root, name, now);
  if (h.status === 'done') throw new HandoffError(`${h.file} is done; move it back with "reopen" first`);
  if (h.status === 'working' && h.meta.owner !== owner && !h.stale && !opts.force) {
    throw new HandoffError(`${h.file} is being worked on by ${h.meta.owner ?? 'someone'} (keepalive ${h.idle} min ago); it frees up after ${STALE_MINUTES} min without one`);
  }
  const t = iso(now);
  const claimed = h.status === 'working' && h.meta.owner === owner ? h.meta.claimed : t;
  return write(root, h, 'working', { ...h.meta, owner, claimed, keepalive: t, completed: undefined });
}

/** Refreshes the keepalive of a handoff `owner` holds. */
export function keepalive(root: string, name: string, owner: string, now = new Date()): Handoff {
  const h = find(root, name, now);
  if (h.status !== 'working') throw new HandoffError(`${h.file} is ${h.status}, not working; claim it first`);
  if (h.meta.owner && h.meta.owner !== owner) throw new HandoffError(`${h.file} belongs to ${h.meta.owner}`);
  return write(root, h, 'working', { ...h.meta, owner, keepalive: iso(now) });
}

/** Gives a working handoff back to pending/, for someone else to finish. */
export function release(root: string, name: string, owner?: string, now = new Date()): Handoff {
  const h = find(root, name, now);
  if (h.status !== 'working') throw new HandoffError(`${h.file} is ${h.status}, not working`);
  if (owner && h.meta.owner && h.meta.owner !== owner && !h.stale) throw new HandoffError(`${h.file} belongs to ${h.meta.owner}`);
  return write(root, h, 'pending', { ...h.meta, owner: undefined, claimed: undefined, keepalive: undefined });
}

export function finish(root: string, name: string, now = new Date()): Handoff {
  const h = find(root, name, now);
  return write(root, h, 'done', { ...h.meta, owner: undefined, claimed: undefined, keepalive: undefined, completed: iso(now) });
}

export function reopen(root: string, name: string, now = new Date()): Handoff {
  const h = find(root, name, now);
  return write(root, h, 'pending', { ...h.meta, owner: undefined, claimed: undefined, keepalive: undefined, completed: undefined });
}

// ---- keeping the folder tidy --------------------------------------------------------------------

/** Every way the folder breaks the rules: files outside the status folders, and front matter that disagrees with its folder. */
export function problems(root: string, now = new Date()): string[] {
  const out: string[] = [];
  if (!existsSync(root)) return out;
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (d.isFile() && d.name.endsWith('.md') && !NOT_HANDOFFS.has(d.name)) out.push(`${d.name}: not in pending/, working/ or done/`);
    if (d.isDirectory() && !(STATUSES as readonly string[]).includes(d.name)) out.push(`${d.name}/: unknown folder (use pending/, working/ or done/)`);
  }
  for (const h of list(root, now)) {
    const where = `${h.status}/${h.file}`;
    if (!NAME.test(h.file)) out.push(`${where}: name it YYYY-MM-DD-short-task-name.md`);
    if (h.meta.status !== h.status) out.push(`${where}: front matter says status "${h.meta.status ?? '(none)'}"`);
    if (h.status === 'working' && !h.meta.owner) out.push(`${where}: working but no owner`);
    if (h.status === 'working' && h.idle === Infinity) out.push(`${where}: working but no valid keepalive`);
  }
  return out;
}

/**
 * Fixes what can be fixed without judgement: a loose handoff goes to pending/ (nobody holds it, and an agent can
 * then decide it is done), and front matter is rewritten to match the folder. Returns what it changed.
 */
export function tidy(root: string, now = new Date()): string[] {
  const done: string[] = [];
  if (!existsSync(root)) return done;
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isFile() || !d.name.endsWith('.md') || NOT_HANDOFFS.has(d.name)) continue;
    mkdirSync(join(root, 'pending'), { recursive: true });
    const to = join(root, 'pending', d.name);
    if (existsSync(to)) continue;
    renameSync(join(root, d.name), to);
    done.push(`${d.name} -> pending/`);
  }
  for (const h of list(root, now)) {
    if (h.meta.status === h.status && (h.status !== 'working' || (h.meta.owner && h.idle !== Infinity))) continue;
    const { body } = parse(readFileSync(h.path, 'utf8'));
    const meta: Record<string, string | undefined> = { ...h.meta, status: h.status };
    if (h.status === 'working') {
      meta.owner ||= 'unknown';
      if (h.idle === Infinity) meta.keepalive = meta.claimed = iso(new Date(0));
    }
    writeFileSync(h.path, format(meta, body));
    done.push(`${h.status}/${h.file}: front matter set`);
  }
  return done;
}

// ---- command line -------------------------------------------------------------------------------

export const HELP = `npm run handoff -- <command>

  list                       every handoff by status, with checklist progress; stale claims are marked
  new <name> ["task"]        create pending/<today>-<name>.md from the template
      --claim                ...and claim it at once (working/)
  claim <name>               move a pending (or stale) handoff to working/ and start its keepalive
  keepalive <name>           refresh the keepalive; do this at least every ${Math.floor(STALE_MINUTES / 2)} min while working
  release <name>             hand a working handoff back to pending/
  done <name>                move a handoff to done/
  reopen <name>              move a done handoff back to pending/
  check                      exit 1 if any handoff is outside the folders or its front matter is wrong
  tidy                       file loose handoffs into pending/ and fix front matter

  <name> is a file name or any unique part of one. The owner is --owner, else $HANDOFF_OWNER, else the git branch.
  A working handoff with no keepalive for ${STALE_MINUTES} min is stale and may be claimed by anyone.`;

const line = (h: Handoff) => {
  const prog = h.boxes ? ` [${h.checked}/${h.boxes}]` : '';
  const who = h.status === 'working' ? `  ${h.meta.owner ?? '?'}, keepalive ${h.idle === Infinity ? 'never' : `${h.idle} min ago`}${h.stale ? ' (STALE: free to claim)' : ''}` : '';
  return `  ${h.file}${prog}  ${h.title}${who}`;
};

export function runCli(args: string[], root: string, opts: { owner?: () => string; now?: Date; log?: (s: string) => void } = {}): number {
  const log = opts.log ?? ((s: string) => console.log(s));
  const flags = new Set<string>();
  const pos: string[] = [];
  let ownerFlag: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--owner') ownerFlag = args[++i];
    else if (a.startsWith('--')) flags.add(a);
    else pos.push(a);
  }
  const [cmd = 'list', name, task] = pos;
  const owner = () => ownerFlag || process.env.HANDOFF_OWNER || opts.owner?.() || 'unknown';
  const now = opts.now ?? new Date();
  const need = () => {
    if (!name) throw new HandoffError(`"${cmd}" needs a handoff name`);
    return name;
  };
  const moved = (h: Handoff) => log(`${h.status}/${h.file}`);
  try {
    switch (cmd) {
      case 'list': {
        const all = list(root, now);
        for (const st of STATUSES) {
          const hs = all.filter((h) => h.status === st);
          if (st === 'done' && !flags.has('--all')) {
            log(`done (${hs.length})${hs.length ? ': add --all to list them' : ''}`);
            continue;
          }
          log(`${st} (${hs.length})`);
          for (const h of hs) log(line(h));
        }
        const p = problems(root, now);
        if (p.length) log(`\n${p.length} problem(s); run "npm run handoff -- tidy" or see "check"`);
        return 0;
      }
      case 'new':
        moved(create(root, { name: need(), task, owner: flags.has('--claim') ? owner() : undefined, now }));
        return 0;
      case 'claim':
        moved(claim(root, need(), owner(), { now, force: flags.has('--force') }));
        return 0;
      case 'keepalive':
        moved(keepalive(root, need(), owner(), now));
        return 0;
      case 'release':
        moved(release(root, need(), owner(), now));
        return 0;
      case 'done':
        moved(finish(root, need(), now));
        return 0;
      case 'reopen':
        moved(reopen(root, need(), now));
        return 0;
      case 'check': {
        const p = problems(root, now);
        for (const x of p) log(x);
        log(p.length ? `${p.length} problem(s)` : 'handoffs ok');
        return p.length ? 1 : 0;
      }
      case 'tidy': {
        const changed = tidy(root, now);
        for (const x of changed) log(x);
        log(changed.length ? `${changed.length} change(s)` : 'nothing to tidy');
        return 0;
      }
      case 'help':
        log(HELP);
        return 0;
      default:
        log(`unknown command "${cmd}"\n\n${HELP}`);
        return 1;
    }
  } catch (e) {
    if (!(e instanceof HandoffError)) throw e;
    log(`error: ${e.message}`);
    return 1;
  }
}
