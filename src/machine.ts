import { statfsSync } from 'node:fs';
import os from 'node:os';
import { run } from './util.ts';

/**
 * What this computer reports about itself, for the Computers tab and for peers: CPU, memory, disk, GPUs and the
 * self-hosted GitHub Actions runners installed as services. Every number is measured or null, and a missing
 * reading says why in `notes`. No paths, usernames or IP addresses.
 */

export interface GpuReading {
  name: string;
  usagePercent: number | null;
  tempC: number | null;
  memUsedMB: number | null;
  memTotalMB: number | null;
}
export interface RunnerService {
  name: string;
  /** owner/repo, or null for an organization runner. */
  repo: string | null;
  running: boolean;
  /** The last Start pressed on the dashboard for this runner, while it runs and for a while after. */
  start?: RunnerStart;
}
/** One Start of a runner service: in progress, done, or failed with the reason in plain words. */
export interface RunnerStart {
  state: 'starting' | 'started' | 'failed';
  at: number;
  message?: string;
}
export interface MachineStats {
  os: string;
  uptimeSec: number;
  cpu: { model: string; cores: number; usagePercent: number | null; load1: number | null };
  memory: { totalBytes: number; usedBytes: number };
  /** The disk holding the autobots data folder (worktrees live there). */
  disk: { totalBytes: number; freeBytes: number } | null;
  gpus: GpuReading[];
  runners: RunnerService[];
  notes: string[];
  fetchedAt: number;
}

/** Runs a command; `out` is its standard output, `all` adds its error output (for the reason a start failed). */
export type Exec = (file: string, args: string[], timeoutMs?: number) => Promise<{ ok: boolean; out: string; all?: string }>;
const exec: Exec = async (file, args, timeoutMs = 8000) => {
  try {
    const r = await run(file, args, { timeoutMs });
    return { ok: r.code === 0, out: r.stdout, all: r.out };
  } catch {
    return { ok: false, out: '' };
  }
};

const n = (s: string | undefined) => {
  const v = Number(s);
  return s != null && s.trim() !== '' && Number.isFinite(v) && v >= 0 ? v : null; // "[N/A]" becomes null
};

/** `nvidia-smi --query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total --format=csv,noheader,nounits` */
export function parseNvidiaSmi(out: string): GpuReading[] {
  return out.split(/\r?\n/).flatMap((line) => {
    const f = line.split(',').map((s) => s.trim());
    return f.length === 5 && f[0] ? [{ name: f[0], usagePercent: n(f[1]), tempC: n(f[2]), memUsedMB: n(f[3]), memTotalMB: n(f[4]) }] : [];
  });
}

/** `actions.runner.<owner>-<repo>.<runner>`; a scope without a hyphen is an organization runner. */
export function repoFromServiceName(name: string): string | null {
  const rest = name.replace(/^actions\.runner\./i, '').replace(/\.service$/, '');
  if (rest === name) return null;
  const dot = rest.lastIndexOf('.');
  const scope = dot > 0 ? rest.slice(0, dot) : rest;
  const h = scope.indexOf('-');
  return h > 0 && h < scope.length - 1 ? `${scope.slice(0, h)}/${scope.slice(h + 1)}` : null;
}

/** Windows: Get-Service as JSON (one object or a list). */
export function parseWindowsServices(out: string): RunnerService[] {
  let v: unknown;
  try {
    v = JSON.parse(out.trim() || '[]');
  } catch {
    return [];
  }
  return (Array.isArray(v) ? v : [v]).flatMap((s) => {
    const o = s as { Name?: unknown; Status?: unknown };
    if (typeof o?.Name !== 'string' || !/^actions\.runner\./i.test(o.Name)) return [];
    return [{ name: o.Name, repo: repoFromServiceName(o.Name), running: String(o.Status).toLowerCase() === 'running' || o.Status === 4 }];
  });
}

/** Linux: `systemctl list-units --type=service --all --no-legend --plain 'actions.runner.*'`. */
export function parseSystemctl(out: string): RunnerService[] {
  return out.split('\n').flatMap((line) => {
    const [unit, , active] = line.trim().split(/\s+/);
    if (!unit || !/^actions\.runner\./i.test(unit)) return [];
    const name = unit.replace(/\.service$/, '');
    return [{ name, repo: repoFromServiceName(name), running: active === 'active' }];
  });
}

/** macOS: `launchctl list` (PID, status, label per line); the runner's svc.sh installs `actions.runner.<scope>.<name>`. */
export function parseLaunchctl(out: string): RunnerService[] {
  return out.split('\n').flatMap((line) => {
    const [pid, , label] = line.trim().split(/\s+/);
    if (!label || !/^actions\.runner\./i.test(label)) return [];
    return [{ name: label, repo: repoFromServiceName(label), running: /^\d+$/.test(pid ?? '') }];
  });
}

