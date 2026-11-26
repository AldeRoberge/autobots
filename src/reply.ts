import { replyText } from './util.ts';

/**
 * Reading JSON out of model replies.
 *
 * Models are asked for JSON and mostly send it, but not always valid JSON: they put real line breaks
 * inside strings (a README draft in a "prompt" field), quote words inside a string without escaping
 * them ("add a "Usage" section"), escape characters JSON does not escape (\_ \' \#), leave a trailing
 * comma, write Python's True/False/None, or stop mid-reply. The scanner below finds each JSON value
 * in a reply and repairs exactly those slips. It never guesses at structure: a value that is cut off,
 * or that still does not parse after repair, is an error, not a partial result.
 */

/** A reply that could not be read. `raw` is the whole reply, kept so the failure can be diagnosed. */
export class ReplyError extends Error {
  readonly raw: string;
  constructor(message: string, raw: string) {
    super(message);
    this.name = 'ReplyError';
    this.raw = raw;
  }
}

const WS = /\s/;
const WORD = /[A-Za-z_]+/y;
const VALID_ESCAPE = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);
const CONTROL: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' };

/** Index of the first non-whitespace character at or after `k`. */
function skipWs(t: string, k: number): number {
  while (k < t.length && WS.test(t[k]!)) k++;
  return k;
}

/** Whether a string starting at `k` (on its opening quote) is a key: it closes, then a colon follows. */
function keyAt(t: string, k: number): boolean {
  for (let j = k + 1; j < t.length; j++) {
    const ch = t[j];
    if (ch === '\\') j++;
    else if (ch === '\n') return false;
    else if (ch === '"') return t[skipWs(t, j + 1)] === ':';
  }
  return false;
}

/**
 * Whether the quote at `q`, inside a string, ends it. In valid JSON every quote inside a string is
 * escaped, so this only decides for quotes a model forgot to escape: one ends the string only when
 * what follows is what JSON allows next (a colon, a closing bracket, or a comma and then the next key
 * or value). Otherwise it is a quoted word in the text.
 */
function closesString(t: string, q: number, inObject: boolean): boolean {
  const k = skipWs(t, q + 1);
  const c = t[k];
  if (c === undefined || c === ':' || c === '}' || c === ']') return true;
  if (c !== ',') return false;
  const n = skipWs(t, k + 1);
  const d = t[n];
  if (d === undefined) return true;
  // In an object, the next thing is a key: a string followed by a colon.
  if (inObject) return d === '}' || (d === '"' && keyAt(t, n));
  return d === ']' || d === '"' || d === '{' || d === '[' || d === '-' || /[0-9tfn]/.test(d);
}

interface Scan {
  /** Index of the closing bracket. -1 when the reply ends first (cut off). */
  end: number;
  /** The value's text with any slips repaired. Identical to the original when it was valid. */
  text: string;
  /** The brackets do not nest (a `]` closing a `{`): this is prose, not JSON. */
  mismatch?: boolean;
}

/** Walk one JSON value starting at the bracket at `i`, repairing slips as it goes. */
function scan(t: string, i: number): Scan {
  const stack: string[] = [];
  let out = '';
  let str = false;
  for (let j = i; j < t.length; j++) {
    const ch = t[j]!;
    if (str) {
      if (ch === '\\') {
        const nx = t[j + 1];
        if (nx === undefined) break;
        if (VALID_ESCAPE.has(nx)) out += ch + nx;
        else if (nx === 'u' && /^[0-9a-fA-F]{4}$/.test(t.slice(j + 2, j + 6))) out += ch + nx;
        else if (CONTROL[nx]) out += CONTROL[nx]; // a backslash before a real line break
        else out += nx; // \_ \' \# and friends: JSON has no such escape, keep the character
        j++;
      } else if (ch === '"') {
        if (closesString(t, j, stack[stack.length - 1] === '}')) {
          str = false;
          out += ch;
        } else out += '\\"';
      } else if (ch < ' ') out += CONTROL[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
      else out += ch;
      continue;
    }
    if (ch === '"') {
      str = true;
      out += ch;
    } else if (ch === '{' || ch === '[') {
      stack.push(ch === '{' ? '}' : ']');
      out += ch;
    } else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return { end: j, text: out, mismatch: true };
      // A trailing comma before the close: drop it.
      out = out.replace(/,\s*$/, '');
      out += ch;
      if (!stack.length) return { end: j, text: out };
    } else if (ch === '/' && t[j + 1] === '/') {
      // A // comment: skip to the end of the line.
      while (j < t.length && t[j] !== '\n') j++;
      out += '\n';
    } else if (/[A-Za-z]/.test(ch)) {
      // Bare words: JSON's literals, or Python's spelling of them.
      WORD.lastIndex = j;
      const word = WORD.exec(t)![0];
      out += word === 'True' ? 'true' : word === 'False' ? 'false' : word === 'None' ? 'null' : word;
      j += word.length - 1;
    } else out += ch;
  }
  return { end: -1, text: out };
}

