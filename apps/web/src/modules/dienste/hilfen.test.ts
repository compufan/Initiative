import { describe, expect, it } from 'vitest';
import {
  annehmbar,
  eingabeAus,
  formularFehler,
  rechte,
  tagText,
  verschieben,
  zeitText,
  type Formular,
} from './hilfen.js';
import type { DienstDto, DienstplanDto } from './typen.js';

function dienst(teil: Partial<DienstDto>): DienstDto {
  return {
    id: 'd1',
    dienstplanId: 'p',
    beginn: '2027-03-29T07:00:00Z',
    ende: '2027-04-05T07:00:00Z',
    personen: ['a'],
    getauscht: false,
    erledigtAt: null,
    erledigtVon: null,
    ...teil,
  };
}

function plan(teil: Partial<DienstplanDto>): DienstplanDto {
  return {
    id: 'p',
    conversationId: 'c',
    createdBy: 'a',
    verwaltungAmtId: null,
    name: 'Putzdienst',
    art: 'woechentlich',
    rrule: 'FREQ=WEEKLY',
    rhythmusText: 'jede Woche',
    eventId: null,
    eventTitel: null,
    beginn: '2027-03-22T08:00:00Z',
    ende: null,
    zeitzone: 'Europe/Berlin',
    plaetze: 1,
    erinnernStd: null,
    karte: true,
    personen: ['a', 'b', 'c'].map((userId, position) => ({
      userId,
      position,
      pauseVon: null,
      pauseBis: null,
      abwesendBis: null,
      anzahl: 0,
    })),
    dienste: [dienst({})],
    verlauf: [],
    tausche: [],
    darfBearbeiten: false,
    createdAt: '',
    updatedAt: '',
    ...teil,
  };
}

const formular: Formular = {
  name: 'Putzdienst',
  personen: ['a', 'b'],
  art: 'woechentlich',
  wochentage: ['MO'],
  alleNWochen: 2,
  eventId: '',
  startDatum: '2027-03-22',
  uhrzeit: '09:00',
  endDatum: '',
  plaetze: 1,
  erinnernStd: 24,
  karte: true,
};

describe('Dienstpläne', () => {
  it('verschiebt Personen in der Reihenfolge', () => {
    expect(verschieben(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(verschieben(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
  });

  it('zeigt Zeiten in der Zone des Plans, auch über die Zeitumstellung', () => {
    expect(zeitText('2027-03-22T08:00:00Z', 'Europe/Berlin')).toBe('Mo 22.3., 09:00');
    expect(zeitText('2027-03-29T07:00:00Z', 'Europe/Berlin')).toBe('Mo 29.3., 09:00');
    expect(tagText('2027-03-28T23:30:00Z', 'Europe/Berlin')).toBe('Mo 29.3.');
  });

  it('tauschen nur eigene künftige Dienste, abhaken auch als Bearbeitende', () => {
    const jetzt = Date.parse('2027-03-01T00:00:00Z');
    const d = dienst({});
    expect(rechte(plan({}), d, 'a', jetzt)).toEqual({ tauschen: true, abhaken: true });
    expect(rechte(plan({}), d, 'b', jetzt)).toEqual({ tauschen: false, abhaken: false });
    expect(rechte(plan({ darfBearbeiten: true }), d, 'b', jetzt).abhaken).toBe(true);
    expect(rechte(plan({}), d, 'a', Date.parse('2027-04-01T00:00:00Z')).tauschen).toBe(false);
  });

  it('annehmbar: offene Angebote an alle im Plan, Anfragen nur an mich', () => {
    const t = {
      id: 't',
      dienstplanId: 'p',
      dienstId: 'd1',
      dienstBeginn: '',
      von: 'a',
      an: null,
      gegenDienstId: null,
      gegenBeginn: null,
      status: 'offen' as const,
      angenommenVon: null,
      createdAt: '',
      entschiedenAt: null,
    };
    const p = plan({ tausche: [t, { ...t, id: 'u', an: 'c' }] });
    expect(annehmbar(p, 'b').map((x) => x.id)).toEqual(['t']);
    expect(annehmbar(p, 'c').map((x) => x.id)).toEqual(['t', 'u']);
    expect(annehmbar(p, 'a')).toEqual([]);
    expect(annehmbar(p, 'fremd')).toEqual([]);
  });

  it('prüft das Formular und baut die Anfrage', () => {
    expect(formularFehler(formular)).toBeNull();
    expect(formularFehler({ ...formular, name: ' ' })).toMatch(/heißt/);
    expect(formularFehler({ ...formular, personen: [] })).toMatch(/Person/);
    expect(formularFehler({ ...formular, alleNWochen: 9 })).toMatch(/8 Wochen/);
    expect(formularFehler({ ...formular, endDatum: '2027-01-01' })).toMatch(/Ende/);
    expect(formularFehler({ ...formular, art: 'termine' })).toMatch(/Terminserie/);
    expect(eingabeAus(formular, 'Europe/Berlin')).toEqual({
      name: 'Putzdienst',
      personen: ['a', 'b'],
      rhythmus: { art: 'woechentlich', wochentage: ['MO'], alleNWochen: 2 },
      startDatum: '2027-03-22',
      uhrzeit: '09:00',
      endDatum: null,
      zeitzone: 'Europe/Berlin',
      plaetze: 1,
      erinnernStd: 24,
      karte: true,
    });
    expect(eingabeAus({ ...formular, art: 'termine', eventId: 'e' }, undefined).rhythmus).toEqual({
      art: 'termine',
      eventId: 'e',
    });
  });
});
