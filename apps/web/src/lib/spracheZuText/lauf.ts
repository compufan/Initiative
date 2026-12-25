/**
 * Whisper mit ONNX Runtime: Encoder je 30-s-Fenster, dann der Decoder mit
 * Zwischenspeicher (`decoder_model_merged`, Schalter `use_cache_branch`).
 *
 * Bekommt die ORT-Schnittstelle von aussen: Im Worker ist es
 * `onnxruntime-web/wasm` oder `/webgpu`, im Modelltest die Node-Fassung
 * desselben Pakets. So läuft im Test exakt der Code, der auch auf dem Handy
 * läuft.
 *
 * # Lange Nachrichten
 *
 * Whisper sieht immer genau 30 s. Früher wurde stur in 30-s-Stücke geteilt –
 * ein Wort auf der Grenze war dann halb im einen, halb im anderen Stück und
 * kam oft in keinem richtig an. Jetzt wie in OpenAIs `transcribe.py`: Das
 * Modell setzt Zeitmarken; ist der letzte Abschnitt eines Fensters
 * angeschnitten, beginnt das nächste Fenster an dessen Anfang
 * ({@link abschnitteLesen}). So wird jede Stelle genau einmal ganz gehört.
 */

import type { InferenceSession, Tensor } from 'onnxruntime-web';
import { ABTASTRATE, sprachAnteil, STUECK_SAMPLES, vorbereiten } from './audio.js';
import {
  Abgebrochen,
  abschnitteLesen,
  fensterDekodieren,
  istErfunden,
  istStille,
  packRate,
  spracheErkennen,
  textFuegen,
  tokens,
  wiederholteAbschnitte,
  zufallAus,
  ZEIT_SCHRITT,
  type Dekoder,
  type StueckErgebnis,
} from './dekodieren.js';
import { logMel, RAHMEN } from './mel.js';
import type { Wortschatz } from './tokenizer.js';

type TensorKlasse = typeof Tensor;

export interface Form {
  schichten: number;
  koepfe: number;
  kopfgroesse: number;
  /** Mel-Bänder: 80, bei Large v3/Turbo 128. */
  mel?: number;
  /** 99, bei Large v3/Turbo 100. */
  sprachen?: number;
}

const istGpu = (t: Tensor | undefined) => !!t && t.location === 'gpu-buffer';

/**
 * Der Decoder hinter der {@link Dekoder}-Schnittstelle.
 *
 * Auf der Grafikeinheit bleiben die Zwischenspeicher (`present.*`) dort
 * liegen (`preferredOutputLocation`, siehe Worker): Bei Turbo sind allein die
 * Encoder-Schlüssel gut 60 MB, die sonst bei jedem Token hin- und
 * hergeschoben würden. Solche Tensoren gehören dann uns und müssen von Hand
 * freigegeben werden – jeder, der nicht mehr gebraucht wird.
 */
export class OnnxDekoder implements Dekoder {
  private vorher: Record<string, Tensor> | null = null;

  constructor(
    private readonly T: TensorKlasse,
    private readonly sitzung: InferenceSession,
    private readonly encoder: Tensor,
    private readonly form: Form,
  ) {}

  neu(): void {
    this.freigeben(this.vorher, null);
    this.vorher = null;
  }

