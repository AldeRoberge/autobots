import type { ChatMessage } from './providers/types.ts';
import type { ProviderStat } from './types.ts';
import { DAY } from './util.ts';

/**
 * Usage estimates for providers that do not report it.
 *
 * Real numbers always win: token counts come from the response's `usage` field and quota from its
 * x-ratelimit-* headers. When a provider sends neither, these helpers make an educated guess from what
 * Autobots can see itself (the calls it sent and their size) and the provider's published limits.
 * Every estimate is marked so the UI can label it "~… (est.)" and never pass it off as measured.
 */

/** Published limits for a provider, used only when its responses do not report what is left. */
export interface QuotaHint {
  requestsPerMinute?: number;
  requestsPerDay?: number;
  tokensPerMinute?: number;
  tokensPerDay?: number;
}

/** Rough characters per token for English text and code. Good to about ±25%, which is what "est." promises. */
export const CHARS_PER_TOKEN = 4;

export function estimateTokens(text: string): number {
  return text ? Math.ceil(text.length / CHARS_PER_TOKEN) : 0;
}

/** Token estimate for one chat call: everything sent (messages and tool schemas) in, the reply out. */
export function estimateCallTokens(messages: ChatMessage[], tools: unknown[], reply: ChatMessage): { tokensIn: number; tokensOut: number } {
  const sent = messages.map((m) => (m.content ?? '') + (m.tool_calls ? JSON.stringify(m.tool_calls) : '')).join('') + (tools.length ? JSON.stringify(tools) : '');
  const got = (reply.content ?? '') + (reply.tool_calls?.map((c) => c.function.name + c.function.arguments).join('') ?? '');
  // Each message carries a few tokens of role and framing overhead on every API we talk to.
  return { tokensIn: estimateTokens(sent) + 4 * messages.length, tokensOut: Math.max(1, estimateTokens(got)) };
}

/** Pull numeric limits out of a human "limits" line, e.g. ":free models: 20 req/min, 50 req/day". */
export function parseLimits(s?: string): QuotaHint {
  const out: QuotaHint = {};
  if (!s) return out;
  for (const [, n, what, per] of s.matchAll(/(\d[\d,]*(?:\.\d+)?\s*[kKmM]?)\s*(req(?:uest)?s?|tokens?)\s*(?:\/|per\s+)\s*(min(?:ute)?|day|d)\b/gi)) {
    const v = num(n!);
    if (!v) continue;
    const tok = /^tok/i.test(what!);
    const day = /^d/i.test(per!);
    out[tok ? (day ? 'tokensPerDay' : 'tokensPerMinute') : day ? 'requestsPerDay' : 'requestsPerMinute'] = v;
  }
  return out;
}

function num(s: string): number {
  const m = /^([\d,.]+)\s*([kKmM]?)$/.exec(s.trim());
  if (!m) return 0;
  const v = Number(m[1]!.replace(/,/g, ''));
  return Math.round(v * (m[2]?.toLowerCase() === 'k' ? 1e3 : m[2]?.toLowerCase() === 'm' ? 1e6 : 1));
}

/** "1.2k", "14k", "1.5M": short enough for one line, and honest about being rounded. */
export function compact(n: number): string {
  n = Math.round(n);
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);
}

export interface EstimatedWindow {
  label: string;
  limit: number;
  used: number;
  remaining: number;
}

export interface SpendEstimate {
  /** Share left of the tightest known limit, 0–100, or null when no limit is published. */
  pct: number | null;
  /** One line for the Spending row. Always carries "~" and "(est.)" on guessed numbers. */
  text: string;
  /** Hover text: how the estimate was made. */
  tip: string;
  /** Every published limit with its estimated use, tightest first. */
  windows: EstimatedWindow[];
  /** Always true: this object is never a measurement. */
  estimated: true;
}

const MIN = 60_000;

