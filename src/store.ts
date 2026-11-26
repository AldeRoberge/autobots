import { EventEmitter } from 'node:events';
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { Activity, State, Task } from './types.ts';

const empty = (): State => ({ v: 1, tasks: [], goals: [], ideas: [], paused: false, scouting: true, scoutedAt: {}, seen: {}, engineHold: {}, engineFails: {} });
const KEEP_CLOSED = 300;

/** The one place state lives: an in-memory object, saved atomically and debounced. */
export class Store extends EventEmitter {
  state: State;
  private file: string;
  private timer?: NodeJS.Timeout;

  constructor(home: string) {
    super();
    mkdirSync(home, { recursive: true });
    this.file = join(home, 'state.json');
    this.state = empty();
    if (existsSync(this.file)) {
      try {
        this.state = { ...empty(), ...JSON.parse(readFileSync(this.file, 'utf8')) };
      } catch {
        // Unreadable state: keep the bytes next to it and start fresh rather than lose them.
        renameSync(this.file, this.file + '.bad-' + Date.now());
      }
    }
  }

  mutate(fn: (s: State) => void) {
    fn(this.state);
    this.prune();
    this.emit('change');
    this.timer ??= setTimeout(() => this.flush(), 150);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const tmp = this.file + '.tmp';
    try {
      const fd = openSync(tmp, 'w');
      try {
        writeSync(fd, JSON.stringify(this.state));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, this.file);
    } catch (e) {
      // Antivirus/OneDrive can hold the file for a moment. Never crash the runner over it: try again soon.
      console.error('state save failed, retrying:', (e as Error).message);
      this.timer = setTimeout(() => this.flush(), 1000);
      this.timer.unref();
    }
  }

  find(idOrPrefix: string): Task | undefined {
    const m = this.state.tasks.filter((t) => t.id === idOrPrefix || t.id.startsWith(idOrPrefix));
    return m.length === 1 ? m[0] : undefined;
  }

  private prune() {
    const closed = this.state.tasks.filter((t) => t.status === 'delivered' || t.status === 'cancelled');
    if (closed.length <= KEEP_CLOSED) return;
    const drop = new Set(closed.sort((a, b) => a.updated - b.updated).slice(0, closed.length - KEEP_CLOSED).map((t) => t.id));
    this.state.tasks = this.state.tasks.filter((t) => !drop.has(t.id));
  }
}

/** Human-readable runner story: ring buffer in memory plus append-only JSONL on disk. */
export class Log extends EventEmitter {
  ring: Activity[] = [];
  private file?: string;
  constructor(home?: string) {
    super();
    if (home) {
      mkdirSync(home, { recursive: true });
      this.file = join(home, 'events.jsonl');
    }
  }
  add(level: Activity['level'], msg: string, task?: string) {
    const a: Activity = { t: Date.now(), level, msg, ...(task ? { task } : {}) };
    this.ring.push(a);
    if (this.ring.length > 200) this.ring.shift();
    if (this.file) {
      try {
        appendFileSync(this.file, JSON.stringify(a) + '\n');
      } catch {
        /* logging must never break the runner */
      }
    }
    this.emit('activity', a);
  }
}
