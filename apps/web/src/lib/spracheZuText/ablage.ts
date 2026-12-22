/**
 * Wo die Whisper-Modelle auf dem Gerät liegen: Cache Storage, je Datei unter
 * ihrer sha256. Ohne `initiative-` vorne – wie bei den Sprachpaketen räumt
 * der Service Worker sonst beim Update ab, und der Medien-Speicher räumt
 * nach Grösse. Ein Modell geht nur, wenn die Person es entfernt.
 *
 * Bewusst ohne Abhängigkeit zur API: Der Worker liest von hier.
 */

export const MODELL_SPEICHER = 'sprachmodelle-v1';

export interface ModellDatei {
  typ: 'encoder' | 'decoder' | 'vocab';
  name: string;
  groesse: number;
  sha256: string;
}

export interface WhisperPaket {
  id: string;
  name: string;
  hinweis: string;
  schichten: number;
  koepfe: number;
  kopfgroesse: number;
  groesse: number;
  dateien: ModellDatei[];
}

export interface SttKatalog {
  an: boolean;
  stand: string;
  lizenz: string;
  pakete: WhisperPaket[];
}

export const ablageAdresse = (sha256: string) => `https://sprachmodelle.invalid/${sha256}`;

export async function speicher(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(MODELL_SPEICHER);
  } catch {
    return null;
  }
}

export async function dateiLesen(datei: Pick<ModellDatei, 'sha256'>): Promise<ArrayBuffer | null> {
  const ablage = await speicher();
  const antwort = await ablage?.match(ablageAdresse(datei.sha256));
  return antwort ? antwort.arrayBuffer() : null;
}

export function datei(paket: WhisperPaket, typ: ModellDatei['typ']): ModellDatei {
  const gefunden = paket.dateien.find((d) => d.typ === typ);
  if (!gefunden) throw new Error(`Das Sprachmodell ist unvollständig (${typ}).`);
  return gefunden;
}
