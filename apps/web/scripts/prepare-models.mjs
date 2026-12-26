/**
 * Holt die Bausteine fuer das Freistellen ins `public/`-Verzeichnis.
 *
 * Warum ein Skript und nicht einfach im Git ablegen: die WASM-Laufzeit von
 * MediaPipe ist rund 22 MB, die Modelle noch einmal ein halbes. Das gehoert
 * nicht in die Versionsverwaltung – jedes `git clone` waere sonst dauerhaft
 * belastet. Stattdessen laeuft dieses Skript vor jedem Build (auch bei
 * Vercel) und legt die Dateien frisch ab.
 *
 * Nichts davon landet im JavaScript-Bundle. Die App laedt eine Datei erst,
 * wenn jemand das jeweilige Verfahren zum ersten Mal benutzt.
 */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, copyFile, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { edgetamPacken } from './edgetam.mjs';

const hier = dirname(fileURLToPath(import.meta.url));
const publicDir = join(hier, '..', 'public');
const require = createRequire(import.meta.url);

/** Die WASM-Laufzeit von MediaPipe. Beide Varianten: mit und ohne SIMD. */
export const WASM_DATEIEN = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  // Ohne diese beiden scheitert der Start auf iOS vor 16.4: MediaPipe fragt
  // die "nosimd"-Namen an, bekommt 404 und bricht ab.
  'vision_wasm_nosimd_internal.js',
  'vision_wasm_nosimd_internal.wasm',
];

/**
 * Die Modelle. Feste Versionsnummer statt "latest", damit ein Build von
 * heute dieselben Dateien bekommt wie einer von naechster Woche.
 */
