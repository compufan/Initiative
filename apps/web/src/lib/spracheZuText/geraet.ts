/**
 * Die Seite der Umwandlung: Fähigkeiten prüfen, Worker führen.
 *
 * Aufträge laufen nacheinander (eine ONNX-Sitzung rechnet nie zweimal
 * gleichzeitig). Der Worker startet beim ersten Auftrag und geht nach
 * {@link LEERLAUF_MS} ohne Arbeit wieder – dann ist auch der Speicher der
 * Modelle frei.
 */

import type { WhisperPaket } from './ablage.js';
import { tonEntpacken } from './audio.js';

const LEERLAUF_MS = 3 * 60_000;

/** Ein winziges Modul mit einer SIMD-Anweisung (v128.const …). */
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 22, 1, 20, 0, 253, 12, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 11,
]);

export interface SttFaehigkeit {
  bereit: boolean;
  /** Warum nicht. */
  grund?: string;
  /** Geht, aber womöglich langsam oder nur mit dem kleinen Modell. */
  warnung?: string;
}

let abgeschaltet: string | null = null;

/** Kann dieses Gerät Whisper rechnen? Sofort, ohne Netz. */
export function sttFaehigkeit(): SttFaehigkeit {
  if (abgeschaltet) return { bereit: false, grund: abgeschaltet };
  if (typeof WebAssembly === 'undefined' || typeof Worker === 'undefined') {
    return {
      bereit: false,
      grund: 'Dieser Browser kann kein WebAssembly im Hintergrund ausführen.',
    };
  }
  try {
    if (!WebAssembly.validate(SIMD_PROBE)) {
      return { bereit: false, grund: 'Dieser Browser unterstützt kein WebAssembly-SIMD.' };
    }
  } catch {
    return { bereit: false, grund: 'Dieser Browser unterstützt kein WebAssembly-SIMD.' };
  }
  if (typeof caches === 'undefined') {
    return { bereit: false, grund: 'Dieser Browser kann keine Sprachmodelle speichern.' };
  }
  if (typeof OfflineAudioContext === 'undefined') {
    return { bereit: false, grund: 'Dieser Browser kann Sprachnachrichten nicht entpacken.' };
  }
  const speicher = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (speicher !== undefined && speicher <= 2) {
    return {
      bereit: true,
      warnung:
        'Dieses Gerät hat wenig Arbeitsspeicher. Nimm „Whisper Tiny“ – größere Modelle können hier abbrechen.',
    };
  }
  return { bereit: true };
}

export function sttAbschalten(grund: string | null): void {
  abgeschaltet = grund;
}

export interface Stand {
  anteil: number;
  text: string;
  sprache: string | null;
  phase: 'entpacken' | 'laden' | 'text';
}

type Rueckmeldung =
  | ({ id: number; art: 'fortschritt' } & Stand)
  | { id: number; art: 'fertig'; text: string; sprache: string }
  | { id: number; art: 'fehler'; meldung: string; speicher: boolean; abgebrochen: boolean };

let arbeiter: Worker | null = null;
let leerlauf: ReturnType<typeof setTimeout> | null = null;
let naechsteId = 1;
const offen = new Map<number, (r: Rueckmeldung) => void>();
let kette: Promise<unknown> = Promise.resolve();

export type ArbeiterFabrik = () => Worker;
let fabrik: ArbeiterFabrik = () =>
  new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' });

/** Nur für Tests. */
export function sttFabrikSetzen(neu: ArbeiterFabrik): void {
  beenden();
  fabrik = neu;
}

function beenden(): void {
  arbeiter?.terminate();
  arbeiter = null;
  for (const [id, antwort] of offen) {
    antwort({ id, art: 'fehler', meldung: 'Abgebrochen', speicher: false, abgebrochen: true });
  }
  offen.clear();
}

function holen(): Worker {
  if (leerlauf) clearTimeout(leerlauf);
  leerlauf = null;
  if (arbeiter) return arbeiter;
  const neu = fabrik();
  neu.onmessage = (event: MessageEvent<Rueckmeldung>) => offen.get(event.data.id)?.(event.data);
  neu.onerror = () => {
    sttAbschalten(
      'Die Umwandlung auf dem Gerät ist abgestürzt. Lade die App neu, um es noch einmal zu versuchen.',
    );
    beenden();
  };
  arbeiter = neu;
  return neu;
}

function ruhen(): void {
  if (offen.size > 0) return;
  if (leerlauf) clearTimeout(leerlauf);
  leerlauf = setTimeout(beenden, LEERLAUF_MS);
}

export interface UmwandelnOptionen {
  /** Whisper-Code oder `auto`. */
  sprache: string;
  erlaubt?: string[];
  fortschritt?: (stand: Stand) => void;
  signal?: AbortSignal;
}

/**
 * Eine Sprachnachricht (Dateiinhalt) zu Text. Wartet, bis frühere
 * Aufträge fertig sind. Ein abgebrochener Auftrag wirft `AbortError`.
 */
export function umwandeln(
  daten: ArrayBuffer,
  paket: WhisperPaket,
  optionen: UmwandelnOptionen,
): Promise<{ text: string; sprache: string }> {
  const lauf = kette.then(() => einzeln(daten, paket, optionen));
  kette = lauf.catch(() => undefined);
  return lauf;
}

function abbruchFehler(): Error {
  return new DOMException('Abgebrochen', 'AbortError');
}

async function einzeln(
  daten: ArrayBuffer,
  paket: WhisperPaket,
  optionen: UmwandelnOptionen,
): Promise<{ text: string; sprache: string }> {
  if (optionen.signal?.aborted) throw abbruchFehler();
  optionen.fortschritt?.({ anteil: 0, text: '', sprache: null, phase: 'entpacken' });
  const ton = await tonEntpacken(daten);
  if (optionen.signal?.aborted) throw abbruchFehler();
  const id = naechsteId++;
  const w = holen();
  const ergebnis = await new Promise<Rueckmeldung>((fertig) => {
    const abbrechen = () => w.postMessage({ art: 'abbrechen', id });
    optionen.signal?.addEventListener('abort', abbrechen, { once: true });
    offen.set(id, (r) => {
      if (r.art === 'fortschritt') {
        optionen.fortschritt?.(r);
        return;
      }
      optionen.signal?.removeEventListener('abort', abbrechen);
      offen.delete(id);
      fertig(r);
    });
    w.postMessage(
      {
        art: 'start',
        id,
        paket,
        ton,
        sprache: optionen.sprache,
        erlaubt: optionen.erlaubt ?? [],
      },
      [ton.buffer],
    );
  });
  ruhen();
  if (ergebnis.art === 'fertig') return { text: ergebnis.text, sprache: ergebnis.sprache };
  if (ergebnis.art === 'fehler' && ergebnis.abgebrochen) throw abbruchFehler();
  if (ergebnis.art === 'fehler' && ergebnis.speicher) {
    sttAbschalten('Für die Umwandlung auf dem Gerät reicht der Speicher nicht.');
    beenden();
  }
  throw new Error(
    ergebnis.art === 'fehler' && ergebnis.meldung
      ? ergebnis.meldung
      : 'Die Umwandlung hat nicht geklappt.',
  );
}
