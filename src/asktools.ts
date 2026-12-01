import { isIP } from 'node:net';
import { oneLine } from './util.ts';

// ───────── calculate: a safe arithmetic evaluator (no eval) ─────────

const FUNCS: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d,
  floor: Math.floor,
  ceil: Math.ceil,
  min: Math.min,
  max: Math.max,
  log: (x, b) => (b === undefined ? Math.log10(x) : Math.log(x) / Math.log(b)),
  log2: Math.log2,
  ln: Math.log,
  exp: Math.exp,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  pow: Math.pow,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };

/**
 * Evaluate an arithmetic expression: + - * / % ^ (or **), parentheses, unary minus, numbers with `_` or `,`
 * thousands separators, scientific notation, constants (pi, e, tau) and the functions in FUNCS. Throws on anything else.
 */
export function calculate(expr: string): number {
  const src = expr.replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/_/g, '').replace(/×/g, '*').replace(/÷/g, '/').replace(/\*\*/g, '^');
  let i = 0;
  const ws = () => {
    while (i < src.length && /\s/.test(src[i]!)) i++;
  };
  const peek = () => (ws(), src[i]);
  const fail = (m: string): never => {
    throw new Error(`${m} at position ${i + 1} in "${oneLine(expr, 80)}"`);
  };
  const expect = (c: string) => (peek() === c ? i++ : fail(`expected "${c}"`));

  // expr := term (('+'|'-') term)*
  const expression = (): number => {
    let v = term();
    for (let c = peek(); c === '+' || c === '-'; c = peek()) {
      i++;
      v = c === '+' ? v + term() : v - term();
    }
    return v;
  };
  // term := unary (('*'|'/'|'%') unary)*
  const term = (): number => {
    let v = unary();
    for (let c = peek(); c === '*' || c === '/' || c === '%'; c = peek()) {
      i++;
      const r = unary();
      v = c === '*' ? v * r : c === '/' ? v / r : v % r;
    }
    return v;
  };
  // unary := ('-'|'+') unary | power
  const unary = (): number => {
    const c = peek();
    if (c === '-') return i++, -unary();
    if (c === '+') return i++, unary();
    return power();
  };
  // power := atom ('^' unary)?   (right-associative, binds tighter than unary minus on its left: -2^2 = -4)
  const power = (): number => {
    const b = atom();
    if (peek() === '^') {
      i++;
      return b ** unary();
    }
    return b;
  };
  const atom = (): number => {
    const c = peek();
    if (c === '(') {
      i++;
      const v = expression();
      expect(')');
      return v;
    }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i));
    if (num) {
      i += num[0].length;
      return Number(num[0]);
    }
    const id = /^[a-z_][a-z0-9_]*/i.exec(src.slice(i));
    if (id) {
      i += id[0].length;
      const name = id[0].toLowerCase();
      if (peek() === '(') {
        const f = FUNCS[name] ?? fail(`unknown function "${name}"`);
        i++;
        const args: number[] = [];
        if (peek() !== ')') {
          args.push(expression());
          while (peek() === ',' || peek() === ';') i++, args.push(expression());
        }
        expect(')');
        return f(...args);
      }
      if (name in CONSTS) return CONSTS[name]!;
      return fail(`unknown name "${name}"`);
    }
    return fail(c === undefined ? 'expression ended early' : `unexpected "${c}"`);
  };

  const v = expression();
  if (peek() !== undefined) fail(`unexpected "${src[i]}"`);
  return v;
}

/** A readable number: integers as is, others to 12 significant digits. */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (Number.isInteger(v)) return v.toLocaleString('en-US', { useGrouping: false });
  return String(Number(v.toPrecision(12)));
}

// ───────── web search and page reading ─────────

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

const UA = 'Mozilla/5.0 (compatible; autobots-assistant/1.0)';
const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();

/** Results from DuckDuckGo's HTML page. Exported for tests. */
export function parseDuckDuckGo(html: string, limit = 6): SearchHit[] {
  const out: SearchHit[] = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<\/div>)/g;
  for (const m of html.matchAll(re)) {
    let url = decode(m[1]!);
    const u = /[?&]uddg=([^&]+)/.exec(url);
    if (u) url = decodeURIComponent(u[1]!);
    if (url.startsWith('//')) url = 'https:' + url;
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue; // ads
    out.push({ title: decode(m[2]!), url, snippet: decode(m[3] ?? '') });
    if (out.length >= limit) break;
  }
  return out;
}

/** Search the web. Uses Brave Search when BRAVE_API_KEY is set, DuckDuckGo otherwise (no key needed). */
export async function webSearch(query: string, signal: AbortSignal, limit = 6): Promise<SearchHit[]> {
  const q = query.trim();
  if (!q) throw new Error('say what to search for');
  const sig = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  const brave = process.env.BRAVE_API_KEY;
  if (brave) {
    const r = await fetch(`https://api.search.brave.com/res/v1/web/search?count=${limit}&q=${encodeURIComponent(q)}`, { headers: { accept: 'application/json', 'x-subscription-token': brave }, signal: sig });
    if (r.ok) {
      const j = (await r.json()) as { web?: { results?: { title?: string; url?: string; description?: string }[] } };
      return (j.web?.results ?? []).slice(0, limit).map((x) => ({ title: decode(x.title ?? ''), url: x.url ?? '', snippet: decode(x.description ?? '') }));
    }
  }
  const r = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA },
    body: new URLSearchParams({ q }).toString(),
    signal: sig,
  });
  if (!r.ok) throw new Error(`web search failed: HTTP ${r.status}`);
  return parseDuckDuckGo(await r.text(), limit);
}

/** True for hosts that are on this computer or its network: the assistant must not be steered into reading those. */
export function privateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || !h.includes('.') && !isIP(h)) return true;
  if (isIP(h) === 4) {
    const [a, b] = h.split('.').map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(h) === 6) return h === '::1' || h === '::' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith('::ffff:');
  return false;
}

/** Plain text of an HTML page: no scripts, styles or tags. */
export function htmlText(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const body = html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const text = decode(body.replace(/\n/g, '\u0001')).replace(/\u0001\s*/g, '\n').replace(/\n{3,}/g, '\n\n');
  return (title ? `# ${decode(title)}\n\n` : '') + text.trim();
}

/** Read a public web page as text (http/https only, never this computer or its network). */
export async function readWebPage(raw: string, signal: AbortSignal, max = 12_000): Promise<string> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`"${oneLine(raw, 80)}" is not a URL`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('only http and https pages can be read');
  if (privateHost(u.hostname)) throw new Error('pages on this computer or its local network cannot be read');
  const r = await fetch(u, { headers: { 'user-agent': UA, accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5' }, redirect: 'follow', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
  if (r.url && privateHost(new URL(r.url).hostname)) throw new Error('that page redirects to this computer or its local network');
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${u.hostname}`);
  const type = r.headers.get('content-type') ?? '';
  if (!/text|json|xml/.test(type)) throw new Error(`that page is ${type || 'not text'}, which cannot be read`);
  const body = (await r.text()).slice(0, 800_000);
  const text = /html/.test(type) ? htmlText(body) : body;
  return text.length > max ? text.slice(0, max) + '\n…(cut)' : text;
}
