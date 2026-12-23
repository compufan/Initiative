import { describe, expect, it } from 'vitest';
import { fensterFuer, irgendeinFenster } from './pushFenster.js';

const lage = (fenster: string, instanz: string | null, sichtbar = false) => ({
  fenster,
  instanz,
  sichtbar,
});

describe('Welches Fenster eine Mitteilung öffnet', () => {
  it('eine Mitteilung aus A holt ein Fenster in A, nicht das sichtbare in B', () => {
    const liste = [lage('b', 'verein', true), lage('a', 'haupt'), lage('a2', 'haupt')];
    expect(fensterFuer(liste, 'haupt')).toBe('a');
    expect(fensterFuer([...liste, lage('a3', 'haupt', true)], 'haupt')).toBe('a3');
    expect(fensterFuer(liste, 'verein')).toBe('b');
  });

  it('kein Fenster in der Instanz: keins (dann öffnet der Arbeiter ein neues)', () => {
    expect(fensterFuer([lage('b', 'verein', true)], 'haupt')).toBeNull();
    expect(irgendeinFenster([lage('b', 'verein'), lage('c', 'orden', true)])).toBe('c');
  });

  it('ohne Instanzen wie bisher: das sichtbare, sonst das erste', () => {
    expect(fensterFuer([lage('x', null), lage('y', null, true)], null)).toBe('y');
    expect(fensterFuer([lage('x', null)], null)).toBe('x');
    expect(fensterFuer([], null)).toBeNull();
    // Ein Fenster ohne Antwort zählt als erste Instanz.
    expect(fensterFuer([lage('x', null)], 'haupt')).toBe('x');
  });
});
