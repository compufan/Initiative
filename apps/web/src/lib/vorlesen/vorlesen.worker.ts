/**
 * Vorlesen im Web Worker: Text → Lautschrift (eSpeak NG) → Ton (Piper-Stimme,
 * ONNX). Alles auf dem Gerät; der Text geht nirgends hin.
 *
 *   → { nr, stimme, text }   ← { nr, ton, rate } | { nr, fehler }
 */
/// <reference lib="webworker" />

import type { InferenceSession } from 'onnxruntime-web';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import espeak from 'espeak-ng';
import espeakUrl from 'espeak-ng/dist/espeak-ng.wasm?url';
import { dateiLesen, type Stimme } from '../spracheZuText/ablage.js';
import { kennungen, lautschrift, type StimmConfig } from './kennungen.js';
import { teilsaetze } from './text.js';

export interface Auftrag {
  nr: number;
  stimme: Stimme;
  text: string;
}
export type Antwort =
  { nr: number; ton: Float32Array; rate: number } | { nr: number; fehler: string };

const melde = (a: Antwort, mit: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(a, mit);

let programm: Promise<WebAssembly.Module> | null = null;
let geladen: { id: string; sitzung: InferenceSession; config: StimmConfig } | null = null;

async function ortHolen() {
  const ort = await import('onnxruntime-web/wasm');
  ort.env.wasm.wasmPaths = { wasm: ortWasmUrl, mjs: ortMjsUrl };
  ort.env.wasm.numThreads = self.crossOriginIsolated
    ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1))
    : 1;
  ort.env.wasm.proxy = false;
  return ort;
}

async function espeakProgramm(): Promise<WebAssembly.Module> {
  const antwort = await fetch(espeakUrl);
  if (!antwort.ok) throw new Error(`HTTP ${antwort.status}`);
  return WebAssembly.compile(await antwort.arrayBuffer());
}

async function laute(text: string, stimme: string): Promise<string> {
  programm ??= espeakProgramm();
  const modul = await programm.catch((fehler: unknown) => {
    programm = null; // beim nächsten Mal noch einmal versuchen
    throw fehler;
  });
  const m = await espeak({
    arguments: ['--phonout', 'laute', '-q', '-b', '1', '--ipa', '-v', stimme, text],
    print: () => undefined,
    printErr: () => undefined,
    instantiateWasm: (importe, fertig) => {
      void WebAssembly.instantiate(modul, importe).then((i) => fertig(i, modul));
      return {};
    },
  });
  return lautschrift(m.FS.readFile('laute', { encoding: 'utf8' }));
}

async function laden(stimme: Stimme) {
  if (geladen?.id === stimme.id) return geladen;
  const lies = async (typ: 'stimme' | 'config') => {
    const datei = stimme.dateien.find((d) => d.typ === typ);
    const daten = datei && (await dateiLesen(datei));
    if (!daten) throw new Error('Die Stimme ist unvollständig. Bitte neu herunterladen.');
    return daten;
  };
  const ort = await ortHolen();
  await geladen?.sitzung.release();
  geladen = null;
  const config = JSON.parse(new TextDecoder().decode(await lies('config'))) as StimmConfig;
  const sitzung = await ort.InferenceSession.create(new Uint8Array(await lies('stimme')), {
    executionProviders: ['wasm'],
  });
  geladen = { id: stimme.id, sitzung, config };
  return geladen;
}

async function sprechen({ nr, stimme, text }: Auftrag): Promise<void> {
  try {
    const { sitzung, config } = await laden(stimme);
    const ort = await ortHolen();
    let alles = '';
    for (const t of teilsaetze(text))
      alles += `${await laute(t.text, config.espeak.voice)}${t.zeichen} `;
    const ids = kennungen(alles.trim(), config);
    const w = config.inference;
    const { output } = await sitzung.run({
      input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
      input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new ort.Tensor('float32', [w.noise_scale, w.length_scale, w.noise_w], [3]),
      ...(config.num_speakers && config.num_speakers > 1
        ? { sid: new ort.Tensor('int64', BigInt64Array.from([0n]), [1]) }
        : {}),
    });
    const ton = Float32Array.from(output!.data as Float32Array);
    melde({ nr, ton, rate: config.audio.sample_rate }, [ton.buffer]);
  } catch (fehler) {
    melde({ nr, fehler: fehler instanceof Error ? fehler.message : String(fehler) });
  }
}

// Einer nach dem anderen: Zwei zugleich teilten sich nur die Rechenzeit.
let schlange = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<Auftrag>) => {
  schlange = schlange.then(() => sprechen(data));
};
