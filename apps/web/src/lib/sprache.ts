/**
 * Die Sprache der Oberfläche im Browser: laden, wählen, merken.
 *
 * Die Wahl („automatisch“, Deutsch, Englisch) steht im Konto und zusätzlich
 * auf dem Gerät, damit schon der erste Bildaufbau stimmt – auch offline und
 * vor der Anmeldung. Der Kern (`tr`) liegt in `@initiative/shared`, weil auch
 * dessen Meldungen übersetzt werden.
 */
import {
  gebiet,
  komma,
  sprache,
  spracheSetzen,
  tr,
  type Sprache,
  type Woerterbuch,
} from '@initiative/shared/sprache';

export { gebiet, komma, sprache, tr, type Sprache };

export type SprachWahl = 'auto' | Sprache;

const SCHLUESSEL = 'initiative.sprache';
/**
 * Von wem die gemerkte Wahl stammt: die Kennung eines Kontos oder `neu`, wenn
 * sie vor der Anmeldung getroffen wurde – die übernimmt das Konto danach.
 */
const HERKUNFT = 'initiative.sprache.von';
export const VOR_ANMELDUNG = 'neu';

export const istWahl = (wert: unknown): wert is SprachWahl =>
  wert === 'auto' || wert === 'de' || wert === 'en';

/** Die gemerkte Wahl dieses Geräts. */
export function sprachWahl(): SprachWahl {
  try {
    const wert = localStorage.getItem(SCHLUESSEL);
    return istWahl(wert) ? wert : 'auto';
  } catch {
    return 'auto';
  }
}

/** Deutsch für jedes deutschsprachige Gerät, sonst Englisch. */
export function geraeteSprache(): Sprache {
  const erste =
    typeof navigator === 'undefined' ? '' : (navigator.languages?.[0] ?? navigator.language);
  return !erste || /^de\b/i.test(erste) ? 'de' : 'en';
}

export function wirksam(wahl: SprachWahl): Sprache {
  return wahl === 'auto' ? geraeteSprache() : wahl;
}

/**
 * Wahl merken; `true`, wenn die Seite dafür neu laden muss. Lässt sich nichts
 * merken (Speicher gesperrt), hilft auch kein Neuladen.
 */
export function wahlMerken(wahl: SprachWahl, von: string): boolean {
  try {
    if (wahl === 'auto') localStorage.removeItem(SCHLUESSEL);
    else localStorage.setItem(SCHLUESSEL, wahl);
    localStorage.setItem(HERKUNFT, von);
  } catch {
    return false;
  }
  return sprachWahl() === wahl && wirksam(wahl) !== sprache();
}

export function wahlHerkunft(): string | null {
  try {
    return localStorage.getItem(HERKUNFT);
  } catch {
    return null;
  }
}

/**
 * Vor dem Rest der App aufrufen. Deutsch braucht nichts zu laden; kommt das
 * englische Wörterbuch nicht an, startet die App auf Deutsch.
 */
export async function spracheLaden(): Promise<void> {
  const ziel = wirksam(sprachWahl());
  if (ziel === 'en') {
    try {
      const modul = (await import('../sprache/en.json')) as unknown as { default: Woerterbuch };
      spracheSetzen('en', modul.default);
    } catch {
      return;
    }
  }
  document.documentElement.lang = ziel;
}

/** Sagt der API, in welcher Sprache sie antworten soll. */
export function sprachKopf(): Record<string, string> {
  return { 'accept-language': sprache() };
}
