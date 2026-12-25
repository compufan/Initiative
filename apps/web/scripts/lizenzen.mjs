/**
 * Stellt die Liste der fremden Bestandteile zusammen – für die Seite
 * „Verwendete Software“ in der App.
 *
 * # Warum erzeugt und nicht von Hand gepflegt
 *
 * Weil eine von Hand gepflegte Liste nach dem dritten `pnpm add` nicht mehr
 * stimmt, und eine falsche Nennung schlechter ist als gar keine: Sie erweckt
 * den Anschein, geprüft worden zu sein. Dieses Skript liest die Lizenzen
 * dort, wo sie stehen – in der `package.json` jedes Pakets und in seiner
 * LICENSE-Datei – und die Modelle aus `prepare-models.mjs`, der einzigen
 * Stelle, an der ihre Herkunft steht.
 *
 * # Warum trotzdem eine Handliste dabei ist
 *
 * Weil ein Teil der fremden Arbeit gar nicht als npm-Paket ankommt, sondern
 * fest einkompiliert in zwei WASM-Dateien von zusammen 50 MB: Eigen, die
 * Emscripten-Laufzeit, Protobuf, XNNPACK. Kein Werkzeug findet sie, weil es
 * dort keine Paketgrenzen mehr gibt – man sieht sie nur an den übrig
 * gebliebenen C++-Symbolen. Was hier steht, ist an genau diesen Symbolen
 * nachgewiesen; der Beleg steht je Eintrag dabei.
 *
 * Aufruf: `pnpm lizenzen`. Läuft ausserdem vor jedem Bauen.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MODELLE } from './prepare-models.mjs';

const hier = dirname(fileURLToPath(import.meta.url));
const webDir = join(hier, '..');
const wurzel = join(webDir, '..', '..');
const ZIEL = join(webDir, 'public', 'lizenzen.json');

/**
 * Was in den beiden WASM-Dateien steckt, ohne je ein Paket gewesen zu sein.
 *
 * Jeder Eintrag ist am Binärbestand nachgewiesen, nicht aus einer
 * Abhängigkeitsliste abgeschrieben. Der Beleg steht dabei, damit man es
 * nachprüfen kann, statt es glauben zu müssen.
 */
/**
 * Die mitgelieferten Schriften.
 *
 * Sie sind kein npm-Paket und kein Modell – sie liegen als woff2-Dateien
 * unter `public/schriften/`, und kein Werkzeug findet sie dort von selbst.
 * Die Liste steht deshalb hier, und zwar je Schrift mit dem Urheberrecht aus
 * ihrer eigenen LICENSE-Datei; die liegen zum Nachlesen daneben.
 *
 * Alle acht stehen unter der SIL Open Font License 1.1. Die erlaubt
 * ausdrücklich das Einbetten in Dokumente und Bilder, verlangt aber, dass die
 * Schrift selbst nicht unter ihrem Namen verkauft wird – was hier niemand
 * vorhat. Die einzige Auflage, die uns betrifft, ist die Nennung, und die
 * steht damit auf der Seite „Verwendete Software“.
 */
const SCHRIFTEN_LIZENZ = [
  ['Anton', 'Anton Project Authors', 'https://github.com/googlefonts/AntonFont', 'Plakat'],
  ['Archivo Black', 'Omnibus-Type', 'https://github.com/Omnibus-Type/ArchivoBlack', 'Wucht'],
  ['Caveat', 'Impallari Type', 'https://github.com/googlefonts/caveat', 'Handschrift'],
  ['Fredoka', 'Milena Brandao, Hafontia', 'https://github.com/hafontia/Fredoka', 'Rund'],
  ['JetBrains Mono', 'JetBrains s.r.o.', 'https://github.com/JetBrains/JetBrainsMono', 'Technisch'],
  ['Lora', 'Cyreal', 'https://github.com/cyrealtype/Lora-Cyrillic', 'Serifen'],
  ['Oswald', 'Vernon Adams, Kalapi Gajjar', 'https://github.com/googlefonts/OswaldFont', 'Schmal'],
  [
    'Playfair Display',
    'Claus Eggers Sørensen',
    'https://github.com/clauseggers/Playfair-Display',
    'Elegant',
  ],
].map(([name, urheber, quelle, rolle]) => ({
  name,
  lizenz: 'OFL-1.1',
  urheber,
  quelle,
  teil: 'schrift',
  hinweis: `In der App als „${rolle}“, auf Latin gekürzt und als woff2 mitgeliefert.`,
}));

/**
 * Mitgelieferte Daten, die kein Paket sind.
 *
 * Die Emoji-Auswahl im Chat (`modules/messenger/emojiDaten.json`) ist eine
 * eigene Zusammenstellung mit eigenen deutschen Namen. Die englischen Namen
 * stammen aus der Unicode Character Database (über Pythons `unicodedata`
 * beim Erzeugen) – die steht unter der Unicode License v3, die Nennung
 * verlangt. Die Emoji-Zeichen selbst sind Unicode-Codepunkte; gezeichnet
 * werden sie von der Schrift des Geräts, es liegen keine Bilder bei.
 */
