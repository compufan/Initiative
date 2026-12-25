/**
 * Wie schnell die kleinen Modelle LIVE sind: Aufnahmen durch den
 * {@link Segmentierer}, jeder Abschnitt einzeln durch das echte Modell.
 * Nur auf Wunsch (Ordner wie bei `spracheZuText/auswertung.test.ts`):
 *
 *   WHISPER_AUSWERTUNG=/tmp/stt WHISPER_LIVE=1 npx vitest run src/modules/mitschrift/tempo.test.ts
 *
 * Gemessen auf einem Prozessorkern, wie im Browser ohne Grafikeinheit.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { transkribieren, type Form } from '../../lib/spracheZuText/lauf.js';
import { Wortschatz } from '../../lib/spracheZuText/tokenizer.js';
import { wer, wortFehler } from '../../lib/spracheZuText/wer.js';
import { Segmentierer, type Abschnitt } from './segmente.js';

const ordner = process.env.WHISPER_AUSWERTUNG;
const da = !!process.env.WHISPER_LIVE && !!ordner && existsSync(join(ordner, 'clips'));

describe.skipIf(!da)('Live-Untertitel: Tempo mit dem echten Modell', () => {
  it('misst Rechenzeit je Abschnitt', async () => {
    const dir = ordner!;
    const katalog = JSON.parse(
      readFileSync(
        new URL(
          '../../../../api/src/modules/uebersetzen/sprache_zu_text_katalog.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      pakete: (Form & { id: string; fuer: string; dateien: { typ: string; name: string }[] })[];
    };
    const ort = await import('onnxruntime-web');
    ort.env.wasm.numThreads = 1;
    const ergebnis: string[] = [];
    for (const paket of katalog.pakete.filter((p) => p.fuer === 'schwach')) {
      const datei = (typ: string) =>
        join(dir, paket.id, paket.dateien.find((d) => d.typ === typ)!.name);
      if (!existsSync(datei('encoder'))) continue;
      const encoder = await ort.InferenceSession.create(datei('encoder'));
      const decoder = await ort.InferenceSession.create(datei('decoder'));
      const wortschatz = new Wortschatz(JSON.parse(readFileSync(datei('vocab'), 'utf8')));
      for (const sprache of ['de', 'en']) {
        const zeiten: number[] = [];
        let ton = 0;
        const fehler = [];
        const clips = readdirSync(join(dir, 'clips')).filter((f) =>
          new RegExp(`^${sprache}-\\d+\\.f32$`).test(f),
        );
        if (clips.length === 0) continue;
        for (const clip of clips) {
          const roh = readFileSync(join(dir, 'clips', clip));
          const f = new Float32Array(roh.buffer, roh.byteOffset, roh.byteLength / 4).slice();
          const s = new Segmentierer(16_000);
          const stuecke: Abschnitt[] = [];
          for (let ab = 0; ab < f.length; ab += 4096) {
            stuecke.push(...s.einspeisen(f.slice(ab, ab + 4096), ((ab + 4096) / 16_000) * 1000));
          }
          const letzter = s.abschliessen((f.length / 16_000) * 1000);
          if (letzter) stuecke.push(letzter);
          const texte: string[] = [];
          for (const stueck of stuecke) {
            const beginn = performance.now();
            const e = await transkribieren(
              ort.Tensor,
              encoder,
              decoder,
              paket,
              wortschatz,
              stueck.ton,
              { sprache, einVersuch: true },
            );
            zeiten.push((performance.now() - beginn) / 1000);
            ton += stueck.dauerS;
            texte.push(e.text);
          }
          fehler.push(
            wortFehler(
              readFileSync(join(dir, 'clips', clip.replace('.f32', '.txt')), 'utf8'),
              texte.join(' '),
            ),
          );
        }
        const summe = zeiten.reduce((a, b) => a + b, 0);
        zeiten.sort((a, b) => a - b);
        ergebnis.push(
          `${paket.id} ${sprache}: ${zeiten.length} Abschnitte, je ${(ton / zeiten.length).toFixed(1)} s; ` +
            `Rechenzeit Mittel ${(summe / zeiten.length).toFixed(2)} s, höchstens ${zeiten[zeiten.length - 1].toFixed(2)} s; ` +
            `Faktor ${(summe / ton).toFixed(2)}; WER ${(wer(fehler) * 100).toFixed(1)} %`,
        );
      }
      await encoder.release();
      await decoder.release();
    }
    console.log(ergebnis.join('\n'));
    expect(ergebnis.length).toBeGreaterThan(0);
  }, 1_800_000);
});
