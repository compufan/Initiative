import { describe, expect, it } from 'vitest';
import {
  aktionen,
  freiImZeitraum,
  hoechsteBelegung,
  istUeberfaellig,
  passt,
  zaehlen,
} from './logik.js';
import type { AusleiheDto, GegenstandDto } from './typen.js';

const TAG = 86_400_000;
const jetzt = new Date('2026-12-22T12:00:00Z');
const t = (tage: number) => new Date(jetzt.getTime() + tage * TAG).toISOString();

function ausleihe(teil: Partial<AusleiheDto>): AusleiheDto {
  return {
    id: 'a',
    gegenstandId: 'g',
    entleiherId: 'anna',
    entleiherName: 'Anna',
    entleiherImChat: true,
    menge: 1,
    status: 'ausgeliehen',
    von: t(-1),
    bis: t(2),
    notiz: null,
    rueckgabeNotiz: null,
    eventId: null,
    eventTitel: null,
    angelegtVon: null,
    bestaetigtVon: null,
    bestaetigtAt: null,
    ausgegebenAt: null,
    rueckgabeGemeldetAt: null,
    zurueckAt: null,
    zurueckVon: null,
    zurueckgefordertAt: null,
    ueberfaellig: false,
    createdAt: t(-1),
    ...teil,
  };
}

function gegenstand(ausleihen: AusleiheDto[], teil: Partial<GegenstandDto> = {}): GegenstandDto {
  return {
    id: 'g',
    conversationId: 'c',
    name: 'Bierbank',
    beschreibung: null,
    kategorie: null,
    menge: 10,
    lagerort: null,
    besitzerId: 'bernd',
    besitzerName: 'Bernd',
    besitzerWeg: false,
    zustand: null,
    foto: null,
    createdBy: 'bernd',
    verfuegbar: 10,
    ausleihen,
    rechte: { verwalten: false, zurueckfordern: false },
    createdAt: t(-5),
    updatedAt: t(-5),
    ...teil,
  };
}

describe('hoechsteBelegung', () => {
  it('zählt, was gleichzeitig belegt ist', () => {
    const b = (von: number, bis: number | null, menge: number) => ({
      von: von * TAG,
      bis: bis === null ? null : bis * TAG,
      menge,
    });
    const belegt = [b(0, 2, 4), b(3, 5, 6), b(1, 4, 3)];
    expect(hoechsteBelegung(belegt, 0, TAG)).toBe(4);
    expect(hoechsteBelegung(belegt, 0, 2 * TAG)).toBe(7);
    expect(hoechsteBelegung(belegt, 2 * TAG, null)).toBe(9);
    expect(hoechsteBelegung(belegt, 5 * TAG, null)).toBe(0);
    expect(hoechsteBelegung([b(10, null, 2)], 0, 10 * TAG)).toBe(0);
  });
});

describe('freiImZeitraum', () => {
  it('rechnet Teilmengen und Reservierungen ein', () => {
    const g = gegenstand([
      ausleihe({ menge: 4 }),
      ausleihe({ id: 'r', status: 'reserviert', menge: 5, von: t(5), bis: t(7) }),
      // Anfragen belegen nichts, Reservierungen von Ausgetretenen auch nicht.
      ausleihe({ id: 'q', status: 'angefragt', menge: 10, von: t(0), bis: t(9) }),
      ausleihe({
        id: 'w',
        status: 'reserviert',
        menge: 10,
        von: t(1),
        bis: t(9),
        entleiherImChat: false,
      }),
    ]);
    expect(freiImZeitraum(g, jetzt, new Date(t(1)), jetzt)).toBe(6);
    expect(freiImZeitraum(g, new Date(t(3)), new Date(t(6)), jetzt)).toBe(5);
    expect(freiImZeitraum(g, jetzt, null, jetzt)).toBe(5);
  });

  it('eine überfällige Ausleihe belegt bis auf Weiteres', () => {
    const g = gegenstand([ausleihe({ menge: 3, bis: t(-0.5) })], { menge: 3 });
    expect(freiImZeitraum(g, new Date(t(30)), new Date(t(31)), jetzt)).toBe(0);
    expect(istUeberfaellig(g.ausleihen[0]!, jetzt)).toBe(true);
  });
});

describe('Ansichten', () => {
  it('ausgeliehen, meine, überfällig, Anfragen', () => {
    const liste = [
      gegenstand([ausleihe({ bis: t(-1) })], { id: '1' }),
      gegenstand([ausleihe({ entleiherId: 'ich', status: 'reserviert', von: t(2), bis: t(3) })], {
        id: '2',
      }),
      gegenstand([ausleihe({ status: 'angefragt' })], {
        id: '3',
        rechte: { verwalten: true, zurueckfordern: true },
      }),
      gegenstand([], { id: '4' }),
    ];
    expect(zaehlen(liste, 'ich', jetzt)).toEqual({
      alle: 4,
      ausgeliehen: 1,
      meine: 1,
      ueberfaellig: 1,
      anfragen: 1,
    });
    expect(passt(liste[1]!, 'ausgeliehen', 'ich', jetzt)).toBe(false);
  });
});

describe('aktionen', () => {
  it('Entleiher gibt zurück, Besitzer bestätigt und fordert zurück', () => {
    const a = ausleihe({ entleiherId: 'anna' });
    const besitzer = { rechte: { verwalten: true, zurueckfordern: true } };
    const admin = { rechte: { verwalten: true, zurueckfordern: false } };
    const mitglied = { rechte: { verwalten: false, zurueckfordern: false } };
    expect(aktionen(a, mitglied, 'anna').zurueckgeben).toBe(true);
    expect(aktionen(a, mitglied, 'anna').empfangen).toBe(false);
    expect(aktionen(a, besitzer, 'bernd')).toMatchObject({
      empfangen: true,
      zurueckfordern: true,
      zurueckgeben: false,
    });
    expect(aktionen(a, admin, 'admin').zurueckfordern).toBe(false);
    const anfrage = ausleihe({ status: 'angefragt' });
    expect(aktionen(anfrage, besitzer, 'bernd')).toMatchObject({
      bestaetigen: true,
      ablehnen: true,
    });
    expect(aktionen(anfrage, mitglied, 'anna').stornieren).toBe(true);
    expect(aktionen(anfrage, mitglied, 'carl').stornieren).toBe(false);
  });
});