/** A runner service name safe to put in a command line: `actions.runner.` then letters, digits, `_`, `.` and `-`. */
export const RUNNER_NAME = /^actions\.runner\.[\w.-]{1,200}$/i;

/** The command that starts a runner service on this OS. `elevated` asks for administrator rights (a UAC prompt on Windows). */
export function startCommand(platform: NodeJS.Platform, name: string, elevated = false): [string, string[]] | null {
  if (!RUNNER_NAME.test(name)) return null;
  if (platform === 'win32') {
    return elevated
      ? ['powershell', ['-NoProfile', '-NonInteractive', '-Command', `$p = Start-Process powershell -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile -NonInteractive -Command Start-Service -Name ${name} -ErrorAction Stop'; exit $p.ExitCode`]]
      : ['powershell', ['-NoProfile', '-NonInteractive', '-Command', `Start-Service -Name '${name}' -ErrorAction Stop`]];
  }
  if (platform === 'linux') return elevated ? ['sudo', ['-n', 'systemctl', 'start', `${name}.service`]] : ['systemctl', ['start', `${name}.service`]];
  if (platform === 'darwin') return elevated ? null : ['launchctl', ['start', name]];
  return null;
}

/** A refusal for lack of rights, as Windows, systemd and sudo word it. */
export const DENIED = /access is denied|cannot open .* service|permissiondenied|interactive authentication required|access denied|not permitted|a password is required/i;