const DATEN = [
  {
    name: 'Piper-Stimmen',
    lizenz: 'CC0-1.0 AND Apache-2.0 AND CC-BY-4.0',
    urheber:
      'Stimmen und Aufnahmen: T. Müller (Thorsten), OHF-Voice, Speech-UK (Lada – Apache-2.0), u. a.; unter CC BY 4.0: Alba (Alba speech corpus, C. Valentini-Botinhao und J. Yamagishi, Universität Edinburgh), Siwis (SIWIS French Speech Synthesis Database, Universität Edinburgh/Idiap), Salka (Talrómur 1, Universität Reykjavík); Ausgangsstimme von Alba und Siwis: Cori Samuel aus Hi-Fi TTS (NVIDIA, CC BY 4.0); Training: Piper (M. Hansen, Open Home Foundation)',
    quelle:
      'https://huggingface.co/rhasspy/piper-voices/tree/6f75de497640247e030d7607ac2a5fe335b6f8e9',
    teil: 'daten',
    hinweis:
      'Stimmen zum Vorlesen; erst auf Wunsch heruntergeladen, über den eigenen Server, geprüft per sha256. Lizenz und Quelle je Stimme stehen in apps/api/src/modules/uebersetzen/stimmen_katalog.json; nicht kommerzielle Stimmen sind nicht dabei.',
  },
  {
    name: 'TinyASR-Sprachmodelle',
    lizenz: 'GPL-3.0-or-later',
    urheber: 'Telegram Messenger, Daniil Karaush; Silero VAD: Silero Team (MIT)',
    quelle:
      'https://huggingface.co/TelegramMessenger/TinyASR/tree/7a22af6ecb5b28aab96afb92be6b528b079a4d7d',
    teil: 'daten',
    hinweis:
      'Sprachpakete für Live-Untertitel; erst auf Wunsch heruntergeladen, über den eigenen Server, geprüft per sha256 (apps/api/src/modules/uebersetzen/tinyasr_katalog.json).',
  },
  {
    name: 'Firefox-Translations-Sprachmodelle',
    lizenz: 'MPL-2.0',
    urheber: 'Mozilla',
    quelle: 'https://github.com/mozilla/translations',
    teil: 'daten',
    hinweis:
      'Sprachpakete für das Übersetzen auf dem Gerät; erst auf Wunsch heruntergeladen, über den eigenen Server, geprüft per sha256 (apps/api/src/modules/uebersetzen/geraet_katalog.json).',
  },
  {
    name: 'Argos-Translate-Sprachpakete',
    lizenz: 'siehe Hinweis',
    urheber: 'Argos Open Technologies; Daten aus OPUS (J. Tiedemann, LREC 2012), ParaCrawl',
    quelle: 'https://github.com/argosopentech/argospm-index',
    teil: 'daten',
    hinweis:
      'Nur im optionalen Übersetzer-Dienst auf dem Server (seltene Sprachen). Ausgeführt mit CTranslate2 (MIT, OpenNMT) und SentencePiece (Apache-2.0); Spracherkennung dort mit langdetect (Apache-2.0).',
  },
  {
    name: 'GeoNames (Städte ab 15 000 Einwohnern)',
    lizenz: 'CC-BY-4.0',
    urheber: 'GeoNames (geonames.org)',
    quelle: 'https://download.geonames.org/export/dump/cities15000.zip',
    teil: 'daten',
    hinweis:
      'Ortsnamen für „Nach Inhalt suchen“: Der optionale Inhaltsdienst auf dem Server ordnet die GPS-Daten von Fotos offline dem nächsten Ort zu (deploy/inhalt). Die Ortsliste wird nicht an Geräte ausgeliefert.',
  },
  {
    name: 'paraphrase-multilingual-MiniLM-L12-v2 (int8, ONNX)',
    lizenz: 'Apache-2.0',
    urheber: 'Nils Reimers, Iryna Gurevych (sentence-transformers)',
    quelle: 'https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
    teil: 'daten',
    hinweis:
      'Sprachmodell für die Suche nach Bedeutung im optionalen Inhaltsdienst auf dem Server und – nur nach Zustimmung geladen – auf Geräten, die verschlüsselte Dateien erfassen; ausgeführt mit onnxruntime (MIT, Microsoft) und tokenizers (Apache-2.0, Hugging Face). Text aus PDFs mit pypdfium2/PDFium (Apache-2.0/BSD-3), gescannte Seiten mit Tesseract und tessdata (Apache-2.0).',
  },
  {
    name: 'SigLIP 2 base patch16-224 (4 Bit, ONNX)',
    lizenz: 'Apache-2.0',
    urheber: 'Google (ONNX-Fassung: onnx-community)',
    quelle: 'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX',
    teil: 'daten',
    hinweis:
      'Findet Fotos und Videostellen nach dem, was zu sehen ist – im optionalen Inhaltsdienst auf dem Server und (nur der Bildteil, nur nach Zustimmung geladen) auf Geräten, die verschlüsselte Dateien erfassen; ausgeführt mit onnxruntime (MIT) und SentencePiece (Apache-2.0). Lizenz laut Modellkarte beider Repositorien (google/siglip2-base-patch16-224 und ONNX-Fassung), eine eigene Lizenzdatei liegt dort nicht.',
  },
  {
    name: 'TrOCR small, deutsche Handschrift',
    lizenz: 'AFL-3.0',
    urheber:
      'EpsilonGreedy; Ausgangsmodell: Microsoft (trocr-small-handwritten); Trainingsdaten: Fachhochschule Südwestfalen (german_handwriting, AFL-3.0)',
    quelle: 'https://huggingface.co/EpsilonGreedy/TrOCR_small_german_handwritten',
    teil: 'daten',
    hinweis:
      'Liest Handschrift in Fotos und Scans für „Nach Inhalt suchen“ – nur im optionalen Inhaltsdienst auf dem Server, der es selbst von der Quelle holt; ausgeführt mit onnxruntime (MIT) und tokenizers (Apache-2.0). Die Gewichte sind unverändert. Wird nicht an Geräte ausgeliefert.',
  },
  {
    name: 'UnifiedPush embedded-fcm-distributor',
    lizenz: 'Apache-2.0',
    urheber: 'UnifiedPush, S1m',
    quelle: 'https://codeberg.org/UnifiedPush/android-embedded_fcm_distributor',
    teil: 'daten',
    hinweis:
      'Bringt Mitteilungen in die Klingel-App für Android (apps/klingel), ein eigenes Programm unter der MIT-Lizenz, das man auf Wunsch lädt. Darin auch die Kotlin-Standardbibliothek und kotlinx.coroutines (JetBrains, Apache-2.0). Nicht Teil der Web-App.',
  },
  {
    name: 'Cohere Transcribe 2.0 Nano (4 Bit, ONNX)',
    lizenz: 'Apache-2.0',
    urheber: 'Cohere Labs (ONNX-Fassung: onnx-community)',
    quelle: 'https://huggingface.co/onnx-community/cohere-transcribe-2.0-nano-ONNX',
    teil: 'daten',
    hinweis:
      'Schreibt mit, was in Audiodateien, Sprachnachrichten und Videos gesagt wird, damit „Nach Inhalt suchen“ es findet – im optionalen Inhaltsdienst auf dem Server; ausgeführt mit onnxruntime (MIT) und tokenizers (Apache-2.0). Lizenz laut Modellkarte beider Repositorien (CohereLabs/cohere-transcribe-2.0-nano und ONNX-Fassung). Wird nicht an Geräte ausgeliefert.',
  },
  {
    name: 'llama.cpp (im Dienst „zusammenfasser“)',
    lizenz: 'MIT',
    urheber: 'The ggml authors',
    quelle: 'https://github.com/ggml-org/llama.cpp',
    teil: 'daten',
    hinweis:
      'Führt auf dem Server das Sprachmodell für Zusammenfassungen aus (optional, Versuch). Unverändertes Abbild des Projekts. Wird nicht an Geräte ausgeliefert.',
  },
  {
    name: 'Qwen3.5-4B (4 Bit, GGUF)',
    lizenz: 'Apache-2.0',
    urheber: 'Alibaba Cloud, Qwen-Team (GGUF-Fassung: Unsloth)',
    quelle: 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF',
    teil: 'daten',
    hinweis:
      'Fasst Protokolle von Anrufen auf dem eigenen Server zusammen (optional, Versuch). Lizenz laut Modellkarte. Wird nicht an Geräte ausgeliefert.',
  },
  {
    name: 'Whisper small (4 Bit, ONNX, im Inhaltsdienst)',
    lizenz: 'Apache-2.0',
    urheber: 'OpenAI (ONNX-Fassung: onnx-community)',
    quelle: 'https://huggingface.co/onnx-community/whisper-small',
    teil: 'daten',
    hinweis:
      'Schreibt im Inhaltsdienst auf dem Server Aufnahmen in Sprachen mit, die Cohere Transcribe nicht kann, und wird erst dann geladen. Lizenz laut Modellkarte von openai/whisper-small.',
  },
  {
    name: 'YuNet (face_detection_yunet_2023mar)',
    lizenz: 'MIT',
    urheber: 'Shiqi Yu, OpenCV Zoo',
    quelle: 'https://huggingface.co/opencv/face_detection_yunet',
    teil: 'daten',
    hinweis:
      'Findet Gesichter auf Fotos und in Videos – im optionalen Inhaltsdienst auf dem Server und nur, wenn jemand für sich zugestimmt hat; ausgeführt mit OpenCV (Apache-2.0).',
  },
  {
    name: 'SFace (face_recognition_sface_2021dec)',
    lizenz: 'Apache-2.0',
    urheber: 'Yaoyao Zhong, Weihong Deng u. a., OpenCV Zoo',
    quelle: 'https://huggingface.co/opencv/face_recognition_sface',
    teil: 'daten',
    hinweis:
      'Beschreibt Gesichter, damit Mitglieder mit Einwilligung wiedererkannt werden – im optionalen Inhaltsdienst auf dem Server. Das InsightFace-Modell buffalo_l (nur nicht-kommerzielle Forschung) gehört nicht zur App und wird nie mitgeliefert.',
  },
  {
    name: 'Silero VAD 5.1.2',
    lizenz: 'MIT',
    urheber: 'Silero Team',
    quelle: 'https://github.com/snakers4/silero-vad',
    teil: 'daten',
    hinweis:
      'Findet im Inhaltsdienst auf dem Server, wo in einer Aufnahme gesprochen wird; Stille wird übersprungen.',
  },
  {
    name: 'FFmpeg (Debian-Paket, im Inhaltsdienst)',
    lizenz: 'GPL-2.0-or-later',
    urheber: 'FFmpeg-Entwickler; Paket: Debian Multimedia Maintainers',
    quelle: 'https://packages.debian.org/source/bookworm/ffmpeg',
    teil: 'daten',
    hinweis:
      'Holt einzelne Bilder und den Ton aus Videos und Audiodateien, im optionalen Inhaltsdienst auf dem Server. Unveränderte Programme ffmpeg und ffprobe aus Debian 12 (mit GPL-Teilen gebaut), aufgerufen als eigener Prozess, nicht eingebunden. Quelltext beim Debian-Paket. Wird nicht an Geräte ausgeliefert.',
  },
  {
    name: 'libheif, libde265 und heif-convert (Debian-Pakete, im Inhaltsdienst)',
    lizenz: 'LGPL-3.0-or-later',
    urheber: 'struktur AG, Dirk Farin; Paket: Debian Multimedia Maintainers',
    quelle: 'https://packages.debian.org/source/bookworm/libheif',
    teil: 'daten',
    hinweis:
      'Öffnet HEIC-, HEIF- und AVIF-Fotos (iPhone) für die Suche nach Inhalt, im optionalen Inhaltsdienst auf dem Server. Das Programm heif-convert steht unter MIT, die Bibliotheken libheif und libde265 unter LGPL-3.0-or-later; Debian lädt dazu x265 (GPL-2.0-or-later) mit, das hier nichts berechnet. Unveränderte Pakete aus Debian 12, aufgerufen als eigener Prozess, nicht eingebunden. Quelltext beim Debian-Paket. Wird nicht an Geräte ausgeliefert.',
  },
  {
    name: 'Unicode Character Database (Emoji-Namen, englisch)',
    lizenz: 'Unicode-3.0',
    urheber: 'Unicode, Inc.',
    quelle: 'https://www.unicode.org/ucd/',
    teil: 'daten',
    hinweis:
      'Englische Namen der Emoji in der Reaktionsauswahl, damit auch englische Suchwörter treffen. Deutsche Namen und die Auswahl sind eigene Arbeit.',
  },
];