export const MODELLE = [
  {
    name: 'selfie-segmenter.tflite',
    lizenz: 'Apache-2.0',
    urheber: 'Google, MediaPipe Selfie Segmentation',
    url: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite',
    mindestGroesse: 200_000,
    // Die `/1/` im Pfad ist eine Fassungsnummer der Ablage, keine Zusage: Ein
    // Objekt im Speicher-Eimer lässt sich unter derselben Adresse ersetzen.
    // Die Summe stammt von der Datei, die die App seit Mai 2023 ausliefert
    // (x-goog-generation 1683436452886295).
    sha256: '191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b',
  },
  {
    // Schrift auf Scans und Fotos in verschlüsselten Dateien (lib/geheimIndex):
    // Tesseract, „fast“, Deutsch – liest auch englische Wörter ordentlich.
    name: 'deu.traineddata',
    lizenz: 'Apache-2.0',
    urheber: 'Tesseract OCR, tessdata_fast 4.1.0',
    url: 'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/65727574dfcd264acbb0c3e07860e4e9e9b22185/deu.traineddata',
    mindestGroesse: 1_000_000,
    sha256: '19d219bbb6672c869d20a9636c6816a81eb9a71796cb93ebe0cb1530e2cdb22d',
  },
  {
    name: 'blaze-face-short-range.tflite',
    lizenz: 'Apache-2.0',
    urheber: 'Google, MediaPipe BlazeFace',
    url: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
    mindestGroesse: 150_000,
    sha256: 'b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f',
  },
  {
    // U^2-Net, kleine Fassung. Apache-2.0 (github.com/xuebinqin/U-2-Net).
    // Bewusst NICHT RMBG-1.4 oder @imgly/background-removal: das eine ist
    // ausdruecklich nicht fuer kommerzielle Nutzung freigegeben, das andere
    // steht unter AGPL – bei einer ausgelieferten Web-App hiesse das, den
    // gesamten Quelltext offenlegen zu muessen.
    name: 'u2netp.onnx',
    lizenz: 'Apache-2.0',
    urheber: 'Xuebin Qin u. a., U^2-Net (github.com/xuebinqin/U-2-Net)',
    url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx',
    mindestGroesse: 4_000_000,
    // Nachgetragen: Als einziges Modell hing dieses ohne Pruefsumme an einem
    // GitHub-Release-Anhang, und Release-Anhaenge lassen sich austauschen,
    // ohne dass sich die Adresse aendert. Die Summe stammt von der Datei, die
    // wir tatsaechlich geprueft haben (opset 11, 1055 Knoten, Eingang
    // [1,3,320,320], sieben Sigmoid-Ausgaenge – die d0..d6-Signatur von
    // U^2-Net).
    sha256: '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8',
  },
  {
    // BiRefNet-lite, 512er-Fassung, halbe Genauigkeit. MIT-Lizenz, wie das
    // Grundmodell ZhengPeng7/BiRefNet_lite. Deutlich sauberere Kanten als
    // U^2-Net – Haare, Zaeune, Brillenbuegel –, dafuer der groesste Download
    // der App. Deshalb ein *zusaetzliches* Verfahren und kein Ersatz, von
    // Haus aus abgeschaltet.
    //
    // Feste Fassung ueber den Commit statt `main`: Ein Build von heute soll
    // dieselbe Datei bekommen wie einer von naechster Woche.
    //
    // # Warum wieder 512 und nicht 1024
    //
    // Hier stand eine Zeitlang `onnx-community/BiRefNet_lite-ONNX` mit 1024er
    // Kantenlaenge, mit der Begruendung, die 1024er Maske trage "30 % mehr
    // Struktur". Beides war falsch.
    //
    // Falsch war erstens die Zahl: an einem Portraet nachgemessen sind es
    // +4,4 % Randlaenge und ein um ein Viertel schmaleres Uebergangsband
    // (2,40 px -> 1,63 px), bei 0,17 % abweichenden Bildpunkten und IoU
    // 0,9966. Ein Gewinn, aber ein kleiner.
    //
    // Falsch war zweitens die Annahme, es liefe ueberhaupt. Der 1024er Export
    // stammt aus dem BiRefNet-Stand VOR dem 5.11.2024, als die Zerlegung in
    // Kacheln noch eine ausgerollte Python-Schleife war. Im ONNX sind das
    // 1433 Knoten, darunter 50 `Split` mit bis zu 32 Ausgaengen. ONNX Runtime
    // bindet je Ausgang einen storage buffer und stueckelt `Split` – anders
    // als `Concat` – NICHT (split.cc:135-137 gegen concat.cc:140). Der
    // groesste Knoten verlangt damit 33 Puffer.
    //
    // Chromes Dawn deckelt bei 16 und meldet ueberhaupt nur 8, 10 oder 16.
    // Der 1024er Export lief also auf KEINEM Browser auf der Grafikeinheit –
    // nicht auf dem Telefon und nicht auf dem Arbeitsplatzrechner. Was der
    // Anwender als "rechnet ewig" gemeldet hat, war der Rueckfall auf den
    // Prozessor, und der ist bei fp16-Gewichten aussichtslos (gemessen:
    // 290 s je Bild bei 512, 1005 s bei 1024).
    //
    // Der 512er Export stammt aus dem Stand DANACH und schreibt dieselbe
    // Rechnung als Reshape/Transpose. Nachgezaehlt: hoechstens 7 Bindungen je
    // Knoten, kein einziger `Split`, groesster Zwischentensor rund 98 MiB.
    // Damit haelt er den Mindestwert der WebGPU-Spezifikation (8 Puffer,
    // 128 MiB je Bindung) ein und laeuft auf jedem regelkonformen Geraet.
    //
    // Die Kachelknoten des 1024ers liessen sich verlustfrei umschreiben – das
    // ist geprueft und war bitgleich. Es half trotzdem nicht: im
    // Deformable-ASPP des Dekodierers entstehen bei 1024 Zwischentensoren bis
    // 392 MiB, und die Spezifikation sichert nur 256 MiB zu. Ein voller Lauf
    // brauchte 8,2 GB Arbeitsspeicher. 1024 ist auf einem Telefon nicht
    // machbar, gleich wie sauber der Graph ist.
    //
    // Die Auslieferungsgroesse ist praktisch dieselbe: 82,03 MB gzip gegen
    // 82,11 MB. Der Rueckweg kostet also keinen Download, nur die 4,4 %.
    name: 'birefnet-lite-512.onnx',
    lizenz: 'MIT',
    urheber: 'Peng Zheng u. a., BiRefNet (github.com/ZhengPeng7/BiRefNet)',
    url: 'https://huggingface.co/studioludens/birefnet-lite-512/resolve/4a3c40c36c94093cc1e724d9ea428b8fa4b57dc7/onnx/model_fp16.onnx',
    mindestGroesse: 90_000_000,
    sha256: 'eff9216bb2f9d3f023d9c2b7196845a7485739ab1f231593633e4d2344ffc516',
    // Ein fremder Server, der gerade nicht erreichbar ist, darf keine
    // Veroeffentlichung verhindern. Fehlt die Datei, meldet die App das
    // Verfahren schlicht als nicht verfuegbar.
    optional: true,
  },
  {
    // „Genauer verfolgen“ im Videoschnitt. Geladen wird das Original;
    // ausgeliefert wird, was `edgetam.mjs` daraus baut (halb so gross).
    name: 'edgetam-512.bin',
    lizenz: 'Apache-2.0',
    urheber: 'Meta Platforms, Inc., EdgeTAM (github.com/facebookresearch/EdgeTAM)',
    hinweis:
      'geändert: für 512 × 512 Punkte und drei Bilder Gedächtnis in vier ONNX-Graphen exportiert, Gewichte in halber Genauigkeit',
    url: 'https://huggingface.co/yonigozlan/EdgeTAM-hf/resolve/c266ce53b3fc00f0f495b583f6a116c4e57f53bb/model.safetensors',
    mindestGroesse: 30_000_000,
    sha256Quelle: '8858f8e4757b0b96dab8763f296ecffd845efbbbf698f64163cfa20a63d5fff4',
    sha256: '58e4eb81e170f99b21f96132cf41814eec592df249d0d903e7edd85b39fa012d',
    bauen: edgetamPacken,
    optional: true,
  },
  {
    // Punktgefuehrtes Segmentieren, in zwei Teilen aus zwei Haeusern.
    //
    // # Berichtigt: das ist NICHT NVIDIAs Encoder
    //
    // Hier stand "NanoSAM, Apache-2.0 durchgehend" mit NVIDIA als Urheber.
    // Beides war falsch, und es faellt erst auf, wenn man in die Datei sieht.
    // In sam_hgv2_b1_ln_nonorm_image_encoder.onnx steht woertlich die
    // Zeichenkette "Model from PaddlePaddle", und die Gewichte heissen
    // batch_norm2d_0.w_0 – die Namensform von PaddlePaddle, nicht von
    // PyTorch. Der Dateiname sagt es auch: "hgv2_b1" ist PP-HGNetV2-B1, ein
    // Rueckgrat von Baidu. NVIDIAs NanoSAM benutzt ein ResNet18 aus PyTorch.
    //
    // Richtig ist also: Der ENCODER ist PP-HGNetV2-B1 (Baidu, Apache-2.0),
    // auf SAM-Einbettungen destilliert nach dem Verfahren von NanoSAM bzw.
    // EfficientViT-SAM; verpackt von dragonSwing. Der DECODER ist der
    // unveraenderte Maskendecoder aus Segment Anything bzw. MobileSAM
    // (Meta AI, Apache-2.0) – producer "pytorch", Graph "torch_jit".
    //
    // # Ein Vorbehalt, der nicht in der Lizenz steht
    //
    // Die Destillation benutzte 6 % von SA-1B, und dieses Datenset steht
    // unter einer Forschungslizenz, nicht unter Apache-2.0. Das betrifft die
    // Trainingsdaten, nicht die Gewichte – aber "Apache-2.0 durchgehend",
    // wie es hier stand, war eine Beschoenigung. Wer das Modell in einem
    // Produkt einsetzt, sollte diesen Punkt kennen.
    //
    // ACHTUNG beim Nachziehen: Im selben Repo liegt unter `op11/` ein fast
    // gleich benannter zweiter Satz OHNE `_ln_`, und die Download-Verweise im
    // README zeigen fuer B2 und B4 beide auf die B1-Datei. Deshalb feste
    // Namen und Pruefsummen statt irgendeinem Verweis zu folgen.
    name: 'nanosam-encoder.onnx',
    lizenz: 'Apache-2.0',
    urheber:
      'Bildencoder: PP-HGNetV2-B1 (Baidu/PaddlePaddle), destilliert nach dem Verfahren von NanoSAM (NVIDIA) bzw. EfficientViT-SAM; ONNX-Fassung von dragonSwing',
    hinweis:
      'Die Destillation nutzte 6 % des Datensets SA-1B, das unter einer Forschungslizenz steht. Das betrifft die Trainingsdaten, nicht die Gewichte.',
    url: 'https://huggingface.co/dragonSwing/nanosam/resolve/e49afdaee2078a826f542929996a14fb0b69a2fa/sam_hgv2_b1_ln_nonorm_image_encoder.onnx',
    mindestGroesse: 12_000_000,
    sha256: '0001b3349220a86ff6a41819ebdfd9f2a8c0707a90ef3e4f9726d46db09a9a32',
    optional: true,
  },
  {
    name: 'nanosam-decoder.onnx',
    lizenz: 'Apache-2.0',
    urheber: 'Maskendecoder aus Segment Anything bzw. MobileSAM (Meta AI)',
    url: 'https://huggingface.co/dragonSwing/nanosam/resolve/e49afdaee2078a826f542929996a14fb0b69a2fa/mobile_sam_mask_decoder.onnx',
    mindestGroesse: 16_000_000,
    sha256: '41e49a298099048186ce109a4518286b8972959898a02577414405efa5c3b247',
    optional: true,
  },
  {
    // Depth Anything V2 SMALL – die Tiefenkarte im Foto-Editor.
    //
    // ###########################################################
    // # NUR die Small-Fassung. Im Wortlaut des Urhebers          #
    // # (github.com/DepthAnything/Depth-Anything-V2, README,     #
    // # Abschnitt LICENSE - NICHT in der Datei LICENSE, die   #
    // # ist reiner Apache-Text):                              #
    // #                                                          #
    // #   "Depth-Anything-V2-Small model is under the            #
    // #    Apache-2.0 license. Depth-Anything-V2-Base/Large/     #
    // #    Giant models are under the CC-BY-NC-4.0 license."     #
    // #                                                          #
    // # Zwischen benutzbar und rechtswidrig liegt hier ein       #
    // # Zeichen im Dateinamen. Also NIEMALS auf vitb oder vitl   #
    // # hochziehen, auch nicht "nur zum Vergleich".              #
    // ###########################################################
    //
    // Der Ruecken ist DINOv2 ViT-S, heute ebenfalls Apache-2.0 (die aeltere
    // CC-BY-NC-Angabe kursiert noch). Zur Laufzeit wird vom Repo nichts
    // gebraucht, nur onnxruntime-web (MIT), die ohnehin da ist.
    //
    // uint8 und nicht fp16: Der Graph rechnet mit MatMulInteger,
    // ConvInteger und DynamicQuantizeLinear, und dafuer hat der
    // Prozessorpfad Rechenwerke. Genau daran ist BiRefNet gescheitert – die
    // fp16-Fassung fiel auf den Prozessor zurueck und brauchte Minuten je
    // Bild. Auch nicht q4f16 (18,2 MiB): MatMulNBits ist auf WASM gemessen
    // dreimal langsamer als fp32.
    //
    // ACHTUNG beim Nachziehen: Im selben Verzeichnis liegt
    // `model_int8.onnx` – gleiche Groesse, ANDERE Datei. Deshalb die
    // Pruefsumme.
    name: 'depth-anything-v2-small-uint8.onnx',
    lizenz: 'Apache-2.0',
    urheber: 'Lihe Yang u. a., Depth Anything V2 (Small); Ruecken DINOv2 ViT-S, Meta AI',
    hinweis:
      'Nur die Small-Fassung ist Apache-2.0. Base, Large und Giant stehen unter CC-BY-NC-4.0 und duerfen hier nicht verwendet werden.',
    url: 'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model_quantized.onnx',
    mindestGroesse: 26_000_000,
    sha256: 'fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d',
    // Ein fremder Server, der gerade nicht erreichbar ist, darf keine
    // Veroeffentlichung verhindern. Fehlt die Datei, meldet die App das
    // Verfahren schlicht als nicht verfuegbar.
    optional: true,
  },
  {
    // Übersetzen auf dem Gerät: der Emscripten-Klebecode von Bergamot, genau
    // die Fassung, die Firefox ausliefert (v0.6.0+eea6e5a8, MPL-2.0). Fest
    // auf einen Commit von mozilla-firefox/firefox, Prüfsumme dazu.
    //
    // Der Klebecode ist ein klassisches Skript (`function loadBergamot`).
    // Unsere Worker sind ES-Module (vite.config.ts, `worker.format: 'es'`),
    // und ein Modul-Worker kann kein `importScripts`. Deshalb legt
    // `modulAbleiten` daneben eine `.mjs` (zwei kleine Änderungen, siehe
    // dort) – offen einsehbar wie die ganze Datei (MPL-2.0 verlangt genau das).
    name: 'bergamot-translator.js',
    lizenz: 'MPL-2.0',
    urheber: 'Mozilla, Bergamot-Projekt (github.com/mozilla/translations)',
    url: 'https://raw.githubusercontent.com/mozilla-firefox/firefox/f6498ea8bb27b2d48a4013fab10d622125f33557/toolkit/components/translations/bergamot-translator/bergamot-translator.js',
    mindestGroesse: 50_000,
    sha256: 'faff1ef6285b0d26f01787776fd49299dfb756ecb9688aa990c250e66797b47d',
    alsModul: 'bergamot-translator.mjs',
    hinweis:
      'Übersetzen auf dem Gerät. Daneben bergamot-translator.mjs: dieselbe Datei als ES-Modul (`globalThis` statt `this` in exportAsmFunctions, `export default loadBergamot;` am Ende).',
    // Ohne Übersetzen auf dem Gerät läuft die App weiter (Server-Weg).
    optional: true,
  },
  {
    // Die Bergamot-Laufzeit als WebAssembly (Marian NMT, intgemm,
    // SentencePiece einkompiliert). Dieselbe Datei, die Firefox über Remote
    // Settings verteilt (translations-wasm, release v0.6.0, Fassung 3.0).
    name: 'bergamot-translator.wasm',
    lizenz: 'MPL-2.0',
    urheber: 'Mozilla, Bergamot-Projekt (github.com/mozilla/translations)',
    url: 'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-wasm/05082c31-aee8-4249-9e01-c1865afd7520.wasm',
    mindestGroesse: 4_000_000,
    sha256: 'a3a89d9ad0a4ed8f27bf3e403701b23f5709816f6376438503f2fa5b0182c2dc',
    hinweis:
      'Übersetzen auf dem Gerät; enthält Marian NMT (MIT), intgemm (MIT), SentencePiece (Apache-2.0).',
    optional: true,
  },
];