/** The last line of a command's output that says something, without PowerShell's location noise. */
export function reason(out: string | undefined): string {
  const lines = (out ?? '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^(at line:|\+ |categoryinfo|fullyqualifiederrorid|~+$)/i.test(l));
  return (lines.find((l) => /error|denied|cannot|failed|not /i.test(l)) ?? lines.at(-1) ?? '').replace(/^start-service\s*:\s*/i, '').slice(0, 240);
}

/** Collects one reading. Keeps the CPU times of the last call so usage is measured over the time between calls. */
export class Machine {
  private last?: { idle: number; total: number };
  private cache?: MachineStats;
  private busy?: Promise<MachineStats>;
  private slow?: { at: number; gpus: GpuReading[]; runners: RunnerService[] };
  private readonly exec: Exec;
  private readonly diskPath: string;
  private readonly platform: NodeJS.Platform;
  /** The last Start of each runner, by service name. Kept 10 minutes after it ends. */
  private readonly starts = new Map<string, RunnerStart>();
  constructor(diskPath: string, e: Exec = exec, platform: NodeJS.Platform = process.platform) {
    this.diskPath = diskPath;
    this.exec = e;
    this.platform = platform;
  }

  /** The latest reading; starts a new one when it is older than `maxAgeMs`. Never throws. */
  get(maxAgeMs = 15_000): MachineStats | null {
    if ((!this.cache || Date.now() - this.cache.fetchedAt > maxAgeMs) && !this.busy) void this.collect();
    return this.cache ? this.withStarts(this.cache) : null;
  }

  private withStarts(m: MachineStats): MachineStats {
    for (const [k, v] of this.starts) if (v.state !== 'starting' && Date.now() - v.at > 600_000) this.starts.delete(k);
    if (!this.starts.size) return m;
    return { ...m, runners: m.runners.map((r) => (this.starts.has(r.name) ? { ...r, start: this.starts.get(r.name)! } : r)) };
  }

  /**
   * Start one of this computer's runner services, in the background: `onChange` fires as it moves on, and the
   * outcome shows on the runner in the next readings. Throws (before starting) for an unknown runner or one
   * already starting. On Windows a start refused for lack of rights is tried again elevated, which shows a UAC
   * prompt on this computer for up to 2 minutes.
   */
  startRunner(name: string, onChange: () => void = () => {}): RunnerStart {
    const known = this.slow?.runners.find((r) => r.name === name);
    if (!known || !startCommand(this.platform, name)) throw new Error(`no runner service called "${name}" on this computer`);
    if (this.starts.get(name)?.state === 'starting') throw new Error('that runner is already starting');
    const s: RunnerStart = { state: 'starting', at: Date.now() };
    this.starts.set(name, s);
    const done = (state: 'started' | 'failed', message?: string) => {
      this.starts.set(name, { state, at: Date.now(), ...(message ? { message } : {}) });
      onChange();
    };
    void (async () => {
      const [file, args] = startCommand(this.platform, name)!;
      let r = await this.exec(file, args, 60_000);
      let elevated = false;
      if (!r.ok && DENIED.test(r.all ?? r.out)) {
        const up = startCommand(this.platform, name, true);
        if (up) {
          this.starts.set(name, { state: 'starting', at: s.at, message: this.platform === 'win32' ? 'Waiting for the administrator prompt on this computer' : 'Trying with administrator rights' });
          onChange();
          elevated = true;
          r = await this.exec(up[0], up[1], 120_000);
        }
      }
      if (!r.ok) {
        const why = reason(r.all ?? r.out);
        const denied = DENIED.test(r.all ?? r.out) || /canceled by the user|cancelled by the user/i.test(r.all ?? '');
        return done('failed', denied
          ? elevated && this.platform === 'win32' ? 'The administrator prompt was declined or timed out on this computer.' : `This needs administrator rights on this computer.${why ? ` ${why}` : ''}`
          : why || 'The service did not start.');
      }
      // A runner whose registration was removed starts, then stops within seconds: look again before saying it runs.
      for (let i = 0; i < 4; i++) {
        await new Promise((ok) => setTimeout(ok, i ? 1500 : 500));
        const now = (await this.readRunners()).find((x) => x.name === name);
        if (now?.running) return done('started');
      }
      done('failed', 'It started, then stopped again. The runner may need to be registered again on this computer.');
    })().catch((e) => done('failed', String((e as Error).message ?? e).slice(0, 240)));
    onChange();
    return s;
  }

  /** Read the runner services now, and keep them as the latest reading. */
  private async readRunners(): Promise<RunnerService[]> {
    const runners = await this.listRunners();
    if (this.slow) this.slow = { ...this.slow, runners };
    if (this.cache) this.cache = { ...this.cache, runners };
    return runners;
  }

  private async listRunners(): Promise<RunnerService[]> {
    const p = this.platform;
    const services = await (p === 'win32'
      ? this.exec('powershell', ['-NoProfile', '-Command', "@(Get-Service -Name 'actions.runner.*' -ErrorAction SilentlyContinue | Select-Object Name,@{n='Status';e={[string]$_.Status}}) | ConvertTo-Json -Compress"])
      : p === 'linux'
        ? this.exec('systemctl', ['list-units', '--type=service', '--all', '--no-legend', '--plain', 'actions.runner.*'])
        : p === 'darwin'
          ? this.exec('launchctl', ['list'])
          : Promise.resolve({ ok: false, out: '' }));
    return (p === 'win32' ? parseWindowsServices(services.out) : p === 'darwin' ? parseLaunchctl(services.out) : parseSystemctl(services.out)).slice(0, 20);
  }

  collect(): Promise<MachineStats> {
    this.busy ??= this.read().then((m) => (this.cache = m)).finally(() => (this.busy = undefined));
    return this.busy;
  }

  private cpuUsage(): number | null {
    const t = os.cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle, total: a.total + Object.values(c.times).reduce((x, y) => x + y, 0) }), { idle: 0, total: 0 });
    const prev = this.last;
    this.last = t;
    if (!prev || t.total <= prev.total) return null;
    return Math.round((1 - (t.idle - prev.idle) / (t.total - prev.total)) * 1000) / 10;
  }

  private async read(): Promise<MachineStats> {
    const notes: string[] = [];
    const cpus = os.cpus();
    const usage = this.cpuUsage();
    if (usage == null) notes.push('CPU use shows after the second reading');
    let disk: MachineStats['disk'] = null;
    try {
      const s = statfsSync(this.diskPath);
      disk = { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
    } catch {
      notes.push('Free disk space could not be read');
    }
    // GPUs and services cost a process each (PowerShell is slow to start), so they are read once a minute.
    if (!this.slow || Date.now() - this.slow.at > 60_000) this.slow = { at: Date.now(), ...(await this.readSlow()) };
    const { gpus, runners } = this.slow;
    if (!gpus.length) notes.push('No NVIDIA GPU found (nvidia-smi is not on PATH or reported none)');
    const load = os.loadavg()[0];
    return {
      os: `${os.type()} ${os.release()}`,
      uptimeSec: Math.round(os.uptime()),
      cpu: { model: cpus[0]?.model.trim() ?? 'unknown', cores: cpus.length, usagePercent: usage, load1: process.platform === 'win32' || load == null ? null : Math.round(load * 100) / 100 },
      memory: { totalBytes: os.totalmem(), usedBytes: os.totalmem() - os.freemem() },
      disk,
      gpus,
      runners,
      notes,
      fetchedAt: Date.now(),
    };
  }

  private async readSlow(): Promise<{ gpus: GpuReading[]; runners: RunnerService[] }> {
    const [gpu, runners] = await Promise.all([
      this.exec('nvidia-smi', ['--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total', '--format=csv,noheader,nounits']),
      this.listRunners(),
    ]);
    return { gpus: gpu.ok ? parseNvidiaSmi(gpu.out).slice(0, 8) : [], runners };
  }
}
