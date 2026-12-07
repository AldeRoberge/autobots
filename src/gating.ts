import { ProviderError, type Resolved } from './providers/types.ts';
import { untranslatable } from './providers/wire.ts';

// Who may answer a gateway request (the VVD tools' rules, from vvd-ai-proxy). Internal work of autobots is not gated.

/** What the caller may spend and how soon it must be answered. */
export interface Gate {
  /** 0 to 100, from X-VVD-Urgency or the body's `urgency`. */
  urgency: number;
  /** Escalation to a cloud provider needs `urgency >= threshold`. */
  threshold: number;
  /** X-VVD-Priority: lower waits less. Orders the callers queued on the same provider. */
  priority: number;
}

/** Whether `p` can take this request at all: an Anthropic provider has no tool calls and only some image forms. */
export function fits(p: Resolved, messages: unknown[], tools: unknown[]): boolean {
  if (p.wire !== 'anthropic') return true;
  return !tools.length && untranslatable(messages) === null;
}

/**
 * The providers a request may use, in the order given. Under the threshold only local models answer: a cloud provider
 * is an escalation, and is refused with the reason. A request that names a provider does not come through here.
 */
export function allowed(order: Resolved[], messages: unknown[], tools: unknown[], gate: Gate | undefined): Resolved[] {
  const fitting = order.filter((p) => fits(p, messages, tools));
  if (!gate || gate.urgency >= gate.threshold) return fitting;
  const local = fitting.filter((p) => p.local);
  if (!local.length) {
    throw new ProviderError('unknown', 'none', `no local model is ready, and a cloud provider needs urgency ${gate.threshold} (this request: ${gate.urgency})`);
  }
  return local;
}

/**
 * The gate of one gateway request. Urgency comes from `X-VVD-Urgency`, or the body's `urgency` (header wins); priority from
 * `X-VVD-Priority` (lower goes first, default 50). The threshold is AUTOBOTS_UPGRADE_URGENCY, 100 unless set.
 */
export function gateFrom(headers: Record<string, string | string[] | undefined>, body: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): Gate {
  const num = (v: unknown, dflt: number, lo: number, hi: number) => {
    const n = Number(v);
    return v === undefined || v === null || v === '' || !Number.isFinite(n) ? dflt : Math.min(Math.max(Math.trunc(n), lo), hi);
  };
  const h = headers['x-vvd-urgency'];
  const urgency = num(h !== undefined ? (Array.isArray(h) ? h[0] : h) : body.urgency, 0, 0, 100);
  const threshold = num(env.AUTOBOTS_UPGRADE_URGENCY, 100, 0, 100);
  const p = headers['x-vvd-priority'];
  return { urgency, threshold, priority: num(Array.isArray(p) ? p[0] : p, 50, -1000, 1000) };
}
