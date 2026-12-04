import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

// The UI's translator is plain browser JavaScript; its pure part runs here too.
const i18n = '../ui/lib/i18n.js';
const fr = '../ui/lib/i18n/fr.js';
const es = '../ui/lib/i18n/es.js';

describe('translation', () => {
  it('never mixes languages: a short pattern does not translate around a piece of an English sentence', async () => {
    const { tr, useCatalog } = await import(i18n);
    useCatalog('fr', { '{0} of {1}': '{0} sur {1}', '{0} on {1}': '{0} sur {1}', 'in {0}d': 'dans {0} j', 'Cancel': 'Annuler' });
    assert.equal(tr('3 of 4'), '3 sur 4');
    assert.equal(tr('in 2d'), 'dans 2 j');
    // The screenshot's bugs: an untranslated sentence stays whole rather than "instead sur quietly", "12 pts ahead sur pace".
    const sentence = 'A listed account that is not signed in shows as a gap instead of quietly not counting.';
    assert.equal(tr(sentence), sentence);
    assert.equal(tr('12 pts ahead of pace'), '12 pts ahead of pace');
    // A known word captured by a short pattern is still translated.
    assert.equal(tr('Cancel of Cancel'), 'Annuler sur Annuler');
  });
  it('has French and Spanish for every string of the Subscriptions tab and its dialogs', async () => {
    const { tr, useCatalog } = await import(i18n);
    const samples = [
      'Your AI subscriptions', 'List every account you pay for, one email address per line, under its service.',
      'An account you list but have not connected shows as missing, so it never silently drops out of the totals. Connected accounts you leave out are still shown.',
      '12 pts ahead of an even pace', '3 pts behind an even pace', 'on an even pace', 'left this week', 'left this month',
      ' · the Google account signed in to the Antigravity app', 'How to connect', 'not seen yet', 'Check now',
      'On track: 60% left across 3 subscriptions, and none runs out before it resets.',
      'a@x.com (Cursor) is not added to autobots, so its usage is unknown and not in the totals.',
    ];
    for (const [id, path] of [['fr', fr], ['es', es]] as const) {
      useCatalog(id, (await import(path)).default);
      for (const s of samples) assert.notEqual(tr(s), s, `${id}: no translation for "${s}"`);
    }
  });
});

describe('times in translated sentences', () => {
  it('turn to the 24-hour clock', async () => {
    const { tr, useCatalog } = await import(i18n);
    useCatalog('fr', { 'Runs out {0}.': 'Épuisé {0}.', 'Friday': 'vendredi', '{0} at {1}': '{0} à {1}' });
    assert.equal(tr('Runs out Friday at 8:49 PM.'), 'Épuisé vendredi à 20:49.');
    assert.equal(tr('Runs out Friday at 12:05 AM.'), 'Épuisé vendredi à 0:05.');
  });
});
