/**
 * Whisper mit ONNX Runtime: Encoder je 30-s-Stück, dann der Decoder mit
 * Zwischenspeicher (`decoder_model_merged`, Schalter `use_cache_branch`).
 *
 * Bekommt die ORT-Schnittstelle von aussen: Im Worker ist es
 * `onnxruntime-web/wasm`, im Modelltest die Node-Fassung desselben Pakets.
 * So läuft im Test exakt der Code, der auch auf dem Handy läuft.
 */

import type { InferenceSession, Tensor } from 'onnxruntime-web';
import { stuecke } from './audio.js';
import {
  Abgebrochen,
  istStille,
  spracheErkennen,
  stueckDekodieren,
  textFuegen,
  type Dekoder,
} from './dekodieren.js';
import { logMel, N_MEL, RAHMEN } from './mel.js';
import type { Wortschatz } from './tokenizer.js';

type TensorKlasse = typeof Tensor;

export interface Form {
  schichten: number;
  koepfe: number;
  kopfgroesse: number;
}

/** Der Decoder hinter der {@link Dekoder}-Schnittstelle. */
export class OnnxDekoder implements Dekoder {
  private vorher: Record<string, Tensor> | null = null;

  constructor(
    private readonly T: TensorKlasse,
    private readonly sitzung: InferenceSession,
    private readonly encoder: Tensor,
    private readonly form: Form,
  ) {}

  neu(): void {
    this.vorher = null;
  }

  async schritt(ids: readonly number[]): Promise<Float32Array[]> {
    const { T, form } = this;
    const leer = () => new T('float32', new Float32Array(0), [1, form.koepfe, 0, form.kopfgroesse]);
    const eingaben: Record<string, Tensor> = {
      input_ids: new T('int64', BigInt64Array.from(ids.map((id) => BigInt(id))), [1, ids.length]),
      encoder_hidden_states: this.encoder,
      use_cache_branch: new T('bool', new Uint8Array([this.vorher ? 1 : 0]), [1]),
    };
    for (let i = 0; i < form.schichten; i++) {
      for (const teil of ['decoder', 'encoder'] as const) {
        for (const art of ['key', 'value'] as const) {
          const name = `past_key_values.${i}.${teil}.${art}`;
          eingaben[name] = this.vorher?.[name] ?? leer();
        }
      }
    }
    const aus = await this.sitzung.run(eingaben);
    const naechste: Record<string, Tensor> = {};
    for (let i = 0; i < form.schichten; i++) {
      for (const art of ['key', 'value'] as const) {
        naechste[`past_key_values.${i}.decoder.${art}`] = aus[`present.${i}.decoder.${art}`];
        // Die Encoder-Schlüssel stehen nach dem ersten Schritt fest; im
        // Zweig mit Zwischenspeicher gibt das Modell sie nicht neu aus.
        naechste[`past_key_values.${i}.encoder.${art}`] =
          this.vorher?.[`past_key_values.${i}.encoder.${art}`] ??
          aus[`present.${i}.encoder.${art}`];
      }
    }
    this.vorher = naechste;
    const logits = aus.logits;
    const [, n, v] = logits.dims;
    const daten = logits.data as Float32Array;
    const zeilen: Float32Array[] = [];
    for (let i = 0; i < n; i++) zeilen.push(daten.slice(i * v, (i + 1) * v));
    return zeilen;
  }
}

export interface LaufOptionen {
  /** Whisper-Code oder `auto`. */
  sprache: string;
  /** Bei `auto`: nur unter diesen wählen (leer: alle). */
  erlaubt?: readonly string[];
  abgebrochen?: () => boolean;
  fortschritt?: (stand: { anteil: number; text: string; sprache: string | null }) => void;
}

export interface LaufErgebnis {
  text: string;
  sprache: string;
}

/** Ein ganzer Ton (16 kHz mono) zu Text. */
export async function transkribieren(
  T: TensorKlasse,
  encoder: InferenceSession,
  decoder: InferenceSession,
  form: Form,
  wortschatz: Wortschatz,
  ton: Float32Array,
  optionen: LaufOptionen,
): Promise<LaufErgebnis> {
  const teile = stuecke(ton);
  const texte: string[] = [];
  let sprache: string | null = optionen.sprache === 'auto' ? null : optionen.sprache;
  for (let s = 0; s < teile.length; s++) {
    if (optionen.abgebrochen?.()) throw new Abgebrochen();
    const mel = logMel(teile[s]);
    const enc = await encoder.run({ input_features: new T('float32', mel, [1, N_MEL, RAHMEN]) });
    const versteckt = enc[encoder.outputNames[0]];
    const dekoder = new OnnxDekoder(T, decoder, versteckt, form);
    if (sprache === null) {
      sprache = (await spracheErkennen(dekoder, optionen.erlaubt ?? [])).sprache;
    }
    const ergebnis = await stueckDekodieren(dekoder, sprache, {
      abgebrochen: optionen.abgebrochen,
    });
    if (!istStille(ergebnis)) texte.push(wortschatz.lesen(ergebnis.ids));
    optionen.fortschritt?.({ anteil: (s + 1) / teile.length, text: textFuegen(texte), sprache });
  }
  return { text: textFuegen(texte), sprache: sprache ?? 'de' };
}
