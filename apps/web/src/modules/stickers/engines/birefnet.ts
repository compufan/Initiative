/**
 * „Hohe Qualität“ – BiRefNet-lite über ONNX Runtime.
 *
 * Dasselbe Ziel wie „Niedrige Qualität“, nur genauer: BiRefNet trennt Haare,
 * Zaunlatten und Brillenbügel dort, wo U²-Net einen Klumpen macht. Der Preis
 * steht in der Beschreibung und wird nicht schöngeredet – knapp 94 MB einmalig
 * und auf einem älteren Telefon spürbar mehr Rechenzeit.
 *
 * Zur Lizenz: BiRefNet steht unter MIT, ebenso die hier verwendete
 * ONNX-Fassung (`studioludens/birefnet-lite-512`, abgeleitet von
 * `ZhengPeng7/BiRefNet_lite`). Keine Auflage zur Offenlegung, keine
 * Einschränkung auf nicht-kommerzielle Nutzung – anders als bei RMBG-1.4 oder
 * `@imgly/background-removal`.
 *
 * Die Datei liegt beim eigenen Server. Sie wird beim Bauen einmal geholt
 * (`scripts/prepare-models.mjs`); das Gerät des Anwenders spricht nie mit
 * Hugging Face.
 *
 * # Was hier passiert und was im Arbeiter
 *
 * Gerechnet wird in `birefnet.worker.ts` – 94 MB Modell einlesen, den Graphen
 * bauen, die Shader übersetzen und laufen lassen. Das ist die Arbeit, die den
 * Hauptfaden anhält, und sie gehört dort nicht hin.
 *
 * Hier bleibt, was nicht in einen Arbeiter kann oder soll:
 *
 * - **Die Entscheidung über das Gerät** und der Merkposten „hat aufgegeben“.
 *   Beide hängen an `localStorage`, das es in einem Arbeiter nicht gibt.
 * - **Die Vor- und Nachbereitung.** Bild auf 512 bringen, normalisieren,
 *   hinterher die Kurve und das Hochrechnen auf Bildgrösse. Zusammen ein
 *   Bruchteil des Laufs – und der Weg dorthin und zurück kostet sonst zwei
 *   weitere Puffer.
 * - **Der Rückfall.** Kann dieser Browser keine Modul-Arbeiter, wird hier
 *   gerechnet wie bisher. Ein Gerät soll durch den Umbau nicht schlechter
 *   dastehen als vorher.
 */

import type { InferenceSession } from 'onnxruntime-web';
// **Diese beiden Zeilen müssen zum Einstiegspunkt unten passen.**
//
// Hier stand die JSEP-Fassung, mit dem Kommentar, sie sei „dieselben
// Rechenwerke, zusätzlich der Weg auf die Grafikeinheit“. Für ältere
// ONNX-Runtime-Fassungen stimmte das. Seit 1.29 sind es zwei getrennte
// Laufzeiten: `onnxruntime-web/webgpu` ruft `webgpuInit` auf, und das gibt es
// **nur** im asyncify-Kleber – der jsep-Kleber kennt bloss `jsepInit`.
//
// Die Folge war nicht etwa ein Fehler, sondern Schweigen: WebGPU liess sich
// nie einrichten, ORT verwarf den Rechenweg mit einer blossen console-Warnung
// und rechnete auf der CPU weiter. Auf jedem Gerät, seit dem ersten Tag.
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import { grafikAufgeben, laufzeitEntscheiden, ortVorbereiten } from './ort-laufzeit.js';
import { ArbeiterFehler, BirefnetKanal, type ArbeiterAehnlich } from './birefnetKanal.js';
import { browserUmgebung, messungMerken, stockungMessen } from './stockung.js';
import { flaechenMittel, maskeSkalieren } from './prepare.js';
import { tr } from '../../../lib/sprache.js';

/**
 * Kantenlänge, auf die diese Fassung festgelegt ist.
 *
 * Muss zum Modell in `scripts/prepare-models.mjs` passen – das Netz hat die
 * Grösse fest im Graphen stehen ([1,3,512,512]) und lehnt jede andere ab.
 * Nachgeprueft: schon der erste Reshape des Swin-Rumpfes (`/bb/patch_embed/
 * Reshape_1`) traegt die 128 = 512/4 als Konstante, ein blosses Umstellen der
 * Eingangsform scheitert dort sofort.
 */