const EINGEBAUT = [
  {
    name: 'RNNoise',
    lizenz: 'BSD-3-Clause',
    urheber:
      'Mozilla, J.-M. Valin, Xiph.Org Foundation, M. Borgerding; WASM: Shiguredo Inc. (Apache-2.0), sapphi-red (MIT)',
    quelle: 'https://github.com/xiph/rnnoise',
    teil: 'wasm',
    beleg: 'rnnoise.wasm und rnnoise_simd.wasm aus @sapphi-red/web-noise-suppressor, unverändert.',
    hinweis: 'Rauschfilter in Anrufen, auf dem Gerät. Das Netz steckt in der .wasm.',
  },
  {
    name: 'Stockfish (Stockfish.js 19.0.2, lite)',
    lizenz: 'GPL-3.0',
    urheber:
      'T. Romstad, M. Costalba, J. Kiiski, G. Linscott u. a.; WASM: Nathan Rugg, Chess.com; Netz: Chris Bao',
    quelle: 'https://github.com/nmrugg/stockfish.js/tree/v19.0.2',
    teil: 'wasm',
    beleg: 'stockfish-19-lite-single.js und .wasm, unverändert (src/lib/stockfish/QUELLE.md).',
    hinweis:
      'Hinweise, Analyse und Computergegner beim Schach, auf dem Gerät. Der Quelltext der App ist öffentlich, wie es die GPL verlangt.',
  },
  {
    name: 'TinyASR',
    lizenz: 'GPL-3.0-or-later',
    urheber: 'Daniil Karaush (dkaraush) u. a.',
    quelle: 'https://github.com/dkaraush/tinyasr/tree/39021c5372df3d311c9968583c60331e03ab097b',
    teil: 'wasm',
    beleg: 'tinyasr.wasm und tinyasr-relaxed.wasm, unverändert (src/lib/tinyasr/QUELLE.md).',
    hinweis:
      'Schreibt Live-Untertitel in Anrufen, auf dem Gerät. Wegen dieses Teils wird die App als Ganzes unter der GPL-3.0 weitergegeben; ihr Quelltext ist öffentlich.',
  },
  {
    name: 'Marian NMT',
    lizenz: 'MIT',
    urheber: 'Marian-Autoren (Microsoft, Universität Edinburgh u. a.)',
    quelle: 'https://github.com/marian-nmt/marian-dev',
    teil: 'wasm',
    beleg:
      'Die Übersetzungsmaschine in bergamot-translator.wasm (Fassung der Bergamot-Abspaltung).',
  },
  {
    name: 'intgemm',
    lizenz: 'MIT',
    urheber: 'Kenneth Heafield u. a.',
    quelle: 'https://github.com/kpu/intgemm',
    teil: 'wasm',
    beleg: 'Ganzzahl-Matrixrechnung in bergamot-translator.wasm (Rückfall-Funktionen `int8_*`).',
  },
  {
    name: 'SentencePiece',
    lizenz: 'Apache-2.0',
    urheber: 'Google LLC',
    quelle: 'https://github.com/google/sentencepiece',
    teil: 'wasm',
    beleg:
      'Zerlegt Text in Wortteile – in bergamot-translator.wasm und im Übersetzer-Dienst auf dem Server.',
  },
  {
    name: 'Leptonica',
    lizenz: 'BSD-2-Clause',
    urheber: 'Dan Bloomberg',
    quelle: 'https://github.com/DanBloomberg/leptonica',
    teil: 'wasm',
    beleg: 'Meldungen wie „no pix returned“ in tesseract-core-simd-lstm.wasm (tesseract.js-core).',
  },
  {
    name: 'libpng',
    lizenz: 'libpng-2.0',
    urheber: 'Glenn Randers-Pehrson, Cosmin Truta u. a.',
    quelle: 'https://github.com/pnggroup/libpng',
    teil: 'wasm',
    beleg: '„libpng error“ in tesseract-core-simd-lstm.wasm.',
  },
  {
    name: 'libjpeg',
    lizenz: 'IJG',
    urheber: 'Independent JPEG Group (Thomas G. Lane, Guido Vollbeding u. a.)',
    quelle: 'https://ijg.org/',
    teil: 'wasm',
    beleg: '„Not a JPEG file: starts with“ in tesseract-core-simd-lstm.wasm.',
  },
  {
    name: 'LibTIFF',
    lizenz: 'libtiff',
    urheber: 'Sam Leffler, Silicon Graphics',
    quelle: 'https://gitlab.com/libtiff/libtiff',
    teil: 'wasm',
    beleg:
      'Symbole TIFFReadDirEntryArray, TIFFWriteDirectoryTag… in tesseract-core-simd-lstm.wasm.',
  },
  {
    name: 'libwebp',
    lizenz: 'BSD-3-Clause',
    urheber: 'Google',
    quelle: 'https://chromium.googlesource.com/webm/libwebp',
    teil: 'wasm',
    beleg: '„Invalid WebP file“ in tesseract-core-simd-lstm.wasm.',
  },
  {
    name: 'OpenJPEG',
    lizenz: 'BSD-2-Clause',
    urheber: 'Université catholique de Louvain (UCL) u. a.',
    quelle: 'https://github.com/uclouvain/openjpeg',
    teil: 'wasm',
    beleg: 'openjpeg.wasm aus pdfjs-dist (Lizenzdatei LICENSE_OPENJPEG daneben).',
  },
  {
    name: 'PDFium (JBIG2)',
    lizenz: 'BSD-3-Clause',
    urheber: 'The PDFium Authors',
    quelle: 'https://pdfium.googlesource.com/pdfium/',
    teil: 'wasm',
    beleg: 'jbig2.wasm aus pdfjs-dist (Lizenzdatei LICENSE_JBIG2 daneben).',
  },
  {
    name: 'qcms',
    lizenz: 'MIT',
    urheber: 'Mozilla, Marti Maria',
    quelle: 'https://github.com/FirefoxGraphics/qcms',
    teil: 'wasm',
    beleg: 'qcms_bg.wasm aus pdfjs-dist (Lizenzdatei LICENSE_QCMS daneben).',
  },
  {
    name: 'Eigen',
    lizenz: 'MPL-2.0',
    urheber: 'Benoît Jacob, Gaël Guennebaud u. a.',
    quelle: 'https://eigen.tuxfamily.org/',
    teil: 'wasm',
    beleg:
      'C++-Symbole EigenForTFLite in vision_wasm_internal.wasm sowie Eigen::half und EigenNonBlockingThreadPool in ort-wasm-simd-threaded.wasm.',
    hinweis:
      'Dateibezogenes Copyleft: Wer eine Eigen-Datei ändert, muss diese Datei quelloffen halten. Wir ändern nichts an Eigen – es kommt fertig einkompiliert in den WASM-Dateien an.',
  },
  {
    name: 'Emscripten',
    lizenz: 'MIT',
    urheber: 'Emscripten-Autoren',
    quelle: 'https://github.com/emscripten-core/emscripten',
    teil: 'wasm',
    beleg:
      'Der Klebecode vision_wasm_internal.js und ort-wasm-simd-threaded.mjs ist von Emscripten erzeugt (Symbole EmscriptenEH, EmscriptenSjLj).',
    hinweis:
      'Emscripten steht wahlweise unter MIT oder der NCSA-Lizenz der University of Illinois. Hier steht der MIT-Text.',
  },
  {
    name: 'Protocol Buffers (C++)',
    lizenz: 'BSD-3-Clause',
    urheber: 'Google LLC',
    quelle: 'https://github.com/protocolbuffers/protobuf',
    teil: 'wasm',
    beleg:
      'Beide Laufzeiten lesen ihre Modellformate über Protobuf; Symbole google::protobuf im WASM.',
  },
  {
    name: 'XNNPACK',
    lizenz: 'BSD-3-Clause',
    urheber: 'Google LLC / Facebook Inc. / Georgia Tech',
    quelle: 'https://github.com/google/XNNPACK',
    teil: 'wasm',
    beleg: 'Rechenkerne von TensorFlow Lite in der MediaPipe-Laufzeit.',
  },
  {
    name: 'TensorFlow Lite',
    lizenz: 'Apache-2.0',
    urheber: 'The TensorFlow Authors',
    quelle: 'https://github.com/tensorflow/tensorflow',
    teil: 'wasm',
    beleg:
      'MediaPipe führt seine .tflite-Modelle mit TensorFlow Lite aus; Symbole tflite:: im WASM.',
  },
];

