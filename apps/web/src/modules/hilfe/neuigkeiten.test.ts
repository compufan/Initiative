import { describe, expect, it } from 'vitest';
import {
  NEUESTE_NR,
  NEUIGKEITEN,
  alleNeuigkeiten,
  alsGesehenMerken,
  bandAusblenden,
  bandEintrag,
  BAND_TAGE,
  beimStart,
  datumText,
  neuSeit,
  zuletztGesehen,
  type Ablage,
  type Neuigkeit,
} from './neuigkeiten.js';

function ablage(): Ablage & { daten: Map<string, string> } {
  const daten = new Map<string, string>();
  return {
    daten,
    getItem: (k) => daten.get(k) ?? null,
    setItem: (k, v) => void daten.set(k, v),
  };
}

const LISTE: Neuigkeit[] = [
  { nr: 2, datum: '2026-12-08', titel: 'Zwei', punkte: ['b'] },
  { nr: 3, datum: '2026-12-15', titel: 'Drei', punkte: ['c'] },
  { nr: 1, datum: '2026-12-01', titel: 'Eins', punkte: ['a'] },
];

describe('Was ist neu', () => {
  it('liefert nur, was nach dem zuletzt gesehenen kam – neueste zuerst', () => {
    expect(neuSeit(LISTE, 1).map((n) => n.nr)).toEqual([3, 2]);
    expect(neuSeit(LISTE, 3)).toEqual([]);
    expect(neuSeit(LISTE, 0).map((n) => n.nr)).toEqual([3, 2, 1]);
    // Unbekannt (erster Start): nichts.
    expect(neuSeit(LISTE, null)).toEqual([]);
  });

  it('zeigt beim ersten Start nichts, merkt sich aber den Stand', () => {
    const a = ablage();
    expect(beimStart(LISTE, a)).toEqual([]);
    expect(zuletztGesehen(a)).toBe(3);
    // Danach gibt es nichts Neues …
    expect(beimStart(LISTE, a)).toEqual([]);
    // … bis eine neue Fassung einen Eintrag mitbringt.
    const neu = [{ nr: 4, datum: '2026-12-22', titel: 'Vier', punkte: ['d'] }, ...LISTE];
    expect(beimStart(neu, a).map((n) => n.nr)).toEqual([4]);
    // Bis das Blatt geschlossen ist, bleibt es neu (Neuladen mittendrin).
    expect(beimStart(neu, a).map((n) => n.nr)).toEqual([4]);
    alsGesehenMerken(4, a);
    expect(beimStart(neu, a)).toEqual([]);
  });

  it('übersteht Unsinn im Speicher', () => {
    const a = ablage();
    a.setItem('initiative.neuigkeiten.gesehen', 'quatsch');
    expect(zuletztGesehen(a)).toBeNull();
    expect(beimStart(LISTE, a)).toEqual([]);
    expect(zuletztGesehen(a)).toBe(3);
  });

  it('die ausgelieferte Liste ist eindeutig nummeriert und vollständig', () => {
    const nummern = NEUIGKEITEN.map((n) => n.nr);
    expect(new Set(nummern).size).toBe(nummern.length);
    expect(NEUESTE_NR).toBe(Math.max(...nummern));
    expect(alleNeuigkeiten()[0]?.nr).toBe(NEUESTE_NR);
    for (const eintrag of NEUIGKEITEN) {
      expect(eintrag.datum).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(eintrag.titel.trim()).not.toBe('');
      expect(eintrag.punkte.length).toBeGreaterThan(0);
    }
  });

  it('schreibt das Datum aus', () => {
    expect(datumText('2026-12-22')).toBe('22. Dezember 2026');
    expect(datumText('kaputt')).toBe('kaputt');
  });

  it('zeigt das Band zwei Wochen lang für den neuesten Eintrag, bis er gelesen oder weggetippt ist', () => {
    const a = ablage();
    const am15 = Date.UTC(2026, 11, 15, 12);
    expect(bandEintrag(LISTE, a, am15)?.nr).toBe(3);
    // Auch auf einem Gerät, das die Fassung zum ersten Mal sieht.
    beimStart(LISTE, a);
    expect(bandEintrag(LISTE, a, am15)?.nr).toBe(3);
    // Nach Ablauf der Frist nicht mehr.
    const spaeter = Date.UTC(2026, 11, 15) + (BAND_TAGE + 1) * 24 * 60 * 60 * 1000;
    expect(bandEintrag(LISTE, a, spaeter)).toBeNull();
    // Weggetippt: weg, bis ein neuerer Eintrag kommt.
    bandAusblenden(3, a);
    expect(bandEintrag(LISTE, a, am15)).toBeNull();
    const mitNeuem = [...LISTE, { nr: 4, datum: '2026-12-16', titel: 'Vier', punkte: ['d'] }];
    expect(bandEintrag(mitNeuem, a, am15 + 24 * 60 * 60 * 1000)?.nr).toBe(4);
  });

  it('zeigt kein Band ohne Einträge oder mit kaputtem Datum', () => {
    expect(bandEintrag([], ablage())).toBeNull();
    expect(bandEintrag([{ nr: 1, datum: 'bald', titel: 'x', punkte: [] }], ablage())).toBeNull();
  });

  it('hat keine höhere Nummer mit älterem Datum', () => {
    const sortiert = [...NEUIGKEITEN].sort((a, b) => a.nr - b.nr);
    for (let i = 1; i < sortiert.length; i += 1) {
      expect(sortiert[i]!.datum >= sortiert[i - 1]!.datum).toBe(true);
    }
  });
});