const EINGABE = 512;
const MODEL_URL = '/models/birefnet-lite-512.onnx';

/** Normalisierung wie bei BiRefNet: erst auf 0…1, dann ImageNet-Werte. */
const MITTEL = [0.485, 0.456, 0.406];
const ABWEICHUNG = [0.229, 0.224, 0.225];

export type Fortschritt = (anteil: number, text: string) => void;

let session: InferenceSession | null = null;
let ladend: Promise<InferenceSession> | null = null;

/**
 * Der Arbeiter, sofern dieser Browser einen bauen kann.
 *
 * `null` heisst: noch nicht versucht. `false` heisst: geht nicht, es wird im
 * Hauptfaden gerechnet – so, wie es vor diesem Umbau überall war.
 */
let kanal: BirefnetKanal | null | false = null;

function kanalHolen(): BirefnetKanal | false {
  if (kanal !== null) return kanal;
  try {
    /*
     * Ein Modul-Arbeiter, gebaut über `import.meta.url`.
     *
     * Diese Schreibweise erkennt Vite und bündelt den Arbeiter samt seinen
     * Abhängigkeiten mit – eine Zeichenkette täte das nicht, und der Arbeiter
     * fiele im Auslieferungsbau still aus.
     */
    kanal = new BirefnetKanal(
      () =>
        new Worker(new URL('./birefnet.worker.js', import.meta.url), {
          type: 'module',
        }) as unknown as ArbeiterAehnlich,
    );
  } catch {
    // Alte Browser ohne Modul-Arbeiter, oder eine Richtlinie, die sie
    // verbietet. Dann eben hier – langsamer für die Oberfläche, aber es
    // rechnet.
    kanal = false;
  }
  return kanal;
}

/**
 * Wie lange der letzte Lauf gedauert hat, in Millisekunden.
 *
 * Hier stand ein `birefnetDauer()`, dessen Kommentar versprach, die Dauer
 * stehe „in der Fehlermeldung“ – und der im selben Atemzug tadelte, vorher
 * sei der Wert „zwar da, wurde aber nirgends angezeigt“ gewesen. Genau das
 * war er weiterhin: Im ganzen Baum rief die Abfrage niemand auf.
 *
 * Jetzt steht die Dauer wirklich in der Abbruchmeldung, und die Abfrage ist
 * fort. Sie beantwortet aus der Ferne die einzige Frage, die zählt: Lief es
 * wirklich auf der Grafikeinheit? Ein Lauf von zwei Sekunden lief dort,
 * einer von sechs Minuten nicht.
 */

/**
 * Holt die Modelldatei und sagt dabei, wie weit sie ist.
 *
 * Ein Fortschritt ist bei 94 MB kein Schmuck: Ohne ihn steht der Anwender
 * eine Minute vor einem Knopf, der nichts tut, und drückt ihn noch einmal.
 * Deshalb holen wir die Datei selbst, statt der Laufzeit nur die Adresse zu
 * geben – im Speicher kostet das nichts extra, sie würde sie ohnehin ganz
 * einlesen.
 */