/** Whether a slice that would not parse still looked like the model's JSON (not prose in brackets). */
const looksLikeJson = (s: string) => /^\{\s*"/.test(s) || /^\[\s*[{["]/.test(s);

export interface JsonValues {
  values: unknown[];
  /** The reply had a bracket in it at all. */
  sawJson: boolean;
  /** The reply's JSON stopped before its closing bracket (the model ran out of tokens). */
  cutOff: boolean;
  /** A value that looked like JSON did not parse, even after repair. */
  broken: boolean;
}

/** Every JSON value (object or array) in a model reply, in order. Prose, code fences and <think> blocks are skipped. */
export function jsonValues(reply: unknown): JsonValues {
  const t = replyText(reply)
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
    .replace(/^[\s\S]*<\/think(?:ing)?>/i, '');
  const res: JsonValues = { values: [], sawJson: false, cutOff: false, broken: false };
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== '{' && t[i] !== '[') continue;
    res.sawJson = true;
    const s = scan(t, i);
    if (s.end < 0) {
      // Everything after this bracket belongs to a value that never closed. Reading objects from
      // inside it would return pieces of it (a JSON example in a README draft) as if they were the answer.
      if (looksLikeJson(t.slice(i))) {
        res.cutOff = true;
        break;
      }
      continue;
    }
    if (s.mismatch) continue;
    try {
      res.values.push(JSON.parse(s.text));
      i = s.end;
    } catch {
      // Prose in brackets ("proposal [0]", "[see below]"): keep scanning. A JSON-looking value that will
      // not parse is skipped whole, for the same reason as a cut-off one.
      if (looksLikeJson(t.slice(i, s.end + 1))) {
        res.broken = true;
        i = s.end;
      }
    }
  }
  return res;
}

/** The error for a reply with nothing usable in it, saying which way it failed. */
function failure(v: JsonValues, raw: unknown): ReplyError {
  const text = replyText(raw);
  if (!v.sawJson) return new ReplyError('no JSON in reply', text);
  if (v.cutOff) return new ReplyError(`reply JSON did not parse: it was cut off after ${text.length} characters`, text);
  return new ReplyError('reply JSON did not parse', text);
}

/** First JSON value in a model reply (models wrap JSON in prose and code fences). */
export function extractJson<T>(text: unknown): T {
  const v = jsonValues(text);
  // Prefer an object or a list of objects over stray prose like "proposal [0]".
  const first = v.values.find((x) => !Array.isArray(x) || x.some((e) => e && typeof e === 'object')) ?? v.values[0];
  if (first === undefined) throw failure(v, text);
  return first as T;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/**
 * A list of objects from a model reply, whatever shape the model chose: a bare list, a list under
 * `key` (or under any single list field, e.g. {"reviews":[...]}), one object, or several objects in a row.
 */
export function extractList<T extends object>(text: unknown, key?: string): T[] {
  const v = jsonValues(text);
  const objs = (xs: unknown[]) => xs.filter(isObj) as T[];
  for (const x of v.values) if (Array.isArray(x) && x.some(isObj)) return objs(x);
  for (const x of v.values) {
    if (!isObj(x)) continue;
    if (key && Array.isArray(x[key])) return objs(x[key] as unknown[]);
    const lists = Object.values(x).filter(Array.isArray);
    if (lists.length === 1 && (lists[0]!.length === 0 || lists[0]!.some(isObj))) return objs(lists[0]!);
  }
  if (v.values.some((x) => Array.isArray(x) && !x.length)) return [];
  const loose = objs(v.values);
  if (!loose.length) throw failure(v, text);
  return loose;
}

/**
 * The first object in a reply that has every field in `required`, for replies that must be one object
 * of a known shape. Unlike extractList it never reads a list field as the answer, so a plan like
 * {"applies":true,"files":[]} is the plan, not an empty list.
 */
export function extractObject<T extends object>(text: unknown, required: readonly string[]): T {
  const v = jsonValues(text);
  const fits = (x: unknown): x is T => isObj(x) && required.every((k) => k in x);
  for (const x of v.values) {
    if (fits(x)) return x;
    if (Array.isArray(x)) {
      const inner = x.find(fits);
      if (inner) return inner;
    }
  }
  if (v.values.length && !v.cutOff && !v.broken) throw new ReplyError(`reply JSON has no ${required.map((k) => `"${k}"`).join(', ')}`, replyText(text));
  throw failure(v, text);
}
