/**
 * Wo die Whisper-Modelle auf dem Gerät liegen: Cache Storage, je Datei unter
 * ihrer sha256. Ohne `initiative-` vorne – wie bei den Sprachpaketen räumt
 * der Service Worker sonst beim Update ab, und der Medien-Speicher räumt
 * nach Grösse. Ein Modell geht nur, wenn die Person es entfernt.
 *
 * Bewusst ohne Abhängigkeit zur API: Der Worker liest von hier.
 */

import { dauerhaftAnfragen } from '../dauerhaft.js';
import { tr } from '../sprache.js';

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
  /** Mel-Bänder (80; Large v3/Turbo 128). Fehlt bei älteren Servern. */
  mel?: number;
  /** Sprachen (99; Large v3/Turbo 100). Fehlt bei älteren Servern. */
  sprachen?: number;
  /** `schwach`, `prozessor` oder `grafik` – wofür es gedacht ist. */
  fuer?: string;
  groesse: number;
  dateien: ModellDatei[];
}

/** Eine Datei der Live-Untertitel (gepackt, `.gz`). */
export interface LiveDatei {
  typ: 'modell' | 'vad';
  name: string;
  groesse: number;
  sha256: string;
}

/** TinyASR für Live-Untertitel: ein Modell für einige Sprachen. */
export interface LivePaket {
  id: string;
  sprachen: string[];
  groesse: number;
  dateien: LiveDatei[];
}

/** Eine Stimme zum Vorlesen (Piper). */
export interface Stimme {
  id: string;
  sprache: string;
  name: string;
  lizenz: string;
  /** Wen die Lizenz zu nennen verlangt (CC BY). */
  urheber?: string;
  groesse: number;
  dateien: { typ: 'stimme' | 'config'; name: string; groesse: number; sha256: string }[];
}

export interface SttKatalog {
  an: boolean;
  stand: string;
  lizenz: string;
  pakete: WhisperPaket[];
  /** Fehlt bei älteren Servern – dann schreibt Whisper live mit. */
  live?: LivePaket[];
  liveLizenz?: string;
  /** Fehlt bei älteren Servern. */
  stimmen?: Stimme[];
}

export const ablageAdresse = (sha256: string) => `https://sprachmodelle.invalid/${sha256}`;

/**
 * Grosse Dateien liegen in Teilen zu {@link TEIL_BYTES}: So kann ein
 * abgebrochenes Herunterladen weitermachen, und nie muss die ganze Datei
 * zweimal in den Speicher (einmal als Teile, einmal zusammengesetzt). Unter
 * {@link ablageAdresse} steht dann nur ein Verweis (`x-teile`), und zwar erst,
 * wenn die Prüfsumme gestimmt hat – vorher gilt die Datei als nicht da.
 */
export const teilAdresse = (sha256: string, nr: number) =>
  `https://sprachmodelle.invalid/teil/${sha256}/${nr}`;
export const TEIL_BYTES = 16 * 1024 * 1024;

export async function speicher(): Promise<Cache | null> {
  try {
    if (typeof caches === 'undefined') return null;
    dauerhaftAnfragen();
    return await caches.open(MODELL_SPEICHER);
  } catch {
    return null;
  }
}

export async function dateiLesen(datei: Pick<ModellDatei, 'sha256'>): Promise<ArrayBuffer | null> {
  const ablage = await speicher();
  const antwort = await ablage?.match(ablageAdresse(datei.sha256));
  if (!ablage || !antwort) return null;
  const teile = Number(antwort.headers.get('x-teile') ?? 0);
  if (!teile) return antwort.arrayBuffer(); // ältere Ablage: die ganze Datei
  const groesse = Number(antwort.headers.get('x-groesse') ?? 0);
  const ganz = new Uint8Array(groesse);
  let pos = 0;
  for (let nr = 0; nr < teile; nr++) {
    const teil = await ablage.match(teilAdresse(datei.sha256, nr));
    if (!teil) return null;
    const bytes = new Uint8Array(await teil.arrayBuffer());
    if (pos + bytes.length > groesse) return null;
    ganz.set(bytes, pos);
    pos += bytes.length;
  }
  return pos === groesse ? ganz.buffer : null;
}

/** Entfernt eine Datei samt ihren Teilen (auch halb geladene). */
export async function dateiEntfernen(ablage: Cache, sha256: string): Promise<void> {
  await ablage.delete(ablageAdresse(sha256));
  for (let nr = 0; await ablage.delete(teilAdresse(sha256, nr)); nr++) {
    /* weiter, bis kein Teil mehr da ist */
  }
}

export function datei(paket: WhisperPaket, typ: ModellDatei['typ']): ModellDatei {
  const gefunden = paket.dateien.find((d) => d.typ === typ);
  if (!gefunden) throw new Error(tr('Das Sprachmodell ist unvollständig ({typ}).', { typ }));
  return gefunden;
}