async function vorhanden(pfad, mindestGroesse = 1) {
  try {
    return (await stat(pfad)).size >= mindestGroesse;
  } catch {
    return false;
  }
}

async function wasmKopieren() {
  // `package.json` steht nicht in den "exports" des Pakets – deshalb ueber
  // den Haupteinstieg gehen und dessen Verzeichnis nehmen.
  const quelle = dirname(require.resolve('@mediapipe/tasks-vision'));
  const ziel = join(publicDir, 'mediapipe');
  await mkdir(ziel, { recursive: true });
  for (const datei of WASM_DATEIEN) {
    await copyFile(join(quelle, 'wasm', datei), join(ziel, datei));
  }
  console.log(`  MediaPipe-Laufzeit: ${WASM_DATEIEN.length} Dateien nach public/mediapipe/`);
}

/**
 * Laedt eine Datei auf die Platte und rechnet dabei ihre Pruefsumme mit.
 *
 * Nicht ueber `arrayBuffer()`: Das groesste Modell ist knapp 94 MB, und die
 * komplett in den Speicher zu ziehen, nur um sie gleich wieder wegzuschreiben,
 * ist unnoetig – auf einem kleinen Bauknecht kann es sogar schiefgehen.
 */
export async function laden(url, pfad) {
  const antwort = await fetch(url);
  if (!antwort.ok || !antwort.body) throw new Error(`HTTP ${antwort.status} von ${url}`);
  const hash = createHash('sha256');
  const strom = Readable.fromWeb(antwort.body);
  strom.on('data', (stueck) => hash.update(stueck));
  try {
    await pipeline(strom, createWriteStream(pfad));
  } catch (fehler) {
    // Ein abgerissener Download hinterliesse sonst eine halbe Datei, und die
    // nimmt der nächste Lauf als „schon da“, sobald sie über der
    // Mindestgrösse liegt.
    await rm(pfad, { force: true });
    throw fehler;
  }
  return hash.digest('hex');
}

