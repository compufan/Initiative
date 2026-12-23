import { describe, expect, it } from 'vitest';
import {
  aktivesPaket,
  empfohlenesPaket,
  modellVorwahl,
  sprachePlanen,
  texteKuerzen,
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
    expect(modellVorwahl(lage, 'prozessor')?.id).toBe('whisper-tiny');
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

describe('Empfehlung je Gerät', () => {
  const mit = (id: string, groesse: number, fuer: string) => ({ ...paket(id, groesse), fuer });
  const voll = {
    katalog: {
      ...katalog,
      pakete: [
        mit('whisper-tiny', 41, 'schwach'),
        mit('whisper-base', 78, 'schwach'),
        mit('whisper-small', 250, 'prozessor'),
        mit('whisper-large-v3-turbo', 760, 'grafik'),
      ],
    },
  };
  it('Grafikeinheit → Turbo, Prozessor → Small, schwach → Base', () => {
    expect(empfohlenesPaket(voll, 'grafik')?.id).toBe('whisper-large-v3-turbo');
    expect(empfohlenesPaket(voll, 'prozessor')?.id).toBe('whisper-small');
    expect(empfohlenesPaket(voll, 'schwach')?.id).toBe('whisper-base');
  });
  it('älterer Server ohne `fuer`: das kleinste, wie früher', () => {
    expect(empfohlenesPaket({ katalog }, 'grafik')?.id).toBe('whisper-tiny');
  });
  it('vorgewählt: die eigene Wahl nur, wenn sie geladen ist – sonst die Empfehlung', () => {
    const tiny = { ...einstellung, paket: 'whisper-tiny' };
    expect(
      modellVorwahl(
        { ...voll, installiert: new Set(['whisper-tiny']), einstellung: tiny },
        'grafik',
      )?.id,
    ).toBe('whisper-tiny');
    expect(
      modellVorwahl({ ...voll, installiert: new Set<string>(), einstellung: tiny }, 'prozessor')
        ?.id,
    ).toBe('whisper-small');
  });
});

describe('sprachePlanen', () => {
  it('für die Nachricht gewählt: fest, ohne Horchen', () => {
    expect(sprachePlanen({ sprache: 'en' }, 'de', 'tr')).toEqual({ sprache: 'en' });
    expect(sprachePlanen({ sprache: 'auto' }, 'de', null)).toEqual({ sprache: 'auto' });
  });
  it('sonst die gemerkte Sprache des Absenders, dann die Vorgabe – mit Horchen', () => {
    expect(sprachePlanen({}, 'de', 'tr')).toEqual({ sprache: 'tr', wechselnAb: 0.9 });
    expect(sprachePlanen({}, 'de', null)).toEqual({ sprache: 'de', wechselnAb: 0.9 });
    expect(sprachePlanen({}, 'de-AT', null)).toEqual({ sprache: 'de', wechselnAb: 0.9 });
  });
  it('Vorgabe „Automatisch“: erkennen', () => {
    expect(sprachePlanen({}, 'auto', null)).toEqual({ sprache: 'auto' });
  });
});
