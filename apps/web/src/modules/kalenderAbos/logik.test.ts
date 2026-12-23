import { describe, expect, it } from 'vitest';
import type { AboTerminDto } from './kalenderAboApi.js';
import { abgerufenText, aboNachTag, aboTage, adresseFehler } from './logik.js';

const termin = (teil: Partial<AboTerminDto>): AboTerminDto => ({
  aboId: 'a',
  conversationId: 'c',
  aboName: 'Feiertage',
  farbe: '#f97316',
  uid: 'u',
  titel: 'Termin',
  beginn: '2027-01-01T00:00:00Z',
  ende: '2027-01-01T01:00:00Z',
  ganztags: false,
  ort: null,
  beschreibung: null,
  erinnerungMinuten: null,
  tag: null,
  bisTag: null,
  ...teil,
});

describe('Tage eines abonnierten Termins', () => {
  it('nimmt bei ganztägigen die Tage des Anbieters, ohne den Endtag', () => {
    expect(aboTage(termin({ ganztags: true, tag: '2027-01-06', bisTag: '2027-01-07' }))).toEqual([
      '2027-01-06',
    ]);
    expect(aboTage(termin({ ganztags: true, tag: '2027-02-27', bisTag: '2027-03-02' }))).toEqual([
      '2027-02-27',
      '2027-02-28',
      '2027-03-01',
    ]);
    // Ohne Ende: ein Tag.
    expect(aboTage(termin({ ganztags: true, tag: '2027-12-31', bisTag: null }))).toEqual([
      '2027-12-31',
    ]);
  });

  it('deckelt sehr lange Termine', () => {
    expect(
      aboTage(termin({ ganztags: true, tag: '2027-01-01', bisTag: '2028-01-01' })),
    ).toHaveLength(62);
  });

  it('zählt ein Ende um Mitternacht zum Vortag', () => {
    const beginn = new Date(2027, 4, 1, 20, 0);
    const ende = new Date(2027, 4, 2, 0, 0);
    expect(aboTage(termin({ beginn: beginn.toISOString(), ende: ende.toISOString() }))).toEqual([
      '2027-05-01',
    ]);
  });

  it('gruppiert je Tag, ganztägige zuerst', () => {
    const abend = new Date(2027, 0, 6, 19, 0).toISOString();
    const karte = aboNachTag([
      termin({ uid: 'spiel', titel: 'Heimspiel', beginn: abend, ende: abend }),
      termin({
        uid: 'fei',
        titel: 'Dreikönig',
        ganztags: true,
        tag: '2027-01-06',
        bisTag: '2027-01-07',
      }),
    ]);
    expect(karte.get('2027-01-06')?.map((t) => t.titel)).toEqual(['Dreikönig', 'Heimspiel']);
  });
});

describe('Adresse eines Kalenders', () => {
  it('lässt Web-Adressen und webcal zu, sonst nichts', () => {
    expect(adresseFehler('https://example.org/feiertage.ics')).toBeNull();
    expect(adresseFehler('webcal://example.org/feiertage.ics')).toBeNull();
    // http lehnt erst der Server ab (Testserver mit eingetragenem Namen gehen dort).
    expect(adresseFehler('http://example.org/feiertage.ics')).toBeNull();
    expect(adresseFehler('ftp://example.org/x.ics')).toMatch(/https/);
    expect(adresseFehler('https://nutzer:pw@example.org/x.ics')).toMatch(/nicht erlaubt/);
    expect(adresseFehler('kein link')).toMatch(/gültige/);
    expect(adresseFehler('  ')).toMatch(/eintragen/);
  });

  it('sagt, wann zuletzt geholt wurde', () => {
    const jetzt = new Date('2027-01-01T12:00:00Z');
    expect(abgerufenText(null, jetzt)).toBe('noch nicht abgerufen');
    expect(abgerufenText('2027-01-01T11:30:00Z', jetzt)).toBe('vor 30 Min. abgerufen');
    expect(abgerufenText('2027-01-01T06:00:00Z', jetzt)).toBe('vor 6 Std. abgerufen');
    expect(abgerufenText('2026-12-25T12:00:00Z', jetzt)).toBe('vor 7 Tagen abgerufen');
  });
});
