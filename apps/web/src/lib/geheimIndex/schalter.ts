/**
 * Der Schalter „Verschlüsselte Dateien auf diesem Gerät erfassen“ – winzig,
 * damit der Start der App ihn lesen kann, ohne den Rest zu laden.
 */
import { imSpeicher } from '../instanz.js';

export interface Gemerkt {
  an?: boolean;
  pause?: boolean;
  /** Warum es steht (zu wenig Speicher, abgestürzt). */
  grund?: string | null;
}

/** Je Instanz und Konto. */
export const schalterSchluessel = (konto: string) => imSpeicher(`initiative.geheimindex:${konto}`);

export function schalterLesen(konto: string): Gemerkt {
  try {
    return JSON.parse(
      globalThis.localStorage?.getItem(schalterSchluessel(konto)) ?? '{}',
    ) as Gemerkt;
  } catch {
    return {};
  }
}

/** Die Datenbank mit den (verschlüsselten) Stücken – Abmelden löscht sie. */
export const GEHEIM_DB = 'initiative-geheimindex';

export function geheimDbLoeschen(): void {
  try {
    if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase(imSpeicher(GEHEIM_DB));
  } catch {
    /* kein Zugriff: dann gibt es sie auch nicht */
  }
}
