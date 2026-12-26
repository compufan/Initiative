/// <reference lib="webworker" />
/**
 * EdgeTAM im eigenen Arbeiter – vier Sitzungen, ein Paket.
 *
 * Ein eigener Arbeiter statt des eingebauten aus denselben Gründen wie bei
 * „Hohe Qualität“ (`stickers/engines/birefnet.worker.ts`). Anders als dort
 * geht es auch ohne Grafikeinheit: Gerechnet wird in voller Genauigkeit, nur
 * die Gewichte sind halb gespeichert. Welcher Weg gilt, sagt der Hauptfaden;
 * hier wird nie still gewechselt.
 *
 * Es wird immer nur EIN Auftrag zugleich gerechnet, der Reihe nach.
 */
import type { InferenceSession, Tensor } from 'onnxruntime-web';
import gpuWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import gpuMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import cpuWasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import cpuMjs from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import {
  anfangen,
  folgen,
  paketLesen,
  probe,
  type Bildpunkte,
  type Gedaechtnis,
  type Netz,
  type Netze,
} from './edgetamKern.js';

export type Weg = 'grafik' | 'prozessor';

export type AnArbeiter = { readonly id: number } & (
  | { readonly art: 'einrichten'; readonly weg: Weg; readonly paket: Uint8Array }
  | { readonly art: 'probe' }
  | { readonly art: 'anfangen'; readonly bild: Bildpunkte; readonly maske: Uint8Array }
  | { readonly art: 'folgen'; readonly bild: Bildpunkte; readonly gedaechtnis: Gedaechtnis }
);

export type VomArbeiter = { readonly id: number } & (
  { readonly ergebnis: unknown } | { readonly fehler: string }
);

const NETZE: readonly Netz[] = ['bild', 'erinnern', 'kopf', 'merken'];
let netze: Netze | null = null;

async function einrichten(weg: Weg, paket: Uint8Array): Promise<void> {
  const ort =
    weg === 'grafik'
      ? await import('onnxruntime-web/webgpu')
      : await import('onnxruntime-web/wasm');
  ort.env.wasm.wasmPaths =
    weg === 'grafik' ? { wasm: gpuWasm, mjs: gpuMjs } : { wasm: cpuWasm, mjs: cpuMjs };
  // Mehrere Fäden brauchten COOP/COEP – die setzen wir nicht.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  const teile = paketLesen(paket);
  const sitzungen = {} as Record<Netz, InferenceSession>;
  for (const netz of NETZE)
    sitzungen[netz] = await ort.InferenceSession.create(teile[netz], {
      executionProviders: [weg === 'grafik' ? 'webgpu' : 'wasm'],
      graphOptimizationLevel: 'all',
      externalData: [{ path: 'w', data: teile.gewichte }],
    });
  netze = {
    async lauf(netz, ein) {
      const felder: Record<string, Tensor> = {};
      for (const [name, feld] of Object.entries(ein))
        felder[name] = new ort.Tensor('float32', feld.daten, feld.form);
      const aus = await sitzungen[netz].run(felder);
      return Object.fromEntries(
        Object.entries(aus).map(([name, wert]) => [name, wert.data as Float32Array]),
      );
    },
  };
}

async function ausfuehren(a: AnArbeiter): Promise<unknown> {
  if (a.art === 'einrichten') return einrichten(a.weg, a.paket);
  if (!netze) throw new Error('nicht eingerichtet');
  if (a.art === 'anfangen') return anfangen(netze, a.bild, a.maske);
  if (a.art === 'folgen') return folgen(netze, a.bild, a.gedaechtnis);
  // Zweimal: Beim ersten Lauf übersetzt die Grafikeinheit noch ihre Programme.
  await probe(netze);
  const seit = performance.now();
  const deckung = await probe(netze);
  // Eine Probe ist ein Anfang (drei Viertel eines Schritts) und ein Schritt.
  return { deckung, ms: (performance.now() - seit) / 1.7 };
}

let reihe: Promise<unknown> = Promise.resolve();

self.onmessage = (ereignis: MessageEvent<AnArbeiter>) => {
  const a = ereignis.data;
  reihe = reihe.then(async () => {
    let antwort: VomArbeiter;
    try {
      antwort = { id: a.id, ergebnis: await ausfuehren(a) };
    } catch (fehler) {
      antwort = { id: a.id, fehler: fehler instanceof Error ? fehler.message : String(fehler) };
    }
    (self as unknown as Worker).postMessage(antwort);
  });
};
