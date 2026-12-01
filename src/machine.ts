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

export type Exec = (file: string, args: string[]) => Promise<{ ok: boolean; out: string }>;
const exec: Exec = async (file, args) => {
  try {
    const r = await run(file, args, { timeoutMs: 8000 });
    return { ok: r.code === 0, out: r.stdout };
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

/** Collects one reading. Keeps the CPU times of the last call so usage is measured over the time between calls. */
export class Machine {
  private last?: { idle: number; total: number };
  private cache?: MachineStats;
  private busy?: Promise<MachineStats>;
  private slow?: { at: number; gpus: GpuReading[]; runners: RunnerService[] };
  private readonly exec: Exec;
  private readonly diskPath: string;
  constructor(diskPath: string, e: Exec = exec) {
    this.diskPath = diskPath;
    this.exec = e;
  }

  /** The latest reading; starts a new one when it is older than `maxAgeMs`. Never throws. */
  get(maxAgeMs = 15_000): MachineStats | null {
    if ((!this.cache || Date.now() - this.cache.fetchedAt > maxAgeMs) && !this.busy) void this.collect();
    return this.cache ?? null;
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
    const [gpu, services] = await Promise.all([
      this.exec('nvidia-smi', ['--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total', '--format=csv,noheader,nounits']),
      process.platform === 'win32'
        ? this.exec('powershell', ['-NoProfile', '-Command', "@(Get-Service -Name 'actions.runner.*' -ErrorAction SilentlyContinue | Select-Object Name,@{n='Status';e={[string]$_.Status}}) | ConvertTo-Json -Compress"])
        : process.platform === 'linux'
          ? this.exec('systemctl', ['list-units', '--type=service', '--all', '--no-legend', '--plain', 'actions.runner.*'])
          : process.platform === 'darwin'
            ? this.exec('launchctl', ['list'])
            : Promise.resolve({ ok: false, out: '' }),
    ]);
    return {
      gpus: gpu.ok ? parseNvidiaSmi(gpu.out).slice(0, 8) : [],
      runners: (process.platform === 'win32' ? parseWindowsServices(services.out) : process.platform === 'darwin' ? parseLaunchctl(services.out) : parseSystemctl(services.out)).slice(0, 20),
    };
  }
}