async function modellHolen(melden?: Fortschritt, abbruch?: AbortSignal): Promise<Uint8Array> {
  // Das Signal geht an `fetch` UND wird in der Leseschleife geprüft: Ein
  // abgebrochenes `fetch` bricht den offenen Lesevorgang zwar mit, aber erst
  // beim nächsten Netzstück – bei einer stockenden Verbindung kann das
  // dauern, und bis dahin soll wenigstens nichts mehr angesammelt werden.
  const antwort = await fetch(MODEL_URL, { signal: abbruch });
  if (antwort.status === 404) {
    throw new Error(
      tr(
        'Das Modell für „Hohe Qualität“ ist in dieser Fassung der App nicht vorhanden. Nimm solange „Niedrige Qualität“.',
      ),
    );
  }
  if (!antwort.ok)
    throw new Error(
      tr('Das Modell konnte nicht geladen werden ({status}).', { status: antwort.status }),
    );

  const gesamt = Number(antwort.headers.get('content-length') ?? 0);
  if (!antwort.body) return new Uint8Array(await antwort.arrayBuffer());

  const leser = antwort.body.getReader();
  const stuecke: Uint8Array[] = [];
  let gelesen = 0;
  for (;;) {
    if (abbruch?.aborted) {
      await leser.cancel().catch(() => {});
      throw new DOMException('Abgebrochen', 'AbortError');
    }
    const { done, value } = await leser.read();
    if (done) break;
    stuecke.push(value);
    gelesen += value.length;
    melden?.(
      gesamt > 0 ? gelesen / gesamt : 0,
      tr('Modell wird geladen … {gelesen} MB', { gelesen: (gelesen / 1024 / 1024).toFixed(0) }),
    );
  }

  const daten = new Uint8Array(gelesen);
  let versatz = 0;
  for (const stueck of stuecke) {
    daten.set(stueck, versatz);
    versatz += stueck.length;
  }
  return daten;
}

async function loadSession(melden?: Fortschritt, abbruch?: AbortSignal): Promise<InferenceSession> {
  if (session) return session;
  if (!ladend) {
    ladend = (async () => {
      melden?.(0, tr('Grafikeinheit wird geprüft …'));
      const ort = await import('onnxruntime-web/webgpu');
      // Wirft mit einem zeigbaren Satz, wenn dieses Gerät nicht taugt. Ein
      // stiller Rückfall auf den Prozessor stand hier vorher und war der
      // Grund, dass „Hohe Qualität“ scheinbar „ewig rechnete“: Das Netz hat
      // Gewichte in halber Genauigkeit, und dafür bringt der Prozessorpfad
      // keine Rechenwerke mit – nachgemessen 295 s für ein Bild, auf einem
      // Serverprozessor. Siehe ort-laufzeit.ts.
      await ortVorbereiten(ort.env, { wasm: ortWasmUrl, mjs: ortMjsUrl });

      const daten = await modellHolen(melden, abbruch);

      /*
       * Absichtlich EIN Rechenweg, und absichtlich OHNE eigenes Gerät.
       *
       * Mit ['webgpu','wasm'] verwirft ORT einen unbrauchbaren Weg still und
       * rechnet auf dem Prozessor weiter – genau dieses Schweigen hat den
       * jsep-Fehler monatelang verdeckt.
       *
       * Hier stand eine Zeitlang `{ name: 'webgpu', device: geraet }` mit
       * einem selbst angeforderten Gerät, um die Puffergrenze anzuheben. Das
       * war gleich doppelt falsch.
       *
       * Es war schädlich: Ein eingeschleustes Gerät lässt ORT den ganzen
       * Block überspringen, der Fähigkeiten und Grenzen anfordert
       * (webgpu_context.cc:60, `if (device_ == nullptr)`). Das Feature-
       * Verzeichnis wird danach trotzdem gefüllt – aus dem eingeschleusten
       * Gerät (:189-193). Und ein Gerät, das ohne `requiredFeatures`
       * angefordert wurde, hat laut Spezifikation „exactly the specified set
       * of features, and no more or less“, also keine. Ergebnis:
       *
       *     Program Transpose requires f16 but the device does not support it.
       *
       * Es war zugleich überflüssig: ORT fordert von sich aus die
       * Adapter-Grenzen an, `maxStorageBuffersPerShaderStage` ausdrücklich
       * eingeschlossen (:764) – und dazu ShaderF16, Subgroups und
       * TimestampQuery, sofern der Adapter sie hat (:742). Meine Liste von
       * fünf Grenzen war eine echte Teilmenge der zehn, die ORT ohnehin holt.
       *
       * Also: nichts einschleusen. Die Laufzeit macht es richtig.
       */
      const created = await ort.InferenceSession.create(daten, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
      });

      session = created;
      return created;
    })().catch((error: unknown) => {
      ladend = null;
      throw error;
    });
  }
  return ladend;
}

