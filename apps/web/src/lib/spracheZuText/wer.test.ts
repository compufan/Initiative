import { describe, expect, it } from 'vitest';
import { wer, wortFehler, woerter } from './wer.js';

describe('Wortfehlerrate', () => {
  it('vergleicht ohne Gross/Klein und Satzzeichen', () => {
    expect(woerter('Nun, der Zauber ist gelungen!')).toEqual([
      'nun',
      'der',
      'zauber',
      'ist',
      'gelungen',
    ]);
    expect(wortFehler('nun der zauber ist gelungen', 'Nun, der Zauber ist gelungen.').fehler).toBe(
      0,
    );
  });
  it('zählt Ersetzen, Auslassen, Einfügen', () => {
    expect(wortFehler('a b c d', 'a x c').fehler).toBe(2);
    expect(wortFehler('a b', 'a b c').fehler).toBe(1);
    expect(wer([wortFehler('a b c d', 'a b c d'), wortFehler('a b', 'a')])).toBeCloseTo(1 / 6);
  });
});
