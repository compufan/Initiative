import { describe, expect, it } from 'vitest';
import { Zerleger } from './zerleger.js';
import daten from './zerleger.testdaten.json';

/**
 * Referenz: die Bibliothek des Servers (HuggingFace `tokenizers`) mit der
 * vollständigen `tokenizer.json`. Hier nur der Ausschnitt des Wortschatzes,
 * der in den Texten vorkommt – die Nummern bleiben die echten.
 */
describe('Zerleger des Textmodells', () => {
  const nummern = daten.stuecke.map((s) => s[1] as number);
  const vocab: [string, number][] = daten.stuecke.map((s) => [s[0] as string, s[2] as number]);
  // Der kleinste Wert des ganzen Wortschatzes bestimmt den Abzug für Unbekanntes.
  vocab.push(['\u0000klein', daten.kleinster]);
  const zerleger = new Zerleger(vocab);

  it('liefert dieselben Token wie der Server', () => {
    for (const { text, ids } of daten.texte) {
      const eigene = zerleger.zerlegen(text);
      const echte = eigene.map((n, i) =>
        i === 0 || i === eigene.length - 1 ? n : (nummern[n] ?? n),
      );
      expect(echte, text).toEqual(ids);
    }
  });

  it('kürzt lange Texte und schliesst trotzdem ab', () => {
    const lang = zerleger.zerlegen('Protokoll '.repeat(500), 256);
    expect(lang.length).toBeLessThanOrEqual(256);
    expect(lang[0]).toBe(0);
    expect(lang[lang.length - 1]).toBe(2);
  });
});
