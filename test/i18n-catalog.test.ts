import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const i18n = '../ui/lib/i18n.js';
const frPath = '../ui/lib/i18n/fr.js';
const esPath = '../ui/lib/i18n/es.js';
const place = (s: string) => [...new Set([...s.matchAll(/\{(\d+)\}/g)].map((m) => m[1]))];

describe('translation catalogs', () => {
  for (const lang of ['fr', 'es']) {
    it(`${lang}: a translation only uses {n} placeholders its English key has, and keeps every one that is not a plural ending`, async () => {
      const cat: Record<string, string> = (await import(`../ui/lib/i18n/${lang}.js`)).default;
      const bad = Object.entries(cat).filter(([k, v]) => v && (!place(v).every((n) => place(k).includes(n)) || (place(k).length === 1 && place(v).length === 0))).map(([k]) => k);
      assert.deepEqual(bad, []);
    });
    it(`${lang}: no key is defined twice, so a later entry cannot silently replace an earlier one`, () => {
      const src = readFileSync(new URL(`../ui/lib/i18n/${lang}.js`, import.meta.url), 'utf8');
      const keys = [...src.matchAll(/^ ("(?:[^"\\]|\\.)*"):/gm)].map((m) => m[1]);
      const seen = new Set<string>();
      const dup = keys.filter((k) => { const was = seen.has(String(k)); seen.add(String(k)); return was; });
      assert.deepEqual(dup, []);
    });
  }

  it('turns a blocked task’s whole note into French, with no English left in it', async () => {
    const { tr, useCatalog } = await import(i18n);
    useCatalog('fr', (await import(frPath)).default);
    assert.equal(tr('Needs you to look at the error in the task log'), 'À vous de regarder l’erreur dans le journal de la tâche');
    assert.equal(tr('Autobots hit an unexpected error while preparing or delivering, after 3 attempts.'), 'Autobots a rencontré une erreur inattendue pendant la préparation ou la livraison, après 3 tentatives.');
    const why = tr('Bionic could not answer: no answer in 120s, and it has stopped 7 times in a row. The task itself never ran to the end. Use "Retry with…" to pick a different engine, or open Providers to see why bionic is failing.');
    assert.doesNotMatch(why, /\b(could|answer|stopped|never|Use|open)\b/);
    assert.equal(tr('merged to main after the checks passed'), 'fusionné dans main après la réussite des vérifications');
  });

  it('turns the same notes into Spanish', async () => {
    const { tr, useCatalog } = await import(i18n);
    useCatalog('es', (await import(esPath)).default);
    assert.equal(tr('Look at the error in the task log'), 'Mira el error en el registro de la tarea');
    assert.equal(tr('kept on branch autobots/ab12cd34: the repo has no checks, so it was not merged to main'), 'conservado en la rama autobots/ab12cd34: el repositorio no tiene comprobaciones, así que no se fusionó en main');
  });
});