async function pruefsummeVon(pfad) {
  // Gestreamt: Die grossen Modelle haben um die 100 MB, und die liegen beim
  // erneuten Prüfen sonst einmal ganz im Speicher.
  const hash = createHash('sha256');
  for await (const stueck of createReadStream(pfad)) hash.update(stueck);
  return hash.digest('hex');
}

/**
 * Die Prüfsumme dessen, was in einer `.gz` steckt – oder `null`, wenn sie
 * sich nicht entpacken lässt.
 */
export async function gzPruefsumme(pfadGz) {
  const hash = createHash('sha256');
  try {
    // `pipeline` und nicht `.pipe()`: Nur so kommt ein Lesefehler der Datei
    // auch beim Entpacker an, statt die Schleife ewig warten zu lassen.
    await pipeline(createReadStream(pfadGz), createGunzip(), async (quelle) => {
      for await (const stueck of quelle) hash.update(stueck);
    });
  } catch {
    return null;
  }
  return hash.digest('hex');
}

/**
 * Bei einer Rohdatei, die schon da und geprüft ist: passt die `.gz` daneben?
 *
 * WARUM entpacken und nachrechnen: Caddy liefert die `.gz` jedem Browser,
 * der gzip versteht, ohne sie mit der Rohdatei abzugleichen. Eine `.gz` von
 * einem früheren Modell, eine halbe aus einem abgebrochenen Lauf von vor der
 * Zwischendatei, eine von Hand hingelegte – sie alle gingen am Prüfen der
 * Rohdatei vorbei. Einmal entpacken kostet beim Bauen eine Sekunde.
 *
 * Fehlt sie oder passt sie nicht, wird sie neu erzeugt. Gibt zurück, ob neu
 * erzeugt wurde.
 */
