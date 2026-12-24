/**
 * Die Seite der Geräte-Übersetzung: Fähigkeiten prüfen, Worker führen.
 *
 * Der Worker (`bergamot.worker.ts`) startet erst bei der ersten Übersetzung
 * und beendet sich nach {@link LEERLAUF_MS} ohne Arbeit – dann ist auch der
 * WebAssembly-Speicher mit den Modellen wieder frei.
 */

import { dateiLesen, paarSchluessel, type Paar } from './pakete.js';
import { tr } from '../sprache.js';

const LEERLAUF_MS = 5 * 60_000;

/** Ein winziges Modul mit einer SIMD-Anweisung (v128.const …). */
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 22, 1, 20, 0, 253, 12, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 11,
]);

export interface Faehigkeit {
  bereit: boolean;
  /** Warum nicht – für die Einstellungen. */
  grund?: string;
}

let abgeschaltet: string | null = null;

/** Kann dieses Gerät Bergamot ausführen? Ohne Netz, sofort. */
export function geraetFaehigkeit(): Faehigkeit {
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
  const speicher = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (speicher !== undefined && speicher < 2) {
    return { bereit: false, grund: tr('Dieses Gerät hat zu wenig Arbeitsspeicher.') };
  }
  if (typeof caches === 'undefined') {
    return { bereit: false, grund: tr('Dieser Browser kann keine Sprachpakete speichern.') };
  }
  return { bereit: true };
}

/** Für Tests und nach einem Speicherfehler im Worker. */
export function geraetAbschalten(grund: string | null): void {
  abgeschaltet = grund;
}

type Rueckmeldung =
  | { id: number; art: 'fertig'; text: string; entladen: string[] }
  | { id: number; art: 'fehlt'; schluessel: string }
  | { id: number; art: 'fehler'; meldung: string; speicher: boolean };

let arbeiter: Worker | null = null;
let leerlauf: ReturnType<typeof setTimeout> | null = null;
let naechsteId = 1;
/** Was der Worker gerade im Speicher hat – dann schicken wir es nicht noch einmal. */
const imWorker = new Set<string>();
const wartend = new Map<number, (antwort: Rueckmeldung) => void>();

export type ArbeiterFabrik = () => Worker;
let fabrik: ArbeiterFabrik = () =>
  new Worker(new URL('./bergamot.worker.ts', import.meta.url), { type: 'module' });

/** Nur für Tests: einen Doppelgänger statt des echten Workers. */
export function arbeiterFabrikSetzen(neu: ArbeiterFabrik): void {
  beenden();
  fabrik = neu;
}

function beenden(): void {
  arbeiter?.terminate();
  arbeiter = null;
  imWorker.clear();
  for (const [id, antwort] of wartend) {
    antwort({ id, art: 'fehler', meldung: tr('Abgebrochen'), speicher: false });
  }
  wartend.clear();
}

function holen(): Worker {
  if (leerlauf) clearTimeout(leerlauf);
  leerlauf = setTimeout(beenden, LEERLAUF_MS);
  if (arbeiter) return arbeiter;
  const neu = fabrik();
  neu.onmessage = (event: MessageEvent<Rueckmeldung>) => {
    const antwort = event.data;
    wartend.get(antwort.id)?.(antwort);
    wartend.delete(antwort.id);
  };
  neu.onerror = () => {
    geraetAbschalten(tr('Die Übersetzung auf dem Gerät ist abgestürzt.'));
    beenden();
  };
  arbeiter = neu;
  return neu;
}

function senden(nachricht: unknown, uebertragen: Transferable[] = []): Promise<Rueckmeldung> {
  const id = naechsteId++;
  return new Promise((fertig) => {
    wartend.set(id, fertig);
    holen().postMessage({ ...(nachricht as object), id }, uebertragen);
  });
}

async function mitDateien(paar: Paar) {
  const dateien = [];
  for (const datei of paar.dateien) {
    const daten = await dateiLesen(datei);
    if (!daten) throw new Error(tr('Das Sprachpaket ist unvollständig. Bitte neu herunterladen.'));
    dateien.push({ typ: datei.typ, name: datei.name, daten });
  }
  return { schluessel: paarSchluessel(paar), von: paar.von, nach: paar.nach, dateien };
}

/** Übersetzt auf dem Gerät. Die Paare kommen aus `wegWaehlen`. */
export async function aufDemGeraetUebersetzen(
  text: string,
  paare: readonly Paar[],
): Promise<string> {
  // Höchstens zweimal: Fehlt dem Worker ein Modell, das wir für geladen
  // hielten (er hat es verdrängt), schicken wir die Dateien beim zweiten Mal.
  for (let versuch = 0; versuch < 2; versuch++) {
    const liste = [];
    const uebertragen: Transferable[] = [];
    for (const paar of paare) {
      const schluessel = paarSchluessel(paar);
      if (imWorker.has(schluessel) && versuch === 0) {
        liste.push({ schluessel, von: paar.von, nach: paar.nach });
      } else {
        const voll = await mitDateien(paar);
        uebertragen.push(...voll.dateien.map((d) => d.daten));
        liste.push(voll);
      }
    }
    const antwort = await senden({ art: 'uebersetzen', text, paare: liste }, uebertragen);
    if (antwort.art === 'fertig') {
      for (const paar of paare) imWorker.add(paarSchluessel(paar));
      for (const weg of antwort.entladen) imWorker.delete(weg);
      return antwort.text;
    }
    if (antwort.art === 'fehlt') {
      imWorker.delete(antwort.schluessel);
      continue;
    }
    if (antwort.speicher) {
      geraetAbschalten(tr('Für die Übersetzung auf dem Gerät reicht der Speicher nicht.'));
      beenden();
    }
    throw new Error(antwort.meldung || tr('Übersetzen auf dem Gerät hat nicht geklappt.'));
  }
  throw new Error(tr('Übersetzen auf dem Gerät hat nicht geklappt.'));
}
