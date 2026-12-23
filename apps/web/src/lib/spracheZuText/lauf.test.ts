/**
 * Der ganze Lauf mit nachgeahmten ONNX-Sitzungen: Fortsetzen langer
 * Nachrichten über die 30-s-Grenze, ohne dass ein Wort fehlt oder doppelt
 * kommt; Vortext; Floskeln an stillen Stellen.
 */
import { Tensor, type InferenceSession } from 'onnxruntime-web';
import { describe, expect, it } from 'vitest';
import { ABTASTRATE } from './audio.js';
import { EOT, SOT, V2, V3, ZEIT_SCHRITT } from './dekodieren.js';
import { transkribieren } from './lauf.js';
import { Wortschatz } from './tokenizer.js';

const z = (s: number) => V2.ersteZeit + Math.round(s / ZEIT_SCHRITT);
const ALPHA = 100;
const BETA = 101;
const GAMMA = 102;
const wortschatz = new Wortschatz({ ĠAlpha: ALPHA, ĠBeta: BETA, ĠGamma: GAMMA });
const form = { schichten: 1, koepfe: 1, kopfgroesse: 1 };

/** Gleichmässig „laut“ – die Vorbereitung lässt alles stehen. */
function ton(sekunden: number): Float32Array {
  return Float32Array.from(
    { length: sekunden * ABTASTRATE },
    (_, i) => 0.3 * Math.sin((2 * Math.PI * 700 * i) / ABTASTRATE),
  );
}

/** Encoder: gibt die Nummer des Fensters weiter. Decoder: spielt je Fenster ein Skript ab. */
function sitzungen(skripte: number[][]) {
  let fenster = -1;
  const laengen: number[] = [];
  const anfaenge: number[][] = [];
  const encoder = {
    outputNames: ['last_hidden_state'],
    async run(feeds: Record<string, Tensor>) {
      fenster++;
      laengen.push(feeds.input_features.dims[1]);
      return { last_hidden_state: new Tensor('float32', new Float32Array([fenster]), [1, 1, 1]) };
    },
  } as unknown as InferenceSession;
  let schritt = 0;
  const decoder = {
    async run(feeds: Record<string, Tensor>) {
      const nr = (feeds.encoder_hidden_states.data as Float32Array)[0];
      const ids = [...(feeds.input_ids.data as BigInt64Array)].map(Number);
      if ((feeds.use_cache_branch.data as Uint8Array)[0] === 0) {
        schritt = 0;
        anfaenge.push(ids);
      }
      const n = ids.length;
      const logits = new Float32Array(n * V2.vokabel).fill(-10);
      const naechstes = skripte[nr][schritt] ?? EOT;
      logits[(n - 1) * V2.vokabel + naechstes] = 20;
      schritt++;
      const kv = () => new Tensor('float32', new Float32Array(1), [1, 1, 1, 1]);
      return {
        logits: new Tensor('float32', logits, [1, n, V2.vokabel]),
        'present.0.decoder.key': kv(),
        'present.0.decoder.value': kv(),
        'present.0.encoder.key': kv(),
        'present.0.encoder.value': kv(),
      };
    },
  } as unknown as InferenceSession;
  return { encoder, decoder, laengen, anfaenge };
}

describe('transkribieren (lange Nachrichten)', () => {
  it('setzt am angeschnittenen Abschnitt neu an: kein Wort fehlt, keins doppelt', async () => {
    const s = sitzungen([
      // Fenster 1 (0–30 s): „Alpha“ fertig bei 27,5 s, „Beta“ angeschnitten
      [z(0), ALPHA, z(27.5), z(27.5), BETA],
      // Fenster 2 (ab 27,5 s): „Beta Gamma“, sauber zu Ende
      [z(0), BETA, GAMMA, z(22), EOT],
    ]);
    const e = await transkribieren(Tensor, s.encoder, s.decoder, form, wortschatz, ton(50), {
      sprache: 'de',
      vortext: 'aus',
    });
    expect(e.text).toBe('Alpha Beta Gamma');
    expect(s.laengen).toHaveLength(2);
  });

  it('gibt das bisher Erkannte als Vortext ins nächste Fenster', async () => {
    const s = sitzungen([
      [z(0), ALPHA, z(27.5), z(27.5), BETA],
      [z(0), BETA, z(12), EOT],
    ]);
    await transkribieren(Tensor, s.encoder, s.decoder, form, wortschatz, ton(40), {
      sprache: 'de',
    });
    // Erstes Fenster ohne Vortext (Small & Co. brauchen keinen Mustersatz),
    // zweites mit „Alpha“ von vorher.
    expect(s.anfaenge[0][0]).toBe(SOT);
    expect(s.anfaenge[1].slice(0, 3)).toEqual([V2.vortext, ALPHA, SOT]);
  });

  it('Large v3/Turbo: ein Mustersatz für Gross- und Kleinschreibung', async () => {
    const s = sitzungen([[V3.ersteZeit, ALPHA, V3.ersteZeit + 100, EOT]]);
    await transkribieren(
      Tensor,
      s.encoder,
      s.decoder,
      { ...form, sprachen: 100 },
      wortschatz,
      ton(5),
      { sprache: 'de' },
    );
    expect(s.anfaenge[0][0]).toBe(V3.vortext);
    expect(s.anfaenge[0]).toContain(V3.sot);
  });

  it('kurze Nachricht: ohne Zeitmarken', async () => {
    const s = sitzungen([[ALPHA, BETA, EOT]]);
    const e = await transkribieren(Tensor, s.encoder, s.decoder, form, wortschatz, ton(8), {
      sprache: 'de',
    });
    expect(s.anfaenge[0]).toEqual([SOT, 50261, V2.transkribieren, V2.ohneZeitmarken]);
    expect(e.text).toBe('Alpha Beta');
  });

  it('hört das Modell zu früh auf, geht es an der letzten Zeitmarke weiter', async () => {
    const s = sitzungen([
      [z(0), ALPHA, z(10), EOT], // 20 s „verschluckt“
      [z(0), BETA, z(29), EOT],
      [z(0), GAMMA, z(9.5), EOT],
    ]);
    const e = await transkribieren(Tensor, s.encoder, s.decoder, form, wortschatz, ton(50), {
      sprache: 'de',
      vortext: 'aus',
    });
    expect(e.text).toBe('Alpha Beta Gamma');
    expect(s.laengen).toHaveLength(3);
  });

  it('Turbo-Form: 128 Mel-Bänder an den Encoder', async () => {
    const s = sitzungen([[z(0), ALPHA, z(2), EOT]]);
    await transkribieren(
      Tensor,
      s.encoder,
      s.decoder,
      { ...form, mel: 128, sprachen: 99 },
      wortschatz,
      ton(3),
      { sprache: 'de', vortext: 'aus' },
    );
    expect(s.laengen).toEqual([128]);
  });

  it('ganz stille Nachricht: leerer Text, kein Lauf', async () => {
    const s = sitzungen([]);
    const e = await transkribieren(
      Tensor,
      s.encoder,
      s.decoder,
      form,
      wortschatz,
      new Float32Array(ABTASTRATE * 3),
      { sprache: 'de' },
    );
    expect(e.text).toBe('');
    expect(s.laengen).toHaveLength(0);
  });
});
