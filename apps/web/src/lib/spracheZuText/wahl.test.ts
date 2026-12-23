import { describe, expect, it } from 'vitest';
import type { WhisperPaket } from './ablage.js';
import { empfehlungAus, langsamHier, modellVorwahl, wlanHinweis, WLAN_AB } from './wahl.js';

const paket = (id: string, groesse: number, fuer?: string): WhisperPaket => ({
  id,
  name: id,
  hinweis: '',
  schichten: 4,
  koepfe: 6,
  kopfgroesse: 64,
  groesse,
  fuer,
  dateien: [],
});

const katalog = {
  pakete: [
    paket('whisper-tiny', 41, 'schwach'),
    paket('whisper-base', 78, 'schwach'),
    paket('whisper-small', 250, 'prozessor'),
    paket('whisper-large-v3-turbo', 760, 'grafik'),
  ],
};
const lage = (installiert: string[], zuletzt: string | null = null) => ({
  katalog,
  installiert: new Set(installiert),
  einstellung: { paket: zuletzt },
});

describe('modellVorwahl', () => {
  it('1. das zuletzt benutzte, wenn es noch geladen ist – auch gegen die Empfehlung', () => {
    expect(
      modellVorwahl(lage(['whisper-tiny', 'whisper-small'], 'whisper-tiny'), 'prozessor')?.id,
    ).toBe('whisper-tiny');
    expect(
      modellVorwahl(lage(['whisper-large-v3-turbo'], 'whisper-large-v3-turbo'), 'schwach')?.id,
    ).toBe('whisper-large-v3-turbo');
  });

  it('2. zuletzt benutztes entfernt: von den geladenen das passendste', () => {
    // Empfohlen wäre Small (Prozessor); geladen sind Tiny und Base → Base.
    expect(
      modellVorwahl(lage(['whisper-tiny', 'whisper-base'], 'whisper-small'), 'prozessor')?.id,
    ).toBe('whisper-base');
    // Die Empfehlung ist geladen → die.
    expect(modellVorwahl(lage(['whisper-tiny', 'whisper-small']), 'prozessor')?.id).toBe(
      'whisper-small',
    );
    // Nur ein „zu grosses“ geladen: lieber das als gleich laden.
    expect(modellVorwahl(lage(['whisper-small']), 'schwach')?.id).toBe('whisper-small');
  });

  it('3. nichts geladen: die Empfehlung für dieses Gerät', () => {
    expect(modellVorwahl(lage([]), 'grafik')?.id).toBe('whisper-large-v3-turbo');
    expect(modellVorwahl(lage([]), 'prozessor')?.id).toBe('whisper-small');
    expect(modellVorwahl(lage([]), 'schwach')?.id).toBe('whisper-base');
    // Zuletzt benutzt, aber nicht mehr geladen: zählt nicht.
    expect(modellVorwahl(lage([], 'whisper-tiny'), 'prozessor')?.id).toBe('whisper-small');
  });

  it('„Nochmal mit anderem Modell“: nicht das, von dem der Text stammt', () => {
    const l = lage(['whisper-tiny', 'whisper-base'], 'whisper-tiny');
    expect(modellVorwahl(l, 'prozessor', 'whisper-tiny')?.id).toBe('whisper-base');
    // Kein anderes geladen: die Empfehlung unter den anderen.
    expect(
      modellVorwahl(lage(['whisper-tiny'], 'whisper-tiny'), 'prozessor', 'whisper-tiny')?.id,
    ).toBe('whisper-small');
    expect(
      modellVorwahl(lage(['whisper-small'], 'whisper-small'), 'prozessor', 'whisper-small')?.id,
    ).toBe('whisper-base');
  });

  it('nur ein Modell im Katalog: das, auch beim „anderen Modell“', () => {
    const eins = {
      katalog: { pakete: [paket('whisper-tiny', 41)] },
      installiert: new Set<string>(),
      einstellung: { paket: null },
    };
    expect(modellVorwahl(eins, 'grafik', 'whisper-tiny')?.id).toBe('whisper-tiny');
  });

  it('ohne Katalog: keins', () => {
    expect(
      modellVorwahl(
        { katalog: null, installiert: new Set(), einstellung: { paket: null } },
        'grafik',
      ),
    ).toBeNull();
  });
});

describe('empfehlungAus', () => {
  it('älterer Server ohne `fuer`: das kleinste', () => {
    expect(empfehlungAus([paket('b', 78), paket('t', 41)], 'grafik')?.id).toBe('t');
  });
});

describe('Hinweise im Blatt', () => {
  it('Turbo ohne Grafikeinheit warnt, mit nicht – und ungeprüft auch nicht', () => {
    expect(langsamHier({ fuer: 'grafik' }, false)).toBe(true);
    expect(langsamHier({ fuer: 'grafik' }, true)).toBe(false);
    expect(langsamHier({ fuer: 'grafik' }, null)).toBe(false);
    expect(langsamHier({ fuer: 'prozessor' }, false)).toBe(false);
  });

  it('WLAN: im Mobilfunk immer, sonst ab der Grösse, im WLAN nie', () => {
    expect(wlanHinweis(1, { type: 'cellular' })).toMatch(/Mobilfunk/);
    expect(wlanHinweis(1, { saveData: true })).toMatch(/WLAN/);
    expect(wlanHinweis(WLAN_AB, { type: 'wifi' })).toBeNull();
    expect(wlanHinweis(WLAN_AB, undefined)).toMatch(/WLAN/);
    expect(wlanHinweis(WLAN_AB - 1, null)).toBeNull();
  });
});
