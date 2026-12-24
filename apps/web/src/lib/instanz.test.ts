import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  _setzenFuerTests,
  gueltigerSlug,
  imSpeicher,
  instanzKoepfe,
  INSTANZ_KOPF,
  mitInstanz,
  ohneInstanzPfad,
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
    expect(slugAusAdresse('https://app.example/i/verein/chats/1')).toBe('verein');
    expect(ohneInstanzPfad('/i/verein/chats/1?m=2')).toBe('/chats/1?m=2');
    expect(ohneInstanzPfad('/i/verein')).toBe('/');
    expect(ohneInstanzPfad('/chats')).toBe('/chats');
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
    expect(mitInstanz('/api/x?k=1#t=2')).toBe('/api/x?k=1&instanz=verein#t=2');
    // Ziele in der App: eigener Pfad je Instanz (Android ordnet Apps danach zu).
    expect(mitInstanz('/x?k=1#t=2')).toBe('/i/verein/x?k=1#t=2');
    expect(mitInstanz('/')).toBe('/i/verein/');
    expect(mitInstanz('https://app.example/')).toBe('https://app.example/i/verein/');
    expect(mitInstanz('/i/haupt/chats/1?instanz=haupt&m=2')).toBe('/i/verein/chats/1?m=2');
    expect(mitInstanz('/datenschutz')).toBe('/datenschutz?instanz=verein');
    // Schon markiert: nicht doppelt.
    expect(mitInstanz('/api/x?instanz=verein')).toBe('/api/x?instanz=verein');
  });
});

describe('Instanz je Fenster', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  function speicher(start: Record<string, string> = {}) {
    const m = new Map(Object.entries(start));
    return {
      m,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, w: string) => void m.set(k, w),
      removeItem: (k: string) => void m.delete(k),
    };
  }

  it('übersteht das Neuladen ohne ?instanz=, auch wenn ein anderes Fenster zuletzt anders wählte', async () => {
    const lokal = speicher({ 'initiative.instanz': 'verein' });
    const fenster = speicher({ 'initiative.instanz': 'orden' });
    vi.stubGlobal('localStorage', lokal);
    vi.stubGlobal('sessionStorage', fenster);
    vi.stubGlobal('window', { location: { href: 'https://app.example/chats/1' } });
    vi.resetModules();
    const { aktiveInstanz } = await import('./instanz.js');
    expect(aktiveInstanz()).toBe('orden');
  });

  it('die Adresse gewinnt und wird für dieses Fenster und das Gerät gemerkt', async () => {
    const lokal = speicher({ 'initiative.instanz': 'verein' });
    const fenster = speicher();
    vi.stubGlobal('localStorage', lokal);
    vi.stubGlobal('sessionStorage', fenster);
    vi.stubGlobal('window', { location: { href: 'https://app.example/?instanz=orden' } });
    vi.resetModules();
    const { aktiveInstanz } = await import('./instanz.js');
    expect(aktiveInstanz()).toBe('orden');
    expect(fenster.m.get('initiative.instanz')).toBe('orden');
    expect(lokal.m.get('initiative.instanz')).toBe('orden');
  });

  it('ohne Wahl in diesem Fenster: die zuletzt auf dem Gerät gewählte', async () => {
    vi.stubGlobal('localStorage', speicher({ 'initiative.instanz': 'verein' }));
    vi.stubGlobal('sessionStorage', speicher());
    vi.stubGlobal('window', { location: { href: 'https://app.example/' } });
    vi.resetModules();
    const { aktiveInstanz } = await import('./instanz.js');
    expect(aktiveInstanz()).toBe('verein');
  });

  it('als installierte App nie die eines anderen App-Symbols vom Gerät', async () => {
    vi.stubGlobal('localStorage', speicher({ 'initiative.instanz': 'orden' }));
    vi.stubGlobal('sessionStorage', speicher());
    vi.stubGlobal('window', { location: { href: 'https://app.example/' } });
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(display-mode: standalone)' }));
    vi.resetModules();
    const { aktiveInstanz } = await import('./instanz.js');
    expect(aktiveInstanz()).toBeNull();
  });

  describe('installierte App zu Besuch in einer anderen Instanz', () => {
    const lokal = speicher();
    async function laden(href: string, fenster: ReturnType<typeof speicher>) {
      vi.stubGlobal('localStorage', lokal);
      vi.stubGlobal('sessionStorage', fenster);
      vi.stubGlobal('window', { location: { ...urlTeile(href), assign: () => {} } });
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(display-mode: standalone)' }));
      vi.resetModules();
      return import('./instanz.js');
    }
    const urlTeile = (href: string) => ({ href, pathname: new URL(href).pathname });

    it('Mitteilung aus einer anderen: kennt den Rückweg, auch nach dem Neuladen', async () => {
      lokal.m.clear();
      const fenster = speicher();
      expect((await laden('https://app.example/', fenster)).zuBesuchAus()).toBeNull();
      const besuch = await laden('https://app.example/chats/1?instanz=orden', fenster);
      expect(besuch.aktiveInstanz()).toBe('orden');
      expect(besuch.zuBesuchAus()).toBe('haupt');
      const neu = await laden('https://app.example/chats/1', fenster);
      expect(neu.zuBesuchAus()).toBe('haupt');
      neu.wechseln('haupt');
      const zurueck = await laden('https://app.example/?instanz=haupt', fenster);
      expect(zurueck.zuBesuchAus()).toBeNull();
      // Kaltstart aus einer Mitteilung: Das Gerät weiss, welche App das ist.
      const kalt = await laden('https://app.example/chats/2?instanz=orden', speicher());
      expect(kalt.zuBesuchAus()).toBe('haupt');
    });

    it('wer selbst wechselt, bleibt – und die andere App ist nie zu Besuch bei sich', async () => {
      lokal.m.clear();
      const fenster = speicher();
      (await laden('https://app.example/', fenster)).wechseln('orden');
      const da = await laden('https://app.example/?instanz=orden', fenster);
      expect(da.zuBesuchAus()).toBeNull();
      const zweite = speicher();
      await laden('https://app.example/?instanz=orden', zweite);
      const chat = await laden('https://app.example/chats/1?instanz=orden', zweite);
      expect(chat.zuBesuchAus()).toBeNull();
      // Ohne Vorwissen lieber nichts behaupten.
      const kalt = await laden('https://app.example/chats/2?instanz=orden', speicher());
      expect(kalt.zuBesuchAus()).toBeNull();
    });
  });
});
