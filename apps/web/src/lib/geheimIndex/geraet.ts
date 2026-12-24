/** Die Seite des Workers: startet ihn bei Bedarf, beendet ihn bei Ruhe. */
import type { DateiArt } from './dokument.js';
import type { Auftrag } from './geheim.worker.js';
import type { Passage } from './inhalt.js';
import { tr } from '../sprache.js';

/** Danach geht der Worker – und mit ihm der Speicher von WASM und Modellen. */
const LEERLAUF_MS = 60_000;

export class SpeicherFehler extends Error {
  constructor() {
    super(tr('Der Arbeitsspeicher dieses Geräts reicht dafür nicht.'));
    this.name = 'SpeicherFehler';
  }
}

interface Antwort {
  geheim?: 1;
  id: number;
  wert?: unknown;
  fehler?: string;
  speicher?: boolean;
}

let worker: Worker | null = null;
let ruhe: ReturnType<typeof setTimeout> | null = null;
let naechste = 1;
const offen = new Map<number, { ja: (w: unknown) => void; nein: (e: Error) => void }>();

let fabrik = (): Worker =>
  new Worker(new URL('./geheim.worker.ts', import.meta.url), { type: 'module' });

/** Nur für Tests. */
export function fabrikSetzen(neu: () => Worker): void {
  workerBeenden();
  fabrik = neu;
}

export function workerBeenden(): void {
  if (ruhe) clearTimeout(ruhe);
  ruhe = null;
  worker?.terminate();
  worker = null;
  for (const o of offen.values()) o.nein(new DOMException('Abgebrochen', 'AbortError'));
  offen.clear();
}

function fragen<T>(auftrag: Auftrag, uebergeben: Transferable[] = []): Promise<T> {
  if (ruhe) clearTimeout(ruhe);
  ruhe = null;
  if (!worker) {
    const neu = fabrik();
    neu.addEventListener('message', (e: MessageEvent<Antwort>) => {
      const a = e.data;
      if (a?.geheim !== 1) return;
      const o = offen.get(a.id);
      offen.delete(a.id);
      if (offen.size === 0) ruhe = setTimeout(workerBeenden, LEERLAUF_MS);
      if (a.fehler === undefined) o?.ja(a.wert);
      else o?.nein(a.speicher ? new SpeicherFehler() : new Error(a.fehler));
    });
    // Ohne Meldung gestorben: fast immer der Speicher.
    neu.addEventListener('error', () => {
      const alle = [...offen.values()];
      offen.clear();
      workerBeenden();
      for (const o of alle) o.nein(new SpeicherFehler());
    });
    worker = neu;
  }
  const id = naechste++;
  return new Promise<T>((ja, nein) => {
    offen.set(id, { ja: ja as (w: unknown) => void, nein });
    worker!.postMessage({ id, ...auftrag }, uebergeben);
  });
}

export const geraet = {
  /** Öffnet eine Datei zum Lesen; gibt die Zahl der Stücke zurück. */
  oeffnen: (datei: Blob, dateiArt: DateiArt) => fragen<number>({ art: 'oeffnen', datei, dateiArt }),
  stueck: (nr: number) => fragen<Passage[]>({ art: 'stueck', nr }),
  schliessen: () => (worker ? fragen<null>({ art: 'schliessen' }) : Promise.resolve(null)),
  texte: (m: { modell: string; zerleger: string }, texte: string[]) =>
    fragen<Float32Array[]>({ art: 'texte', ...m, texte }),
  bild: (modell: string, bild: Blob | ImageBitmap) =>
    fragen<Float32Array>(
      { art: 'bild', modell, bild },
      bild instanceof Blob ? [] : [bild as unknown as Transferable],
    ),
};