/**
 * Best guess at how much of a provider's allowance is left, for providers whose responses carry no
 * rate-limit headers. Counts the calls (and tokens, measured or estimated) Autobots sent in each
 * window against the provider's published limits. Calls made elsewhere with the same key are not seen,
 * so the real figure can only be lower; the tip says so.
 */
export function estimateSpend(p: { limits?: string; quota?: QuotaHint }, log: ProviderStat[] = [], now = Date.now()): SpendEstimate {
  const hint: QuotaHint = { ...parseLimits(p.limits), ...p.quota };
  const since = (ms: number) => log.filter((s) => s.t > now - ms);
  const tokens = (xs: ProviderStat[]) => xs.reduce((n, s) => n + (s.tokensIn ?? 0) + (s.tokensOut ?? 0), 0);
  const lastMin = since(MIN);
  const lastDay = since(DAY);
  const dayTok = tokens(lastDay);
  const tokGuessed = lastDay.some((s) => s.tokensEst);

  const windows: EstimatedWindow[] = [];
  const add = (label: string, limit: number | undefined, used: number) => {
    if (limit && limit > 0) windows.push({ label, limit, used, remaining: Math.max(0, limit - used) });
  };
  // Daily windows first, so a tie (say, nothing used yet) shows the allowance that matters over a day of work.
  add('requests per day', hint.requestsPerDay, lastDay.length);
  add('tokens per day', hint.tokensPerDay, dayTok);
  add('requests per minute', hint.requestsPerMinute, lastMin.length);
  add('tokens per minute', hint.tokensPerMinute, tokens(lastMin));
  windows.sort((a, b) => a.remaining / a.limit - b.remaining / b.limit);

  const how = 'Estimate: this provider does not report what is left, so Autobots counts the calls it sent itself against the published limits. Calls made elsewhere with the same key are not counted, so the real amount left may be lower.';
  const tokNote = tokGuessed ? ` Token counts are estimated at about ${CHARS_PER_TOKEN} characters per token where the provider does not report them.` : '';
  const used24 = lastDay.length
    ? `${lastDay.length.toLocaleString('en-US')} call${lastDay.length === 1 ? '' : 's'}${dayTok ? ` and ${tokGuessed ? '~' : ''}${compact(dayTok)} tokens` : ''} in the last 24 h.`
    : 'No calls in the last 24 h.';

  const w = windows[0];
  if (w) {
    const pct = Math.max(0, Math.min(100, Math.round((100 * w.remaining) / w.limit)));
    return {
      pct,
      text: `~${pct}% left · ~${compact(w.remaining)} of ${compact(w.limit)} ${w.label} (est.)`,
      tip: [...windows.map((x) => `~${compact(x.remaining)} of ${compact(x.limit)} ${x.label} left (used ${/^tokens/.test(x.label) && tokGuessed ? '~' : ''}${compact(x.used)})`), used24, how + tokNote].join('\n'),
      windows,
      estimated: true,
    };
  }

  // No numeric limit published: report what was used, which is all there is to go on.
  const unlimited = /^\s*none\b/i.test(p.limits ?? '');
  const why = /\(([^)]+)\)/.exec(p.limits ?? '')?.[1];
  const head = unlimited ? (why ? `no limit (${why})` : 'no limit') : '';
  const use = lastDay.length
    ? `${dayTok ? `${tokGuessed ? '~' : ''}${compact(dayTok)} tokens${tokGuessed ? ' (est.)' : ''} · ` : ''}${lastDay.length.toLocaleString('en-US')} call${lastDay.length === 1 ? '' : 's'} in 24 h`
    : 'nothing sent in 24 h';
  const tail = unlimited ? '' : ' · no published limit';
  return {
    pct: null,
    text: [head, use].filter(Boolean).join(' · ') + tail,
    tip: [used24, unlimited ? 'This provider runs on your own hardware, so there is no quota to run out of.' : `This provider publishes no numeric limit${p.limits ? ` (it says: ${p.limits})` : ''}, so only what was used can be shown.`].join('\n') + tokNote,
    windows,
    estimated: true,
  };
}