export async function gzAbgleichen(pfad, summe) {
  const groesse = (await stat(pfad)).size;
  // Unter der Schwelle von `vorkomprimieren` gibt es keine `.gz` – liegt doch
  // eine da, ist sie fremd und muss weg.
  if (groesse < 1024 * 1024) {
    await rm(`${pfad}.gz`, { force: true });
    return false;
  }
  if ((await vorhanden(`${pfad}.gz`)) && (await gzPruefsumme(`${pfad}.gz`)) === summe) {
    return false;
  }
  if (await vorhanden(`${pfad}.gz`)) {
    console.warn('    .gz passt nicht zur Datei – wird neu erzeugt');
  }
  await vorkomprimieren(pfad, groesse);
  return true;
}

/**
 * Eine `.gz`-Fassung neben die Datei legen.
 *
 * # Warum das noetig ist
 *
 * Caddy komprimiert unterwegs, aber nur, was es fuer komprimierbar haelt –
 * und die Liste geht nach dem Inhaltstyp. `.wasm` steht darauf (nachgemessen:
 * `content-encoding: gzip`), `.onnx` kennt es nicht und liefert es als
 * `application/octet-stream` roh aus.
 *
 * Bei einem 109-MiB-Modell sind das 31 MiB, die jeder ueber Mobilfunk
 * umsonst zieht: gzip drueckt die Datei auf 78 MiB.
 *
 * Warum vorkomprimiert und nicht unterwegs: 109 MiB bei jedem ersten Abruf
 * zu packen kostet den Server Sekunden an Rechenzeit. Einmal beim Bauen
 * kostet es nichts, und `file_server { precompressed gzip }` reicht die
 * fertige Datei einfach durch.
 *
 * Fehlschlagen darf das: Ohne `.gz` liefert Caddy die Rohfassung aus. Das ist
 * langsamer, aber nicht kaputt.
 */
