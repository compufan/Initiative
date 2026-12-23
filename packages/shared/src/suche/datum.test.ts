/**
 * Datumsangaben in der Dateisuche – alles in Ortszeit, `bis` ausschliesslich.
 */
import { describe, expect, it } from 'vitest';
import { datumAusSuche } from './datum.js';

/** Dienstag, 23. Dezember 2026, 15:00 Ortszeit. */
const JETZT = new Date(2026, 11, 23, 15, 0);

function d(j: number, m: number, t = 1): Date {
  return new Date(j, m - 1, t);
}

function zeitraum(q: string, jetzt = JETZT) {
  const r = datumAusSuche(q, jetzt);
  return r && { von: r.von, bis: r.bis, rest: r.rest, beschreibung: r.beschreibung };
}

describe('datumAusSuche', () => {
  it('Jahr, Monat, Tag', () => {
    expect(zeitraum('2025')).toEqual({
      von: d(2025, 1),
      bis: d(2026, 1),
      rest: '',
      beschreibung: '2025',
    });
    expect(zeitraum('Dezember 2025')).toMatchObject({
      von: d(2025, 12),
      bis: d(2026, 1),
      beschreibung: 'Dezember 2025',
    });
    for (const q of ['Dez 2025', 'dez. 2025', 'DEZEMBER 2025', '12.2025', '12/2025', '2025-12']) {
      expect(zeitraum(q), q).toMatchObject({ von: d(2025, 12), bis: d(2026, 1) });
    }
    expect(zeitraum('24.12.2025')).toMatchObject({
      von: d(2025, 12, 24),
      bis: d(2025, 12, 25),
      beschreibung: '24.12.2025',
    });
    for (const q of ['24.12.25', '2025-12-24', '24. Dezember 2025', '24 Dez 2025']) {
      expect(zeitraum(q), q).toMatchObject({ von: d(2025, 12, 24), bis: d(2025, 12, 25) });
    }
    expect(zeitraum('März 2024')).toMatchObject({ von: d(2024, 3), bis: d(2024, 4) });
    expect(zeitraum('maerz 2024')).toMatchObject({ von: d(2024, 3) });
    expect(zeitraum('Mrz 2024')).toMatchObject({ von: d(2024, 3) });
    expect(zeitraum('Jänner 2024')).toMatchObject({ von: d(2024, 1) });
  });

  it('Tag ohne Jahr: dieses Jahr, sonst das letzte', () => {
    expect(zeitraum('24.12.')).toMatchObject({ von: d(2025, 12, 24), bis: d(2025, 12, 25) });
    expect(zeitraum('23.12.')).toMatchObject({ von: d(2026, 12, 23) });
    expect(zeitraum('1.3.')).toMatchObject({ von: d(2026, 3, 1) });
    expect(zeitraum('24. Dez')).toMatchObject({ von: d(2025, 12, 24) });
    // Schalttag: der letzte, den es gab.
    expect(zeitraum('29.2.')).toMatchObject({ von: d(2024, 2, 29) });
    expect(zeitraum('31.02.2025')).toBeNull();
    expect(zeitraum('1.5')).toBeNull();
  });

  it('Monat und Jahreszeit allein: der letzte, der schon begonnen hat', () => {
    expect(zeitraum('Dezember')).toMatchObject({ von: d(2026, 12), bis: d(2027, 1) });
    expect(zeitraum('Mai')).toMatchObject({ von: d(2026, 5) });
    expect(zeitraum('Januar', d(2026, 1, 10))).toMatchObject({ von: d(2026, 1) });
    expect(zeitraum('Februar', d(2026, 1, 10))).toMatchObject({ von: d(2025, 2) });
    // Abkürzungen allein sind eher Namen.
    expect(zeitraum('Jan')).toBeNull();
    expect(zeitraum('Sommer')).toMatchObject({ von: d(2026, 6), bis: d(2026, 9) });
    expect(zeitraum('Winter')).toMatchObject({ von: d(2026, 12), bis: d(2027, 3) });
    expect(zeitraum('Winter', d(2026, 7, 1))).toMatchObject({ von: d(2025, 12) });
  });

  it('Jahreszeiten mit Jahr', () => {
    expect(zeitraum('Sommer 2024')).toEqual({
      von: d(2024, 6),
      bis: d(2024, 9),
      rest: '',
      beschreibung: 'Sommer 2024',
    });
    expect(zeitraum('Frühling 2023')).toMatchObject({ von: d(2023, 3), bis: d(2023, 6) });
    expect(zeitraum('fruehjahr 2023')).toMatchObject({ von: d(2023, 3) });
    expect(zeitraum('Herbst 2022')).toMatchObject({ von: d(2022, 9), bis: d(2022, 12) });
    expect(zeitraum('Winter 2024')).toMatchObject({
      von: d(2024, 12),
      bis: d(2025, 3),
      beschreibung: 'Winter 2024/25',
    });
    expect(zeitraum('Winter 2024/25')).toMatchObject({ von: d(2024, 12), bis: d(2025, 3) });
  });

  it('relativ zu heute', () => {
    expect(zeitraum('heute')).toMatchObject({ von: d(2026, 12, 23), bis: d(2026, 12, 24) });
    expect(zeitraum('gestern')).toMatchObject({
      von: d(2026, 12, 22),
      bis: d(2026, 12, 23),
      beschreibung: 'gestern',
    });
    expect(zeitraum('vorgestern')).toMatchObject({ von: d(2026, 12, 21) });
    // Woche: Montag bis Sonntag.
    expect(zeitraum('diese Woche')).toMatchObject({ von: d(2026, 12, 21), bis: d(2026, 12, 28) });
    expect(zeitraum('letzte Woche')).toMatchObject({
      von: d(2026, 12, 14),
      bis: d(2026, 12, 21),
      beschreibung: 'letzte Woche',
    });
    expect(zeitraum('vergangene Woche')).toMatchObject({ von: d(2026, 12, 14) });
    expect(zeitraum('letzten Monat')).toMatchObject({
      von: d(2026, 11),
      bis: d(2026, 12),
      beschreibung: 'letzten Monat',
    });
    expect(zeitraum('letzten Monat', d(2026, 1, 15))).toMatchObject({
      von: d(2025, 12),
      bis: d(2026, 1),
    });
    expect(zeitraum('diesen Monat')).toMatchObject({ von: d(2026, 12) });
    expect(zeitraum('letztes Jahr')).toMatchObject({ von: d(2025, 1), bis: d(2026, 1) });
    expect(zeitraum('dieses Jahr')).toMatchObject({ von: d(2026, 1), bis: d(2027, 1) });
    expect(zeitraum('letzte 7 Tage')).toMatchObject({
      von: d(2026, 12, 17),
      bis: d(2026, 12, 24),
    });
    expect(zeitraum('letzten 3 Monate')).toMatchObject({ von: d(2026, 9, 24) });
  });

  it('seit, ab, bis, vor, nach – und Zeiträume aus zweien', () => {
    expect(zeitraum('seit Dezember 2025')).toMatchObject({
      von: d(2025, 12),
      bis: null,
      beschreibung: 'seit Dezember 2025',
    });
    expect(zeitraum('ab 2024')).toMatchObject({ von: d(2024, 1), bis: null });
    expect(zeitraum('bis 2024')).toMatchObject({ von: null, bis: d(2025, 1) });
    expect(zeitraum('vor 2020')).toMatchObject({ von: null, bis: d(2020, 1) });
    expect(zeitraum('nach Mai 2025')).toMatchObject({ von: d(2025, 6), bis: null });
    expect(zeitraum('2023 bis 2025')).toMatchObject({
      von: d(2023, 1),
      bis: d(2026, 1),
      beschreibung: '2023 bis 2025',
    });
    expect(zeitraum('von 1.12.2025 bis 24.12.2025 Fest')).toMatchObject({
      von: d(2025, 12, 1),
      bis: d(2025, 12, 25),
      rest: 'Fest',
    });
  });

  it('der Rest bleibt Suchtext', () => {
    const r = datumAusSuche('Anna und Mark im Dezember 2025', JETZT);
    expect(r?.rest).toBe('Anna und Mark');
    expect(r?.text).toBe('im Dezember 2025');
    expect(datumAusSuche('pdf Urlaub Sommer 2024 Lettland', JETZT)?.rest).toBe(
      'pdf Urlaub Lettland',
    );
    expect(datumAusSuche('Rechnung vom 24.12.2025.', JETZT)?.rest).toBe('Rechnung .');
  });

  it('keine Datumsangabe', () => {
    for (const q of [
      '',
      'Urlaub Lettland',
      'IMG_2025',
      'Rechnung-2025',
      '12345',
      '1850',
      '2099',
      'Version 1.5',
      'Januarloch',
    ]) {
      expect(datumAusSuche(q, JETZT), q).toBeNull();
    }
  });
});
