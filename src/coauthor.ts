// Autobots' own git identity. Every commit an autobots task makes names it as a co-author, so GitHub,
// GitHub Desktop and `git log` show the work as made with autobots rather than by the user alone.

export const AUTOBOTS_NAME = 'Autobots';
/** Not a real mailbox, and not an address any GitHub account can verify, so the credit can never land on someone else's profile. */
export const AUTOBOTS_EMAIL = 'autobots@localhost';
export const AUTOBOTS_TRAILER = `Co-authored-by: ${AUTOBOTS_NAME} <${AUTOBOTS_EMAIL}>`;

/** Is the autobots co-author trailer already on this message? Matched loosely: git and GitHub ignore the key's case. */
export function hasCoAuthor(text: string): boolean {
  return new RegExp(`^co-authored-by:\\s*${AUTOBOTS_NAME}\\s*<${AUTOBOTS_EMAIL.replace(/\./g, '\\.')}>\\s*$`, 'im').test(text);
}

/**
 * Adds the autobots co-author trailer to a commit message or pull request body. It joins a trailer block that
 * already ends the text (such as `Autobots-Task: …`), or starts one after a blank line, which is where git looks.
 */
export function withCoAuthor(text: string): string {
  const t = text.trimEnd();
  if (hasCoAuthor(t)) return t;
  if (!t) return AUTOBOTS_TRAILER;
  const last = t.slice(t.lastIndexOf('\n\n') + 1).trim();
  const endsInTrailers = t.includes('\n\n') && last.split('\n').every((l) => /^[\w-]+:\s\S/.test(l));
  return `${t}${endsInTrailers ? '\n' : '\n\n'}${AUTOBOTS_TRAILER}`;
}