/**
 * Die Lizenztexte, entdoppelt.
 *
 * Die MIT-Lizenz verlangt nicht nur den Namen des Rechteinhabers, sondern
 * ausdrücklich, dass „this permission notice“ mitgeliefert wird – der Text
 * selbst. Vierhundert Texte einzeln abzulegen wäre eine Megabyte-Datei;
 * dabei sind es fast immer dieselben paar Texte mit einer anderen
 * Copyright-Zeile. Also: jeder Text einmal, jeder Eintrag verweist darauf.
 */
const texte = new Map();

function textMerken(inhalt) {
  const kennung = createHash('sha256').update(inhalt).digest('hex').slice(0, 12);
  if (!texte.has(kennung)) texte.set(kennung, inhalt);
  return kennung;
}

/** Copyright-Zeilen und Lizenztext eines Pakets. */
async function lizenzAus(ordner) {
  for (const name of ['LICENSE', 'LICENSE.md', 'LICENCE', 'LICENSE.txt', 'COPYING', 'NOTICE']) {
    const pfad = join(ordner, name);
    if (!existsSync(pfad)) continue;
    const text = await readFile(pfad, 'utf8');
    // ALLE Copyright-Zeilen, nicht nur die erste: react-router nennt drei
    // Rechteinhaber, und die MIT-Lizenz verlangt den Vermerk vollstaendig.
    const zeilen = text
      .split('\n')
      .map((zeile) => zeile.trim())
      .filter((zeile) => /^copyright/i.test(zeile));
    return { urheber: zeilen.join(' · '), textId: textMerken(text.trim()) };
  }
  return { urheber: '', textId: undefined };
}

