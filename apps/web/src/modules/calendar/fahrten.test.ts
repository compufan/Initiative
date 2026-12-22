import { describe, expect, it } from 'vitest';
import type { FahrtAngebotDto, FahrtenDto } from '@initiative/shared';
import { kannAnfragen, meinStand, plaetzeText, werMitWem } from './fahrten.js';

function angebot(teil: Partial<FahrtAngebotDto>): FahrtAngebotDto {
  return {
    id: 'f1',
    userId: 'fahrer',
    ort: null,
    abfahrt: null,
    plaetze: 2,
    belegt: 0,
    frei: 2,
    autoBestaetigen: false,
    anfragen: [],
    createdAt: '2026-01-01T00:00:00Z',
    ...teil,
  };
}

describe('Fahrten', () => {
  it('erkennt Angebot, Gesuch und Anfrage', () => {
    const f: FahrtenDto = {
      eventId: 'e',
      angebote: [
        angebot({
          anfragen: [{ id: 'a1', userId: 'ich', status: 'offen', createdAt: '' }],
        }),
      ],
      gesuche: [{ id: 'g1', userId: 'du', ort: null, createdAt: '' }],
    };
    expect(meinStand(f, 'ich').anfrage?.anfrage.id).toBe('a1');
    expect(meinStand(f, 'du').gesuchId).toBe('g1');
    expect(meinStand(f, 'fahrer').angebot?.id).toBe('f1');
  });
  it('abgelehnte Anfragen zählen nicht als aktiv', () => {
    const a = angebot({
      anfragen: [{ id: 'a1', userId: 'ich', status: 'abgelehnt', createdAt: '' }],
    });
    expect(meinStand({ eventId: 'e', angebote: [a], gesuche: [] }, 'ich').anfrage).toBeNull();
  });
  it('anfragen nur bei freien Plätzen, nicht beim eigenen Auto, nur einmal', () => {
    const leer = { angebot: null, gesuchId: null, anfrage: null };
    expect(kannAnfragen(angebot({}), 'ich', leer)).toBe(true);
    expect(kannAnfragen(angebot({ frei: 0, belegt: 2 }), 'ich', leer)).toBe(false);
    expect(kannAnfragen(angebot({}), 'fahrer', leer)).toBe(false);
    const schon = {
      ...leer,
      anfrage: {
        anfrage: { id: 'x', userId: 'ich', status: 'offen' as const, createdAt: '' },
        angebot: angebot({}),
      },
    };
    expect(kannAnfragen(angebot({ id: 'f2' }), 'ich', schon)).toBe(false);
  });
  it('Plätze und wer mit wem', () => {
    expect(plaetzeText({ plaetze: 3, frei: 1 })).toBe('1 von 3 Plätzen frei');
    expect(plaetzeText({ plaetze: 3, frei: 0 })).toBe('voll');
    const a = angebot({
      anfragen: [
        { id: '1', userId: 'x', status: 'bestaetigt', createdAt: '' },
        { id: '2', userId: 'y', status: 'offen', createdAt: '' },
      ],
    });
    expect(werMitWem({ eventId: 'e', angebote: [a], gesuche: [] })).toEqual([
      { fahrer: 'fahrer', mitfahrer: ['x'] },
    ]);
  });
});
