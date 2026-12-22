import { describe, expect, it } from 'vitest';
import { groesse, vorZeit } from './uebersichtFormat.js';

describe('Übersicht: Anzeigehilfen', () => {
  it('formatiert Grössen dezimal', () => {
    expect(groesse(0)).toBe('0 B');
    expect(groesse(999)).toBe('999 B');
    expect(groesse(1_234_567)).toBe('1,2 MB');
    expect(groesse(256_000_000_000)).toBe('256 GB');
    expect(groesse(null)).toBe('–');
  });

  it('nennt relative Zeiten', () => {
    const jetzt = new Date('2026-12-22T12:00:00Z');
    expect(vorZeit(null, jetzt)).toBe('nie');
    expect(vorZeit('2026-12-22T11:59:50Z', jetzt)).toBe('gerade eben');
    expect(vorZeit('2026-12-22T11:20:00Z', jetzt)).toBe('vor 40 Minuten');
    expect(vorZeit('2026-12-22T10:00:00Z', jetzt)).toBe('vor 2 Stunden');
    expect(vorZeit('2026-12-19T12:00:00Z', jetzt)).toBe('vor 3 Tagen');
  });
});
