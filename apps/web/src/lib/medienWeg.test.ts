import { describe, expect, it } from 'vitest';
import { medienWeg } from './medienWeg.js';

const DATEI = 'https://app.test/api/v1/media/01a0';

describe('medienWeg', () => {
  it('hängt den Weg an den Pfad', () => {
    expect(medienWeg(DATEI, 'bytes')).toBe(`${DATEI}/bytes`);
    expect(medienWeg(DATEI, 'miniatur', 'kante=320')).toBe(`${DATEI}/miniatur?kante=320`);
  });

  it('lässt die Instanz in der Abfrage stehen', () => {
    expect(medienWeg(`${DATEI}?instanz=orden`, 'bytes')).toBe(`${DATEI}/bytes?instanz=orden`);
    expect(medienWeg(`${DATEI}?instanz=orden`, 'miniatur', 'kante=320')).toBe(
      `${DATEI}/miniatur?instanz=orden&kante=320`,
    );
  });

  it('ändert verschlüsselte und lokale Adressen nicht', () => {
    for (const url of ['/e2e-medien/a1?q=x&t=image%2Fjpeg', 'blob:https://app.test/1'])
      expect(medienWeg(url, 'bytes')).toBe(url);
  });
});
