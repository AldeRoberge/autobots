import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';
import { HttpError } from './http.ts';
import { newNonce, proofOk, startDiscovery, type Discovery, type Found } from './lan.ts';
import type { Log } from './store.ts';
import { now, oneLine } from './util.ts';
import type { Summary } from './views.ts';

// Other computers running autobots: the ones in the config file, polled every 5 seconds for their /api/summary,
// and the ones found on the network (see lan.ts), added once they prove they know the same token.

export interface PeerInfo {
  name: string;
  url: string;
  online: boolean;
  seenAt?: number;
  error?: string;
  data?: Summary;
}

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]', '::1'];

/** "192.168.1.20", "desktop:4790" or a full URL → a base URL (port defaults to 4790). */
export function peerUrl(raw: string): string {
  let a = raw.trim();
  if (!a) throw new HttpError(400, 'bad_peer', "type the other computer's address, e.g. 192.168.1.20");
  if (!/^https?:\/\//i.test(a)) a = 'http://' + a;
  let u: URL;
  try {
    u = new URL(a);
  } catch {
    throw new HttpError(400, 'bad_peer', `"${raw}" doesn't look like an address`);
  }
  if (!u.port && u.protocol === 'http:' && !/^http:\/\/[^/]+:\d+/i.test(a)) u.port = '4790';
  return u.origin;
}

export class Peers {
  private readonly cfg: Config;
  private readonly log: Log;
  private readonly push: () => void;
  private readonly peerCfg: Config['peers'];
  readonly peers: Map<string, PeerInfo>;
  private readonly ignored: Set<string>;
  readonly nearby = new Map<string, { name: string; ip: string; port: number; why: 'token' | 'unreachable'; at: number }>();
  private readonly lastTry = new Map<string, number>();
  private readonly joining = new Set<string>();
  private readonly joiningIds = new Set<string>();
  private readonly joinedIds = new Map<string, string>();
  private discovery: Discovery | undefined;
  /** Whether this computer announces itself and looks for others. */
  discovering = false;
  private readonly timer: NodeJS.Timeout;

  constructor(cfg: Config, log: Log, push: () => void) {
    this.cfg = cfg;
    this.log = log;
    this.push = push;
    this.peerCfg = cfg.peers.map((p) => ({ ...p }));
    this.peers = new Map(this.peerCfg.map((p) => [p.name, { name: p.name, url: p.url.replace(/\/$/, ''), online: false }]));
    this.ignored = new Set(cfg.ignoredPeers);
    this.timer = setInterval(() => void this.poll(), 5000);
    if (this.peerCfg.length) void this.poll();
  }

  /** Starts finding computers on the network, when the config allows it and the server is reachable from it. */
  startDiscovery(port: number) {
    const { cfg } = this;
    if (!cfg.discovery || !cfg.token || LOOPBACK.includes(cfg.host)) return;
    this.discovery = startDiscovery({
      name: cfg.name,
      httpPort: port,
      onFound: (f) => void this.onFound(f),
      onError: (m) => {
        this.discovering = false;
        this.log.add('warn', m);
      },
    });
    this.discovering = true;
  }

  stop() {
    clearInterval(this.timer);
    this.discovery?.stop();
  }

  /** Why this computer is or is not looking for others, for the Computers tab. */
  finding(): { on: true } | { on: false; why: string } {
    return this.discovering ? { on: true } : { on: false, why: !this.cfg.discovery ? 'off in the config file' : !this.cfg.token ? 'needs a token' : 'only this computer can reach it (host is loopback)' };
  }

  /** The other computers for the Computers tab. */
  list() {
    return [...this.peers.values()].map((p) => ({ name: p.name, self: false, url: p.url, online: p.online, seenAt: p.seenAt, error: p.error, data: p.data }));
  }

  /** Computers heard on the network that could not be added by themselves (still announcing in the last minute). */
  nearbyList(t0: number) {
    return [...this.nearby.entries()].filter(([, n]) => t0 - n.at < 60_000 && !this.peers.has(n.name)).map(([url, n]) => ({ url, ...n }));
  }

  /** A computer's /api/summary, with its own token or the shared one. */
  async fetchSummary(url: string, token?: string): Promise<Summary> {
    const t = token || this.cfg.token;
    const res = await fetch(url + '/api/summary', { headers: t ? { authorization: `Bearer ${t}` } : {}, signal: AbortSignal.timeout(4000) });
    if (res.status === 401) throw new Error('that computer uses a different token');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as Summary;
  }

  private save() {
    const f = join(this.cfg.home, 'config.json');
    let file: Record<string, unknown> = {};
    try {
      if (existsSync(f)) file = JSON.parse(readFileSync(f, 'utf8'));
    } catch {
      throw new HttpError(500, 'config_unreadable', 'config.json is not valid JSON, so the list of computers could not be saved');
    }
    file.peers = this.peerCfg;
    file.ignoredPeers = [...this.ignored];
    writeFileSync(f, JSON.stringify(file, null, 2) + '\n');
  }

  async poll() {
    await Promise.all(
      this.peerCfg.map(async (p) => {
        const info = this.peers.get(p.name);
        if (!info) return;
        try {
          info.data = await this.fetchSummary(info.url, p.token);
          info.online = true;
          info.seenAt = now();
          delete info.error;
        } catch (e) {
          info.online = false;
          info.error = oneLine(String((e as Error).cause ?? (e as Error).message), 80);
        }
      }),
    );
    this.push();
  }

  /** Adds a computer typed by hand (POST /api/peers). Returns the name it is listed under. */
  async add(raw: string, token: string, wanted: string): Promise<string> {
    const url = peerUrl(raw);
    if ([...this.peers.values()].some((p) => p.url === url)) throw new HttpError(409, 'dup_peer', 'that computer is already in the list');
    let data: Summary;
    try {
      data = await this.fetchSummary(url, token);
    } catch (e) {
      const why = String((e as Error).cause ?? (e as Error).message);
      throw new HttpError(400, 'peer_unreachable', /different token/.test(why) ? why : `couldn't reach ${url}. Is autobots running there (listening on the network), and are both computers on the same network?`);
    }
    let name = wanted || data.name || new URL(url).hostname;
    for (let i = 2; this.peers.has(name); i++) name = `${data.name || 'computer'} ${i}`;
    this.peerCfg.push({ name, url, ...(token ? { token } : {}) });
    this.ignored.delete(name);
    if (data.name) this.ignored.delete(data.name);
    this.nearby.delete(url);
    this.peers.set(name, { name, url, online: true, seenAt: now(), data });
    this.save();
    return name;
  }

  /** Removes a computer (POST /api/peers/remove) and remembers it, or its next announcement would add it straight back. */
  remove(name: string) {
    const i = this.peerCfg.findIndex((p) => p.name === name);
    if (i < 0) throw new HttpError(404, 'no_such_peer', `no computer called "${name}"`);
    this.ignored.add(name);
    const was = this.peers.get(name)?.data?.name;
    if (was) this.ignored.add(was);
    this.peerCfg.splice(i, 1);
    this.peers.delete(name);
    this.save();
  }

  /** Asks a computer to prove it knows our token. Resolves false for a different token; rejects when it cannot be reached. */
  private async sameToken(url: string): Promise<boolean> {
    const nonce = newNonce();
    const res = await fetch(`${url}/api/hello?nonce=${nonce}`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return false; // an older autobots has no /api/hello: it can still be added by typing its address
    const j = (await res.json().catch(() => ({}))) as { proof?: unknown };
    return proofOk(this.cfg.token, nonce, j.proof);
  }

  private async onFound({ beacon, ip }: Found) {
    const { peers, nearby, joining, joiningIds, joinedIds, lastTry } = this;
    const url = `http://${ip.includes(':') ? `[${ip}]` : ip}:${beacon.port}`;
    const known = [...peers.values()].find((p) => p.url === url);
    if (known) {
      nearby.delete(url);
      return;
    }
    // One computer announces from every network adapter it has: act on the first address that works, once.
    if (this.ignored.has(beacon.name) || joining.has(url) || joiningIds.has(beacon.id) || peers.get(joinedIds.get(beacon.id) ?? '')?.online || now() - (lastTry.get(url) ?? 0) < 30_000) return;
    // Same name as a computer we already list, listed offline: it moved to a new address, so follow it.
    const moved = peers.get(joinedIds.get(beacon.id) ?? '') ?? [...peers.values()].find((p) => p.name === beacon.name && !p.online);
    if (!moved && [...peers.values()].some((p) => p.name === beacon.name && p.online)) return;
    joining.add(url);
    joiningIds.add(beacon.id);
    lastTry.set(url, now());
    try {
      if (!(await this.sameToken(url))) {
        nearby.set(url, { name: beacon.name, ip, port: beacon.port, why: 'token', at: now() });
        this.push();
        return;
      }
      const data = await this.fetchSummary(url);
      nearby.delete(url);
      if (moved) {
        joinedIds.set(beacon.id, moved.name);
        moved.url = url;
        const c = this.peerCfg.find((x) => x.name === moved.name);
        if (c) c.url = url;
        this.save();
        this.log.add('info', `${moved.name} is now at ${url}`);
        void this.poll();
        return;
      }
      let name = data.name || beacon.name || ip;
      for (let i = 2; peers.has(name); i++) name = `${data.name || 'computer'} ${i}`;
      joinedIds.set(beacon.id, name);
      this.peerCfg.push({ name, url, auto: true });
      peers.set(name, { name, url, online: true, seenAt: now(), data });
      this.save();
      this.log.add('info', `found ${name} on the network and added it`);
      this.push();
    } catch {
      nearby.set(url, { name: beacon.name, ip, port: beacon.port, why: 'unreachable', at: now() });
      this.push();
    } finally {
      joining.delete(url);
      joiningIds.delete(beacon.id);
    }
  }
}