  /** Gibt die GPU-Tensoren in `alt` frei, die nicht in `bleibt` stehen. */
  private freigeben(alt: Record<string, Tensor> | null, bleibt: Record<string, Tensor> | null) {
    if (!alt) return;
    const behalten = new Set(bleibt ? Object.values(bleibt) : []);
    for (const t of Object.values(alt)) if (istGpu(t) && !behalten.has(t)) t.dispose();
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
    // Was weder bleibt noch gelesen wird: die alten Decoder-Schlüssel und
    // die Encoder-Ausgaben des Zweigs mit Zwischenspeicher.
    this.freigeben(this.vorher, naechste);
    const { logits, ...rest } = aus;
    this.freigeben(rest, naechste);
    this.vorher = naechste;
    const [, n, v] = logits.dims;
    const daten = (istGpu(logits) ? await logits.getData(true) : logits.data) as Float32Array;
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
  /**
   * Bei einer festen Sprache trotzdem horchen: Ist sich das Modell mindestens
   * so sicher, dass es eine ANDERE Sprache ist, gilt jene. Für die
   * allgemeine Vorgabe „Deutsch“, wenn doch jemand Englisch spricht – nicht
   * für eine Sprache, die die Person für diese Nachricht gewählt hat.
   */
  wechselnAb?: number;
  /**
   * Was vor jedem Fenster als „vorher gesagt“ steht: `stil` (ein kurzer
   * Mustersatz, siehe {@link STIL}), `vorher` (das bisher Erkannte, wie
   * Whispers `condition_on_previous_text`), `beides` (erst Muster, dann das
   * Erkannte – Vorgabe) oder `aus`.
   */
  vortext?: 'stil' | 'vorher' | 'beides' | 'aus';
  /**
   * Mit Zeitmarken dekodieren? Vorgabe: nur, wenn die Nachricht länger als
   * ein Fenster ist. Für kurze Nachrichten ist der Lauf ohne Zeitmarken
   * etwas genauer (gemessen, siehe `auswertung.test.ts`) – und Zeitmarken
   * braucht es nur zum Fortsetzen.
   */
  zeitmarken?: boolean;
  /**
   * Live (Untertitel im Anruf): jedes Fenster nur einmal rechnen. Ein zweiter
   * Versuch macht selten etwas besser, hält aber den nächsten Satz auf.
   */
  einVersuch?: boolean;
  abgebrochen?: () => boolean;
  fortschritt?: (stand: { anteil: number; text: string; sprache: string | null }) => void;
}

export interface LaufErgebnis {
  text: string;
  sprache: string;
  /**
   * Wie sicher die Spracherkennung die Sprache bestätigt (0…1). 1, wenn sie
   * fest vorgegeben war und nicht geprüft wurde.
   */
  sicher: number;
}

/**
 * Ein Vortext je Sprache, nur für die Schreibweise: Whisper Large v3 und Turbo
 * schreiben ohne ihn gern alles klein und ohne Satzzeichen (bekannte
 * Eigenheit dieser Fassung). Ein kurzer, gewöhnlicher Satz davor genügt, dass
 * es wieder Sätze mit Gross- und Kleinschreibung werden. Die Zahlen sind die
 * Tokens (Whispers BPE, für alle Modelle gleich) von
 *   de: „ Hallo, wie geht es dir? Mir geht es gut, danke.“
 *   en: „ Hi, how are you? I am fine, thanks.“
 */
const STIL: Record<string, readonly number[]> = {
  de: [21242, 11, 3355, 7095, 785, 4746, 30, 9421, 7095, 785, 5228, 11, 46434, 13],
  en: [2421, 11, 577, 366, 291, 30, 286, 669, 2489, 11, 3231, 13],
};

/** Temperaturen für den zweiten, dritten … Versuch eines Fensters. */
const TEMPERATUREN = [0, 0.3, 0.6, 1.0];

/**
 * Ein Fenster, notfalls mehrmals: Gerät der gierige Lauf in eine Schleife,
 * lässt sich der Text verdächtig gut packen (Wiederholung) oder ist das
 * Modell sehr unsicher, wird mit etwas Zufall neu gezogen – wie Whispers
 * `temperature`-Rückfall. Von den Versuchen gilt der sicherste.
 */
async function fensterMitRueckfall(
  dekoder: Dekoder,
  sprache: string,
  tok: ReturnType<typeof tokens>,
  wortschatz: Wortschatz,
  abgebrochen: (() => boolean) | undefined,
  vortext: readonly number[] | undefined,
  zeitmarken: boolean,
  einVersuch: boolean,
): Promise<StueckErgebnis> {
  let bestes: StueckErgebnis | null = null;
  const zufall = zufallAus(0x5eed);
  for (const temperatur of TEMPERATUREN) {
    const e = await fensterDekodieren(dekoder, sprache, {
      tok,
      zeitmarken,
      temperatur,
      zufall,
      abgebrochen,
      // Wie Whisper: Ab einer Temperatur über 0,5 ohne Vortext – falls er
      // es war, der das Modell in die Irre geführt hat.
      vortext: temperatur > 0.5 ? undefined : vortext,
    });
    // Stille ist kein Grund für einen neuen Versuch – dort steht nichts.
    if (istStille(e) || einVersuch) return e;
    const rate = await packRate(wortschatz.lesen(e.ids));
    const gut = !e.schleife && rate <= 2.4 && e.mittlereLogProb >= -1;
    if (gut) return e;
    const besser =
      !bestes ||
      (e.schleife !== bestes.schleife ? !e.schleife : e.mittlereLogProb > bestes.mittlereLogProb);
    if (besser) bestes = e;
  }
  return bestes!;
}

/** Ein ganzer Ton (16 kHz mono) zu Text. */
export async function transkribieren(
  T: TensorKlasse,
  encoder: InferenceSession,
  decoder: InferenceSession,
  form: Form,
  wortschatz: Wortschatz,
  roh: Float32Array,
  optionen: LaufOptionen,
): Promise<LaufErgebnis> {
  const tok = tokens(form.sprachen ?? 99);
  const nMel = form.mel ?? 80;
  const { ton, sprache: sprachMaske } = vorbereiten(roh);
  const texte: string[] = [];
  /** Die Tokens des bisher Erkannten – Vortext für das nächste Fenster. */
  const bisher: number[] = [];
  const modus = optionen.vortext ?? 'beides';
  const zeitmarken = optionen.zeitmarken ?? ton.length > STUECK_SAMPLES;
  // Der Mustersatz nur, wo er nötig ist: bei Large v3/Turbo (Kleinschreibung).
  // Tiny bis Small schreiben von sich aus richtig, und jeder Vortext ist ein
  // kleines Risiko, dass das Modell ihn nachplappert.
  const stil = modus === 'stil' || (modus === 'beides' && tok.sprachen.length >= 100);
  let sprache: string | null = optionen.sprache === 'auto' ? null : optionen.sprache;
  let sicher = sprache ? 1 : 0;
  let geprueft = false;
  let seek = 0;
  while (seek < ton.length) {
    if (optionen.abgebrochen?.()) throw new Abgebrochen();
    const laenge = Math.min(STUECK_SAMPLES, ton.length - seek);
    // Ein Rest unter 0,2 s ist kein Wort mehr, nur ein Ausklingen.
    if (laenge < 0.2 * ABTASTRATE && seek > 0) break;
    const mel = logMel(ton.subarray(seek, seek + laenge), nMel);
    const enc = await encoder.run({ input_features: new T('float32', mel, [1, nMel, RAHMEN]) });
    const versteckt = enc[encoder.outputNames[0]];
    const dekoder = new OnnxDekoder(T, decoder, versteckt, form);
    try {
      if (!geprueft && (sprache === null || optionen.wechselnAb !== undefined)) {
        geprueft = true;
        const erkannt = await spracheErkennen(dekoder, optionen.erlaubt ?? [], tok);
        if (sprache === null || erkannt.sicher >= (optionen.wechselnAb ?? 0)) {
          sprache = erkannt.sprache;
        }
        // Wie sicher die Erkennung die Sprache bestätigt, die jetzt gilt.
        sicher = erkannt.sprache === sprache ? erkannt.sicher : 0;
      }
      const e = await fensterMitRueckfall(
        dekoder,
        sprache!,
        tok,
        wortschatz,
        optionen.abgebrochen,
        modus === 'aus'
          ? undefined
          : bisher.length && modus !== 'stil'
            ? bisher.slice(-223)
            : stil
              ? STIL[sprache!]
              : undefined,
        zeitmarken,
        optionen.einVersuch === true,
      );
      const schritte = Math.ceil(laenge / (ZEIT_SCHRITT * ABTASTRATE));
      if (istStille(e)) {
        seek += laenge;
      } else {
        const gelesen = abschnitteLesen(e.ids, tok, schritte);
        const { abschnitte } = gelesen;
        let { vorschub } = gelesen;
        // Hört das Modell früh auf, obwohl danach noch gesprochen wird (es
        // „verschluckt“ dann einen Satz), geht es an seiner letzten Zeitmarke
        // weiter statt am Fensterende.
        const zeiten = e.ids.filter((id) => id >= tok.ersteZeit);
        const letzte = zeiten.length ? zeiten[zeiten.length - 1] - tok.ersteZeit : 0;
        if (
          zeitmarken &&
          vorschub === schritte &&
          letzte > 0 &&
          (schritte - letzte) * ZEIT_SCHRITT > 1.5 &&
          sprachAnteil(sprachMaske, seek + letzte * ZEIT_SCHRITT * ABTASTRATE, seek + laenge) > 0.3
        ) {
          vorschub = letzte;
        }
        for (const a of abschnitte) {
          const text = wortschatz.lesen(a.ids);
          const von = seek + a.start * ABTASTRATE;
          const bis = seek + Math.max(a.ende, a.start + 0.5) * ABTASTRATE;
          // Bekannte Untertitel-Floskeln nur dort, wo kaum gesprochen wurde.
          if (istErfunden(text) && sprachAnteil(sprachMaske, von, bis) < 0.5) continue;
          texte.push(text);
          bisher.push(...a.ids.filter((id) => id < tok.eot));
        }
        // Eine gekappte Schleife wird nicht noch einmal angehört – sonst
        // fände das nächste Fenster dieselbe Schleife wieder.
        seek += e.schleife ? laenge : Math.min(laenge, vorschub * ZEIT_SCHRITT * ABTASTRATE);
      }
    } finally {
      dekoder.neu();
      if (versteckt.location === 'gpu-buffer') versteckt.dispose();
    }
    optionen.fortschritt?.({
      anteil: Math.min(1, seek / Math.max(1, ton.length)),
      text: textFuegen(wiederholteAbschnitte(texte)),
      sprache,
    });
  }
  return { text: textFuegen(wiederholteAbschnitte(texte)), sprache: sprache ?? 'de', sicher };
}
