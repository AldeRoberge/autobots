import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import dgram from 'node:dgram';
import { networkInterfaces } from 'node:os';

/**
 * Finding other computers on the same network, so nobody types an address.
 *
 * Every autobots that listens beyond loopback sends a small UDP broadcast every few seconds ("autobots is here, port N") and
 * listens for the same from others. A broadcast proves nothing, so before a computer is added it must answer a challenge:
 * HMAC(token, nonce). Only a computer that knows the same token can answer, and the token itself is never sent to a computer
 * that has not answered, so a stranger on the network that merely announces itself learns nothing.
 */

/** UDP port used for the announcements (not the HTTP port, so computers with different HTTP ports still meet). */
export const DISCOVERY_PORT = 4791;

export interface Beacon {
  /** Random per process: lets a computer ignore its own announcements. */
  id: string;
  name: string;
  /** The HTTP port of the dashboard. */
  port: number;
}

export function encodeBeacon(b: Beacon): Buffer {
  return Buffer.from(JSON.stringify({ autobots: 1, id: b.id, name: b.name, port: b.port }));
}

/** Null for anything that is not an autobots announcement. Never throws. */
export function parseBeacon(raw: Buffer | string): Beacon | null {
  if (raw.length > 512) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw.toString());
  } catch {
    return null;
  }
  const o = v as { autobots?: unknown; id?: unknown; name?: unknown; port?: unknown };
  if (!o || o.autobots !== 1 || typeof o.id !== 'string' || !o.id || o.id.length > 64) return null;
  if (typeof o.port !== 'number' || !Number.isInteger(o.port) || o.port < 1 || o.port > 65535) return null;
  return { id: o.id, name: typeof o.name === 'string' ? o.name.slice(0, 80) : '', port: o.port };
}

export const newNonce = () => randomBytes(16).toString('hex');
export const isNonce = (s: string) => /^[0-9a-f]{8,64}$/.test(s);

/** The answer that proves a computer knows `token`. */
export function proofFor(token: string, nonce: string): string {
  return createHmac('sha256', token).update('autobots-hello:' + nonce).digest('hex');
}

export function proofOk(token: string, nonce: string, given: unknown): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(proofFor(token, nonce));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The broadcast address of every IPv4 network this computer is on, plus the limited broadcast. */
export function broadcastTargets(ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
  const out = new Set<string>(['255.255.255.255']);
  for (const list of Object.values(ifaces)) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      if (ip.length !== 4 || mask.length !== 4 || [...ip, ...mask].some((x) => !Number.isInteger(x))) continue;
      out.add(ip.map((x, i) => (x | (~mask[i]! & 255)) & 255).join('.'));
    }
  }
  return [...out];
}

export interface Found {
  beacon: Beacon;
  /** Where the announcement came from. */
  ip: string;
}

export interface Discovery {
  readonly id: string;
  stop(): void;
}

/**
 * Announces this computer and reports every other one that announces itself. Failing is quiet: with no network, or the UDP
 * port taken by something else, discovery is simply off and typing an address still works.
 */
export function startDiscovery(opts: { name: string; httpPort: number; onFound: (f: Found) => void; onError?: (msg: string) => void; intervalMs?: number; udpPort?: number }): Discovery {
  const id = randomBytes(8).toString('hex');
  const udpPort = opts.udpPort ?? DISCOVERY_PORT;
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  const say = (m: string) => opts.onError?.(m);

  const announce = () => {
    if (closed) return;
    const msg = encodeBeacon({ id, name: opts.name, port: opts.httpPort });
    for (const t of broadcastTargets()) sock.send(msg, udpPort, t, () => {}); // a network that refuses broadcasts is not an error worth reporting
  };

  sock.on('error', (e) => {
    say(`finding other computers is off: ${e.message}`);
    stop();
  });
  sock.on('message', (data, rinfo) => {
    const b = parseBeacon(data);
    if (b && b.id !== id) opts.onFound({ beacon: b, ip: rinfo.address });
  });
  function stop() {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    try {
      sock.close();
    } catch {
      /* already closed */
    }
  }
  sock.bind(udpPort, () => {
    if (closed) return;
    try {
      sock.setBroadcast(true);
    } catch (e) {
      say(`finding other computers is off: ${(e as Error).message}`);
      return stop();
    }
    announce();
    timer = setInterval(announce, opts.intervalMs ?? 5000);
    timer.unref();
  });
  return { id, stop };
}