/** Bringt das Bild auf 512×512 und in die Form, die das Modell erwartet. */
function vorbereiten(image: ImageData): Float32Array {
  const { data } = flaechenMittel(image, EINGABE);
  const flaeche = EINGABE * EINGABE;
  const tensor = new Float32Array(3 * flaeche);
  for (let i = 0; i < flaeche; i += 1) {
    const at = i * 4;
    for (let k = 0; k < 3; k += 1) {
      tensor[k * flaeche + i] = (data[at + k] / 255 - MITTEL[k]) / ABWEICHUNG[k];
    }
  }
  return tensor;
}

/**
 * Rechnet die Maske aus.
 *
 * Rückgabe: ein Wert je Bildpunkt, 0 = weg, 255 = bleibt, in Bildgrösse.
 */
export async function birefnetMask(
  image: ImageData,
  melden?: Fortschritt,
  abbruch?: AbortSignal,
): Promise<Uint8Array> {
  /*
   * Die Gerätefrage zuerst, und zwar HIER.
   *
   * Sie liest den Merkposten aus `localStorage` – den gibt es im Arbeiter
   * nicht. Und sie erspart im Zweifel 94 MB Download für ein Gerät, auf dem
   * der erste Shader ohnehin abbricht.
   */
  const laufzeit = await laufzeitEntscheiden();
  if (!laufzeit.taugt) {
    throw new Error(
      tr(
        '„Hohe Qualität" braucht eine Grafikeinheit. {grund} Auf dem Prozessor rechnet dieses Netz an einem Bild eine Viertelstunde – nimm „Niedrige Qualität", das braucht ein paar Sekunden.',
        { grund: laufzeit.grund ?? '' },
      ),
    );
  }

  const draht = kanalHolen();
  /*
   * Abbruch im Arbeiter heisst: Arbeiter weg.
   *
   * Ein laufender Modelldurchlauf lässt sich nicht anhalten – WebGPU kennt
   * dafür nichts. Was geht, ist den Arbeiter samt seiner Sitzung zu beenden;
   * `freigeben()` tut genau das und bricht das offene Versprechen ab. Der
   * Weg war fertig gebaut und hatte bis hierher keinen Aufrufer.
   */
  const aufAbbruch = () => {
    if (draht) draht.freigeben();
  };
  abbruch?.addEventListener('abort', aufAbbruch, { once: true });
  try {
    const roh = draht
      ? await imArbeiter(draht, image, melden)
      : await imHauptfaden(image, melden, abbruch);
    return await nachbereiten(roh, image);
  } finally {
    abbruch?.removeEventListener('abort', aufAbbruch);
  }
}

async function nachbereiten(roh: Float32Array, image: ImageData): Promise<Uint8Array> {
  // Erst die Kurve über die Modellwerte, dann daraus abtasten. Vorher lief
  // `Math.exp` je AUSGABEpunkt statt je Modellpunkt – dasselbe Ergebnis, nur
  // ein Vielfaches der Arbeit.
  const flaeche = EINGABE * EINGABE;
  const tabelle = new Float32Array(flaeche);
  for (let i = 0; i < flaeche; i += 1) {
    tabelle[i] = 1 / (1 + Math.exp(-roh[i]));
  }

  // Bilinear statt Blockkopie – warum, steht bei `maskeSkalieren`.
  return maskeSkalieren(tabelle, EINGABE, image.width, image.height);
}

/**
 * Der Regelweg: rechnen lassen und dabei nichts blockieren.
 *
 * Die Zeiten kommen mit zurück und landen im Protokoll. Das ist kein Schmuck:
 * Ob dieser Umbau auf einem echten Telefon etwas bringt, lässt sich nur DORT
 * messen – hier steht keine Grafikeinheit. Ohne diese Zeilen bliebe die Frage
 * für immer offen.
 */
