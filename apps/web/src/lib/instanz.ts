import { tr } from './sprache.js';

/**
 * Instanzen im Client – nur wirksam, wenn der Server sie eingeschaltet hat
 * (`INSTANZEN=an`).
 *
 * Eine Instanz ist eine vollständig getrennte Ablage auf demselben Server:
 * eigene Chats, Sammlungen, Mitglieder, Marke. Die App läuft unter derselben
 * Adresse; welche Instanz gemeint ist, sagt
 *
 * 1. die Adresse: `/i/<slug>/…` (App-Symbol, Link aus Mail oder Push) oder,
 *    in älteren Links, `?instanz=<slug>`,
 * 2. sonst die dieses Fensters (`sessionStorage`) – sie übersteht das
 *    Neuladen, etwa nach einem Update, und gehört nur diesem Fenster. Zwei
 *    installierte Apps derselben Adresse teilen sich sonst `localStorage`:
 *    Wer in App B die Instanz wechselte, holte App A beim nächsten Neuladen
 *    sonst mit hinüber (in der App fehlt `?instanz=` nach dem ersten Blättern),
 * 3. sonst die zuletzt auf dem Gerät gewählte (`initiative.instanz`),
 * 4. sonst gar keine – dann entscheidet der Server (erste Instanz, oder die
 *    einer Subdomain).
 *
 * Gewechselt wird mit einem Neuladen ({@link wechseln}): So stehen alle
 * Speicher dieser Seite (Tokens, IndexedDB, Entwürfe) von Anfang an unter dem
 * Namen der richtigen Instanz, und nichts aus der vorigen bleibt im Speicher
 * eines Moduls hängen.
 *
 * Ohne Instanz-Wahl (und für die erste Instanz, `haupt`) heissen alle
 * Speicher wie bisher – ein Server ohne Instanzen merkt von alledem nichts.
 */

/** Kopf, mit dem jede Anfrage ihre Instanz nennt (siehe `instanzen::KOPF`). */
export const INSTANZ_KOPF = 'x-initiative-instanz';
/** Der Name der ersten Instanz. */
export const ERSTE_INSTANZ = 'haupt';
/** Unter diesem Schlüssel merkt sich das Gerät die zuletzt gewählte Instanz. */
export const AKTIV_SCHLUESSEL = 'initiative.instanz';
const PARAMETER = 'instanz';

/** Wie der Server: klein, Buchstaben, Ziffern, Bindestrich, 2–40 Zeichen. */
export function gueltigerSlug(roh: string | null | undefined): string | null {
  const slug = (roh ?? '').trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])$/.test(slug)) return null;
  if (/^\d+$/.test(slug)) return null;
  return slug;
}

/*
 * Die App einer Instanz läuft unter ihrem eigenen Pfad, `/i/<slug>/…`.
 *
 * Android ordnet installierte Apps nach ihrem Bereich (`scope` im Manifest)
 * zu. Lagen alle Instanzen unter `/`, bot Chrome für die nächste nur „App
 * öffnen“ an (und meinte die vorige), und Mitteilungen gingen in irgendeiner
 * der Apps auf. API und Seiten des Servers behalten `?instanz=`.
 *
 * Gegenstück im Server: `instanzen::marke_anhaengen`.
 */
const PFAD = /^\/i\/([a-z0-9-]+)(?=\/|$)/;
const KEINE_APP = /^\/(?:api|ws|livekit|tv|datenschutz|impressum|healthz|readyz)(?=\/|$)/;

/** Gehört der Pfad zur App – und nicht zu API, Rechtstexten oder Fernsehblatt? */
export function istAppPfad(pfad: string): boolean {
  return !KEINE_APP.test(pfad);
}

/** `/i/<slug>` vorn am Pfad, sonst `null`. */
function slugAusPfad(pfad: string): string | null {
  return gueltigerSlug(PFAD.exec(pfad)?.[1]);
}

