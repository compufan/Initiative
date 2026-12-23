/**
 * Instanzen im Client – nur wirksam, wenn der Server sie eingeschaltet hat
 * (`INSTANZEN=an`).
 *
 * Eine Instanz ist eine vollständig getrennte Ablage auf demselben Server:
 * eigene Chats, Sammlungen, Mitglieder, Marke. Die App läuft unter derselben
 * Adresse; welche Instanz gemeint ist, sagt
 *
 * 1. `?instanz=<slug>` in der Adresse (App-Symbol, Link aus Mail oder Push),
 * 2. sonst die zuletzt gewählte (`initiative.instanz`),
 * 3. sonst gar keine – dann entscheidet der Server (erste Instanz, oder die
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

/** Die Instanz aus einer Adresse (`?instanz=`), falls angegeben. */
export function slugAusAdresse(adresse: string): string | null {
  try {
    return gueltigerSlug(new URL(adresse, 'http://x').searchParams.get(PARAMETER));
  } catch {
    return null;
  }
}

function lesen(): string | null {
  try {
    return gueltigerSlug(globalThis.localStorage?.getItem(AKTIV_SCHLUESSEL));
  } catch {
    return null;
  }
}

function merken(slug: string | null): void {
  try {
    if (slug) globalThis.localStorage?.setItem(AKTIV_SCHLUESSEL, slug);
    else globalThis.localStorage?.removeItem(AKTIV_SCHLUESSEL);
  } catch {
    /* privater Modus – dann gilt die Wahl nur bis zum Neuladen */
  }
}

/**
 * Beim Laden der Seite festgelegt: Die Adresse gewinnt (sie kommt von einem
 * App-Symbol oder Link) und wird gemerkt.
 */
let aktiv: string | null = (() => {
  if (typeof window === 'undefined') return null;
  // Tests setzen manchmal ein `window` ohne Adresse.
  const ausAdresse = slugAusAdresse(window.location?.href ?? '');
  if (ausAdresse) {
    merken(ausAdresse);
    return ausAdresse;
  }
  return lesen();
})();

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

/** `?instanz=<slug>` an eine Adresse hängen (vor einem `#…`), wenn eine gewählt ist. */
export function mitInstanz(adresse: string, slug: string | null = aktiv): string {
  if (!slug) return adresse;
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
export function wechseln(slug: string, pfad = '/'): void {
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
  logo?: string | null;
  hintergrund?: string | null;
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
}

/**
 * Die Marke der Instanz auf die Seite legen: Akzentfarbe, Hintergrundbild,
 * Titel, Manifest (eigenes App-Symbol je Instanz) und Apple-Symbol.
 *
 * `basisSymbole`: die Symbole der App aus ihrem eigenen Manifest – das
 * Manifest einer Instanz ohne Logo nimmt sie (der Server kennt ihre Namen
 * mit Inhaltskennung nicht).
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
  let regel = document.getElementById('instanz-marke');
  if (stand.hintergrund) {
    if (!regel) {
      regel = document.createElement('style');
      regel.id = 'instanz-marke';
      document.head.appendChild(regel);
    }
    regel.textContent = `html:not([data-marke='aus']) { --marke-bild: url(${JSON.stringify(stand.hintergrund)}); }`;
  } else {
    regel?.remove();
  }
  wurzel.dataset.instanz = stand.slug ?? '';
  if (stand.name && !stand.erste) document.title = stand.name;
  if (stand.manifest) {
    const link =
      document.querySelector<HTMLLinkElement>('link[rel="manifest"]') ??
      document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'manifest' }));
    const basis = basisSymbole.length ? `&basis=${encodeURIComponent(basisSymbole.join(','))}` : '';
    link.href = `${stand.manifest}${basis}`;
  }
  if (stand.logo) {
    let apple = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    if (!apple) {
      apple = document.createElement('link');
      apple.rel = 'apple-touch-icon';
      document.head.appendChild(apple);
    }
    apple.href = `${stand.logo}&kante=180&maskierbar=1`;
  }
  // iPhone: „Zum Home-Bildschirm“ nimmt die Adresse der Seite. Mit der
  // Marke darin öffnet das Symbol später diese Instanz.
  if (stand.slug && !stand.erste && typeof history !== 'undefined') {
    const jetzt = window.location.pathname + window.location.search + window.location.hash;
    const mit = mitInstanz(jetzt, stand.slug);
    if (mit !== jetzt) history.replaceState(history.state, '', mit);
  }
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
