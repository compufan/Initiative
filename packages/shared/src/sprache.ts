/**
 * Die Sprache der Oberfläche – der Kern ohne Browser.
 *
 * Der deutsche Text ist der Schlüssel: `tr('Hallo {name}', { name })` liefert
 * auf Deutsch genau diesen Satz und auf Englisch den Eintrag aus dem
 * Wörterbuch. Fehlt er dort, bleibt es bei Deutsch – nie eine leere Stelle.
 *
 * Die Sprache steht für die ganze Lebensdauer der Seite fest: Die App lädt
 * erst das Wörterbuch und danach ihren Rest (`apps/web/src/main.tsx`), ein
 * Wechsel lädt die Seite neu. Darum darf `tr` auch in Konstanten und Tabellen
 * stehen, die einmal beim Laden eines Moduls entstehen.
 *
 * Mehrzahl: Deutsch und Englisch unterscheiden beide nur „eins“ und „viele“.
 * Geschrieben werden zwei ganze Sätze – `n === 1 ? tr('{n} Bild', …) :
 * tr('{n} Bilder', …)`. Eine Sprache mit mehr Formen bräuchte hier zusätzlich
 * `Intl.PluralRules`.
 */
export type Sprache = 'de' | 'en';
export type Woerterbuch = Record<string, string>;

/**
 * Gleicher deutscher Text, zwei Bedeutungen: `Absagen##antwort` und `Absagen`
 * sind zwei Einträge; angezeigt wird auf Deutsch beide Male „Absagen“.
 */
const ZUSATZ = /##\w+$/;

let aktuelle: Sprache = 'de';
let woerter: Woerterbuch | null = null;

export function spracheSetzen(sprache: Sprache, woerterbuch: Woerterbuch | null): void {
  aktuelle = sprache;
  woerter = woerterbuch;
}

export function sprache(): Sprache {
  return aktuelle;
}

/** Für Datum, Uhrzeit, Zahl und Sortierung. Englisch heisst: Tag zuerst, 24 Stunden. */
export function gebiet(): 'de-DE' | 'en-GB' {
  return aktuelle === 'en' ? 'en-GB' : 'de-DE';
}

/** Dezimalzeichen: `(1.5).toFixed(1).replace('.', komma())`. */
export function komma(): ',' | '.' {
  return aktuelle === 'en' ? '.' : ',';
}

/** Der Satz in der eingestellten Sprache, Platzhalter noch unersetzt. */
export function vorlage(text: string): string {
  const treffer = woerter?.[text];
  if (typeof treffer === 'string') return treffer;
  return text.includes('##') ? text.replace(ZUSATZ, '') : text;
}

/** Ersetzt nur Platzhalter, die auch übergeben wurden – `{name}` in einem Bot-Text bleibt. */
export function tr(text: string, werte?: Record<string, unknown>): string {
  const satz = vorlage(text);
  if (!werte) return satz;
  return satz.replace(/\{(\w+)\}/g, (ganz, name: string) => {
    if (!Object.hasOwn(werte, name)) return ganz;
    const wert = werte[name];
    return wert === null || wert === undefined || wert === false ? '' : String(wert);
  });
}
