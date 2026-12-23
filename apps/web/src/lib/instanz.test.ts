import { afterEach, describe, expect, it } from 'vitest';
import {
  _setzenFuerTests,
  gueltigerSlug,
  imSpeicher,
  instanzKoepfe,
  INSTANZ_KOPF,
  mitInstanz,
  slugAusAdresse,
} from './instanz.js';

afterEach(() => _setzenFuerTests(null));

describe('Instanzen im Client', () => {
  it('prüft Kennungen wie der Server', () => {
    expect(gueltigerSlug('Verein')).toBe('verein');
    expect(gueltigerSlug('sport-club-2')).toBe('sport-club-2');
    expect(gueltigerSlug('-x')).toBeNull();
    expect(gueltigerSlug('x')).toBeNull();
    expect(gueltigerSlug('123')).toBeNull();
    expect(gueltigerSlug('a/b')).toBeNull();
    expect(gueltigerSlug(null)).toBeNull();
  });

  it('liest die Instanz aus einer Adresse', () => {
    expect(slugAusAdresse('/?instanz=verein')).toBe('verein');
    expect(slugAusAdresse('https://app.example/chats/1?instanz=verein#x')).toBe('verein');
    expect(slugAusAdresse('/chats')).toBeNull();
    expect(slugAusAdresse('/?instanz=../boese')).toBeNull();
  });

  it('ohne Wahl und in der ersten Instanz heissen alle Speicher wie bisher', () => {
    expect(imSpeicher('initiative.tokens')).toBe('initiative.tokens');
    expect(imSpeicher('initiative', 'haupt')).toBe('initiative');
    expect(instanzKoepfe()).toEqual({});
    expect(mitInstanz('/api/v1/media/1')).toBe('/api/v1/media/1');
  });

  it('jede weitere Instanz bekommt eigene Speicher, Kopf und Marke', () => {
    _setzenFuerTests('verein');
    expect(imSpeicher('initiative.tokens')).toBe('initiative.tokens@verein');
    expect(imSpeicher('initiative-e2e')).toBe('initiative-e2e@verein');
    expect(instanzKoepfe()).toEqual({ [INSTANZ_KOPF]: 'verein' });
    expect(mitInstanz('/api/v1/media/1')).toBe('/api/v1/media/1?instanz=verein');
    expect(mitInstanz('/x?k=1#t=2')).toBe('/x?k=1&instanz=verein#t=2');
    // Schon markiert: nicht doppelt.
    expect(mitInstanz('/x?instanz=verein')).toBe('/x?instanz=verein');
  });
});
