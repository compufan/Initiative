/**
 * TinyASR im Web Worker: schreibt laufend mit, auf dem Gerät.
 *
 * Das Programm ist ein Asset der App, das Modell liest der Worker aus dem
 * Cache Storage. Nichts davon geht ins Netz.
 *
 *   → { art: 'laden', dateien }            ← { art: 'bereit' } | { art: 'fehler', meldung }
 *   → { art: 'neu', sitzung, sprache, namen, sparsam }
 *   → { art: 'ton', sitzung, ton }         ← { art: 'stand', sitzung, ms, samples, ereignisse, ende }
 *   → { art: 'ende', sitzung }             ← wie oben, `ende: true`
 */
/// <reference lib="webworker" />

import { dateiLesen } from '../spracheZuText/ablage.js';
import type { LiveDatei } from '../spracheZuText/ablage.js';
import { TinyAsr, type Ereignis, type Sitzung } from './kern.js';
import wasmUrl from './tinyasr.wasm?url&no-inline';
import schnellUrl from './tinyasr-relaxed.wasm?url&no-inline';

export type Auftrag =
  | { art: 'laden'; dateien: LiveDatei[] }
  | { art: 'neu'; sitzung: number; sprache: string; namen: string; sparsam: boolean }
  | { art: 'ton'; sitzung: number; ton: Float32Array }
  | { art: 'ende'; sitzung: number };

export type Antwort =
  | { art: 'bereit' }
  | { art: 'fehler'; meldung: string }
  | {
      art: 'stand';
      sitzung: number;
      ms: number;
      samples: number;
      ereignisse: Ereignis[];
      ende: boolean;
    };

const melde = (a: Antwort) => (self as unknown as Worker).postMessage(a);

let modell: TinyAsr | null = null;
let sitzung: { nr: number; s: Sitzung } | null = null;

/** Die schnellere Fassung, wo der Browser sie kennt – mit gleichem Ergebnis. */
async function programm(): Promise<ArrayBuffer> {
  try {
    const antwort = await fetch(schnellUrl);
    const bytes = antwort.ok ? await antwort.arrayBuffer() : null;
    if (bytes && WebAssembly.validate(bytes)) return bytes;
  } catch {
    /* dann die gewöhnliche */
  }
  const antwort = await fetch(wasmUrl);
  if (!antwort.ok) throw new Error(`HTTP ${antwort.status}`);
  return antwort.arrayBuffer();
}

async function entpackt(dateien: LiveDatei[], typ: LiveDatei['typ']): Promise<Uint8Array> {
  const datei = dateien.find((d) => d.typ === typ);
  const roh = datei && (await dateiLesen(datei));
  if (!roh) throw new Error('Das Sprachmodell ist unvollständig. Bitte neu herunterladen.');
  const strom = new Blob([roh]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(strom).arrayBuffer());
}

async function auftrag(a: Auftrag): Promise<void> {
  if (a.art === 'laden') {
    modell = await TinyAsr.laden(
      await programm(),
      await entpackt(a.dateien, 'modell'),
      await entpackt(a.dateien, 'vad'),
    );
    melde({ art: 'bereit' });
    return;
  }
  if (a.art === 'neu') {
    sitzung?.s.ende();
    sitzung = modell ? { nr: a.sitzung, s: modell.sitzung(a.sprache, a.namen, a.sparsam) } : null;
    return;
  }
  if (!sitzung || sitzung.nr !== a.sitzung) return;
  const beginn = performance.now();
  const ende = a.art === 'ende';
  const ereignisse = ende ? sitzung.s.ende() : sitzung.s.ton(a.ton);
  if (ende) sitzung = null;
  melde({
    art: 'stand',
    sitzung: a.sitzung,
    ms: performance.now() - beginn,
    samples: ende ? 0 : a.ton.length,
    ereignisse,
    ende,
  });
}

// Nacheinander: `laden` wartet, alles danach auch.
let kette: Promise<void> = Promise.resolve();
self.onmessage = (event: MessageEvent<Auftrag>) => {
  kette = kette
    .then(() => auftrag(event.data))
    .catch((fehler: unknown) =>
      melde({ art: 'fehler', meldung: fehler instanceof Error ? fehler.message : String(fehler) }),
    );
};
