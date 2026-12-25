import { describe, expect, it } from 'vitest';
import { stellen, vereinfachen } from './seitensuche.js';

describe('Seitensuche', () => {
  it('findet unabhängig von Gross/Klein und Umlautpunkten', () => {
    expect(stellen('Über Mich – über alles', 'uber')).toEqual([0, 12]);
    expect(stellen('Mitteilungen\nerlauben', 'mitteilungen erl')).toEqual([0]);
  });
  it('ein Buchstabe ist noch keine Suche', () => {
    expect(stellen('aaa', 'a')).toEqual([]);
  });
  it('behält die Länge, damit die Stellen passen', () => {
    for (const t of ['Straße 🍺 İstanbul', 'ﬁn', 'e\u0301']) {
      expect(vereinfachen(t)).toHaveLength(t.length);
    }
  });
});
