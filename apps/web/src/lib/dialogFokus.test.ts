import { describe, expect, it } from 'vitest';

import { tabZiel } from './dialogFokus.js';

describe('tabZiel – Tab bleibt im Dialog', () => {
  const liste = ['a', 'b', 'c'];

  it('springt vom letzten zum ersten', () => {
    expect(tabZiel(liste, 'c', false)).toBe('a');
  });

  it('springt mit Umschalt vom ersten zum letzten', () => {
    expect(tabZiel(liste, 'a', true)).toBe('c');
  });

  it('lässt den Browser in der Mitte selbst weiterschalten', () => {
    expect(tabZiel(liste, 'b', false)).toBeNull();
    expect(tabZiel(liste, 'b', true)).toBeNull();
  });

  it('holt einen Fokus von ausserhalb (etwa vom Dialog selbst) herein', () => {
    expect(tabZiel(liste, null, false)).toBe('a');
    expect(tabZiel(liste, 'x', true)).toBe('c');
  });

  it('tut ohne fokussierbares Element nichts', () => {
    expect(tabZiel([], null, false)).toBeNull();
  });
});
