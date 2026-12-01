// @ts-check
// Saved task prompts, reusable from the command box. Kept in this browser; Settings can export and import them.
const KEY = 'ab-templates';

/** @returns {string[]} */
export function templates() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch { return []; }
}
/** @param {string[]} list */
export function setTemplates(list) {
  const clean = [...new Set(list.map((x) => x.trim()).filter(Boolean))].slice(0, 50);
  try { localStorage.setItem(KEY, JSON.stringify(clean)); } catch {}
  return clean;
}
/** @param {string} text */
export const addTemplate = (text) => setTemplates([...templates(), text]);
