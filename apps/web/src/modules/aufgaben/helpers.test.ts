import { describe, expect, it } from 'vitest';
import type { AufgabeDto } from '@initiative/shared';
import {
  einsetzen,
  filtern,
  fristText,
  isoNachLokal,
  istUeberfaellig,
  lokalNachIso,
  rechte,
} from './helpers.js';
import { nurGeaendert } from './aufgabenApi.js';

function aufgabe(teil: Partial<AufgabeDto>): AufgabeDto {
  return {
    id: 'x',
    conversationId: 'c',
    createdBy: 'ersteller',
    messageId: null,
    titel: 'T',
    beschreibung: null,
    werWill: false,
    zustaendig: [],
    frist: null,
    eventId: null,
    eventTitel: null,
    erinnernMin: null,
    prioritaet: null,
    erledigtAt: null,
    erledigtVon: null,
    ueberfaellig: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...teil,
  };
}

describe('Aufgaben: Rechte', () => {
  it('nur Zuständige, Ersteller und Admins haken ab', () => {
    const a = aufgabe({ zustaendig: ['b'] });
    expect(rechte(a, 'c', false).abhaken).toBe(false);
    expect(rechte(a, 'b', false).abhaken).toBe(true);
    expect(rechte(a, 'c', true).loeschen).toBe(true);
    expect(rechte(a, 'b', false).loeschen).toBe(false);
  });
  it('„wer will“ und ohne Zuständige: jeder übernimmt, nicht mehr nach dem Abhaken', () => {
    expect(rechte(aufgabe({ werWill: true }), 'c', false).uebernehmen).toBe(true);
    expect(rechte(aufgabe({ zustaendig: ['b'] }), 'c', false).uebernehmen).toBe(false);
    expect(rechte(aufgabe({ erledigtAt: '2026-01-02T00:00:00Z' }), 'c', false).uebernehmen).toBe(
      false,
    );
  });
});

describe('Aufgaben: Frist', () => {
  it('überfällig nur offen und nach der Frist', () => {
    const jetzt = new Date('2026-05-01T12:00:00Z');
    expect(istUeberfaellig({ frist: '2026-05-01T11:00:00Z', erledigtAt: null }, jetzt)).toBe(true);
    expect(
      istUeberfaellig({ frist: '2026-05-01T11:00:00Z', erledigtAt: '2026-05-01T10:00:00Z' }, jetzt),
    ).toBe(false);
    expect(istUeberfaellig({ frist: null, erledigtAt: null }, jetzt)).toBe(false);
  });
  it('datetime-local hin und zurück', () => {
    const lokal = '2026-03-04T18:30';
    expect(isoNachLokal(lokalNachIso(lokal))).toBe(lokal);
    expect(lokalNachIso('')).toBeNull();
  });
  it('nennt heute und morgen beim Namen', () => {
    const jetzt = new Date(2026, 4, 1, 10, 0);
    expect(fristText(new Date(2026, 4, 1, 18, 0).toISOString(), jetzt)).toMatch(/^heute 18:00/);
    expect(fristText(new Date(2026, 4, 2, 9, 5).toISOString(), jetzt)).toMatch(/^morgen 09:05/);
    expect(fristText(new Date(2026, 3, 28, 9, 0).toISOString(), jetzt)).toBe('vor 3 Tagen');
  });
});

describe('Aufgaben: Liste', () => {
  const offenFrueh = aufgabe({ id: '1', frist: '2026-01-02T00:00:00Z', zustaendig: ['ich'] });
  const offenOhne = aufgabe({ id: '2' });
  const erledigt = aufgabe({ id: '3', erledigtAt: '2026-01-03T00:00:00Z', zustaendig: ['ich'] });
  it('offen vor erledigt, mit Frist vor ohne', () => {
    expect(
      filtern([erledigt, offenOhne, offenFrueh], 'alle', false, 'ich').map((a) => a.id),
    ).toEqual(['1', '2', '3']);
  });
  it('filtert nach Status und „meine“', () => {
    expect(
      filtern([erledigt, offenOhne, offenFrueh], 'offen', true, 'ich').map((a) => a.id),
    ).toEqual(['1']);
    expect(filtern([erledigt, offenOhne], 'erledigt', false, 'ich').map((a) => a.id)).toEqual([
      '3',
    ]);
  });
  it('setzt einen neuen Stand ein statt ihn zu verdoppeln', () => {
    const neu = { ...offenOhne, titel: 'neu' };
    const liste = einsetzen([offenFrueh, offenOhne], neu);
    expect(liste).toHaveLength(2);
    expect(liste.find((a) => a.id === '2')?.titel).toBe('neu');
  });
});

describe('nurGeaendert', () => {
  const alt = aufgabe({
    titel: 'Getränke',
    zustaendig: ['a', 'b'],
    frist: '2026-05-01T10:00:00Z',
    updatedAt: '2026-04-01T08:00:00.123456Z',
  });
  const felder = {
    titel: 'Getränke',
    beschreibung: null,
    zustaendig: ['b', 'a'],
    werWill: false,
    frist: '2026-05-01T10:00:00.000Z',
    eventId: null,
    erinnernMin: null,
    prioritaet: null,
  };

  it('schickt Unverändertes nicht mit, aber immer den Stand', () => {
    expect(nurGeaendert(alt, felder)).toEqual({ stand: '2026-04-01T08:00:00.123456Z' });
  });

  it('schickt nur die geänderten Felder', () => {
    expect(nurGeaendert(alt, { ...felder, titel: 'Essen', zustaendig: ['a'] })).toEqual({
      stand: '2026-04-01T08:00:00.123456Z',
      titel: 'Essen',
      zustaendig: ['a'],
    });
  });
});