export async function vorkomprimieren(pfad, groesse) {
  // Unter einem Megabyte lohnt der Aufwand nicht – und die tflite-Dateien
  // von MediaPipe sind ohnehin schon dicht gepackt.
  if (groesse < 1024 * 1024) return;
  /*
   * Erst in eine Zwischendatei, dann umbenennen – und im Fehlerfall die
   * `.gz` ganz weg.
   *
   * Caddy reicht mit `precompressed gzip` die `.gz` aus, ohne sie mit der
   * Rohdatei abzugleichen. Eine halb geschriebene `.gz` wäre ein kaputtes
   * Modell bei jedem Browser, der gzip versteht, und eine alte `.gz` neben
   * einer neuen Rohdatei das Modell von gestern – beides an der Prüfsumme
   * vorbei, die nur die Rohdatei sieht.
   */
  const teil = `${pfad}.gz.teil`;
  try {
    await pipeline(createReadStream(pfad), createGzip({ level: 9 }), createWriteStream(teil));
    await rename(teil, `${pfad}.gz`);
    const klein = (await stat(`${pfad}.gz`)).size;
    console.log(
      `    vorkomprimiert: ${(klein / 1024 / 1024).toFixed(1)} MB` +
        ` (${Math.round((1 - klein / groesse) * 100)} % weniger)`,
    );
  } catch (fehler) {
    await rm(teil, { force: true });
    await rm(`${pfad}.gz`, { force: true });
    console.warn(`    nicht vorkomprimierbar (${fehler.message}) – wird roh ausgeliefert`);
  }
}

