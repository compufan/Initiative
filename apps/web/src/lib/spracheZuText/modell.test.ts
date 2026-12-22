/**
 * Das echte Whisper-Modell auf einer echten Aufnahme – nur, wenn es da ist.
 *
 * Die Modelle (40–80 MB) liegen nicht im Repo. Wer prüfen will, legt die
 * Dateien eines Pakets in einen Ordner (Namen wie im Katalog) und dazu eine
 * Aufnahme als rohe 32-bit-Floats mit 16 kHz mono (`ton.f32`, z. B.
 * `ffmpeg -i x.ogg -ar 16000 -ac 1 -f f32le ton.f32`) und die erwarteten
 * Worte in `erwartet.txt`:
 *
 *   WHISPER_TESTMODELL=/pfad/zum/ordner npx vitest run src/lib/spracheZuText/modell.test.ts
 *
 * Optional `WHISPER_TESTFORM=6,8` (Schichten, Köpfe) für Whisper Base.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { transkribieren } from './lauf.js';
import { Wortschatz } from './tokenizer.js';

const ordner = process.env.WHISPER_TESTMODELL;
const da = !!ordner && existsSync(join(ordner, 'encoder_model_quantized.onnx'));

describe.skipIf(!da)('Whisper auf dem Gerät (echtes Modell)', () => {
  it('erkennt Sprache und Worte', async () => {
    const ort = await import('onnxruntime-web');
    ort.env.wasm.numThreads = 1;
    const dir = ordner!;
    const encoder = await ort.InferenceSession.create(join(dir, 'encoder_model_quantized.onnx'));
    const decoder = await ort.InferenceSession.create(
      join(dir, 'decoder_model_merged_quantized.onnx'),
    );
    const wortschatz = new Wortschatz(JSON.parse(readFileSync(join(dir, 'vocab.json'), 'utf8')));
    const roh = readFileSync(join(dir, 'ton.f32'));
    const ton = new Float32Array(roh.buffer, roh.byteOffset, roh.byteLength / 4);
    const [schichten, koepfe] = (process.env.WHISPER_TESTFORM ?? '4,6').split(',').map(Number);
    const beginn = Date.now();
    const ergebnis = await transkribieren(
      ort.Tensor,
      encoder,
      decoder,
      { schichten, koepfe, kopfgroesse: 64 },
      wortschatz,
      ton,
      { sprache: 'auto' },
    );
    console.log(ergebnis, `${Date.now() - beginn} ms`);
    const erwartet = readFileSync(join(dir, 'erwartet.txt'), 'utf8').trim().toLowerCase();
    const sprache = process.env.WHISPER_TESTSPRACHE ?? 'en';
    expect(ergebnis.sprache).toBe(sprache);
    for (const wort of erwartet.split(/\s+/)) expect(ergebnis.text.toLowerCase()).toContain(wort);
  }, 120_000);
});
