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
import { tr } from '../sprache.js';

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
      grund: tr('Dieser Browser kann kein WebAssembly im Hintergrund ausführen.'),
    };
  }
  try {
    if (!WebAssembly.validate(SIMD_PROBE)) {
      return { bereit: false, grund: tr('Dieser Browser unterstützt kein WebAssembly-SIMD.') };
    }
  } catch {
    return { bereit: false, grund: tr('Dieser Browser unterstützt kein WebAssembly-SIMD.') };
  }
  if (typeof caches === 'undefined') {
    return { bereit: false, grund: tr('Dieser Browser kann keine Sprachmodelle speichern.') };
  }
  if (typeof OfflineAudioContext === 'undefined') {
    return { bereit: false, grund: tr('Dieser Browser kann Sprachnachrichten nicht entpacken.') };
  }
  const speicher = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (speicher !== undefined && speicher <= 2) {
    return {
      bereit: true,
      warnung: tr(
        'Dieses Gerät hat wenig Arbeitsspeicher. Nimm „Whisper Tiny“ oder „Whisper Base“ – größere Modelle können hier abbrechen.',
      ),
    };
  }
  return { bereit: true };
}

export function sttAbschalten(grund: string | null): void {
  abgeschaltet = grund;
}

/* ---------- Grafikeinheit (WebGPU) ---------- */

/**
 * Merkposten „die Grafikeinheit hat bei der Umwandlung versagt“ – mit Datum,
 * damit ein Treiber-Update oder ein schlechter Tag nicht für immer gilt
 * (dasselbe Vorgehen wie bei den Stickern, `ort-laufzeit.ts`).
 */
const GPU_AUS = 'initiative.stt.webgpu-aus';
const GPU_VERGESSEN_NACH = 7 * 24 * 60 * 60 * 1000;

interface GpuZugang {
  requestAdapter(): Promise<unknown>;
}

let grafik: Promise<boolean> | null = null;
let grafikJetzt: boolean | null = null;