/**
 * Aus dem klassischen Emscripten-Skript von Bergamot ein ES-Modul machen.
 *
 * Zwei Änderungen, sonst nichts:
 * 1. `var global_object = this;` → `globalThis`. Ein ES-Modul läuft im
 *    strikten Modus, dort ist `this` in einer Funktion `undefined`, und der
 *    Klebecode legt seine WASM-Exporte über genau diese Zeile global ab
 *    („Cannot set properties of undefined (setting '___wasm_call_ctors')“).
 * 2. `export default loadBergamot;` am Ende.
 *
 * Fehlt die Zeile aus 1. (neue Fassung des Klebecodes), bricht das hier laut
 * ab, statt ein Modul zu legen, das erst im Browser scheitert. Läuft nur
 * über eine geprüfte Datei (siehe `modelleLaden`).
 */
export async function modulAbleiten(quelle, ziel) {
  const text = await readFile(quelle, 'utf8');
  const stelle = 'var global_object = this;';
  if (text.split(stelle).length !== 2) {
    throw new Error(`${quelle}: erwartete Zeile „${stelle}“ nicht genau einmal gefunden`);
  }
  const modul = text.replace(stelle, 'var global_object = globalThis;');
  await writeFile(ziel, `${modul}\nexport default loadBergamot;\n`, 'utf8');
}

async function modelleLaden() {
  const ziel = join(publicDir, 'models');
  await mkdir(ziel, { recursive: true });
  const uebersprungen = [];
  for (const modell of MODELLE) {
    const pfad = join(ziel, modell.name);
    try {
      if (await vorhanden(pfad, modell.mindestGroesse)) {
        // Eine vorhandene Datei nur dann noch einmal pruefen, wenn wir wissen,
        // wie sie aussehen soll – sonst vertrauen wir wie bisher der Groesse.
        const summe = await pruefsummeVon(pfad);
        if (modell.sha256 && summe !== modell.sha256) {
          console.warn(`  ${modell.name}: Pruefsumme passt nicht, wird neu geladen`);
          await rm(pfad, { force: true });
        } else {
          console.log(`  ${modell.name}: schon da`);
          // Die Datei liegt, die `.gz` vielleicht nicht – etwa nach einem
          // Wechsel auf einen Stand, der sie noch nicht kannte – oder eine,
          // die zu etwas anderem gehört.
          await gzAbgleichen(pfad, summe);
          continue;
        }
      }

      // Eine `.gz` von vorher gehört zu einer anderen Datei – weg damit, bevor
      // sie neben der neuen ausgeliefert wird (siehe `vorkomprimieren`).
      await rm(`${pfad}.gz`, { force: true });
      // In eine Zwischendatei laden und erst nach bestandener Prüfung an ihren
      // Platz: Unter dem echten Namen liegt nie etwas Ungeprüftes.
      const teil = `${pfad}.teil`;
      let summe = await laden(modell.url, teil);
      if (modell.bauen) {
        if (summe !== modell.sha256Quelle) {
          await rm(teil, { force: true });
          throw new Error(`Pruefsumme der Quelle ${summe} statt ${modell.sha256Quelle}`);
        }
        await writeFile(teil, await modell.bauen(await readFile(teil)));
        summe = await pruefsummeVon(teil);
      }
      const groesse = (await stat(teil)).size;
      if (groesse < modell.mindestGroesse) {
        // Ein Fehlerbild oder eine HTML-Seite statt des Modells – lieber laut
        // scheitern als eine kaputte Datei ausliefern.
        await rm(teil, { force: true });
        throw new Error(`nur ${groesse} Bytes erhalten, das kann nicht stimmen`);
      }
      if (modell.sha256 && summe !== modell.sha256) {
        await rm(teil, { force: true });
        throw new Error(`Pruefsumme ${summe} statt ${modell.sha256}`);
      }
      await rename(teil, pfad);
      console.log(`  ${modell.name}: ${(groesse / 1024 / 1024).toFixed(1)} MB geladen`);
      await vorkomprimieren(pfad, groesse);
    } catch (fehler) {
      if (!modell.optional) throw new Error(`${modell.name}: ${fehler.message}`);
      uebersprungen.push(`${modell.name} (${fehler.message})`);
    }
  }
  for (const modell of MODELLE) {
    if (modell.alsModul && (await vorhanden(join(ziel, modell.name), modell.mindestGroesse))) {
      await modulAbleiten(join(ziel, modell.name), join(ziel, modell.alsModul));
    }
  }
  for (const eintrag of uebersprungen) {
    console.warn(`  Uebersprungen: ${eintrag}`);
    console.warn('  Dieses Verfahren steht in dieser Fassung der App nicht zur Verfuegung.');
  }
}