/** Ein Pfad der App ohne ihr `/i/<slug>` – so, wie der Router ihn kennt. */
export function ohneInstanzPfad(pfad: string): string {
  if (!slugAusPfad(pfad.split(/[?#]/)[0] ?? '')) return pfad;
  const rest = pfad.replace(PFAD, '');
  return rest.startsWith('/') ? rest : `/${rest}`;
}

/** Die Instanz aus einer Adresse (`/i/<slug>/…` oder `?instanz=`), falls angegeben. */
export function slugAusAdresse(adresse: string): string | null {
  try {
    const url = new URL(adresse, 'http://x');
    return slugAusPfad(url.pathname) ?? gueltigerSlug(url.searchParams.get(PARAMETER));
  } catch {
    return null;
  }
}

/**
 * Läuft die Seite als installierte App (eigenes Fenster statt Browser-Tab)?
 *
 * Alle installierten Apps derselben Adresse teilen sich den Gerätespeicher.
 * Die zuletzt auf dem Gerät gewählte Instanz gehört dort also womöglich zu
 * einer ANDEREN App – App 1 sprang so immer wieder in Instanz 2. Eine
 * installierte App nimmt deshalb nur ihre Adresse (das App-Symbol) oder ihr
 * eigenes Fenster; ohne beides ist es die erste Instanz.
 */
export function alsAppInstalliert(): boolean {
  try {
    const nav = globalThis.navigator as (Navigator & { standalone?: boolean }) | undefined;
    if (nav?.standalone) return true;
    return ['standalone', 'window-controls-overlay', 'minimal-ui', 'fullscreen'].some(
      (modus) => globalThis.matchMedia?.(`(display-mode: ${modus})`).matches === true,
    );
  } catch {
    return false;
  }
}

function lesen(): string | null {
  const speicherListe = alsAppInstalliert()
    ? [() => globalThis.sessionStorage]
    : [() => globalThis.sessionStorage, () => globalThis.localStorage];
  for (const speicher of speicherListe) {
    try {
      const slug = gueltigerSlug(speicher()?.getItem(AKTIV_SCHLUESSEL));
      if (slug) return slug;
    } catch {
      /* Speicher gesperrt – den nächsten fragen */
    }
  }
  return null;
}

function merken(slug: string | null): void {
  for (const speicher of [() => globalThis.sessionStorage, () => globalThis.localStorage]) {
    try {
      if (slug) speicher()?.setItem(AKTIV_SCHLUESSEL, slug);
      else speicher()?.removeItem(AKTIV_SCHLUESSEL);
    } catch {
      /* privater Modus – dann gilt die Wahl nur bis zum Neuladen */
    }
  }
}

/**
 * Beim Laden der Seite festgelegt: Die Adresse gewinnt (sie kommt von einem
 * App-Symbol oder Link) und wird gemerkt.
 */
let ohneAngabe = false;
let aktiv: string | null = (() => {
  if (typeof window === 'undefined') return null;
  // Tests setzen manchmal ein `window` ohne Adresse.
  const ausAdresse = slugAusAdresse(window.location?.href ?? '');
  if (ausAdresse) {
    merken(ausAdresse);
    return ausAdresse;
  }
  const gemerkt = lesen();
  ohneAngabe = !gemerkt;
  return gemerkt ?? (servertMehrere() ? ERSTE_INSTANZ : null);
})();

/**
 * Hat niemand gesagt, welche Instanz gemeint ist? So startet eine App, die vor
 * den eigenen Pfaden installiert wurde (`/`). Dann ist die erste nur geraten.
 */
export function instanzGeraten(): boolean {
  return ohneAngabe;
}

/** Hat dieser Server Instanzen, und ohne Wahl gilt die erste? (vom letzten Mal) */
function servertMehrere(): boolean {
  try {
    return globalThis.localStorage?.getItem('initiative.instanzenAn') === '1';
  } catch {
    return false;
  }
}

/** Die Adresszeile auf den Pfad der gewählten Instanz stellen – ohne Neuladen. */
function adresseRichten(): void {
  if (!aktiv || typeof window === 'undefined' || !window.location?.pathname) return;
  const { pathname, search, hash } = window.location;
  if (KEINE_APP.test(pathname)) return;
  const jetzt = `${pathname}${search ?? ''}${hash ?? ''}`;
  const soll = mitInstanz(jetzt);
  if (soll !== jetzt) globalThis.history?.replaceState(globalThis.history.state, '', soll);
}
// Vor allem anderen: Der Router liest die Adresse beim ersten Zeichnen.
adresseRichten();

/** Der Vorsatz für den Router (`/i/<slug>`), leer ohne Instanzen. */
export function appBasis(): string {
  return aktiv ? `/i/${aktiv}` : '';
}

/*
 * Die EIGENE Instanz dieser installierten App.
 *
 * Alle Apps liegen unter derselben Adresse. Öffnet eine Mitteilung (oder ein
 * Link) aus Instanz 2 ein Fenster, entscheidet das Betriebssystem, in welcher
 * App – Android nimmt auch die von Instanz 1. Die zeigte dann Instanz 2 und
 * blieb dort: Ihr Symbol holt sie nur wieder nach vorn, ohne neu zu laden.
 *
 * Deshalb merkt sich das Fenster, womit sein Symbol es gestartet hat
 * (`EIGENE`). Ist es woanders, ohne dass jemand in den Einstellungen dorthin
 * gewechselt hat (`GEWOLLT`), ist es nur zu Besuch: Es sagt das, führt zurück
 * (`BesuchLeiste`) und meldet dort keine Mitteilungen an.
 */
const EIGENE = 'initiative.instanzEigene';
const GEWOLLT = 'initiative.instanzGewollt';
/** Welche App auf diesem Gerät fremde Mitteilungen abbekommt (Gerätespeicher). */
const FAENGT = 'initiative.instanzFaengt2';

function wert(speicher: () => Storage | undefined, schluessel: string): string | null {
  try {
    return gueltigerSlug(speicher()?.getItem(schluessel));
  } catch {
    return null;
  }
}
function setzen(speicher: () => Storage | undefined, schluessel: string, slug: string): void {
  try {
    speicher()?.setItem(schluessel, slug);
  } catch {
    /* privater Modus – dann ohne Rückweg */
  }
}
const fensterSpeicher = () => globalThis.sessionStorage as Storage | undefined;
const geraeteSpeicher = () => globalThis.localStorage as Storage | undefined;

(() => {
  if (typeof window === 'undefined' || !alsAppInstalliert()) return;
  const hier = aktiv ?? ERSTE_INSTANZ;
  const eigene = wert(fensterSpeicher, EIGENE);
  if (eigene) {
    // Diese App hat eine fremde Mitteilung abbekommen – beim nächsten Kaltstart
    // aus einer Mitteilung wissen wir damit, in welcher App wir sind.
    if (eigene !== hier && wert(fensterSpeicher, GEWOLLT) !== hier) {
      setzen(geraeteSpeicher, FAENGT, eigene);
    }
    return;
  }
  // Das App-Symbol öffnet `/` (vor den Instanzen installiert) oder `/?instanz=`;
  // Mitteilungen und Links führen an eine bestimmte Stelle.
  // Ohne Marke in der Adresse und in der ersten: deren App (jede andere trägt sie).
  const vomSymbol =
    ohneInstanzPfad(window.location?.pathname ?? '/') === '/' ||
    (hier === ERSTE_INSTANZ && !slugAusAdresse(window.location?.href ?? ''));
  const neu = vomSymbol ? hier : wert(geraeteSpeicher, FAENGT);
  if (neu) setzen(fensterSpeicher, EIGENE, neu);
})();

/** Zu Besuch in einer anderen Instanz: die eigene, in die es zurückgeht – sonst `null`. */
export function zuBesuchAus(): string | null {
  if (typeof window === 'undefined' || !alsAppInstalliert()) return null;
  const eigene = wert(fensterSpeicher, EIGENE);
  const hier = aktiv ?? ERSTE_INSTANZ;
  if (!eigene || eigene === hier || wert(fensterSpeicher, GEWOLLT) === hier) return null;
  return eigene;
}

/** Die gewählte Instanz – `null`, solange keine gewählt ist. */
export function aktiveInstanz(): string | null {
  return aktiv;
}

/** Ist eine andere als die erste Instanz gewählt? Nur dann heissen Speicher anders. */
function eigeneSpeicher(slug: string | null): slug is string {
  return !!slug && slug !== ERSTE_INSTANZ;
}

/**
 * Der Name eines Speichers (localStorage-Schlüssel, IndexedDB, Cache) für die
 * gewählte Instanz: wie bisher für die erste, mit `@<slug>` für jede weitere.
 */
export function imSpeicher(name: string, slug: string | null = aktiv): string {
  return eigeneSpeicher(slug) ? `${name}@${slug}` : name;
}

/** Die Instanz in eine Adresse schreiben, wenn eine gewählt ist: App als Pfad, API als `?instanz=`. */
export function mitInstanz(adresse: string, slug: string | null = aktiv): string {
  if (!slug) return adresse;
  const herkunft = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(adresse)?.[0] ?? '';
  const pfad = adresse.slice(herkunft.length);
  if (!KEINE_APP.test(pfad.split(/[?#]/)[0] ?? '')) {
    // Ein Ziel in der App: als Pfad – ein älteres `?instanz=` fällt dabei weg.
    const [weg = '', ...anker] = ohneInstanzPfad(pfad).split('#');
    const [stelle = '', frage = ''] = weg.split(/\?(.*)/s);
    const rest = frage
      .split('&')
      .filter((teil) => teil && !teil.startsWith(`${PARAMETER}=`))
      .join('&');
    return (
      `${herkunft}/i/${slug}/${stelle.replace(/^\//, '')}` +
      (rest ? `?${rest}` : '') +
      (anker.length ? `#${anker.join('#')}` : '')
    );
  }
  const [vorne, ...anker] = adresse.split('#');
  if (slugAusAdresse(vorne ?? '') === slug) return adresse;
  const trenner = (vorne ?? '').includes('?') ? '&' : '?';
  const aus = `${vorne}${trenner}${PARAMETER}=${encodeURIComponent(slug)}`;
  return anker.length ? `${aus}#${anker.join('#')}` : aus;
}

/** Der Kopf für Anfragen an die API – leer ohne Wahl. */
export function instanzKoepfe(): Record<string, string> {
  return aktiv ? { [INSTANZ_KOPF]: aktiv } : {};
}

/**
 * Eine Sitzung kam für eine andere Instanz als die gewählte (der Server
 * nimmt die zuletzt benutzte, wenn das Konto hier kein Mitglied ist): Token
 * unter deren Namen ablegen und dorthin wechseln. `true`, wenn gewechselt
 * wird – die Seite lädt dann neu.
 */
export function wechselnNach(
  slug: string,
  sitzung: { accessToken: string; expiresIn: number },
): boolean {
  const ziel = gueltigerSlug(slug);
  if (!ziel || typeof window === 'undefined') return false;
  if (ziel === (aktiv ?? ERSTE_INSTANZ)) return false;
  try {
    globalThis.localStorage?.setItem(
      imSpeicher('initiative.tokens', ziel),
      JSON.stringify({
        accessToken: sitzung.accessToken,
        expiresAt: Date.now() + sitzung.expiresIn * 1000,
      }),
    );
  } catch {
    /* privater Modus – der Keks holt das Token nach dem Neuladen */
  }
  wechseln(ziel, window.location.pathname);
  return true;
}

/** Nur für Tests: die Wahl setzen, ohne neu zu laden. */
export function _setzenFuerTests(slug: string | null): void {
  aktiv = slug;
}

/**
 * In eine andere Instanz wechseln: merken und neu laden. Das Token für sie
 * holt die App beim Start mit dem gemeinsamen Erneuerungs-Keks.
 */
export function wechseln(slug: string, pfad = '/', kopf?: KopfAngaben, besuch = false): void {
  // Eine Mitteilung ist ein Besuch, alles andere hat jemand so gewollt.
  if (!besuch) setzen(fensterSpeicher, GEWOLLT, slug);
  // Was der Kopf der Ziel-Instanz braucht, schon vor dem Laden ablegen –
  // `instanz-kopf.js` stellt damit Manifest und Symbol ein, bevor ein Browser
  // sie liest (Installieren, „Zum Startbildschirm“).
  if (kopf) {
    const manifest =
      kopf.manifest ??
      (kopf.symbol ? manifestNeben(kopf.symbol, slug) : (kopfLesen(slug)?.manifest ?? null));
    kopfMerken(slug, { ...kopf, manifest });
  }
  // Noch kein Token für die Ziel-Instanz auf diesem Gerät: einen abgelaufenen
  // Platzhalter hinlegen. Dann meldet die App sich dort nicht ab, sondern
  // erneuert vor der ersten Anfrage – mit dem gemeinsamen Keks, für die Ziel-
  // Instanz (Kopf). Ist man dort kein Mitglied, lehnt der Server ab.
  try {
    const ls = globalThis.localStorage;
    const hier = ls?.getItem(imSpeicher('initiative.tokens'));
    const ziel = imSpeicher('initiative.tokens', slug);
    if (ls && hier && !ls.getItem(ziel)) {
      const { accessToken } = JSON.parse(hier) as { accessToken?: string };
      if (accessToken) ls.setItem(ziel, JSON.stringify({ accessToken, expiresAt: 0 }));
    }
  } catch {
    /* privater Modus oder kaputter Eintrag – dann neu anmelden */
  }
  merken(slug);
  aktiv = slug;
  window.location.assign(mitInstanz(pfad, slug));
}

/** Die Wahl vergessen (Server ohne Instanzen) und neu laden. */
export function vergessen(): void {
  if (!aktiv) return;
  merken(null);
  aktiv = null;
  try {
    globalThis.localStorage?.removeItem('initiative.instanzenAn');
  } catch {
    /* privater Modus */
  }
  const { pathname, search, hash } = window.location;
  globalThis.history?.replaceState(null, '', `${ohneInstanzPfad(pathname)}${search}${hash}`);
  window.location.reload();
}

/**
 * Beim Abmelden: Die Anmeldung gilt für alle Instanzen – also auch deren
 * Ablagen auf diesem Gerät weg (Token, Datenbanken, Schlüsselbund). Die der
 * gewählten Instanz räumt die App wie bisher selbst; hier nur die anderen.
 */
export async function andereInstanzenLeeren(): Promise<void> {
  const eigene = (name: string) => eigeneSpeicher(aktiv) && name.endsWith(`@${aktiv}`);
  const fremd = (name: string) => /@[a-z0-9-]+$/.test(name) && !eigene(name);
  try {
    const ls = globalThis.localStorage;
    if (ls) {
      for (const schluessel of Object.keys(ls)) {
        if (fremd(schluessel)) ls.removeItem(schluessel);
      }
    }
  } catch {
    /* privater Modus */
  }
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return;
  const liste = await indexedDB.databases().catch(() => []);
  for (const { name } of liste) {
    if (name && /^initiative/.test(name) && fremd(name)) indexedDB.deleteDatabase(name);
  }
}

/** Was `GET /instanz` liefert. */
export interface InstanzStand {
  an: boolean;
  id?: number;
  slug?: string;
  name?: string;
  erste?: boolean;
  akzent?: string | null;
  /** Hochgeladenes Logo (null: keins – die erste zeigt ihr eingebautes). */
  logo?: string | null;
  /** Hochgeladener Hintergrund (null: der eingebaute der App). */
  hintergrund?: string | null;
  /** Hochgeladenes Symbol für Mitteilungen (Statusleiste). */
  abzeichen?: string | null;
  /** Das App-Symbol, wie es gilt (192 px); null: das eingebaute der ersten. */
  symbol?: string | null;
  /** Das Abzeichen, wie es gilt; null: das eingebaute der ersten. */
  symbolAbzeichen?: string | null;
  /** Hintergrund füllend (Foto) statt als Zeichen in der Mitte. */
  hintergrundFuellen?: boolean;
  /** Bildpunkt, der beim Füllen sichtbar bleibt, etwa `50% 30%`. */
  hintergrundFokus?: string | null;
  manifest?: string;
}

/** Eine Mitgliedschaft (`GET /instanzen/meine`). */
export interface Mitgliedschaft {
  id: number;
  slug: string;
  name: string;
  rolle: 'mitglied' | 'admin';
  branding: { akzent?: string; logoStand?: number; hintergrundStand?: number };
  aktuell: boolean;
  /** Ihr App-Symbol (96 px); null: das eingebaute der ersten. */
  symbol?: string | null;
  /** Öffnet und installiert genau diese Instanz. */
  adresse?: string;
}

/** Der Name, den die App trägt, solange sie keinen anderen kennt. */
export const SOFTWARE_NAME = tr('Initiative');

/**
 * Was der Kopf der Seite für eine Instanz braucht – gemerkt, damit
 * `public/instanz-kopf.js` ihn beim nächsten Laden schon vor dem ersten Bild
 * richtig setzt (Manifest, App-Symbol, Titel). Manche Browser lesen das nur
 * beim Laden: Chromes Installieren, „Zum Startbildschirm“ in Samsung
 * Internet. Unter `initiative.kopf` (erste) bzw. `initiative.kopf@<slug>`.
 */
export interface KopfAngaben {
  name?: string;
  /** Manifest der Instanz (absolute Adresse). */
  manifest?: string | null;
  /** App-Symbol, 192 px (absolute Adresse); null: eingebautes. */
  symbol?: string | null;
}

const KOPF_SCHLUESSEL = 'initiative.kopf';

export function kopfMerken(slug: string, angaben: KopfAngaben): void {
  try {
    const schluessel = imSpeicher(KOPF_SCHLUESSEL, slug);
    const alt = JSON.parse(globalThis.localStorage?.getItem(schluessel) ?? '{}') as KopfAngaben;
    globalThis.localStorage?.setItem(schluessel, JSON.stringify({ ...alt, ...angaben }));
  } catch {
    /* privater Modus – dann richtet `markeAnwenden` den Kopf nach dem Laden */
  }
}

export function kopfLesen(slug: string | null = aktiv): KopfAngaben | null {
  try {
    const roh = globalThis.localStorage?.getItem(imSpeicher(KOPF_SCHLUESSEL, slug));
    return roh ? (JSON.parse(roh) as KopfAngaben) : null;
  } catch {
    return null;
  }
}

/** Das Manifest einer Instanz neben ihrer Symboladresse (gleiche API). */
export function manifestNeben(symbol: string, slug: string): string | null {
  try {
    const basis = new URL(symbol, globalThis.location?.href ?? 'http://localhost/');
    return `${basis.origin}/api/v1/instanz/manifest.webmanifest?instanz=${encodeURIComponent(slug)}`;
  } catch {
    return null;
  }
}

/** Ein Symbol in einer anderen Kantenlänge (`kante=` der Symboladresse). */
export function symbolInGroesse(adresse: string, kante: number): string {
  return /[?&]kante=\d+/.test(adresse)
    ? adresse.replace(/([?&]kante=)\d+/, `$1${kante}`)
    : `${adresse}${adresse.includes('?') ? '&' : '?'}kante=${kante}`;
}

/**
 * Die Regel für das Hintergrundbild der Instanz.
 *
 * Eigenes Element mit eigener Kennung: Vorher hiess es `instanz-marke` – wie
 * der Abschnitt „Marke von …“ in der Verwaltung. Nach dem Speichern fand
 * `getElementById` den Abschnitt statt der Regel und schrieb die CSS-Regel
 * als Text hinein (oder entfernte ihn ganz), bis die Seite neu geladen wurde.
 */
export const STIL_KENNUNG = 'instanz-marke-stil';

export function hintergrundRegel(stand: InstanzStand): string | null {
  // Ohne eigenes Bild zeigt nur die erste ihr eingebautes Zeichen – eine
  // weitere Instanz trägt nie das Zeichen der ersten, sie bleibt schlicht.
  if (!stand.hintergrund) {
    return stand.erste ? null : `html:not([data-marke='aus']) { --marke-bild: none; }`;
  }
  const teile = [`--marke-bild: url(${JSON.stringify(stand.hintergrund)});`];
  if (stand.hintergrundFuellen) {
    // Füllend: das ganze Fenster, der gewählte Bildpunkt bleibt sichtbar.
    const lage = /^\d{1,3}% \d{1,3}%$/.test(stand.hintergrundFokus ?? '')
      ? stand.hintergrundFokus
      : 'center';
    teile.push(`--marke-groesse: cover; --marke-lage: ${lage}; --marke-scheibe: transparent;`);
  }
  return `html:not([data-marke='aus']) { ${teile.join(' ')} }`;
}

function metaSetzen(name: string, inhalt: string): void {
  let meta = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = name;
    document.head.appendChild(meta);
  }
  meta.content = inhalt;
}

/** Manifest und Symbole im Kopf auf die Instanz stellen. */
function kopfSetzen(manifest: string | null, symbol: string | null): void {
  if (manifest) {
    const links = document.querySelectorAll<HTMLLinkElement>('link[rel="manifest"]');
    if (links.length === 0) {
      document.head.appendChild(
        Object.assign(document.createElement('link'), { rel: 'manifest', href: manifest }),
      );
    }
    for (const link of links) if (link.href !== manifest) link.href = manifest;
  }
  if (!symbol) return;
  let apple = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  if (!apple) {
    apple = document.createElement('link');
    apple.rel = 'apple-touch-icon';
    document.head.appendChild(apple);
  }
  apple.href = symbolInGroesse(symbol, 180);
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')) {
    const kante = Number.parseInt(link.sizes?.value ?? link.getAttribute('sizes') ?? '', 10);
    link.href = symbolInGroesse(symbol, Number.isFinite(kante) && kante > 0 ? kante : 64);
  }
}

/** Der Name der Gemeinschaft, solange die Seite lebt (siehe {@link appName}). */
let anzeigeName: string | null = null;

/**
 * Der Name, unter dem die App gerade auftritt: der der Instanz, sonst
 * „Initiative“. Für Texte ausserhalb von React (Mitteilungen, Teilen).
 */
export function appName(): string {
  return anzeigeName ?? kopfLesen()?.name ?? SOFTWARE_NAME;
}

/**
 * Die Marke der Instanz auf die Seite legen: Akzentfarbe, Hintergrundbild,
 * Titel, Manifest (eigenes App-Symbol je Instanz) und Symbole.
 *
 * `basisSymbole`: die Symbole der App aus ihrem eigenen Manifest – das
 * Manifest einer umbenannten ersten Instanz ohne eigenes Logo nimmt sie (der
 * Server kennt ihre Namen mit Inhaltskennung nicht).
 *
 * Die erste Instanz behält ohne eigenes Logo ihre eingebauten Symbole –
 * genau die Dateien, die sie schon immer hatte.
 */
export function markeAnwenden(stand: InstanzStand, basisSymbole: string[] = []): void {
  if (!stand.an || typeof document === 'undefined') return;
  const wurzel = document.documentElement;
  if (stand.akzent) {
    wurzel.style.setProperty('--accent', stand.akzent);
    wurzel.dataset.instanzAkzent = stand.akzent;
  } else {
    wurzel.style.removeProperty('--accent');
    delete wurzel.dataset.instanzAkzent;
  }
  // Das Hintergrundbild ersetzt das Zeichen hinter der App – aber nur, wo
  // es nicht abgeschaltet ist (Darstellung → Hintergrund „aus“).
  let regel = document.getElementById(STIL_KENNUNG);
  const text = hintergrundRegel(stand);
  if (text) {
    if (!regel) {
      regel = document.createElement('style');
      regel.id = STIL_KENNUNG;
      document.head.appendChild(regel);
    }
    regel.textContent = text;
  } else {
    regel?.remove();
  }
  wurzel.dataset.instanz = stand.slug ?? '';
  if (stand.name) {
    anzeigeName = stand.name;
    document.title = stand.name;
    metaSetzen('apple-mobile-web-app-title', stand.name);
    metaSetzen('application-name', stand.name);
  }
  // Auch die erste nimmt ihr Manifest vom Server: Dessen `start_url` ist
  // `/i/haupt/` – ihr App-Symbol öffnet dann immer sie, auch wenn auf
  // dem Gerät zuletzt eine andere gewählt war. `id` und Symbole bleiben die
  // eingebauten (`basis`), es entsteht keine zweite App.
  const basis = basisSymbole.length ? `&basis=${encodeURIComponent(basisSymbole.join(','))}` : '';
  const manifest = stand.manifest ? `${stand.manifest}${basis}` : null;
  kopfSetzen(manifest, stand.symbol ?? null);
  if (stand.slug) {
    kopfMerken(stand.slug, { name: stand.name, manifest, symbol: stand.symbol ?? null });
  }
}

/**
 * Der Server hat Instanzen, und noch war keine gewählt (erster Besuch): die
 * genannte wählen und die Adresse auf ihren Pfad stellen. Gerade der braucht
 * es – installieren lässt sich die App nur von einer Seite in ihrem Bereich.
 * `true`: Der Router muss mit {@link appBasis} neu beginnen.
 */
export function ersteWahl(stand: InstanzStand): boolean {
  if (!stand.an || !stand.slug) return false;
  if (stand.slug === ERSTE_INSTANZ) {
    try {
      globalThis.localStorage?.setItem('initiative.instanzenAn', '1');
    } catch {
      /* privater Modus – dann stellt sie sich bei jedem Start neu */
    }
  }
  if (aktiv) return false;
  aktiv = stand.slug;
  try {
    globalThis.sessionStorage?.setItem(AKTIV_SCHLUESSEL, stand.slug);
  } catch {
    /* privater Modus */
  }
  adresseRichten();
  return true;
}

/** Die Symbole aus dem eigenen Manifest der App (für Instanzen ohne Logo). */
export async function basisSymboleLesen(): Promise<string[]> {
  try {
    const antwort = await fetch('/manifest.webmanifest', { cache: 'force-cache' });
    if (!antwort.ok) return [];
    const manifest = (await antwort.json()) as { icons?: { src?: string }[] };
    return (manifest.icons ?? [])
      .map((symbol) => symbol.src ?? '')
      .filter((src) => /^\/icons\/[\w.-]+\.png$/.test(src));
  } catch {
    return [];
  }
}

/*
 * Der Service Worker fragt beim Tipp auf eine Mitteilung jedes offene
 * Fenster, in welcher Instanz es ist (`sw.ts`, `notificationclick`): Eine
 * Mitteilung aus A soll ein Fenster in A nach vorn holen, nicht eines in B.
 */
if (typeof window !== 'undefined' && typeof navigator !== 'undefined') {
  navigator.serviceWorker?.addEventListener('message', (event: MessageEvent) => {
    const daten = event.data as { type?: string } | undefined;
    if (daten?.type !== 'instanz-frage') return;
    event.ports[0]?.postMessage({ instanz: aktiv ?? ERSTE_INSTANZ });
  });
}
