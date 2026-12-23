/**
 * Auswertung: Wortfehlerrate (WER) je Whisper-Modell auf echten Aufnahmen.
 *
 * Nur auf Wunsch – die Modelle (40 MB bis 760 MB) und die Aufnahmen liegen
 * nicht im Repo. So geht es:
 *
 *   # 1. Aufnahmen holen (gemeinfreie LibriVox-Hörbücher, siehe Skript)
 *   node scripts/stt-auswertung.mjs /tmp/stt 8
 *   # 2. Je Modell einen Ordner mit den Dateien aus dem Katalog anlegen,
 *   #    benannt wie die Paket-ID: /tmp/stt/whisper-small/encoder_model_….onnx
 *   #    (Adressen: apps/api/src/modules/uebersetzen/sprache_zu_text_katalog.json)
 *   # 3. Rechnen
 *   WHISPER_AUSWERTUNG=/tmp/stt npx vitest run src/lib/spracheZuText/auswertung.test.ts
 *
 * Optional: `WHISPER_PAKETE=whisper-tiny,whisper-small` (nur diese),
 * `WHISPER_SPRACHMODUS=auto` (Sprache erkennen statt vorgeben),
 * `WHISPER_FAEDEN=4`, `WHISPER_CLIPS=de-01,en-lang`.
 *
 * Ausgabe: je Modell und Sprache die WER und die Rechenzeit je Sekunde Ton
 * (auf dem Prozessor dieses Rechners, ONNX Runtime als WebAssembly – wie im
 * Browser ohne Grafikeinheit).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { transkribieren, type Form } from './lauf.js';
import { Wortschatz } from './tokenizer.js';
import { wer, wortFehler, type Fehler } from './wer.js';

const ordner = process.env.WHISPER_AUSWERTUNG;
const da = !!ordner && existsSync(join(ordner, 'clips'));

interface KatalogPaket extends Form {
  id: string;
  dateien: { typ: string; name: string }[];
}

describe.skipIf(!da)('Auswertung der Whisper-Modelle (WER)', () => {
  it(
    'rechnet je Modell die Wortfehlerrate',
    async () => {
      const dir = ordner!;
      const katalog = JSON.parse(
        readFileSync(
          new URL(
            '../../../../api/src/modules/uebersetzen/sprache_zu_text_katalog.json',
            import.meta.url,
          ),
          'utf8',
        ),
      ) as { pakete: KatalogPaket[] };
      const nur = process.env.WHISPER_PAKETE?.split(',').filter(Boolean);
      const clipsNur = process.env.WHISPER_CLIPS?.split(',').filter(Boolean);
      const clips = readdirSync(join(dir, 'clips'))
        .filter((f) => f.endsWith('.f32'))
        .map((f) => f.slice(0, -4))
        .filter((n) => !clipsNur || clipsNur.includes(n))
        .sort();
      const ort = await import('onnxruntime-web');
      ort.env.wasm.numThreads = Number(process.env.WHISPER_FAEDEN ?? 1);
      const zeilen: string[] = [];
      for (const paket of katalog.pakete) {
        if (nur && !nur.includes(paket.id)) continue;
        const pdir = join(dir, paket.id);
        const datei = (typ: string) => join(pdir, paket.dateien.find((d) => d.typ === typ)!.name);
        if (!existsSync(datei('encoder'))) continue;
        const encoder = await ort.InferenceSession.create(datei('encoder'));
        const decoder = await ort.InferenceSession.create(datei('decoder'));
        const wortschatz = new Wortschatz(JSON.parse(readFileSync(datei('vocab'), 'utf8')));
        const jeSprache: Record<string, { fehler: Fehler[]; rechnen: number; ton: number }> = {};
        for (const clip of clips) {
          const roh = readFileSync(join(dir, 'clips', `${clip}.f32`));
          const ton = new Float32Array(roh.buffer, roh.byteOffset, roh.byteLength / 4).slice();
          const sprache = readFileSync(join(dir, 'clips', `${clip}.sprache`), 'utf8').trim();
          const bezug = readFileSync(join(dir, 'clips', `${clip}.txt`), 'utf8');
          const beginn = performance.now();
          const e = await transkribieren(ort.Tensor, encoder, decoder, paket, wortschatz, ton, {
            sprache: process.env.WHISPER_SPRACHMODUS === 'auto' ? 'auto' : sprache,
            vortext: process.env.WHISPER_VORTEXT as
              'stil' | 'vorher' | 'beides' | 'aus' | undefined,
          });
          const ms = performance.now() - beginn;
          const f = wortFehler(bezug, e.text);
          const s = (jeSprache[sprache] ??= { fehler: [], rechnen: 0, ton: 0 });
          s.fehler.push(f);
          s.rechnen += ms / 1000;
          s.ton += ton.length / 16_000;
          console.log(
            `${paket.id} ${clip} WER ${(wer([f]) * 100).toFixed(1)} % (${e.sprache}) ${(ms / 1000).toFixed(1)} s\n  ${e.text}`,
          );
          expect(e.text.length).toBeGreaterThan(0);
        }
        for (const [sprache, s] of Object.entries(jeSprache)) {
          zeilen.push(
            `${paket.id.padEnd(24)} ${sprache}  WER ${(wer(s.fehler) * 100).toFixed(1).padStart(5)} %  ` +
              `Rechenzeit ${(s.rechnen / s.ton).toFixed(2)} s je s Ton`,
          );
        }
        await encoder.release();
        await decoder.release();
      }
      console.log(`\nErgebnis\n${zeilen.join('\n')}`);
    },
    3 * 60 * 60_000,
  );
});
