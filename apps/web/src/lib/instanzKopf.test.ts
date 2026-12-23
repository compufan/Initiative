/**
 * Der Kopf der Seite je Instanz: `markeAnwenden` (nach `GET /instanz`) und
 * `public/instanz-kopf.js` (schon beim Laden). Ohne DOM-Bibliothek – ein
 * kleines Abbild des Kopfs reicht für das, was beide anfassen.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  _setzenFuerTests,
  appName,
  hintergrundRegel,
  kopfLesen,
  kopfMerken,
  manifestNeben,
  markeAnwenden,
  STIL_KENNUNG,
  symbolInGroesse,
  type InstanzStand,
} from './instanz.js';

interface Knoten {
  tagName: string;
  id: string;
  textContent: string;
  attribute: Map<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, wert: string): void;
  remove(): void;
  [feld: string]: unknown;
}

function knoten(tag: string, kopf: Knoten[], attribute: Record<string, string> = {}): Knoten {
  const k = {
    tagName: tag.toUpperCase(),
    id: attribute.id ?? '',
    textContent: '',
    attribute: new Map(Object.entries(attribute)),
    getAttribute(name: string) {
      return this.attribute.get(name) ?? null;
    },
    setAttribute(name: string, wert: string) {
      this.attribute.set(name, wert);
    },
    remove() {
      const stelle = kopf.indexOf(this as Knoten);
      if (stelle >= 0) kopf.splice(stelle, 1);
    },
  } as Knoten;
  // Eigenschaften wie im Browser: Spiegel der Attribute.
  for (const feld of ['rel', 'href', 'name', 'content']) {
    Object.defineProperty(k, feld, {
      get: () => k.attribute.get(feld) ?? '',
      set: (wert: string) => k.attribute.set(feld, wert),
    });
  }
  return k;
}

function seite(suche = '') {
  const kopf: Knoten[] = [];
  const dazu = (tag: string, attribute: Record<string, string>) =>
    kopf.push(knoten(tag, kopf, attribute));
  dazu('link', { rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.ab12.png' });
  dazu('link', { rel: 'icon', href: '/icons/favicon-32.cd34.png', sizes: '32x32' });
  dazu('link', { rel: 'icon', href: '/icons/icon-192.ef56.png', sizes: '192x192' });
  dazu('link', { rel: 'manifest', href: '/manifest.webmanifest' });
  dazu('meta', { name: 'apple-mobile-web-app-title', content: 'Initiative' });
  // Der Abschnitt „Marke von …“ der Verwaltung – mit seiner Kennung.
  dazu('section', { id: 'instanz-marke' });
  const passt = (k: Knoten, auswahl: string) => {
    const m = /^(\w+)\[(\w+)="([^"]+)"\]$/.exec(auswahl);
    if (!m) throw new Error(`Auswahl unbekannt: ${auswahl}`);
    return k.tagName === m[1]!.toUpperCase() && k.getAttribute(m[2]!) === m[3];
  };
  const wurzelDaten: Record<string, string> = {};
  const lauscher: (() => void)[] = [];
  const document = {
    title: 'Initiative',
    head: {
      appendChild(k: Knoten) {
        kopf.push(k);
        return k;
      },
    },
    documentElement: {
      style: { setProperty() {}, removeProperty() {} },
      dataset: wurzelDaten,
      setAttribute(name: string, wert: string) {
        wurzelDaten[name] = wert;
      },
    },
    createElement: (tag: string) => knoten(tag, kopf),
    getElementById: (id: string) => kopf.find((k) => k.id === id) ?? null,
    querySelector: (auswahl: string) => kopf.find((k) => passt(k, auswahl)) ?? null,
    querySelectorAll: (auswahl: string) => kopf.filter((k) => passt(k, auswahl)),
    addEventListener: (_art: string, fn: () => void) => lauscher.push(fn),
  };
  const speicher = new Map<string, string>();
  const localStorage = {
    getItem: (s: string) => speicher.get(s) ?? null,
    setItem: (s: string, w: string) => void speicher.set(s, w),
    removeItem: (s: string) => void speicher.delete(s),
  };
  const window = {
    localStorage,
    location: { search: suche, href: `https://app.example/${suche}` },
  };
  return { kopf, document, localStorage, window, lauscher, wurzelDaten };
}

function link(kopf: Knoten[], rel: string): string[] {
  return kopf.filter((k) => k.getAttribute('rel') === rel).map((k) => k.getAttribute('href') ?? '');
}

const orden: InstanzStand = {
  an: true,
  id: 2,
  slug: 'orden',
  name: 'Orden',
  erste: false,
  akzent: '#aa3300',
  hintergrund: 'https://app.example/api/v1/instanz/bild/hintergrund?v=1797998720369&instanz=orden',
  symbol: 'https://app.example/api/v1/instanz/symbol?kante=192&v=g12&instanz=orden',
  manifest: 'https://app.example/api/v1/instanz/manifest.webmanifest?instanz=orden',
};

let alt: Record<string, unknown> = {};
beforeEach(() => {
  alt = { document: globalThis.document, localStorage: globalThis.localStorage };
});
afterEach(() => {
  Object.assign(globalThis, alt);
  _setzenFuerTests(null);
});

function aufbauen(suche = '') {
  const s = seite(suche);
  Object.assign(globalThis, { document: s.document, localStorage: s.localStorage });
  return s;
}

describe('markeAnwenden', () => {
  it('lässt den Abschnitt „Marke von …“ in Ruhe und legt die Regel daneben', () => {
    const s = aufbauen();
    _setzenFuerTests('orden');
    markeAnwenden(orden);
    const abschnitt = s.kopf.find((k) => k.id === 'instanz-marke');
    expect(abschnitt, 'der Abschnitt ist noch da').toBeTruthy();
    expect(abschnitt!.textContent).toBe('');
    const regel = s.kopf.find((k) => k.id === STIL_KENNUNG);
    expect(regel?.textContent).toContain('--marke-bild: url("https://app.example/api/v1/');
    // Ein zweites Mal (nach dem Speichern): dieselbe Regel, kein zweiter Abschnitt weg.
    // Ohne eigenes Bild: schlicht – nie das Zeichen der ersten.
    markeAnwenden({ ...orden, hintergrund: null });
    expect(s.kopf.find((k) => k.id === STIL_KENNUNG)?.textContent).toContain('--marke-bild: none');
    expect(s.kopf.find((k) => k.id === 'instanz-marke')).toBeTruthy();
    // Die erste ohne eigenes Bild: ihr eingebautes (keine Regel).
    markeAnwenden({ ...orden, slug: 'haupt', erste: true, hintergrund: null, symbol: null });
    expect(s.kopf.find((k) => k.id === STIL_KENNUNG)).toBeUndefined();
    expect(s.kopf.find((k) => k.id === 'instanz-marke')).toBeTruthy();
  });

  it('stellt Titel, Manifest und alle Symbole auf die Instanz und merkt sie', () => {
    const s = aufbauen();
    _setzenFuerTests('orden');
    markeAnwenden(orden);
    expect(s.document.title).toBe('Orden');
    expect(appName()).toBe('Orden');
    expect(link(s.kopf, 'manifest')).toEqual([orden.manifest]);
    expect(link(s.kopf, 'apple-touch-icon')[0]).toContain('kante=180');
    expect(link(s.kopf, 'icon')).toEqual([
      symbolInGroesse(orden.symbol!, 32),
      symbolInGroesse(orden.symbol!, 192),
    ]);
    expect(
      s.kopf
        .find((k) => k.getAttribute('name') === 'apple-mobile-web-app-title')
        ?.getAttribute('content'),
    ).toBe('Orden');
    expect(kopfLesen('orden')).toEqual({
      name: 'Orden',
      manifest: orden.manifest,
      symbol: orden.symbol,
    });
  });

  it('die erste ohne eigenes Logo behält ihre eingebauten Symbole', () => {
    const s = aufbauen();
    markeAnwenden(
      {
        an: true,
        id: 1,
        slug: 'haupt',
        name: 'Initiative',
        erste: true,
        symbol: null,
        manifest: 'https://app.example/api/v1/instanz/manifest.webmanifest?instanz=haupt',
      },
      ['/icons/icon-192.ef56.png'],
    );
    // Ihr Manifest vom Server (start_url mit ?instanz=haupt), dieselben Symbole.
    expect(link(s.kopf, 'manifest')[0]).toContain('instanz=haupt&basis=');
    expect(link(s.kopf, 'apple-touch-icon')).toEqual(['/icons/apple-touch-icon.ab12.png']);
    expect(link(s.kopf, 'icon')).toEqual([
      '/icons/favicon-32.cd34.png',
      '/icons/icon-192.ef56.png',
    ]);
  });

  it('füllender Hintergrund mit Fokus', () => {
    expect(
      hintergrundRegel({ ...orden, hintergrundFuellen: true, hintergrundFokus: '30% 70%' }),
    ).toContain('--marke-groesse: cover; --marke-lage: 30% 70%;');
    expect(
      hintergrundRegel({ ...orden, hintergrundFuellen: true, hintergrundFokus: 'x; color: red' }),
    ).toContain('--marke-lage: center;');
    expect(hintergrundRegel({ ...orden, hintergrund: null, erste: true })).toBeNull();
  });

  it('das Manifest liegt neben dem Symbol', () => {
    expect(manifestNeben('https://api.example/api/v1/instanz/symbol?kante=96', 'b')).toBe(
      'https://api.example/api/v1/instanz/manifest.webmanifest?instanz=b',
    );
  });
});

describe('instanz-kopf.js (beim Laden)', () => {
  const code = readFileSync(new URL('../../public/instanz-kopf.js', import.meta.url), 'utf8');
  const laufen = (s: ReturnType<typeof seite>) =>
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function('window', 'document', code)(s.window, s.document);

  it('eine weitere Instanz aus der Adresse: ihr Manifest und Symbol vor dem ersten Bild', () => {
    const s = seite('?instanz=orden');
    s.localStorage.setItem(
      'initiative.kopf@orden',
      JSON.stringify({ name: 'Orden', manifest: orden.manifest, symbol: orden.symbol }),
    );
    laufen(s);
    expect(s.document.title).toBe('Orden');
    expect(link(s.kopf, 'manifest')).toEqual([orden.manifest]);
    expect(link(s.kopf, 'apple-touch-icon')[0]).toBe(symbolInGroesse(orden.symbol!, 180));
    expect(link(s.kopf, 'icon')[1]).toBe(symbolInGroesse(orden.symbol!, 192));
    expect(s.wurzelDaten['data-instanz']).toBe('orden');
    // Was der Bau später anhängt, stellt der zweite Lauf um.
    s.kopf.push(knoten('link', s.kopf, { rel: 'manifest', href: '/manifest.webmanifest' }));
    for (const fn of s.lauscher) fn();
    expect(link(s.kopf, 'manifest')).toEqual([orden.manifest, orden.manifest]);
  });

  it('nach dem Neuladen gilt die Instanz dieses Fensters, nicht die zuletzt anderswo gewählte', () => {
    const s = seite('');
    // App B hat zuletzt „verein“ gewählt, dieses Fenster zeigt „orden“.
    s.localStorage.setItem('initiative.instanz', 'verein');
    const fenster = new Map([['initiative.instanz', 'orden']]);
    Object.assign(s.window, { sessionStorage: { getItem: (k: string) => fenster.get(k) ?? null } });
    laufen(s);
    expect(s.wurzelDaten['data-instanz']).toBe('orden');
  });

  it('ohne Eintrag: die API der Seite, nie das Symbol der ersten', () => {
    const s = seite('');
    s.localStorage.setItem('initiative.instanz', 'verein');
    laufen(s);
    expect(link(s.kopf, 'manifest')).toEqual([
      '/api/v1/instanz/manifest.webmanifest?instanz=verein',
    ]);
    expect(link(s.kopf, 'apple-touch-icon')[0]).toBe(
      '/api/v1/instanz/symbol?kante=180&instanz=verein',
    );
  });

  it('die erste und ein Server ohne Wahl: nichts anfassen', () => {
    for (const suche of ['', '?instanz=haupt']) {
      const s = seite(suche);
      laufen(s);
      expect(link(s.kopf, 'manifest')).toEqual(['/manifest.webmanifest']);
      expect(link(s.kopf, 'apple-touch-icon')).toEqual(['/icons/apple-touch-icon.ab12.png']);
      expect(s.document.title).toBe('Initiative');
    }
  });

  it('kopfMerken und das Skript sprechen dieselben Schlüssel', () => {
    const s = aufbauen('?instanz=orden');
    kopfMerken('orden', { name: 'Orden', symbol: orden.symbol });
    laufen(s);
    expect(s.document.title).toBe('Orden');
    expect(link(s.kopf, 'apple-touch-icon')[0]).toContain('instanz=orden');
  });
});
