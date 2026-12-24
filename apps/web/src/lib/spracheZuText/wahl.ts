/**
 * Welches Sprachmodell die Wahl unter einer Sprachnachricht vorschlägt – und
 * was sie dazu sagt. Rein, ohne Browser: Die Regeln sind getestet
 * (`wahl.test.ts`), die Blase und die Einstellungen lesen nur ab.
 */

import type { WhisperPaket } from './ablage.js';
import { tr } from '../sprache.js';

export type GeraeteKlasse = 'grafik' | 'prozessor' | 'schwach';

/**
 * Das Modell, das zu diesem Gerät passt: mit Grafikeinheit Turbo, sonst
 * Small, auf schwachen Geräten Base (oder das kleinste). Kennt ein älterer
 * Server `fuer` noch nicht, ist es das kleinste – wie früher.
 */
export function empfehlungAus(
  pakete: readonly WhisperPaket[],
  klasse: GeraeteKlasse,
): WhisperPaket | null {
  const sortiert = [...pakete].sort((a, b) => a.groesse - b.groesse);
  const reihe =
    klasse === 'grafik'
      ? ['grafik', 'prozessor', 'schwach']
      : klasse === 'prozessor'
        ? ['prozessor', 'schwach']
        : ['schwach'];
  for (const fuer of reihe) {
    const passend = sortiert.filter((p) => p.fuer === fuer);
    // Bei „schwach“ das grösste der schwachen (Base), sonst das einzige.
    if (passend.length) return passend[passend.length - 1];
  }
  return sortiert[0] ?? null;
}

export interface WahlLage {
  katalog: { pakete: WhisperPaket[] } | null;
  installiert: ReadonlySet<string>;
  einstellung: { paket: string | null };
}

/**
 * Vorgewählt im Blatt „Als Text“:
 *
 * 1. das zuletzt benutzte Modell, wenn es noch auf dem Gerät ist,
 * 2. sonst von den geladenen das, was zu diesem Gerät am besten passt –
 *    lieber ein vorhandenes als gleich hunderte Megabyte laden,
 * 3. sonst die Empfehlung für dieses Gerät (dann wird erst geladen).
 *
 * `ausser`: „Nochmal mit anderem Modell“ – das Modell, von dem der jetzige
 * Text stammt, ist dann nicht vorgewählt (solange es ein anderes gibt).
 */
export function modellVorwahl(
  lage: WahlLage,
  klasse: GeraeteKlasse,
  ausser: string | null = null,
): WhisperPaket | null {
  const alle = lage.katalog?.pakete ?? [];
  const pakete = ausser && alle.length > 1 ? alle.filter((p) => p.id !== ausser) : alle;
  const zuletzt = pakete.find((p) => p.id === lage.einstellung.paket && lage.installiert.has(p.id));
  if (zuletzt) return zuletzt;
  const geladen = pakete.filter((p) => lage.installiert.has(p.id));
  if (geladen.length) return empfehlungAus(geladen, klasse);
  return empfehlungAus(pakete, klasse);
}

/**
 * Wie schnell es hier ungefähr geht – gemessen auf einem Prozessor ohne
 * Grafikeinheit (siehe `auswertung.test.ts`): Tiny/Base brauchen einen
 * Bruchteil der Nachrichtenlänge, Small etwa so lange wie die Nachricht,
 * Turbo auf dem Prozessor ein Vielfaches – auf der Grafikeinheit geht es
 * wieder zügig.
 */
export function sttTempo(paket: Pick<WhisperPaket, 'fuer'>, grafik: boolean | null): string {
  if (paket.fuer === 'grafik') {
    return grafik
      ? tr('mit der Grafikeinheit dieses Geräts zügig')
      : tr('ohne Grafikeinheit sehr langsam (ein Vielfaches der Nachrichtenlänge)');
  }
  if (paket.fuer === 'prozessor') {
    return grafik ? tr('zügig') : tr('dauert etwa so lange wie die Nachricht');
  }
  return tr('schnell');
}

/** Ob das Blatt vor diesem Modell warnt: gedacht für die Grafikeinheit, die fehlt. */
export function langsamHier(paket: Pick<WhisperPaket, 'fuer'>, grafik: boolean | null): boolean {
  return paket.fuer === 'grafik' && grafik === false;
}

/** Was der Browser über die Verbindung verrät (Network Information API, nur Chromium). */
export interface Verbindung {
  type?: string;
  saveData?: boolean;
}

/** Ab dieser Grösse rät das Blatt zum WLAN, auch ohne Wissen über die Verbindung. */
export const WLAN_AB = 50 * 1024 * 1024;

/**
 * Der Hinweis vor dem Herunterladen: Im Mobilfunk (oder mit Datensparen)
 * deutlich, sonst ab {@link WLAN_AB} ein freundlicher Rat – `null` bei
 * kleinen Modellen im WLAN.
 */
export function wlanHinweis(
  groesse: number,
  verbindung: Verbindung | null | undefined,
): string | null {
  if (verbindung?.type === 'cellular' || verbindung?.saveData) {
    return tr('Du bist im Mobilfunknetz oder sparst Daten – lade das Modell lieber im WLAN.');
  }
  if (verbindung?.type === 'wifi' || verbindung?.type === 'ethernet') return null;
  return groesse >= WLAN_AB ? tr('Am besten im WLAN laden.') : null;
}
