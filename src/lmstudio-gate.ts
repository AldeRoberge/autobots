import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { freemem, homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ProviderError } from './providers/types.ts';

// LM Studio's one loaded model, managed with its `lms` CLI (ported from vvd-ai-proxy app/gate.py). Calls to the local
// model already run one at a time (lanes); this makes sure the right model is loaded first, waits for memory, and
// unloads the model after a quiet spell.

export interface LmsResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type LmsRunner = (args: string[]) => Promise<LmsResult>;

export interface LmStudioGateOpts {
  /** Path of the `lms` executable. */
  cli: string;
  /** Runs `lms` with these arguments. Injected in tests. */
  run?: LmsRunner;
  /** Free RAM in MB. */
  freeRamMb?: () => number;
  /** Free VRAM in MB, or null when unknown (then it is not checked). */
  freeVramMb?: () => number | null;
  minFreeRamMb?: number;
  minFreeVramMb?: number;
  /** How long a load waits for memory before it gives up. */
  maxWaitMs?: number;
  /** Unload after this long without a call (0 = never). */
  idleMs?: number;
  contextLength?: number;
  sleep?: (ms: number) => Promise<void>;
}

const execAsync = promisify(execFile);

/** The default runner: the real `lms` CLI, with a 5 minute cap per command. */
export function defaultRunner(cli: string): LmsRunner {
  return async (args) => {
    try {
      const { stdout, stderr } = await execAsync(cli, args, { timeout: 300_000, windowsHide: true });
      return { code: 0, stdout, stderr };
    } catch (e) {
      const err = e as { code?: number; stdout?: string; stderr?: string; message: string };
      return { code: typeof err.code === 'number' ? err.code : 1, stdout: err.stdout ?? '', stderr: err.stderr || err.message };
    }
  };
}

/** Free VRAM from nvidia-smi, or null when there is no NVIDIA GPU or no nvidia-smi. */
export function nvidiaFreeVramMb(): number | null {
  try {
    const out = execFileSync('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], { timeout: 3000, windowsHide: true, encoding: 'utf8' });
    const n = Number(out.split('\n')[0]);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/**
 * The gate for this computer, from the environment: the `lms` CLI at AUTOBOTS_LMS (default: LM Studio's own install).
 * None when the CLI is not there, or AUTOBOTS_LMSTUDIO_CONTROL=0.
 */
export function lmStudioGateFromEnv(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): LmStudioGate | null {
  if (env.AUTOBOTS_LMSTUDIO_CONTROL === '0') return null;
  const cli = env.AUTOBOTS_LMS || join(homedir(), '.lmstudio', 'bin', process.platform === 'win32' ? 'lms.exe' : 'lms');
  if (!exists(cli)) return null;
  const num = (k: string, d: number) => (env[k] && Number.isFinite(Number(env[k])) ? Number(env[k]) : d);
  return new LmStudioGate({
    cli,
    contextLength: num('AUTOBOTS_LMSTUDIO_CONTEXT', 8192),
    minFreeRamMb: num('AUTOBOTS_MEMORY_MIN_FREE_MB', 4000),
    minFreeVramMb: num('AUTOBOTS_VRAM_MIN_FREE_MB', 1500),
    idleMs: num('AUTOBOTS_LMSTUDIO_IDLE_S', 300) * 1000,
    maxWaitMs: num('AUTOBOTS_MEMORY_MAX_WAIT_S', 900) * 1000,
  });
}

export class LmStudioGate {
  private active: string | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private queue: Promise<void> = Promise.resolve();
  private readonly run: LmsRunner;
  private readonly o: Required<Omit<LmStudioGateOpts, 'run' | 'cli'>>;

  constructor(opts: LmStudioGateOpts) {
    this.run = opts.run ?? defaultRunner(opts.cli);
    this.o = {
      freeRamMb: opts.freeRamMb ?? (() => freemem() / 1048576),
      freeVramMb: opts.freeVramMb ?? nvidiaFreeVramMb,
      minFreeRamMb: opts.minFreeRamMb ?? 4000,
      minFreeVramMb: opts.minFreeVramMb ?? 1500,
      maxWaitMs: opts.maxWaitMs ?? 900_000,
      idleMs: opts.idleMs ?? 300_000,
      contextLength: opts.contextLength ?? 8192,
      sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    };
  }

  /** The model currently loaded by this gate, or null. */
  get loaded(): string | null {
    return this.active;
  }

  /** Makes `model` the one loaded: waits for memory, unloads the other model, loads this one. One switch at a time. */
  async prepare(model: string): Promise<void> {
    if (!model) return;
    this.clearIdle();
    if (this.active === model) return;
    const job = this.queue.then(() => this.switchTo(model));
    this.queue = job.catch(() => {});
    await job;
  }

  /** Call after each answer: the idle timer starts again. */
  touch(): void {
    this.clearIdle();
    if (this.o.idleMs <= 0 || this.active === null) return;
    this.idleTimer = setTimeout(() => void this.unloadIdle().catch(() => {}), this.o.idleMs);
    this.idleTimer.unref?.();
  }

  /** Unloads whatever this gate loaded. */
  async unloadIdle(): Promise<void> {
    if (this.active === null) return;
    await this.lms(['unload', '--all']);
    this.active = null;
  }

  stop(): void {
    this.clearIdle();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private async switchTo(model: string): Promise<void> {
    if (this.active === model) return;
    await this.waitForMemory();
    if (this.active !== null) await this.lms(['unload', '--all']);
    await this.lms(['load', model, '--gpu', 'max', '--context-length', String(this.o.contextLength), '--parallel', '1', '-y']);
    this.active = model;
  }

  private async waitForMemory(): Promise<void> {
    const deadline = Date.now() + this.o.maxWaitMs;
    for (;;) {
      const ram = this.o.freeRamMb();
      const vram = this.o.freeVramMb();
      const ramOk = ram >= this.o.minFreeRamMb;
      const vramOk = vram === null || vram >= this.o.minFreeVramMb;
      if (ramOk && vramOk) return;
      if (Date.now() >= deadline) {
        throw new ProviderError('timeout', 'lmstudio', `not enough memory to load a model: ${Math.round(ram)} MB RAM free, ${vram === null ? 'unknown' : Math.round(vram)} MB VRAM free`);
      }
      await this.o.sleep(5000);
    }
  }

  private async lms(args: string[]): Promise<void> {
    const r = await this.run(args);
    if (r.code !== 0) {
      throw new ProviderError('server', 'lmstudio', `lms ${args[0]} failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    }
  }
}
