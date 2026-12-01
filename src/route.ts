/**
 * Work out which project a sentence in the command box is about, so nobody has to pick one first.
 *
 *   "In Hexalt, ensure that the footer links work"  → Hexalt
 *   "Add a README to every repo that lacks one"     → all projects
 *   "Add a button to the page"                      → nothing named: the box asks "In which project?"
 *
 * Deterministic on purpose (no model call): it runs on every submit and must never be slow or wrong in a surprising way.
 */

export interface Routed {
  /** The one project the text names, or null when it names none or is ambiguous. */
  repo: string | null;
  /** The text is about every project ("all my repos…"). */
  all: boolean;
  /** Projects the text mentions at all, in the order they appear: what to suggest when `repo` is null. */
  candidates: string[];
}

/** "Hex-Alt_web" and "hex alt web" compare equal. */
const norm = (s: string): string => s.toLowerCase().replace(/[-_.\s]+/g, ' ').trim();
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// "all projects", "every repo", "no project fails CI", "any of my repos", "across projects": a quantifier over projects means all of them.
const ALL = /\b(?:all|every|each|no|any|across)\b(?:\s+\w+){0,2}?\s+(?:projects?|repos?|repositories)\b/i;
// "in Hexalt", "for the hexalt project", "on repo hexalt": the name is being used as a place, not a coincidence.
// "in the app" is only a place when the name is long enough not to be an ordinary word.
const PLACE_BEFORE = /(?:^|[\s(])(?:in|for|on|inside|within|at)\s+(?:(?:project|repo|repository)\s+)?$/;
const PLACE_BEFORE_THE = /(?:^|[\s(])(?:in|for|on|inside|within|at)\s+(?:the|my|our)\s+(?:(?:project|repo|repository)\s+)?$/;
const PLACE_AFTER = /^\s*(?:project|repo|repository)\b/;
const LABEL = /^\s*[:,]/; // "Hexalt: add a button", "Hexalt, add a button" (only counts at the very start)

interface Hit {
  name: string;
  at: number;
  end: number;
  strong: boolean;
}

export function routeText(text: string, repos: readonly string[]): Routed {
  const t = norm(text);
  const all = ALL.test(text);
  const hits: Hit[] = [];
  for (const name of repos) {
    const n = norm(name);
    if (!n) continue;
    const re = new RegExp(`(?<![a-z0-9])${esc(n)}(?![a-z0-9])`, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(t))) {
      const before = t.slice(0, m.index);
      const after = t.slice(m.index + n.length);
      const strong = PLACE_BEFORE.test(before) || (n.length >= 4 && PLACE_BEFORE_THE.test(before)) || PLACE_AFTER.test(after) || (m.index === 0 && LABEL.test(after));
      hits.push({ name, at: m.index, end: m.index + n.length, strong });
    }
  }
  // "hexalt web" must not also count as a mention of a project called "hexalt".
  const kept = hits.filter((h) => !hits.some((o) => o !== h && o.name !== h.name && o.at <= h.at && o.end >= h.end && o.end - o.at > h.end - h.at));
  kept.sort((a, b) => a.at - b.at);
  const candidates = [...new Set(kept.map((h) => h.name))];
  const strong = [...new Set(kept.filter((h) => h.strong).map((h) => h.name))];
  let repo: string | null = null;
  if (!all) {
    if (strong.length) repo = strong[0]!; // "In Hexalt, … like Foo does": the first place named is the one meant
    else if (candidates.length === 1 && norm(candidates[0]!).length >= 4) repo = candidates[0]!; // a bare name, long enough not to be a common word
  }
  return { repo, all, candidates };
}