async function imArbeiter(
  draht: BirefnetKanal,
  image: ImageData,
  melden?: Fortschritt,
): Promise<Float32Array> {
  const messer = stockungMessen(browserUmgebung());
  try {
    const ergebnis = await draht.rechne(vorbereiten(image), melden);
    const stockungMs = messer.beenden();
    messungMerken({
      weg: 'arbeiter',
      ladeMs: ergebnis.ladeMs,
      laufMs: ergebnis.laufMs,
      stockungMs,
    });
    // eslint-disable-next-line no-console
    console.info(
      `[birefnet] im Arbeiter: laden ${ergebnis.ladeMs} ms, rechnen ${ergebnis.laufMs} ms, ` +
        `längste Stockung ${stockungMs} ms`,
    );
    return ergebnis.roh;
  } catch (fehler) {
    messer.beenden();
    if (fehler instanceof ArbeiterFehler && fehler.imLauf) {
      /*
       * Ein Abbruch MITTEN im Rechnen ist die Auskunft „dieses Gerät schafft
       * es nicht" – die wird gemerkt, damit der nächste Versuch gar nicht
       * erst anfängt. Ein Fehler beim Laden ist etwas anderes (die Datei kam
       * nicht an) und darf das Verfahren nicht dauerhaft abschalten.
       */
      grafikAufgeben(fehler.message);
      draht.freigeben();
      kanal = null;
      throw new Error(
        tr(
          'Die Grafikeinheit hat nach {laufMs} s mitten im Rechnen abgebrochen ({message}). Nimm „Niedrige Qualität" – das rechnet auf jedem Gerät in Sekunden.',
          { laufMs: Math.round(fehler.laufMs / 1000), message: fehler.message },
        ),
      );
    }
    throw fehler instanceof Error ? fehler : new Error(String(fehler));
  }
}

/**
 * Der Rückfall, wenn dieser Browser keine Modul-Arbeiter kann.
 *
 * Wortgleich zu dem, was vor dem Umbau überall lief. Er ist da, damit ein
 * altes Gerät durch die Verbesserung nicht schlechter dasteht – und nicht,
 * weil mit ihm zu rechnen wäre: Ein Browser mit WebGPU und ohne Modul-
 * Arbeiter ist eine sehr schmale Schnittmenge.
 */
async function imHauptfaden(
  image: ImageData,
  melden?: Fortschritt,
  abbruch?: AbortSignal,
): Promise<Float32Array> {
  const ort = await import('onnxruntime-web/webgpu');
  const geladenBegonnen = Date.now();
  const runner = await loadSession(melden, abbruch);
  const ladeMs = Date.now() - geladenBegonnen;
  melden?.(1, tr('Wird freigestellt …'));

  const eingabe = new ort.Tensor('float32', vorbereiten(image), [1, 3, EINGABE, EINGABE]);
  // Auf BEIDEN Wegen dasselbe messen – sonst liesse sich nicht vergleichen,
  // und genau der Vergleich ist die offene Frage: Bringt der Arbeiter auf
  // diesem Gerät etwas?
  const messer = stockungMessen(browserUmgebung());
  const begonnen = Date.now();
  try {
    const ergebnis = await runner.run({ [runner.inputNames[0]]: eingabe });
    const laufMs = Date.now() - begonnen;
    const stockungMs = messer.beenden();
    messungMerken({ weg: 'hauptfaden', ladeMs, laufMs, stockungMs });
    // eslint-disable-next-line no-console
    console.info(
      `[birefnet] im Hauptfaden: laden ${ladeMs} ms, rechnen ${laufMs} ms, ` +
        `längste Stockung ${stockungMs} ms`,
    );
    return ergebnis[runner.outputNames[0]].data as Float32Array;
  } catch (fehler) {
    messer.beenden();
    const text = fehler instanceof Error ? fehler.message : String(fehler);
    grafikAufgeben(text);
    await releaseBirefnet();
    throw new Error(
      tr(
        'Die Grafikeinheit hat nach {now} s mitten im Rechnen abgebrochen ({text}). Nimm „Niedrige Qualität" – das rechnet auf jedem Gerät in Sekunden.',
        { now: Math.round((Date.now() - begonnen) / 1000), text },
      ),
    );
  }
}

/** Gibt die Modelldaten wieder frei – hier besonders wichtig, es sind 94 MB. */
export async function releaseBirefnet(): Promise<void> {
  if (kanal) kanal.freigeben();
  // Nicht auf `false` setzen: Das hiesse „dieser Browser kann keine
  // Arbeiter". Beim nächsten Mal soll wieder einer gebaut werden.
  if (kanal !== false) kanal = null;
  await session?.release();
  session = null;
  ladend = null;
}
