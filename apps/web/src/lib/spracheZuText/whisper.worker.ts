/**
 * Whisper im Web Worker – Sprachnachrichten werden auf dem Gerät zu Text.
 *
 * Die Laufzeit (ONNX Runtime) kommt als Asset der App von der eigenen
 * Domain; die Modelle liest der Worker selbst aus dem Cache Storage
 * (`ablage.ts`). Nichts davon geht ins Netz.
 *
 * Zwei Rechenwege, die die Seite vorher wählt (`geraet.ts`):
 * - `webgpu`: die Grafikeinheit. Für Turbo der einzige brauchbare Weg – auf
 *   dem Prozessor braucht es dort ein Vielfaches der Nachrichtenlänge. Die
 *   Modelle sind q4 mit Rechnung in fp32: Sie brauchen kein `shader-f16` und
 *   laufen deshalb auf jeder Grafikeinheit, die WebGPU überhaupt kann.
 * - `wasm`: der Prozessor, wie bisher. Immer der Rückfall.
 *
 * Wichtig (siehe `stickers/engines/birefnet.ts`): Seit ORT 1.29 braucht
 * `onnxruntime-web/webgpu` den asyncify-Kleber; der normale kennt WebGPU nicht.
 * Und es steht absichtlich nur EIN Rechenweg in `executionProviders` – mit
 * `['webgpu', 'wasm']` fiele ORT bei einer kaputten Grafikeinheit still auf
 * den Prozessor zurück, und niemand erführe es.
 *
 * Protokoll (siehe `geraet.ts`):
 *   → { art: 'start', id, paket, ton, sprache, erlaubt, wechselnAb, einVersuch, weg }
 *   → { art: 'abbrechen', id }
 *   ← { id, art: 'fortschritt', anteil, text, sprache, phase }
 *   ← { id, art: 'fertig', text, sprache, sicher }
 *   ← { id, art: 'fehler', meldung, speicher, abgebrochen, grafik }
 */

/// <reference lib="webworker" />

import type { InferenceSession } from 'onnxruntime-web';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import gpuWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import gpuMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import { datei, dateiLesen, type WhisperPaket } from './ablage.js';
import { Abgebrochen } from './dekodieren.js';
import { transkribieren } from './lauf.js';
import { Wortschatz } from './tokenizer.js';

export type Rechenweg = 'webgpu' | 'wasm';

interface Start {
  art: 'start';
  id: number;
  paket: WhisperPaket;
  ton: Float32Array;
  sprache: string;
  erlaubt: string[];
  wechselnAb?: number;
  einVersuch?: boolean;
  weg: Rechenweg;
}
type Anfrage = Start | { art: 'abbrechen'; id: number };

const melde = (nachricht: unknown) => (self as unknown as Worker).postMessage(nachricht);

let geladen: {
  id: string;
  weg: Rechenweg;
  encoder: InferenceSession;
  decoder: InferenceSession;
  wortschatz: Wortschatz;
} | null = null;
const abgebrochen = new Set<number>();

type Ort = typeof import('onnxruntime-web');

async function ortHolen(weg: Rechenweg): Promise<Ort> {
  const ort: Ort =
    weg === 'webgpu'
      ? await import('onnxruntime-web/webgpu')
      : await import('onnxruntime-web/wasm');
  ort.env.wasm.wasmPaths =
    weg === 'webgpu' ? { wasm: gpuWasmUrl, mjs: gpuMjsUrl } : { wasm: ortWasmUrl, mjs: ortMjsUrl };
  // Mehrere Fäden nur, wo der Browser sie erlaubt (COOP/COEP).
  ort.env.wasm.numThreads = self.crossOriginIsolated
    ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1))
    : 1;
  ort.env.wasm.proxy = false;
  return ort;
}

async function laden(paket: WhisperPaket, weg: Rechenweg, auftrag: number) {
  if (geladen?.id === paket.id && geladen.weg === weg) return geladen;
  const ort = await ortHolen(weg);
  await geladen?.encoder.release();
  await geladen?.decoder.release();
  geladen = null;
  const lies = async (typ: 'encoder' | 'decoder' | 'vocab') => {
    const daten = await dateiLesen(datei(paket, typ));
    if (!daten) throw new Error('Das Sprachmodell ist unvollständig. Bitte neu herunterladen.');
    return daten;
  };
  melde({ id: auftrag, art: 'fortschritt', anteil: 0, text: '', sprache: null, phase: 'laden' });
  const grundlage: InferenceSession.SessionOptions = {
    executionProviders: [weg],
    graphOptimizationLevel: 'all',
  };
  // Auf der Grafikeinheit bleiben Encoder-Ausgabe und Zwischenspeicher dort.
  const aufGpu = (namen: string[]): InferenceSession.SessionOptions =>
    weg === 'webgpu'
      ? {
          ...grundlage,
          preferredOutputLocation: Object.fromEntries(namen.map((n) => [n, 'gpu-buffer'])),
        }
      : grundlage;
  const vorhanden: string[] = [];
  for (let i = 0; i < paket.schichten; i++) {
    for (const teil of ['decoder', 'encoder']) {
      for (const art of ['key', 'value']) vorhanden.push(`present.${i}.${teil}.${art}`);
    }
  }
  const encoder = await ort.InferenceSession.create(
    new Uint8Array(await lies('encoder')),
    aufGpu(['last_hidden_state']),
  );
  const decoder = await ort.InferenceSession.create(
    new Uint8Array(await lies('decoder')),
    aufGpu(vorhanden),
  );
  const vocab = JSON.parse(new TextDecoder().decode(await lies('vocab'))) as Record<string, number>;
  geladen = { id: paket.id, weg, encoder, decoder, wortschatz: new Wortschatz(vocab) };
  return geladen;
}

async function start(a: Start) {
  try {
    const m = await laden(a.paket, a.weg, a.id);
    const ort = await ortHolen(a.weg);
    const ergebnis = await transkribieren(
      ort.Tensor,
      m.encoder,
      m.decoder,
      a.paket,
      m.wortschatz,
      a.ton,
      {
        sprache: a.sprache,
        erlaubt: a.erlaubt,
        wechselnAb: a.wechselnAb,
        einVersuch: a.einVersuch,
        abgebrochen: () => abgebrochen.has(a.id),
        fortschritt: (stand) => melde({ id: a.id, art: 'fortschritt', phase: 'text', ...stand }),
      },
    );
    melde({ id: a.id, art: 'fertig', ...ergebnis });
  } catch (fehler) {
    const meldung = fehler instanceof Error ? fehler.message : String(fehler);
    const abgebrochen = fehler instanceof Abgebrochen;
    if (!abgebrochen && a.weg === 'webgpu') {
      // Die Grafikeinheit hat versagt: Sitzungen weg, die Seite rechnet den
      // Auftrag noch einmal auf dem Prozessor.
      await geladen?.encoder.release().catch(() => undefined);
      await geladen?.decoder.release().catch(() => undefined);
      geladen = null;
    }
    melde({
      id: a.id,
      art: 'fehler',
      meldung,
      abgebrochen,
      grafik: !abgebrochen && a.weg === 'webgpu',
      speicher: a.weg !== 'webgpu' && /memory|speicher|allocation|out of bounds/i.test(meldung),
    });
  } finally {
    abgebrochen.delete(a.id);
  }
}

self.onmessage = (event: MessageEvent<Anfrage>) => {
  const a = event.data;
  if (a.art === 'abbrechen') abgebrochen.add(a.id);
  else void start(a);
};
