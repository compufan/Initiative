import { describe, expect, it } from 'vitest';
import { ORT_ZURUECK, freigabeHinweis } from './media.js';

describe('freigabeHinweis', () => {
  it('nennt die zurückgezogene Freigabe vor allem anderen', () => {
    expect(freigabeHinweis({ zurueckgezogen: true, sammlungName: 'Fotos' })).toBe(
      '🔒 Freigabe zurückgezogen',
    );
  });

  it('bleibt sonst beim bisherigen Hinweis', () => {
    expect(freigabeHinweis({})).not.toContain('zurückgezogen');
    expect(freigabeHinweis({ sammlungName: 'Fotos' })).toContain('Fotos');
  });
});

describe('ORT_ZURUECK', () => {
  it('hat für jede Art von Ort einen Knopftext', () => {
    for (const text of Object.values(ORT_ZURUECK)) expect(text.length).toBeGreaterThan(5);
  });
});
