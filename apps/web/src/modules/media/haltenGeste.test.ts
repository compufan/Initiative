import { describe, expect, it } from 'vitest';
import {
  ABBRECHEN_LINKS_PX,
  ABBRECHEN_MIN_PX,
  ABBRECHEN_PX,
  MINDEST_MS,
  SPERREN_PX,
  abbrechenSchwelle,
  abbruchFortschritt,
  beimLoslassen,
  haltenLage,
} from './haltenGeste.js';

describe('Gedrückthalten zum Aufnehmen', () => {
  it('bleibt bei kleinen Bewegungen in der Aufnahme', () => {
    expect(haltenLage(0, 0)).toBe('aufnahme');
    expect(haltenLage(-40, -30)).toBe('aufnahme');
    expect(haltenLage(ABBRECHEN_MIN_PX - 1, 0, 10)).toBe('aufnahme');
  });

  it('bricht nach rechts ab, auch mit wenig Platz bis zum Rand', () => {
    expect(haltenLage(ABBRECHEN_PX, 0)).toBe('abbrechen');
    // Knopfmitte 30 px vor dem Rand: 24 px genügen.
    expect(abbrechenSchwelle(30)).toBe(24);
    expect(haltenLage(24, 0, 30)).toBe('abbrechen');
    expect(haltenLage(23, 0, 30)).toBe('aufnahme');
    // Nie unter die Mindestschwelle, nie über die Höchstschwelle.
    expect(abbrechenSchwelle(5)).toBe(ABBRECHEN_MIN_PX);
    expect(abbrechenSchwelle(500)).toBe(ABBRECHEN_PX);
  });

  it('der alte Weg nach links bricht weiterhin ab, oben sperrt', () => {
    expect(haltenLage(-ABBRECHEN_LINKS_PX, 0)).toBe('abbrechen');
    expect(haltenLage(0, -SPERREN_PX)).toBe('sperren');
    // Schräg: Abbrechen geht vor.
    expect(haltenLage(ABBRECHEN_PX + 5, -SPERREN_PX - 5)).toBe('abbrechen');
    expect(haltenLage(-20, -SPERREN_PX - 10)).toBe('sperren');
  });

  it('zeigt den Fortschritt des Abbrechens', () => {
    expect(abbruchFortschritt(0)).toBe(0);
    expect(abbruchFortschritt(ABBRECHEN_PX / 2)).toBe(0.5);
    expect(abbruchFortschritt(12, 30)).toBe(0.5);
    expect(abbruchFortschritt(500)).toBe(1);
    expect(abbruchFortschritt(-50)).toBe(0);
  });

  it('ein kurzer Tipp sendet nichts, gesperrt läuft weiter', () => {
    expect(beimLoslassen(MINDEST_MS - 1, false)).toBe('verwerfen');
    expect(beimLoslassen(MINDEST_MS, false)).toBe('senden');
    expect(beimLoslassen(100, true)).toBe('weiter');
  });
});
