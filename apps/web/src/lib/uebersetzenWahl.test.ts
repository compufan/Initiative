import { describe, expect, it, vi } from 'vitest';

vi.mock('./api.js', () => ({ api: {}, API_BASE: '', validAccessToken: async () => 'tok' }));
vi.mock('./uebersetzen/geraet.js', () => ({
  geraetFaehigkeit: () => ({ bereit: true }),
  aufDemGeraetUebersetzen: async () => '',
}));

const { quellSprachen, uebersetzenPlanen } = await import('./uebersetzen.js');
type Paar = import('./uebersetzen/pakete.js').Paar;

const paar = (von: string, nach: string): Paar => ({
  von,
  nach,
  fassung: '2.1',
  groesse: 5_000_000,
  dateien: [],
});

const basis = {
  geraet: true,
  katalog: [paar('en', 'de'), paar('de', 'en')],
  installiert: new Set<string>(),
  an: true,
  sprachen: [
    { code: 'ga', name: 'Irisch' },
    { code: 'de', name: 'Deutsch' },
    { code: 'en', name: 'Englisch' },
  ],
};
const ENGLISCH = 'Good morning, how are you? Thanks for the message.';

describe('Übersetzen: Wahl der Sprachen und Weg', () => {
  it('automatisch erkannt, Paket fehlt: erst laden (nach Bestätigung)', () => {
    const plan = uebersetzenPlanen(ENGLISCH, { quelle: null, ziel: 'de' }, basis);
    expect(plan.erkannt).toBe('en');
    expect(plan.weg).toMatchObject({ art: 'paket-fehlt', sprachen: ['de'], groesse: 5_000_000 });
  });

  it('Paket liegt da: auf dem Gerät', () => {
    const plan = uebersetzenPlanen(
      ENGLISCH,
      { quelle: null, ziel: 'de' },
      { ...basis, installiert: new Set(['en>de']) },
    );
    expect(plan.weg.art).toBe('geraet');
  });

  it('von Hand gewählte Ausgangssprache gilt, nicht die erkannte', () => {
    const plan = uebersetzenPlanen(ENGLISCH, { quelle: 'ga', ziel: 'de' }, basis);
    expect(plan.erkannt).toBeNull();
    expect(plan.quelle).toBe('ga');
    // Kein Paket für Irisch: der eigene Server.
    expect(plan.weg).toEqual({ art: 'server', quelle: 'ga', ziel: 'de' });
  });

  it('kein Paket und kein Server-Dienst: klare Meldung', () => {
    const plan = uebersetzenPlanen(
      ENGLISCH,
      { quelle: 'ga', ziel: 'de' },
      { ...basis, an: false, sprachen: [] },
    );
    expect(plan.weg).toMatchObject({
      art: 'keiner',
      grund: expect.stringContaining('kein Übersetzungsdienst eingerichtet'),
    });
  });

  it('gleiche Sprache und leerer Text', () => {
    expect(uebersetzenPlanen(ENGLISCH, { quelle: 'en', ziel: 'en' }, basis).weg.art).toBe('gleich');
    expect(uebersetzenPlanen('  ', { quelle: null, ziel: 'de' }, basis).weg.art).toBe('keiner');
  });

  it('Ausgangssprachen: Gerät und Server ohne Doppel', () => {
    expect(
      quellSprachen(basis)
        .map((s) => s.code)
        .sort(),
    ).toEqual(['de', 'en', 'ga']);
  });
});