function gpuGesperrt(): boolean {
  try {
    const zeit = Number(globalThis.localStorage?.getItem(GPU_AUS) ?? 0);
    if (!zeit) return false;
    if (Date.now() - zeit > GPU_VERGESSEN_NACH) {
      globalThis.localStorage?.removeItem(GPU_AUS);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Ob die Umwandlung hier auf der Grafikeinheit rechnen kann. Einmal je Sitzung gefragt. */
export function grafikPruefen(): Promise<boolean> {
  if (grafik) return grafik;
  grafik = (async () => {
    const gpu = (globalThis.navigator as (Navigator & { gpu?: GpuZugang }) | undefined)?.gpu;
    if (!gpu || gpuGesperrt()) return false;
    try {
      return !!(await gpu.requestAdapter());
    } catch {
      return false;
    }
  })().then((ja) => (grafikJetzt = ja));
  return grafik;
}

/** Das Ergebnis von {@link grafikPruefen}, ohne zu warten (`null`: noch nicht gefragt). */
export function grafikBekannt(): boolean | null {
  return grafikJetzt;
}

function grafikAufgeben(): void {
  try {
    globalThis.localStorage?.setItem(GPU_AUS, String(Date.now()));
  } catch {
    /* dann eben nur für diese Sitzung */
  }
  grafik = Promise.resolve(false);
  grafikJetzt = false;
}

/** Ein Handy oder Tablet? Dann lieber kein 760-MB-Modell vorschlagen. */
function mobil(): boolean {
  const nav = globalThis.navigator as
    (Navigator & { userAgentData?: { mobile?: boolean } }) | undefined;
  if (nav?.userAgentData?.mobile !== undefined) return nav.userAgentData.mobile;
  return /Android|iPhone|iPad|Mobile/i.test(nav?.userAgent ?? '');
}

/**
 * Wofür dieses Gerät taugt – passend zu `fuer` im Katalog:
 * `grafik` (WebGPU, kein Handy, genug Speicher) → Turbo,
 * `prozessor` → Small, `schwach` (≤ 3 GB Arbeitsspeicher) → Base/Tiny.
 */
export function geraeteKlasse(gpu = grafikJetzt): 'grafik' | 'prozessor' | 'schwach' {
  const speicher = (globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined)
    ?.deviceMemory;
  if (speicher !== undefined && speicher <= 3) return 'schwach';
  if (gpu && !mobil() && (speicher === undefined || speicher >= 8)) return 'grafik';
  return 'prozessor';
}

export interface Stand {
  anteil: number;
  text: string;
  sprache: string | null;
  phase: 'entpacken' | 'laden' | 'text';
}

type Rueckmeldung =
  | ({ id: number; art: 'fortschritt' } & Stand)
  | { id: number; art: 'fertig'; text: string; sprache: string; sicher: number }
  | {
      id: number;
      art: 'fehler';
      meldung: string;
      speicher: boolean;
      abgebrochen: boolean;
      grafik?: boolean;
    };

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
    antwort({ id, art: 'fehler', meldung: tr('Abgebrochen'), speicher: false, abgebrochen: true });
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
      tr(
        'Die Umwandlung auf dem Gerät ist abgestürzt. Lade die App neu, um es noch einmal zu versuchen.',
      ),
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
  /** Siehe `LaufOptionen.wechselnAb` in `lauf.ts`. */
  wechselnAb?: number;
  /** Siehe `LaufOptionen.einVersuch` in `lauf.ts`. */
  einVersuch?: boolean;
  fortschritt?: (stand: Stand) => void;
  signal?: AbortSignal;
}

/**
 * Eine Sprachnachricht (Dateiinhalt) zu Text. Wartet, bis frühere
 * Aufträge fertig sind. Ein abgebrochener Auftrag wirft `AbortError`.
 */
export interface Umgewandelt {
  text: string;
  sprache: string;
  /** Wie sicher die Spracherkennung war (1 bei vorgegebener Sprache). */
  sicher: number;
}

export function umwandeln(
  /** Die Datei – oder schon entpackter Ton (mono, 16 kHz). */
  daten: ArrayBuffer | Float32Array<ArrayBuffer>,
  paket: WhisperPaket,
  optionen: UmwandelnOptionen,
): Promise<Umgewandelt> {
  const lauf = kette.then(() => einzeln(daten, paket, optionen));
  kette = lauf.catch(() => undefined);
  return lauf;
}

function abbruchFehler(): Error {
  return new DOMException('Abgebrochen', 'AbortError');
}

async function einzeln(
  daten: ArrayBuffer | Float32Array<ArrayBuffer>,
  paket: WhisperPaket,
  optionen: UmwandelnOptionen,
): Promise<Umgewandelt> {
  if (optionen.signal?.aborted) throw abbruchFehler();
  optionen.fortschritt?.({ anteil: 0, text: '', sprache: null, phase: 'entpacken' });
  const ton = daten instanceof Float32Array ? daten : await tonEntpacken(daten);
  if (optionen.signal?.aborted) throw abbruchFehler();
  const weg = (await grafikPruefen()) ? 'webgpu' : 'wasm';
  // Für einen zweiten Versuch auf dem Prozessor: der Ton geht beim
  // Übergeben an den Worker verloren (transferiert).
  const reserve = weg === 'webgpu' ? ton.slice() : null;
  const ergebnis = await auftrag(ton, paket, optionen, weg);
  if (ergebnis.art === 'fehler' && ergebnis.grafik && reserve) {
    grafikAufgeben();
    return auswerten(await auftrag(reserve, paket, optionen, 'wasm'));
  }
  return auswerten(ergebnis);
}

async function auftrag(
  ton: Float32Array,
  paket: WhisperPaket,
  optionen: UmwandelnOptionen,
  weg: 'webgpu' | 'wasm',
): Promise<Rueckmeldung> {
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
        wechselnAb: optionen.wechselnAb,
        einVersuch: optionen.einVersuch,
        weg,
      },
      [ton.buffer],
    );
  });
  ruhen();
  return ergebnis;
}

function auswerten(ergebnis: Rueckmeldung): Umgewandelt {
  if (ergebnis.art === 'fertig') {
    return { text: ergebnis.text, sprache: ergebnis.sprache, sicher: ergebnis.sicher };
  }
  if (ergebnis.art === 'fehler' && ergebnis.abgebrochen) throw abbruchFehler();
  if (ergebnis.art === 'fehler' && ergebnis.speicher) {
    // Der Worker ist danach nicht mehr zu gebrauchen; ein neuer beginnt
    // frisch. Mit einem kleineren Modell geht es meist.
    beenden();
    throw new Error(
      tr(
        'Für dieses Sprachmodell reicht der Speicher hier nicht. Nimm in den Einstellungen ein kleineres.',
      ),
    );
  }
  throw new Error(
    ergebnis.art === 'fehler' && ergebnis.meldung
      ? ergebnis.meldung
      : tr('Die Umwandlung hat nicht geklappt.'),
  );
}
