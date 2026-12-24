import { tr } from '../../lib/sprache.js';

/**
 * Die letzten Fehler des Browsers – für „Fehler melden“.
 *
 * Ein kleiner Ringpuffer (höchstens {@link PLATZ} Einträge) im Arbeitsspeicher,
 * gespeist aus `window.onerror` und `unhandledrejection`. Er verlässt das
 * Gerät nur, wenn jemand ausdrücklich einen Fehler meldet – und dann sieht er
 * vorher jede Zeile, die mitgeht.
 *
 * # Was NICHT hineinkommt
 *
 * Eine Fehlermeldung kann alles Mögliche enthalten: eine Adresse mit Token in
 * der Abfrage, eine E-Mail-Adresse, ein Stück Nachricht, das in einer
 * Ausnahme zitiert wird. Deshalb wird jeder Text vor dem Ablegen
 * {@link entschaerfen} – Tokens, Schlüssel, Adressen und lange Zeichenketten
 * fallen heraus, Abfrage und Anker einer URL ebenso, und alles wird gekürzt.
 * Nachrichteninhalte stehen nie im Puffer, weil nur der Fehler selbst (Name,
 * gekürzter Text, Datei:Zeile) gemerkt wird, nie ein Wert aus der App.
 */

export interface ProtokollEintrag {
  /** Zeitpunkt (ISO). */
  zeit: string;
  art: 'fehler' | 'versprechen';
  /** `TypeError`, `Error` … */
  name: string;
  /** Gekürzt und entschärft. */
  text: string;
  /** Datei ohne Abfrage, mit Zeile und Spalte, falls bekannt. */
  ort?: string;
  /** Die Seite, auf der es passierte – nur der Pfad. */
  route: string;
}

export const PLATZ = 50;
const TEXT_MAX = 300;

let puffer: ProtokollEintrag[] = [];
let gestartet = false;

/**
 * Text unschädlich machen: keine Tokens, keine Adressen, keine Abfragen.
 *
 * Lieber ein Wort zu viel geschwärzt als ein Token im Postfach der Admins.
 */
export function entschaerfen(roh: string, max = TEXT_MAX): string {
  let text = String(roh ?? '');
  // URL: Abfrage und Anker tragen Tokens und Kennungen.
  text = text.replace(/(https?:\/\/[^\s?#'"]+)[?#][^\s'"]*/gi, '$1');
  // JWT (drei Base64url-Teile).
  text = text.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]');
  // Authorization-Köpfe und Schlüssel=Wert-Paare mit verräterischem Namen.
  text = text.replace(/\b(bearer|basic)\s+[\w.~+/=-]+/gi, '$1 [token]');
  text = text.replace(
    /\b(token|access_?token|refresh_?token|passwor[dt]|password|secret|key|code|t)=([^\s&]+)/gi,
    '$1=[weg]',
  );
  // E-Mail-Adressen.
  text = text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[mail]');
  // Lange Zeichenketten ohne Leerzeichen (Schlüssel, Base64, Hashes).
  text = text.replace(/[A-Za-z0-9+/_=-]{40,}/g, '[lang]');
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Nur der Pfad, ohne Abfrage und Anker – `/chats/…` reicht zum Finden. */
export function nurPfad(adresse: string | undefined | null): string {
  if (!adresse) return '';
  try {
    const url = new URL(adresse, 'http://x');
    return url.pathname;
  } catch {
    return entschaerfen(adresse.split(/[?#]/)[0] ?? '', 120);
  }
}

function aktuelleRoute(): string {
  return typeof window === 'undefined' ? '' : window.location.pathname;
}

/** Einen Fehler ablegen. Exportiert für Tests und für Stellen, die selbst fangen. */
export function protokollieren(
  eintrag: Omit<ProtokollEintrag, 'zeit' | 'route'> & { zeit?: string; route?: string },
): void {
  const zeile: ProtokollEintrag = {
    zeit: eintrag.zeit ?? new Date().toISOString(),
    art: eintrag.art,
    name: entschaerfen(eintrag.name, 60) || tr('Error'),
    text: entschaerfen(eintrag.text),
    route: nurPfad(eintrag.route ?? aktuelleRoute()),
    ...(eintrag.ort ? { ort: entschaerfen(eintrag.ort, 160) } : {}),
  };
  // Derselbe Fehler zehnmal hintereinander (eine Schleife) verdrängt sonst
  // alles, was davor geschah.
  const letzter = puffer[puffer.length - 1];
  if (letzter && letzter.name === zeile.name && letzter.text === zeile.text) {
    letzter.zeit = zeile.zeit;
    return;
  }
  puffer.push(zeile);
  if (puffer.length > PLATZ) puffer = puffer.slice(puffer.length - PLATZ);
}

function ausGrund(grund: unknown): { name: string; text: string } {
  if (grund instanceof Error) return { name: grund.name, text: grund.message };
  if (typeof grund === 'string') return { name: tr('Ablehnung'), text: grund };
  return { name: tr('Ablehnung'), text: Object.prototype.toString.call(grund) };
}

/** Einmal beim Start aufrufen. Doppelte Aufrufe schaden nicht. */
export function fehlerProtokollStarten(): void {
  if (gestartet || typeof window === 'undefined') return;
  gestartet = true;
  window.addEventListener('error', (ereignis: ErrorEvent) => {
    // Ein fehlendes Bild meldet sich auch als `error` – aber ohne `message`
    // und auf dem Element, nicht auf dem Fenster. Das ist kein Programmfehler.
    if (!ereignis.message && !ereignis.error) return;
    const fehler = ereignis.error instanceof Error ? ereignis.error : null;
    const datei = ereignis.filename ? nurPfad(ereignis.filename) : '';
    protokollieren({
      art: 'fehler',
      name: fehler?.name ?? tr('Error'),
      text: fehler?.message ?? ereignis.message,
      ort: datei ? `${datei}:${ereignis.lineno}:${ereignis.colno}` : undefined,
    });
  });
  window.addEventListener('unhandledrejection', (ereignis: PromiseRejectionEvent) => {
    protokollieren({ art: 'versprechen', ...ausGrund(ereignis.reason) });
  });
}

/** Eine Kopie – was gesendet wird, soll sich beim Ansehen nicht mehr ändern. */
export function letzteFehler(): ProtokollEintrag[] {
  return puffer.map((eintrag) => ({ ...eintrag }));
}

/** Für Tests. */
export function protokollLeeren(): void {
  puffer = [];
}
