import { describe, expect, it } from 'vitest';
import {
  aktivesPaket,
  texteKuerzen,
  vorgeschlagenesPaket,
  type Transkript,
  type WhisperPaket,
} from './spracheZuText.js';

const paket = (id: string, groesse: number): WhisperPaket => ({
  id,
  name: id,
  hinweis: '',
  schichten: 4,
  koepfe: 6,
  kopfgroesse: 64,
  groesse,
  dateien: [],
});
const katalog = {
  an: true,
  stand: 'x',
  lizenz: 'MIT',
  pakete: [paket('whisper-base', 77), paket('whisper-tiny', 42)],
};
const einstellung = { paket: null, sprache: 'de', auto: false };

describe('Modellwahl', () => {
  it('ohne Modell auf dem Gerät: keins aktiv, vorgeschlagen das kleinste', () => {
    const lage = { katalog, installiert: new Set<string>(), einstellung };
    expect(aktivesPaket(lage)).toBeNull();
    expect(vorgeschlagenesPaket(lage)?.id).toBe('whisper-tiny');
  });
  it('die eigene Wahl, wenn sie da ist – sonst irgendein vorhandenes', () => {
    const beide = new Set(['whisper-tiny', 'whisper-base']);
    expect(
      aktivesPaket({
        katalog,
        installiert: beide,
        einstellung: { ...einstellung, paket: 'whisper-tiny' },
      })?.id,
    ).toBe('whisper-tiny');
    expect(
      aktivesPaket({
        katalog,
        installiert: new Set(['whisper-base']),
        einstellung: { ...einstellung, paket: 'whisper-tiny' },
      })?.id,
    ).toBe('whisper-base');
  });
});

describe('texteKuerzen', () => {
  it('behält die neuesten', () => {
    const texte: Record<string, Transkript> = {};
    for (let i = 0; i < 5; i++) {
      texte[`m${i}`] = { text: `t${i}`, sprache: 'de', paket: 'whisper-tiny', zeit: i };
    }
    expect(Object.keys(texteKuerzen(texte, 3)).sort()).toEqual(['m2', 'm3', 'm4']);
    expect(texteKuerzen(texte, 10)).toBe(texte);
  });
});