/**
 * Legt die Lizenzhinweise zu den Modellen neben die Modelle.
 *
 * Kein Beiwerk, sondern eine Auflage: Apache-2.0 verlangt in Abschnitt 4,
 * dass jeder, der die Datei bekommt, eine Kopie der Lizenz und die Hinweise
 * des Urhebers mitbekommt. Wir liefern die Modelle von der eigenen Domain
 * aus, sind also Weitergebende im Sinne der Lizenz.
 *
 * Der Volltext liegt als `scripts/apache-2.0.txt` im Verzeichnis und wird
 * nicht geladen: Eine Lizenz, die von einem fremden Server abhaengt, ist
 * genau dann nicht da, wenn man sie braucht.
 */
async function lizenzenSchreiben() {
  const ziel = join(publicDir, 'models');
  await mkdir(ziel, { recursive: true });
  await copyFile(join(hier, 'apache-2.0.txt'), join(ziel, 'APACHE-2.0.txt'));
  // Bergamot (Übersetzen auf dem Gerät) steht unter der MPL-2.0.
  await copyFile(join(hier, 'mpl-2.0.txt'), join(ziel, 'MPL-2.0.txt'));

  const zeilen = [
    'Lizenzen der Modelle in diesem Verzeichnis',
    '=========================================',
    '',
    'Die App selbst steht unter der MIT-Lizenz (siehe LICENSE im Wurzelverzeichnis).',
    'Die folgenden Modelldateien stammen von Dritten und behalten ihre eigene Lizenz.',
    'Der Volltext der Apache-Lizenz 2.0 liegt daneben als APACHE-2.0.txt,',
    'der der Mozilla Public License 2.0 als MPL-2.0.txt.',
    '',
  ];
  for (const modell of MODELLE) {
    if (!modell.lizenz) continue;
    zeilen.push(`${modell.name}`);
    zeilen.push(`  Lizenz:  ${modell.lizenz}`);
    zeilen.push(`  Urheber: ${modell.urheber}`);
    zeilen.push(`  Quelle:  ${modell.url}`);
    if (modell.hinweis) zeilen.push(`  Hinweis: ${modell.hinweis}`);
    zeilen.push('');
  }
  await writeFile(join(ziel, 'LIZENZEN.txt'), zeilen.join('\n'), 'utf8');
  console.log('  LIZENZEN.txt und APACHE-2.0.txt abgelegt');
}

/**
 * Mit `--optional` ist ein Fehlschlag kein Abbruch.
 *
 * Beim Entwickeln und in den Browser-Tests wird das Freistellen nicht
 * gebraucht; ohne Netz sollte trotzdem `pnpm dev` starten. Beim Bauen fuer
 * die Veroeffentlichung gilt das NICHT – dort waeren fehlende Modelle ein
 * stiller 404 in der fertigen App.
 */
const optional = process.argv.includes('--optional');

/*
 * Nur laufen, wenn dieses Skript AUFGERUFEN wurde – nicht, wenn es jemand
 * importiert.
 *
 * `scripts/lizenzen.mjs` holt sich von hier die Liste MODELLE, weil sie die
 * einzige Wahrheit ueber Herkunft und Lizenz der Modelle ist. Ohne diese
 * Abfrage loeste allein das Importieren 130 MB Download aus.
 */
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log('Freistell-Bausteine bereitlegen …');
  try {
    await wasmKopieren();
    await modelleLaden();
    await lizenzenSchreiben();
    console.log('Fertig.');
  } catch (fehler) {
    if (!optional) throw fehler;
    console.warn(`  Uebersprungen: ${fehler.message}`);
    console.warn('  Das Freistellen mit Modellen steht in dieser Sitzung nicht zur Verfuegung.');
  }
}