/** Die Pakete, die im Browser ankommen. */
async function npmPakete() {
  const roh = execFileSync('pnpm', ['ls', '--prod', '--depth', 'Infinity', '--json'], {
    cwd: webDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const baum = JSON.parse(roh);
  const gesehen = new Map();

  const gehen = async (knoten) => {
    for (const [name, wert] of Object.entries(knoten ?? {})) {
      if (!wert || typeof wert !== 'object') continue;
      const schluessel = `${name}@${wert.version}`;
      if (gesehen.has(schluessel)) continue;
      gesehen.set(schluessel, true);
      if (wert.path && !name.startsWith('@initiative/')) {
        try {
          const paket = JSON.parse(await readFile(join(wert.path, 'package.json'), 'utf8'));
          eintraege.push({
            name,
            version: wert.version,
            lizenz:
              typeof paket.license === 'string'
                ? paket.license
                : (paket.license?.type ?? 'unbekannt'),
            ...(await lizenzAus(wert.path)),
            quelle:
              paket.homepage ?? paket.repository?.url ?? `https://www.npmjs.com/package/${name}`,
            teil: 'web',
          });
        } catch {
          /* Paket ohne lesbare package.json – kommt bei Verweisen vor */
        }
      }
      await gehen(wert.dependencies);
    }
  };

  const eintraege = [];
  for (const wurzelKnoten of baum) {
    await gehen(wurzelKnoten.dependencies);
  }
  return eintraege;
}

/**
 * Vier Pakete, die als „devDependency“ geführt werden und trotzdem beim
 * Nutzer ankommen – deshalb stehen sie hier von Hand.
 *
 * `vite-plugin-pwa` spielt über `virtual:pwa-register` Laufzeitcode ein
 * (src/main.tsx), `workbox-precaching` steckt im Service Worker (src/sw.ts),
 * `workbox-window` liegt als eigene Datei im Auslieferungsstand, und von
 * `vite` selbst kommt der modulepreload-Notbehelf mit. Ein Werkzeug, das nur
 * `dependencies` liest, übersieht alle vier.
 */
const AUSGELIEFERTE_WERKZEUGE = ['vite', 'vite-plugin-pwa', 'workbox-precaching', 'workbox-window'];

async function werkzeugPakete() {
  const paket = JSON.parse(await readFile(join(webDir, 'package.json'), 'utf8'));
  const eintraege = [];
  for (const name of AUSGELIEFERTE_WERKZEUGE) {
    const version = paket.devDependencies?.[name];
    if (!version) continue;
    const ordner = join(webDir, 'node_modules', name);
    if (!existsSync(ordner)) continue;
    const eigen = JSON.parse(await readFile(join(ordner, 'package.json'), 'utf8'));
    eintraege.push({
      name,
      version: eigen.version,
      lizenz:
        typeof eigen.license === 'string' ? eigen.license : (eigen.license?.type ?? 'unbekannt'),
      ...(await lizenzAus(ordner)),
      quelle: eigen.homepage ?? `https://www.npmjs.com/package/${name}`,
      teil: 'web',
    });
  }
  return eintraege;
}

/** Die Kisten der API. Das Binärprogramm geht an niemanden – trotzdem genannt. */
function rustKisten() {
  try {
    const roh = execFileSync(
      'cargo',
      [
        'metadata',
        '--format-version',
        '1',
        '--manifest-path',
        join(wurzel, 'apps', 'api', 'Cargo.toml'),
      ],
      { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const daten = JSON.parse(roh);
    return daten.packages
      .filter((paket) => paket.name !== 'initiative-api')
      .map((paket) => {
        const ordner = paket.manifest_path ? dirname(paket.manifest_path) : null;
        return {
          name: paket.name,
          version: paket.version,
          lizenz: paket.license ?? (paket.license_file ? 'siehe Lizenzdatei' : 'unbekannt'),
          urheber: (paket.authors ?? []).join(', '),
          quelle: paket.repository ?? paket.homepage ?? `https://crates.io/crates/${paket.name}`,
          teil: 'api',
          ordner,
        };
      });
  } catch {
    return null;
  }
}

/**
 * Die Lizenztexte, die zu keinem Ordner gehören.
 *
 * Modelle und einkompilierte Bibliotheken bringen keine LICENSE-Datei mit, die
 * man auslesen könnte – ein Modell ist eine Datei mit Zahlen. Ihr Lizenztext
 * muss trotzdem mit, und zwar in der veröffentlichten Fassung. Die liegt
 * deshalb hier als Datei, nicht als Verweis auf einen fremden Server: Eine
 * Lizenz, die man nachladen muss, fehlt genau dann, wenn man sie braucht.
 */
const TEXTDATEIEN = {
  'Apache-2.0': 'apache-2.0.txt',
  MIT: 'mit.txt',
  'BSD-3-Clause': 'bsd-3-clause.txt',
  'MPL-2.0': 'mpl-2.0.txt',
  ISC: 'isc.txt',
  'OFL-1.1': 'ofl-1.1.txt',
  'GPL-3.0-or-later': '../src/lib/tinyasr/GPL-3.0.txt',
  'GPL-3.0': '../src/lib/tinyasr/GPL-3.0.txt',
};

async function textFuerLizenz(lizenz) {
  const datei = TEXTDATEIEN[lizenz];
  if (!datei) return undefined;
  return textMerken((await readFile(join(hier, datei), 'utf8')).trim());
}

async function modellEintraege() {
  const aus = [];
  for (const modell of MODELLE) {
    if (!modell.lizenz) continue;
    aus.push({
      name: modell.name,
      lizenz: modell.lizenz,
      urheber: modell.urheber ?? '',
      quelle: modell.url,
      teil: 'modell',
      hinweis: modell.hinweis,
      textId: await textFuerLizenz(modell.lizenz),
    });
  }
  return aus;
}

// Auch die einkompilierten Bibliotheken bekommen ihren Lizenztext.
const eingebaut = [];
for (const eintrag of EINGEBAUT) {
  eingebaut.push({ ...eintrag, textId: await textFuerLizenz(eintrag.lizenz) });
}

/**
 * Rückfall für Pakete ohne eigene Lizenzdatei.
 *
 * Viele Pakete – gerade aus der Rust-Registry – nennen ihre Lizenz nur als
 * Kürzel in der Metadatei und legen keinen Text bei. Der Text gilt trotzdem;
 * er steht dann eben in seiner veröffentlichten Fassung hier. Aus einer
 * Angabe wie „MIT OR Apache-2.0“ wird das erste Kürzel genommen, das wir
 * haben – erlaubt ist beides, wir müssen uns nur auf eines festlegen.
 */
async function textNachkuerzel(lizenz) {
  for (const stueck of String(lizenz)
    .replace(/[()]/g, ' ')
    .split(/\s+OR\s+|\s+AND\s+|\//i)) {
    const treffer = await textFuerLizenz(stueck.trim());
    if (treffer) return treffer;
  }
  return undefined;
}

// Und die Schriften – gleiche Behandlung wie die einkompilierten Teile.
const schriften = [];
for (const eintrag of SCHRIFTEN_LIZENZ) {
  schriften.push({ ...eintrag, textId: await textFuerLizenz(eintrag.lizenz) });
}

const rust = rustKisten();
// Die Lizenztexte der Kisten liegen im Quellordner der Registry.
for (const kiste of rust ?? []) {
  if (kiste.ordner) Object.assign(kiste, await lizenzAus(kiste.ordner));
  delete kiste.ordner;
}
const liste = {
  erzeugt: 'beim Bauen – siehe scripts/lizenzen.mjs',
  gruppen: [
    {
      teil: 'web',
      titel: 'Im Browser',
      eintraege: [...(await npmPakete()), ...(await werkzeugPakete())],
    },
    { teil: 'wasm', titel: 'Fest in den Rechenwerken', eintraege: eingebaut },
    { teil: 'schrift', titel: 'Schriften', eintraege: schriften },
    { teil: 'daten', titel: 'Daten', eintraege: DATEN },
    { teil: 'modell', titel: 'Modelle', eintraege: await modellEintraege() },
    {
      teil: 'api',
      titel: 'Auf dem Server',
      eintraege: rust ?? [],
      fehlt: rust === null ? 'Cargo war beim Erzeugen nicht erreichbar.' : undefined,
    },
  ],
};

for (const gruppe of liste.gruppen) {
  for (const eintrag of gruppe.eintraege) {
    if (!eintrag.textId) eintrag.textId = await textNachkuerzel(eintrag.lizenz);
  }
  gruppe.eintraege.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

liste.texte = Object.fromEntries(texte);
await writeFile(ZIEL, JSON.stringify(liste), 'utf8');
const anzahl = liste.gruppen.reduce((summe, gruppe) => summe + gruppe.eintraege.length, 0);
console.log(`Lizenzliste geschrieben: ${anzahl} Eintraege in ${ZIEL}`);

/* ==========================================================================
 * Und jetzt die Frage, die eine Liste allein nicht beantwortet:
 * Darf das alles hier überhaupt mit?
 * ========================================================================== */

/**
 * Lizenzen, unter denen diese App ausgeliefert werden darf.
 *
 * Mehr dazu, und was die eine GPL-Ausnahme bedeutet: docs/LIZENZEN.md.
 *
 * Die App ist kommerziell gedacht. Das schliesst nicht bloss „teuer" aus,
 * sondern alles mit einer Ansteckungswirkung: Eine GPL-Kiste im Server
 * verlangt, den ganzen Server unter GPL zu stellen; eine
 * Nicht-kommerziell-Klausel schliesst den Zweck aus.
 *
 * Diese Liste ist deshalb bewusst kurz und wird nicht „mal eben" ergänzt. Wer
 * etwas hinzufügen will, soll begründen müssen, warum es hier hingehört.
 */
const ERLAUBT = new Set([
  'MIT',
  'MIT-0',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'BSD-1-Clause',
  '0BSD',
  'ISC',
  'Zlib',
  'Unlicense',
  'BSL-1.0',
  'Unicode-3.0',
  'Unicode-DFS-2016',
  'CC0-1.0',
  'CDLA-Permissive-2.0',
  'OFL-1.1',
  'NCSA',
  'PSF-2.0',
  // Freizügig wie BSD (Nennung genügt); in Tesseract einkompiliert.
  'libpng-2.0',
  'IJG',
  'libtiff',
]);

/**
 * Lizenzen, die geduldet werden – mit Namen und mit Begründung.
 *
 * MPL-2.0 ist ein Copyleft je DATEI: Wer eine MPL-Datei ändert, muss die
 * Änderung veröffentlichen. Verlinken und mit eigenem Code zusammenpacken ist
 * ausdrücklich erlaubt, und der eigene Code bleibt, was er ist. Solange diese
 * Kisten unverändert benutzt werden – und das werden sie –, entsteht keine
 * Pflicht.
 *
 * Sie stehen hier trotzdem einzeln und nicht als pauschale Erlaubnis für
 * MPL: Käme morgen eine sechste dazu, soll jemand hinsehen müssen.
 */
const GEDULDET = {
  'Piper-Stimmen':
    'CC-BY-4.0 – drei der Stimmen (Alba, Siwis, Salka), vom Betreiber am 25.12.2026 ausdrücklich gewünscht. Kommerziell erlaubt, verlangt die Namensnennung; sie steht hier in der Lizenzliste und bei den Stimmen in den Einstellungen.',
  'TrOCR small, deutsche Handschrift':
    'AFL-3.0 – vom Betreiber am 25.12.2026 ausdrücklich nur für den Server erlaubt. Kommerziell frei, aber mit der GPL-3.0 NICHT vereinbar: Das Modell darf nie in die Web-App. Es läuft allein im Inhaltsdienst, einem eigenen Prozess: docs/LIZENZEN.md.',
  'espeak-ng':
    'GPL-3.0-or-later – Lautschrift für das Vorlesen mit Piper, vom Betreiber am 25.12.2026 ausdrücklich gewünscht. Unverändert aus npm; die Web-App steht ohnehin als Ganzes unter der GPL-3.0: docs/LIZENZEN.md.',
  TinyASR:
    'GPL-3.0-or-later – vom Betreiber am 25.12.2026 ausdrücklich so entschieden. Verlangt, dass die ausgelieferte Web-App als Ganzes unter der GPL-3.0 weitergegeben wird und ihr Quelltext öffentlich bleibt: docs/LIZENZEN.md.',
  'Stockfish (Stockfish.js 19.0.2, lite)':
    'GPL-3.0 – vom Betreiber am 25.12.2026 ausdrücklich gewünscht. Passt zur Web-App, die wegen TinyASR ohnehin als Ganzes unter der GPL-3.0 steht; der Quelltext bleibt öffentlich: docs/LIZENZEN.md.',
  'TinyASR-Sprachmodelle': 'GPL-3.0-or-later – gehört zu TinyASR, unverändert übernommen.',
  'webauthn-rs': 'MPL-2.0 – Passkeys. Unverändert benutzt, also keine Pflicht.',
  'webauthn-rs-core': 'MPL-2.0 – gehört zu webauthn-rs.',
  'webauthn-rs-proto': 'MPL-2.0 – gehört zu webauthn-rs.',
  'webauthn-attestation-ca': 'MPL-2.0 – gehört zu webauthn-rs.',
  base64urlsafedata: 'MPL-2.0 – gehört zu webauthn-rs.',
  Eigen: 'MPL-2.0 – fest in MediaPipe einkompiliert, unverändert.',
  'bergamot-translator.js':
    'MPL-2.0 – Übersetzen auf dem Gerät. Geändert nur in der .mjs daneben (`globalThis` statt `this` an einer Stelle, `export default` am Ende); beide Dateien liegen offen lesbar unter /models/, die Lizenz als MPL-2.0.txt daneben.',
  'bergamot-translator.wasm': 'MPL-2.0 – Laufzeit zu bergamot-translator.js, unverändert.',
  'Firefox-Translations-Sprachmodelle':
    'MPL-2.0 – unverändert von Mozilla übernommen, geprüft per sha256 aus dem festen Katalog.',
  'Argos-Translate-Sprachpakete':
    'Keine eigene Lizenzangabe in den Paketen (Argos Translate selbst: MIT/CC0; Trainingsdaten aus OPUS, Namensnennung erbeten). Nur im optionalen Übersetzer-Dienst auf dem Server, nicht an Geräte ausgeliefert.',
  'FFmpeg (Debian-Paket, im Inhaltsdienst)':
    'GPL-2.0-or-later – unverändertes Debian-Programm, nur als eigener Prozess im optionalen Inhaltsdienst auf dem Server aufgerufen; nichts davon ist in die App eingebunden oder geht an Geräte. Quelltext über das Debian-Quellpaket.',
  'libheif, libde265 und heif-convert (Debian-Pakete, im Inhaltsdienst)':
    'LGPL-3.0-or-later (x265 GPL-2.0-or-later) – unveränderte Debian-Pakete, nur als eigener Prozess im optionalen Inhaltsdienst auf dem Server aufgerufen; nichts davon ist in die App eingebunden oder geht an Geräte. Quelltext über die Debian-Quellpakete.',
  'GeoNames (Städte ab 15 000 Einwohnern)':
    'CC-BY-4.0 – kommerziell erlaubt, verlangt nur die Namensnennung; sie steht in der Lizenzliste und in der Datenschutzerklärung. Nur im optionalen Inhaltsdienst auf dem Server.',
};

/**
 * Ist diese Lizenzangabe in Ordnung?
 *
 * SPDX-Ausdrücke sind keine einzelnen Namen: `MIT OR Apache-2.0` heisst, man
 * darf sich aussuchen, welche gilt – ein einziger erlaubter Zweig genügt.
 * `A AND B` dagegen heisst, beide gelten, also müssen beide passen.
 *
 * Deshalb wird von aussen nach innen gerechnet: erst an ODER trennen (ein
 * Treffer reicht), dann an UND (alle müssen treffen). Wer stattdessen nur
 * nach Teilzeichenketten sucht, hält `MIT OR Apache-2.0 OR LGPL-2.1-or-later`
 * für ein LGPL-Problem, obwohl man dort MIT wählen darf – und er hält
 * umgekehrt `ISC AND (Apache-2.0 OR ISC)` für unbedenklich, weil „ISC"
 * darin vorkommt.
 */
function lizenzOk(ausdruck) {
  const text = String(ausdruck ?? '').trim();
  if (!text) return false;
  // `MIT/Apache-2.0` ist die alte Schreibweise für ein ODER.
  const norm = text.replace(/\//g, ' OR ');
  const ohneKlammern = (t) =>
    t
      .trim()
      .replace(/^\((.*)\)$/s, '$1')
      .trim();

  const oder = teilen(ohneKlammern(norm), 'OR');
  if (oder.length > 1) return oder.some((t) => lizenzOk(t));
  const und = teilen(ohneKlammern(norm), 'AND');
  if (und.length > 1) return und.every((t) => lizenzOk(t));

  const nackt = ohneKlammern(norm)
    .replace(/\s+WITH\s+.*$/i, '')
    .trim();
  return ERLAUBT.has(nackt);
}

/** An einem Verknüpfungswort trennen – aber nicht innerhalb von Klammern. */
function teilen(text, wort) {
  const teile = [];
  let tiefe = 0;
  let letzter = 0;
  const muster = new RegExp(`\\s${wort}\\s`, 'gi');
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') tiefe += 1;
    else if (text[i] === ')') tiefe -= 1;
    if (tiefe !== 0) continue;
    muster.lastIndex = i;
    const treffer = muster.exec(text);
    if (treffer && treffer.index === i) {
      teile.push(text.slice(letzter, i));
      letzter = i + treffer[0].length;
      i = letzter - 1;
    }
  }
  teile.push(text.slice(letzter));
  return teile.map((t) => t.trim()).filter(Boolean);
}

const beanstandet = [];
for (const gruppe of liste.gruppen) {
  for (const eintrag of gruppe.eintraege) {
    if (lizenzOk(eintrag.lizenz)) continue;
    if (GEDULDET[eintrag.name]) continue;
    beanstandet.push(`${gruppe.titel}: ${eintrag.name} – ${eintrag.lizenz ?? '(keine Angabe)'}`);
  }
}

if (beanstandet.length > 0) {
  console.error('');
  console.error('Lizenzprüfung: nicht zulässig für eine kommerzielle Auslieferung:');
  for (const zeile of beanstandet) console.error(`  * ${zeile}`);
  console.error('');
  console.error('Zulässig sind MIT, Apache-2.0, BSD, ISC, Zlib und Ähnliches.');
  console.error('Wenn es trotzdem mit soll, gehört es mit Begründung nach GEDULDET');
  console.error('in scripts/lizenzen.mjs – nicht stillschweigend in ERLAUBT.');
  process.exit(1);
}
/* ==========================================================================
 * Und die zweite Frage: Halten wir die GPL ein?
 *
 * In der Web-App steckt TinyASR (GPL-3.0). Solange das so ist, muss ALLES, was
 * als Programm mit ausgeliefert wird, mit der GPL-3.0 vereinbar sein, und der
 * Quelltext muss offen und auffindbar bleiben. Bricht jemand das versehentlich,
 * soll es hier auffallen und nicht erst bei einer Abmahnung.
 * ========================================================================== */

/** Freizügig, aber mit der GPL-3.0 NICHT vereinbar – oder nur mit Zusatz. */
const NICHT_MIT_GPL3 =
  /BSD-4-Clause|EPL-1|CDDL|CPL-1|IPL-1|GPL-2\.0-only|LGPL-2\.0-only|OpenSSL(?!-)|SSPL|BUSL|Elastic|Commons-Clause|-NC|-ND|UNLICENSED|unbekannt|siehe/i;

async function gplPruefen() {
  const gplTeile = liste.gruppen
    .filter((g) => g.teil === 'web' || g.teil === 'wasm')
    .flatMap((g) => g.eintraege)
    .filter((e) => /^A?GPL/.test(e.lizenz));
  if (gplTeile.length === 0) return [];
  const maengel = [];
  for (const g of liste.gruppen) {
    if (g.teil !== 'web' && g.teil !== 'wasm') continue;
    for (const e of g.eintraege) {
      // Bei „A OR B“ genügt ein vereinbarer Zweig.
      const wahl = teilen(String(e.lizenz ?? 'unbekannt').replace(/^\((.*)\)$/s, '$1'), 'OR');
      if (wahl.every((l) => NICHT_MIT_GPL3.test(l)))
        maengel.push(`${e.name} (${e.lizenz}) verträgt sich nicht mit der GPL-3.0.`);
    }
  }
  const lesen = (pfad) => readFile(join(wurzel, pfad), 'utf8').catch(() => '');
  // Im Bau-Container liegt nur, was er braucht; geprüft wird, was da ist.
  if (existsSync(join(wurzel, 'README.md'))) {
    if (!/MIT License|GNU GENERAL PUBLIC LICENSE/.test(await lesen('LICENSE')))
      maengel.push('LICENSE ist keine freie Lizenz mehr (erwartet: MIT oder GPL-3.0).');
    if (!(await lesen('docs/LIZENZEN.md')).includes('GPL-3.0'))
      maengel.push('docs/LIZENZEN.md fehlt oder nennt die GPL-3.0 nicht mehr.');
  }
  if (!(await lesen('apps/web/src/lib/tinyasr/GPL-3.0.txt')).includes('GNU GENERAL PUBLIC LICENSE'))
    maengel.push('Der Text der GPL-3.0 wird nicht mehr mitgeliefert.');
  if (!/[0-9a-f]{40}/.test(await lesen('apps/web/src/lib/tinyasr/QUELLE.md')))
    maengel.push('Herkunft und Stand von TinyASR sind nicht mehr angegeben.');
  if (!(await lesen('apps/web/src/modules/profile/LizenzenScreen.tsx')).includes('REPO_URL'))
    maengel.push('„Verwendete Software“ verweist nicht mehr auf den Quelltext der App.');
  return maengel;
}

const gplMaengel = await gplPruefen();
if (gplMaengel.length > 0) {
  console.error('');
  console.error('WARNUNG: So würde die App die GPL-3.0 verletzen (TinyASR steckt darin):');
  for (const zeile of gplMaengel) console.error(`  * ${zeile}`);
  console.error('');
  console.error('Was zu tun ist, steht in docs/LIZENZEN.md. Notausgang: TinyASR entfernen,');
  console.error('die Untertitel laufen dann wieder mit Whisper.');
  process.exit(1);
}

console.log(`Lizenzpruefung: alle ${anzahl} Eintraege zulaessig.`);
for (const gruppe of liste.gruppen) {
  console.log(
    `  ${gruppe.titel}: ${gruppe.eintraege.length}${gruppe.fehlt ? ` (${gruppe.fehlt})` : ''}`,
  );
}
console.log(`  Lizenztexte (entdoppelt): ${texte.size}`);
