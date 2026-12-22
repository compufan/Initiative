/**
 * Whisper im Web Worker – Sprachnachrichten werden auf dem Gerät zu Text.
 *
 * Die Laufzeit (ONNX Runtime als WebAssembly) kommt als Asset der App von
 * der eigenen Domain; die Modelle liest der Worker selbst aus dem Cache
 * Storage (`ablage.ts`). Nichts davon geht ins Netz.
 *
 * Protokoll (siehe `geraet.ts`):
 *   → { art: 'start', id, paket, ton, sprache, erlaubt }
 *   → { art: 'abbrechen', id }
 *   ← { id, art: 'fortschritt', anteil, text, sprache, phase }
 *   ← { id, art: 'fertig', text, sprache }
 *   ← { id, art: 'fehler', meldung, speicher, abgebrochen }
 */

/// <reference lib="webworker" />

import type { InferenceSession } from 'onnxruntime-web';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import { datei, dateiLesen, type WhisperPaket } from './ablage.js';
import { Abgebrochen } from './dekodieren.js';
import { transkribieren } from './lauf.js';
import { Wortschatz } from './tokenizer.js';

interface Start {
  art: 'start';
  id: number;
  paket: WhisperPaket;
  ton: Float32Array;
  sprache: string;
  erlaubt: string[];
}
type Anfrage = Start | { art: 'abbrechen'; id: number };

const melde = (nachricht: unknown) => (self as unknown as Worker).postMessage(nachricht);

let geladen: {
  id: string;
  encoder: InferenceSession;
  decoder: InferenceSession;
  wortschatz: Wortschatz;
} | null = null;
const abgebrochen = new Set<number>();

async function ortHolen() {
  const ort = await import('onnxruntime-web/wasm');
  ort.env.wasm.wasmPaths = { wasm: ortWasmUrl, mjs: ortMjsUrl };
  // Mehrere Fäden nur, wo der Browser sie erlaubt (COOP/COEP).
  ort.env.wasm.numThreads = self.crossOriginIsolated
    ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1))
    : 1;
  ort.env.wasm.proxy = false;
  return ort;
}

async function laden(paket: WhisperPaket, auftrag: number) {
  if (geladen?.id === paket.id) return geladen;
  const ort = await ortHolen();
  await geladen?.encoder.release();
  await geladen?.decoder.release();
  geladen = null;
  const lies = async (typ: 'encoder' | 'decoder' | 'vocab') => {
    const daten = await dateiLesen(datei(paket, typ));
    if (!daten) throw new Error('Das Sprachmodell ist unvollständig. Bitte neu herunterladen.');
    return daten;
  };
  melde({ id: auftrag, art: 'fortschritt', anteil: 0, text: '', sprache: null, phase: 'laden' });
  const optionen: InferenceSession.SessionOptions = {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  };
  const encoder = await ort.InferenceSession.create(
    new Uint8Array(await lies('encoder')),
    optionen,
  );
  const decoder = await ort.InferenceSession.create(
    new Uint8Array(await lies('decoder')),
    optionen,
  );
  const vocab = JSON.parse(new TextDecoder().decode(await lies('vocab'))) as Record<string, number>;
  geladen = { id: paket.id, encoder, decoder, wortschatz: new Wortschatz(vocab) };
  return geladen;
}

async function start(a: Start) {
  try {
    const m = await laden(a.paket, a.id);
    const ort = await ortHolen();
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
        abgebrochen: () => abgebrochen.has(a.id),
        fortschritt: (stand) => melde({ id: a.id, art: 'fortschritt', phase: 'text', ...stand }),
      },
    );
    melde({ id: a.id, art: 'fertig', ...ergebnis });
  } catch (fehler) {
    const meldung = fehler instanceof Error ? fehler.message : String(fehler);
    melde({
      id: a.id,
      art: 'fehler',
      meldung,
      abgebrochen: fehler instanceof Abgebrochen,
      speicher: /memory|speicher|allocation|out of bounds/i.test(meldung),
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
