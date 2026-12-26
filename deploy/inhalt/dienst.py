"""Inhalte erschliessen für die Dateisuche (Kontextsuche) – Stufen 1 bis 4.

Ein eigener, kleiner Dienst neben der API (Compose-Profil `inhaltssuche`),
gebaut wie der Übersetzer: Modelle erst bei der ersten Anfrage laden, nach
`INHALT_LEERLAUF_MIN` ohne Nutzung wieder entladen, niedrige CPU-Priorität
(`nice`), höchstens `INHALT_PARALLEL` Aufträge gleichzeitig. Die App läuft
ohne ihn voll weiter; die Suche fällt dann auf Namen/Datum (und den schon
erfassten Volltext) zurück.

Schnittstelle (nur im Compose-Netz, nie aus dem Internet):
  GET  /health                -> {"ok": true}
  GET  /status                -> geladene Modelle, Speicher (RSS), Grenzen
  POST /extrahieren?mime=…    Rumpf: die Datei (gestreamt, höchstens
                              INHALT_MAX_MB) -> {"stuecke": [{"von", "bis",
                              "text"}], "seiten", "ocr"}
  POST /ocr                   Rumpf: ein Bild (PNG/JPEG/…, höchstens
                              INHALT_MAX_MB) -> {"text", "sicherheit",
                              "werkzeug"} – derselbe Einstieg wie für Scans
  POST /einbetten             {"texte": [...]} -> {"modell", "dim", "vektoren"};
                              mit "stufe": "bild" Suchtexte für Bilder
  POST /bild                  Rumpf: ein Foto (auch HEIC/AVIF) -> {"modell", "dim", "vektor",
                              "text"} – Bedeutung und Text im Bild
  POST /video/info?port=…&pfad=…&mime=…   -> {"dauerMs", "lat", "lon"}
  POST /video/bilder?port=…&pfad=…&mime=…&von=…&bis=…&schritt=…  (ms,
                              dazu sparsam=1: springen statt durchlesen)
                              -> {"modell", "dim", "bilder": [{"ms",
                              "vektor"}]} – ein Abschnitt eines Videos. Die
                              Datei kommt NICHT im Rumpf: ffmpeg liest sie
                              per Range von der Adresse des Anfragenden
                              (http://<Absender>:<port><pfad>), also nur die
                              nötigen Stellen, nie ganz auf Platte oder RAM
  POST /ton?port=…&pfad=…&mime=…&von=…&bis=…&sprache=…  (ms; Datei wie bei
                              /video) -> {"modell", "stuecke": [{"von",
                              "bis", "text"}], "sprache", "bisMs", "ende",
                              "ohneTon"} – ein Abschnitt Gesprochenes.
                              Weiter geht es ab `bisMs` (geschnitten wird an
                              einer leisen Stelle) mit der `sprache` daraus
  POST /gesichter?modell=…    Rumpf: ein Foto -> {"modell", "gesichter":
                              [{"kasten", "sicherheit", "vektor"}]}; mit
                              bilder=1 kleine Ausschnitte statt der Vektoren
                              (zum Auswählen). Nichts davon wird gespeichert
  POST /video/gesichter?port=…&pfad=…&mime=…&modell=…&stellen=ms,ms  ->
                              {"modell", "bilder": [{"ms", "gesichter"}]}
  GET  /ort?lat=…&lon=…       -> {"name", "land", "woerter"} (offline,
                              GeoNames-Städte, CC BY 4.0)

Werkzeuge und Lizenzen (alle geprüft, siehe docs/DEPLOYMENT.md):
  * PDF-Textschicht und Seitenbilder: pypdfium2/PDFium (Apache-2.0/BSD-3),
  * OCR für gescannte Seiten (und Stufe 2: Text in Fotos): PP-OCRv6 small
    aus PaddleOCR (Apache-2.0) als ONNX, Zeilen und Zuschnitt mit
    opencv-python-headless (Apache-2.0); rund 5 s je Seite auf einem Kern,
    ~+170 MB im Speicher, solange geladen. Ersatz bei wenig oder unsicherem
    Text: Tesseract (Apache-2.0, tessdata deu+eng) als eigener Prozess,
  * Handschrift (siehe `handschrift.py`): Zeilen, bei denen PP-OCR unsicher
    ist, liest ein zweites Modell (TrOCR small, deutsch; AFL-3.0, bleibt auf
    dem Server); 246 MB Datei, rund 0,7 s je Zeile auf einem Kern,
  * Office (docx, xlsx, pptx, odt, ods, odp) und Text: nur Standardbibliothek,
  * Bedeutung: paraphrase-multilingual-MiniLM-L12-v2 (Apache-2.0, 384
    Dimensionen, 50+ Sprachen, deutsche Anfragen) als int8-ONNX über
    onnxruntime (MIT) und tokenizers (Apache-2.0) – rund 120 MB Datei,
    rund 250 MB im Speicher, solange geladen,
  * Bilder: SigLIP 2 base patch16-224 (Google, Apache-2.0) als ONNX mit
    4-Bit-Gewichten, Bild- und Textteil getrennt (63 bzw. 443 MB Datei, rund
    110 bzw. 140 MB im Speicher), Zerleger SentencePiece (Apache-2.0),
  * Gesprochenes (siehe `ton.py`): Cohere Transcribe 2 Nano (Apache-2.0,
    ONNX mit 4 Bit von der onnx-community), 14 Sprachen, 545 MB Datei; für
    andere Sprachen Whisper small (OpenAI, Apache-2.0), erst bei Bedarf
    geholt (525 MB); Stille überspringt Silero VAD (MIT, 2 MB),
  * Gesichter (siehe `gesicht.py`): YuNet (MIT) und SFace (Apache-2.0) aus dem
    OpenCV Zoo, 39 MB Dateien, rund 190 MB im Speicher; auf Wunsch eines globalen
    Admins buffalo_l von InsightFace (nur nicht-kommerzielle Forschung, nicht
    mitgeliefert),
  * HEIC/HEIF/AVIF (Fotos vom iPhone): `heif-convert` aus Debian
    (libheif-examples: Programm MIT, libheif und libde265 LGPL-3.0-or-later,
    mitgeladen x265 GPL-2.0-or-later) als eigener Prozess; ffmpeg aus
    bookworm setzt die Kacheln der iPhone-Bilder nicht zusammen,
  * Videos: ffmpeg/ffprobe aus Debian (GPL-2.0-or-later) als eigener Prozess.

Speicher: Vor dem Laden wird entladen, was gerade niemand braucht, bis das
Neue unter die Grenze des Containers passt (`platz_schaffen`).
"""

from __future__ import annotations

import contextlib
import difflib
import gc
import hashlib
import json
import math
import mmap
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable, Optional
from xml.etree import ElementTree

import gesicht as gesichtsteil
import handschrift
import ton as tonteil

HIER = Path(__file__).resolve().parent
# Bildbomben: OpenCV liest höchstens 50 Megapixel (~150 MB Pixel).
os.environ.setdefault("OPENCV_IO_MAX_IMAGE_PIXELS", str(50_000_000))


def umgebung(name: str, vorgabe: str) -> str:
    wert = os.environ.get(name, "").strip()
    return wert or vorgabe


def zahl(name: str, vorgabe: int) -> int:
    try:
        return max(0, int(umgebung(name, str(vorgabe))))
    except ValueError:
        return vorgabe


MODELLE = Path(umgebung("INHALT_MODELLE", "/modelle"))
PARALLEL = max(1, zahl("INHALT_PARALLEL", 1))
THREADS = max(1, zahl("INHALT_THREADS", 1))
LEERLAUF_S = max(60, zahl("INHALT_LEERLAUF_MIN", 10) * 60)
MAX_BYTES = max(1, zahl("INHALT_MAX_MB", 50)) * 1024 * 1024
OCR_SEITEN = zahl("INHALT_OCR_SEITEN", 30)
HERUNTERLADEN = umgebung("INHALT_HERUNTERLADEN", "an") != "aus"
# Höchstens so viel Text je Datei (Zeichen) – mehr hilft der Suche nicht.
MAX_TEXT = 400_000
# Eine PDF-Seite wird für die Texterkennung höchstens so groß gemalt (A3 bei 200 dpi: 8 Mio).
MAX_PDF_PIXEL = 20_000_000
# Ein Stück: ungefähr so viele Zeichen (eine Seite, ein Absatzblock).
STUECK = 1200

# Das Modell, fest auf eine Fassung: Ein neues Modell heisst neu erfassen.
TEXT_MODELL = {
    "name": "paraphrase-multilingual-MiniLM-L12-v2 (int8)",
    "kurz": "minilm-l12-int8",
    "dim": 384,
    "basis": "https://huggingface.co/sentence-transformers/"
    "paraphrase-multilingual-MiniLM-L12-v2/resolve/"
    "e8f8c211226b894fcb81acc59f3b34ba3efd5f42/",
    "dateien": {
        # AVX2 läuft auf jedem x86-64-Server der letzten zehn Jahre.
        "model.onnx": (
            "onnx/model_quint8_avx2.onnx",
            "98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f",
        ),
        "tokenizer.json": (
            "tokenizer.json",
            "2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8",
        ),
    },
    "arm64": (
        "onnx/model_qint8_arm64.onnx",
        "783fea82d71a58179b830a4dbd2d58447e640609e98eedf9ffa12622d375a672",
    ),
}

# OCR: PP-OCRv6 small (PaddleOCR, Apache-2.0) als ONNX – Erkennung der
# Textzeilen (det) und Lesen (rec, 50 Sprachen, Umlaute und ß im Wörterbuch).
# Fest auf eine Fassung; das Wörterbuch steht in inference.yml.
OCR_MODELL = {
    "name": "PP-OCRv6 small (ONNX)",
    "kurz": "ppocrv6-small",
    "dateien": {
        "det.onnx": (
            "https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/"
            "28fe5895c24fd108c19eb3e8479f4ab385fbfc62/inference.onnx",
            "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e",
        ),
        "rec.onnx": (
            "https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/"
            "b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.onnx",
            "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634",
        ),
        "rec.yml": (
            "https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/"
            "b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.yml",
            "ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1",
        ),
    },
}
# Unter dieser mittleren Sicherheit (0..1) oder mit kaum Text versucht es
# zusätzlich Tesseract und nimmt das längere Ergebnis.
OCR_SICHER = 0.6
# Handschrift: Gedrucktes liest PP-OCR mit 0,98 und mehr, Geschriebenes fast
# immer darunter. Das zweite Modell kennt nur Handschrift und erfindet auf
# Schildern Wörter („Daten“); siehe `hand_urteil`.
HANDSCHRIFT = umgebung("INHALT_HANDSCHRIFT", "an") != "aus"
HAND_AB = 0.97
# So lange (s) darf es je Auftrag lesen – die API wartet höchstens 10 Minuten.
HAND_SEKUNDEN = 240
# Fotos: Zeilen unter dieser Sicherheit sind eher Muster als Schrift.
FOTO_SICHER = 0.75
REC_STAPEL = 1
# Die zweite Lesung unsicherer Seiten, siehe `OcrModell.lesungen`.
KANTE_KLEIN = 960

# Bilder und Videobilder: SigLIP 2 base (Google, Apache-2.0), ONNX-Fassung
# der onnx-community. Verglichen an 400 freien Fotos mit deutschen Wörtern
# (mAP): 4 Bit 0,74–0,76 – so gut wie ungekürzt (0,75); die int8-Fassungen
# fallen ab (Bildteil 0,54, Textteil 0,67).
SIGLIP = (
    "https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/"
    "dedd1e35000301332db9d8d769b3c0f9d5af72ad/"
)
BILD_MODELL = {
    "name": "SigLIP 2 base patch16-224 (4 Bit)",
    "kurz": "siglip2-base-p16-224-q4",
    "dim": 768,
    "bild": {
        "bild.onnx": (
            SIGLIP + "onnx/vision_model_q4.onnx",
            "03e61be280fb24114facd87a1e1e6b2b654aad49845686da2f930c72740914aa",
        ),
    },
    "text": {
        "text.onnx": (
            SIGLIP + "onnx/text_model_q4f16.onnx",
            "596e67924c3d4b15d30f7532d892da13cfe26fbc229b4442a911bfce16498154",
        ),
        "tokenizer.model": (
            SIGLIP + "tokenizer.model",
            "61a7b147390c64585d6c3543dd6fc636906c9af3865a5548f27f31aee1d4c8e2",
        ),
    },
}

# Gesprochenes: Verglichen an 210 deutschen Aufnahmen (39 Min., FLEURS und
# Europaparlament) auf einem Kern – Zahlen in docs/DEPLOYMENT.md.
COHERE = (
    "https://huggingface.co/onnx-community/cohere-transcribe-2.0-nano-ONNX/resolve/"
    "772ddbc4c50b683b944afd58dc48e1bbc9040797/"
)
WHISPER = (
    "https://huggingface.co/onnx-community/whisper-small/resolve/"
    "36050c46d777d46dc4b5f43f6d90574fc38f8732/"
)
TON_MODELL = {
    "name": "Cohere Transcribe 2 Nano (4 Bit)",
    "kurz": "cohere-transcribe2-nano-q4",
    # Die Namen der `_data`-Dateien stehen so in den .onnx-Dateien.
    "dateien": {
        "encoder_model_q4.onnx": (
            COHERE + "onnx/encoder_model_q4.onnx",
            "785079b9d128be0c60875457f9d532d54a3877f9872a508618951c5806341030",
        ),
        "encoder_model_q4.onnx_data": (
            COHERE + "onnx/encoder_model_q4.onnx_data",
            "455bd3e0856f847048a851f46bdbd1ae1b4e270ba2b1f0e9268bfc94a5e4cfaa",
        ),
        "decoder_model_merged_q4.onnx": (
            COHERE + "onnx/decoder_model_merged_q4.onnx",
            "4cfefda868de8c21a6dc61f1b02866fa9a6a2a6adc665f3fa2ed7d7d4aae2a87",
        ),
        "decoder_model_merged_q4.onnx_data": (
            COHERE + "onnx/decoder_model_merged_q4.onnx_data",
            "f16753ba8f7be5743b85430768d2f956aee6cf88bd16ca858e2234488a385a67",
        ),
        "tokenizer.json": (COHERE + "tokenizer.json", "e1d0e811976d86979b8d4320d26b52c626b45588b1d9bb39846613bdb054fee5"),
        "zeit.json": (COHERE + "alignment_tokenizer/tokenizer.json", "408e25243b93fe1e1bf62eb77bc2dece0e969f2a9175d95b0b0ba98aaea40801"),
    },
}
STILLE_MODELL = {
    "name": "Silero VAD 5.1.2",
    "kurz": "silero-vad-5.1.2",
    "dateien": {
        "vad.onnx": (
            "https://raw.githubusercontent.com/snakers4/silero-vad/"
            "6478567951ae5c9979ad7b234185b5515f4be7a1/src/silero_vad/data/silero_vad.onnx",
            "2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f",
        ),
    },
}
TON_ERSATZ = {
    "name": "Whisper small (4 Bit)",
    "kurz": "whisper-small-q4",
    "dateien": {
        "encoder.onnx": (
            WHISPER + "onnx/encoder_model_q4.onnx",
            "9f088ad0fe15ba2cf094c9fb22ac7fe1111fc9ef317c1e4d1f6a3bca38a931ba",
        ),
        "erster.onnx": (
            WHISPER + "onnx/decoder_model_q4.onnx",
            "f9df829aeac7345c9b08c95cdaf8fdf9af82bba9e446c75f840889000afa124c",
        ),
        "weiter.onnx": (
            WHISPER + "onnx/decoder_with_past_model_q4.onnx",
            "d4ebca1f524757f3ebea0591412ec15889acf7384c2830f039a824951d765a17",
        ),
        "tokenizer.json": (WHISPER + "tokenizer.json", "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566"),
        "generation_config.json": (WHISPER + "generation_config.json", "f538b28220c6a6d6f1af1458d4141cacb4ef4963df3de98a19490440c412ddf0"),
    },
}

# Gesichter: Lizenzdateien an der Quelle geprüft (YuNet MIT, SFace Apache-2.0).
OPENCV_ZOO = "https://huggingface.co/opencv/"
BUFFALO = (
    "https://huggingface.co/immich-app/buffalo_l/resolve/"
    "d09715916a0778919a770c343533641e250b8699/"
)
GESICHT_MODELLE = {
    "sface": {
        "name": "YuNet + SFace",
        "kurz": "yunet-sface",
        "dateien": {
            "yunet.onnx": (
                OPENCV_ZOO + "face_detection_yunet/resolve/"
                "3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx",
                "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
            ),
            "sface.onnx": (
                OPENCV_ZOO + "face_recognition_sface/resolve/"
                "3d7082438a6e4551e840c9b2bb60b71e8da4b524/face_recognition_sface_2021dec.onnx",
                "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
            ),
        },
    },
    # NICHT mitgeliefert und nie vorab geholt (`vorab`, `laden`): nur für
    # nicht-kommerzielle Forschung frei. Erst wenn die API danach fragt, und das
    # tut sie nur, nachdem ein globaler Admin den Lizenzhinweis bestätigt hat.
    "buffalo_l": {
        "name": "InsightFace buffalo_l",
        "kurz": "insightface-buffalo-l",
        "dateien": {
            "finden.onnx": (
                BUFFALO + "detection/model.onnx",
                "5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91",
            ),
            "kennen.onnx": (
                BUFFALO + "recognition/model.onnx",
                "4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43",
            ),
        },
    },
}

STAEDTE = Path(umgebung("INHALT_STAEDTE", str(HIER / "cities15000.txt")))


def rss_mb() -> int:
    try:
        for zeile in Path("/proc/self/status").read_text().splitlines():
            if zeile.startswith("VmRSS:"):
                return int(zeile.split()[1]) // 1024
    except OSError:
        pass
    return 0


# ---------------------------------------------------------------- Laden


def speicher_grenze_mb() -> int:
    """Was der Container darf (cgroup), sonst `INHALT_SPEICHER_MB` oder 900."""
    fest = zahl("INHALT_SPEICHER_MB", 0)
    if fest:
        return fest
    for pfad in ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"):
        try:
            wert = int(Path(pfad).read_text().strip())
        except (OSError, ValueError):
            continue
        if wert < 1 << 40:
            return wert // (1024 * 1024)
    return 900


# Python, numpy, onnxruntime ohne Modell – und ein Zehntel Luft.
GRUNDLAST_MB = 60


class KeinPlatz(RuntimeError):
    """Gerade ist kein Speicher frei – später noch einmal (503)."""


class Verzoegert:
    """Ein Ding, das erst bei Bedarf geladen und im Leerlauf entladen wird.

    `mb`: gemessener Spitzenbedarf im Betrieb. `benutzen()` hält es fest,
    solange damit gerechnet wird; alles andere darf `platz_schaffen` entladen."""

    alle: list["Verzoegert"] = []
    # Ein Schloss für alle: Laden und Entladen geschehen nacheinander.
    _sperre = threading.Condition(threading.RLock())

    def __init__(self, name: str, laden: Callable[[], object], mb: int = 0):
        self.name = name
        self.mb = mb
        self._laden = laden
        self._ding: Optional[object] = None
        self._zuletzt = 0.0
        self._benutzt = 0
        Verzoegert.alle.append(self)

    def holen(self):
        with self._sperre:
            if self._ding is None:
                platz_schaffen(self.mb, self)
                self._ding = self._laden()
            self._zuletzt = time.monotonic()
            return self._ding

    @contextlib.contextmanager
    def benutzen(self):
        with self._sperre:
            ding = self.holen()
            self._benutzt += 1
        try:
            yield ding
        finally:
            del ding
            with self._sperre:
                self._benutzt -= 1
                self._zuletzt = time.monotonic()
                self._sperre.notify_all()

    def geladen(self) -> bool:
        return self._ding is not None

    def entladen(self) -> bool:
        with self._sperre:
            if self._ding is None or self._benutzt:
                return False
            self._ding = None
            return True

    def aufraeumen(self, jetzt: float) -> bool:
        with self._sperre:
            return jetzt - self._zuletzt > LEERLAUF_S and self.entladen()


def platz_schaffen(mb: int, wofuer: Optional[Verzoegert] = None, warten: float = 60.0) -> None:
    """Entlädt Unbenutztes (am längsten Ungenutztes zuerst), bis `mb` passen."""
    grenze = speicher_grenze_mb() * 0.9 - GRUNDLAST_MB
    ende = time.monotonic() + warten
    with Verzoegert._sperre:
        while True:
            geladen = [v for v in Verzoegert.alle if v.geladen() and v is not wofuer]
            if sum(v.mb for v in geladen) + mb <= grenze:
                return
            frei = sorted((v for v in geladen if not v._benutzt), key=lambda v: v._zuletzt)
            if frei:
                frei[0].entladen()
                gc.collect()
                speicher_zurueckgeben()
                continue
            if not geladen:
                return  # Mehr geht nicht – dann eben knapp.
            rest = ende - time.monotonic()
            if rest <= 0:
                raise KeinPlatz("Arbeitsspeicher gerade belegt")
            Verzoegert._sperre.wait(rest)


def herunterladen(url: str, ziel: Path, sha256: str) -> None:
    if geprueft(ziel, sha256):
        return
    with LADEN:
        if not geprueft(ziel, sha256):
            _herunterladen(url, ziel, sha256)


LADEN = threading.Lock()


def geprueft(ziel: Path, sha256: str) -> bool:
    """Liegt die Datei da und stimmt? Das Ergebnis merkt sich eine Datei
    daneben (Grösse, Zeit), sonst läse jedes Laden Hunderte MB von vorn."""
    try:
        st = ziel.stat()
    except OSError:
        return False
    merker = ziel.with_name(ziel.name + ".ok")
    soll = f"{sha256} {st.st_size} {st.st_mtime_ns}"
    with contextlib.suppress(OSError):
        if merker.read_text() == soll:
            return True
    if pruefsumme(ziel) != sha256:
        return False
    with contextlib.suppress(OSError):
        merker.write_text(soll)
    return True


def _herunterladen(url: str, ziel: Path, sha256: str) -> None:
    if not HERUNTERLADEN:
        raise RuntimeError(f"{ziel.name} fehlt und Herunterladen ist aus")
    ziel.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=ziel.parent, prefix=".laden-")
    h = hashlib.sha256()
    try:
        with os.fdopen(fd, "wb") as aus, urllib.request.urlopen(url, timeout=60) as ein:
            while True:
                stueck = ein.read(1 << 20)
                if not stueck:
                    break
                h.update(stueck)
                aus.write(stueck)
        if h.hexdigest() != sha256:
            raise RuntimeError(f"Prüfsumme von {ziel.name} stimmt nicht")
        os.replace(tmp, ziel)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def pruefsumme(pfad: Path) -> str:
    h = hashlib.sha256()
    with open(pfad, "rb") as ein:
        for stueck in iter(lambda: ein.read(1 << 20), b""):
            h.update(stueck)
    return h.hexdigest()


# ---- ONNX ohne die grossen Tabellen im Speicher
#
# onnxruntime kopiert alle Gewichte einer .onnx-Datei in den Speicher. Liegen
# sie „ausserhalb“ (external data), blendet es sie nur ein – vom Wörterbuch
# (256 000 Zeilen) sind dann bloss die benutzten Seiten belegt. `verschlanken`
# schreibt neben das Original eine kleine .onnx, deren grosse Gewichte auf ihre
# Stelle IM ORIGINAL zeigen: nichts wird umgerechnet, nichts verdoppelt.
# Gemessen: SigLIP-Textteil 340 -> 60 MB, MiniLM rund 90 MB weniger.


def _varint(b, i: int) -> tuple[int, int]:
    wert = schub = 0
    while True:
        x = b[i]
        i += 1
        wert |= (x & 127) << schub
        schub += 7
        if x < 128:
            return wert, i


def _als_varint(n: int) -> bytes:
    aus = bytearray()
    while n > 127:
        aus.append(n & 127 | 128)
        n >>= 7
    aus.append(n)
    return bytes(aus)


def _felder(b, i: int, ende: int):
    """Protobuf-Felder: (Nummer, Anfang, Inhaltsanfang, Ende)."""
    while i < ende:
        anfang = i
        schluessel, i = _varint(b, i)
        art = schluessel & 7
        if art == 2:
            laenge, i = _varint(b, i)
            bis = i + laenge
        elif art == 0:
            bis = _varint(b, i)[1]
        elif art in (1, 5):
            bis = i + (8 if art == 1 else 4)
        else:
            raise ValueError("unbekanntes Protobuf-Feld")
        yield schluessel >> 3, anfang, i, bis
        i = bis


def _feld(nr: int, daten: bytes) -> bytes:
    return _als_varint(nr << 3 | 2) + _als_varint(len(daten)) + daten


def verschlanken(quelle: Path, ab: int = 1 << 20) -> Path:
    """ModelProto.graph(7).initializer(5): raw_data(9) -> external_data(13)."""
    ziel = quelle.with_name(quelle.stem + ".schlank.onnx")
    if ziel.exists() and ziel.stat().st_mtime_ns >= quelle.stat().st_mtime_ns:
        return ziel
    with open(quelle, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as b:
        kopf, graph = bytearray(), bytearray()
        for nr, s, i, e in _felder(b, 0, len(b)):
            if nr != 7:
                kopf += b[s:e]
                continue
            for gnr, gs, gi, ge in _felder(b, i, e):
                if gnr != 5 or ge - gi < ab:
                    graph += b[gs:ge]
                    continue
                tensor = bytearray()
                for tnr, ts, ti, te in _felder(b, gi, ge):
                    if tnr != 9:
                        tensor += b[ts:te]
                        continue
                    for k, v in (("location", quelle.name), ("offset", ti), ("length", te - ti)):
                        tensor += _feld(13, _feld(1, k.encode()) + _feld(2, str(v).encode()))
                    tensor += _als_varint(14 << 3) + b"\x01"  # data_location = EXTERNAL
                graph += _feld(5, bytes(tensor))
    fd, tmp = tempfile.mkstemp(dir=ziel.parent, prefix=".schlank-")
    with os.fdopen(fd, "wb") as aus:
        aus.write(kopf + _feld(7, bytes(graph)))
    os.replace(tmp, ziel)
    return ziel


def sitzung(modell: Path, ohne: tuple[str, ...] = ()):
    """onnxruntime-Sitzung auf einem Kern, sparsam (ohne Arena, schlank).
    `ohne`: Optimierungen, die beim Laden dieses Modells zu viel brauchen."""
    import onnxruntime as ort

    optionen = ort.SessionOptions()
    optionen.intra_op_num_threads = THREADS
    optionen.inter_op_num_threads = 1
    # Ohne Arena gibt onnxruntime Speicher zwischen Aufrufen zurück
    # (gemessen: rund 150 MB weniger, kaum langsamer bei kurzen Texten).
    optionen.enable_cpu_mem_arena = False
    try:
        return ort.InferenceSession(
            str(verschlanken(modell)),
            optionen,
            providers=["CPUExecutionProvider"],
            disabled_optimizers=list(ohne) or None,
        )
    except Exception as fehler:  # noqa: BLE001 – dann mit mehr Speicher
        print("Schlankes Modell geht nicht:", modell.name, str(fehler)[:200], flush=True)
        return ort.InferenceSession(
            str(modell),
            optionen,
            providers=["CPUExecutionProvider"],
            disabled_optimizers=list(ohne) or None,
        )


class TextModell:
    def __init__(self) -> None:
        import numpy as np
        from tokenizers import Tokenizer

        ordner = MODELLE / TEXT_MODELL["kurz"]
        dateien = dict(TEXT_MODELL["dateien"])
        if os.uname().machine in ("aarch64", "arm64"):
            dateien["model.onnx"] = TEXT_MODELL["arm64"]
        for name, (pfad, sha) in dateien.items():
            herunterladen(TEXT_MODELL["basis"] + pfad, ordner / name, sha)
        self.np = np
        self.sitzung = sitzung(ordner / "model.onnx")
        self.eingaben = {e.name for e in self.sitzung.get_inputs()}
        self.tok = Tokenizer.from_file(str(ordner / "tokenizer.json"))
        self.tok.enable_truncation(max_length=256)
        self.tok.enable_padding()

    def einbetten(self, texte: list[str]) -> list[list[float]]:
        np = self.np
        aus: list[list[float]] = []
        for i in range(0, len(texte), 2):
            teil = self.tok.encode_batch(texte[i : i + 2])
            ids = np.array([t.ids for t in teil], dtype=np.int64)
            maske = np.array([t.attention_mask for t in teil], dtype=np.int64)
            feed = {"input_ids": ids, "attention_mask": maske}
            if "token_type_ids" in self.eingaben:
                feed["token_type_ids"] = np.zeros_like(ids)
            letzte = self.sitzung.run(None, feed)[0]
            # Mittelwert über die echten Token, dann auf Länge 1.
            m = maske[..., None].astype(np.float32)
            mittel = (letzte * m).sum(axis=1) / np.clip(m.sum(axis=1), 1e-9, None)
            mittel /= np.clip(np.linalg.norm(mittel, axis=1, keepdims=True), 1e-9, None)
            aus.extend(mittel.astype(np.float32).tolist())
        return aus


# Geladen rund 270 MB, bei vollen Stapeln (2 lange Stücke) kurz mehr.
text_modell = Verzoegert(TEXT_MODELL["name"], TextModell, mb=320)


# ---- Bilder: SigLIP 2, Bild- und Textteil unabhängig


def bild_dateien(teil: str) -> Path:
    ordner = MODELLE / BILD_MODELL["kurz"]
    for name, (url, sha) in BILD_MODELL[teil].items():
        herunterladen(url, ordner / name, sha)
    return ordner


def bild_text_da() -> bool:
    ordner = MODELLE / BILD_MODELL["kurz"]
    return all((ordner / name).exists() for name in BILD_MODELL["text"])


class BildModell:
    KANTE = 224

    def __init__(self) -> None:
        import cv2
        import numpy as np

        self.cv2, self.np = cv2, np
        self.sitzung = sitzung(bild_dateien("bild") / "bild.onnx")

    def einbetten(self, bild) -> list[float]:
        """BGR-Pixel -> Vektor (Länge 1). Gestaucht statt beschnitten, wie
        das Modell es gelernt hat."""
        cv2, np = self.cv2, self.np
        if bild.shape[:2] != (self.KANTE, self.KANTE):
            bild = cv2.resize(bild, (self.KANTE, self.KANTE), interpolation=cv2.INTER_AREA)
        x = bild[..., ::-1].astype(np.float32) / 127.5 - 1.0
        v = self.sitzung.run(["pooler_output"], {"pixel_values": x.transpose(2, 0, 1)[None]})[0][0]
        return (v / max(float(np.linalg.norm(v)), 1e-9)).astype(np.float32).tolist()


# Ausschnitte. Ein 224er-Bild zeigt vom roten T-Shirt im Hintergrund kaum
# etwas; neun halb überlappende Ausschnitte (halbe Kante) zeigen es doppelt so
# gross. Ganzes und bester Ausschnitt gemittelt: mAP 0,70 -> 0,73, kleine Dinge
# 0,43 -> 0,46 (300 Fotos mit 80 Wörtern). Die Reihenfolge steht fest – API
# (`services::inhalt::stelle`) und Geräte (`geheimIndex`) rechnen mit ihr.
def raster(anteil: float, je: int) -> list[tuple[float, float, float, float]]:
    schritt = (1 - anteil) / (je - 1)
    return [(x * schritt, y * schritt, anteil, anteil) for y in range(je) for x in range(je)]


HAELFTEN = raster(1 / 2, 3)
DRITTEL = raster(1 / 3, 5)


def zuschneiden(bild, kasten):
    h, w = bild.shape[:2]
    x, y, b, t = kasten
    x0, y0 = min(int(x * w), w - 1), min(int(y * h), h - 1)
    return bild[y0 : max(y0 + 1, int((y + t) * h)), x0 : max(x0 + 1, int((x + b) * w))]


class BildTextModell:
    """Suchtext -> Vektor für den Vergleich mit Bildern.

    Gefragt wird zweimal, mit dem blossen Wort und mit „ein foto von …“; das
    Mittel trifft besser (gemessen an 300 Fotos mit 80 deutschen Wörtern: mAP
    0,68 -> 0,70, kleine Dinge 0,41 -> 0,43).

    Abgezogen wird die Hälfte des Vektors von „ein foto“: So zählt, was ein
    Bild MEHR zum Suchwort passt als zu irgendeinem Foto (gemessen mAP 0,74
    -> 0,76, und eine feste Schwelle taugt für alle Wörter). Der Vektor hat
    deshalb nicht die Länge 1. Die Schwelle steht in der API
    (`vektoren::SCHWELLE_BILD`)."""

    def __init__(self) -> None:
        import numpy as np
        from sentencepiece import SentencePieceProcessor

        self.np = np
        ordner = bild_dateien("text")
        self.tok = SentencePieceProcessor(model_file=str(ordner / "tokenizer.model"))
        self.sitzung = sitzung(ordner / "text.onnx")
        self.allgemein = self._roh("ein foto") * 0.5

    def _roh(self, text: str):
        np = self.np
        # Kleingeschrieben, Endezeichen (1), auf 64 aufgefüllt – so gelernt.
        ids = self.tok.encode(text.lower())[:63] + [1]
        feed = {"input_ids": np.array([ids + [0] * (64 - len(ids))], dtype=np.int64)}
        v = self.sitzung.run(["pooler_output"], feed)[0][0].astype(np.float32)
        return v / max(float(np.linalg.norm(v)), 1e-9)

    def einbetten(self, texte: list[str]) -> list[list[float]]:
        return [
            ((self._roh(t) + self._roh(f"ein foto von {t}")) / 2 - self.allgemein).tolist()
            for t in texte
        ]


bild_modell = Verzoegert(BILD_MODELL["name"], BildModell, mb=130)
bild_text_modell = Verzoegert(BILD_MODELL["name"] + ", Suchtexte", BildTextModell, mb=160)


class Staedte:
    """Offline-Ortssuche: GeoNames `cities15000` (CC BY 4.0) in einem Raster."""

    def __init__(self) -> None:
        self.raster: dict[tuple[int, int], list[tuple[float, float, str, str, list[str]]]] = {}
        with open(STAEDTE, encoding="utf-8") as ein:
            for zeile in ein:
                f = zeile.rstrip("\n").split("\t")
                if len(f) < 9:
                    continue
                try:
                    lat, lon = float(f[4]), float(f[5])
                except ValueError:
                    continue
                # Name, ASCII-Name und die lateinisch geschriebenen Varianten
                # (darunter die deutschen: „München“ zu „Munich“) – nur
                # einzelne Wörter, sonst wird die Liste lang und unscharf.
                namen = [f[1], f[2]] + [n for n in f[3].split(",") if n and " " not in n]
                woerter = list(dict.fromkeys(
                    [suchform(f[1]), suchform(f[2])]
                    + sorted({suchform(n) for n in namen if lateinisch(n) and len(n) <= 30})
                ))
                woerter = [w for w in woerter if w][:40]
                self.raster.setdefault((int(lat), int(lon)), []).append((lat, lon, f[1], f[8], woerter))

    def naechste(self, lat: float, lon: float) -> Optional[dict]:
        beste = None
        for dlat in (-1, 0, 1):
            for dlon in (-1, 0, 1):
                for s in self.raster.get((int(lat) + dlat, int(lon) + dlon), []):
                    d = entfernung_km(lat, lon, s[0], s[1])
                    if beste is None or d < beste[0]:
                        beste = (d, s)
        # Mehr als 50 km vom nächsten Ort: keine Angabe statt einer falschen.
        if beste is None or beste[0] > 50:
            return None
        _, s = beste
        return {"name": s[2], "land": s[3], "woerter": s[4], "km": round(beste[0], 1)}


staedte = Verzoegert("GeoNames-Städte", Staedte, mb=30)


def woerterbuch(yml: Path) -> list[str]:
    """`character_dict` aus Paddles inference.yml – ohne YAML-Bibliothek."""
    zeichen: list[str] = []
    drin = False
    for zeile in yml.read_text(encoding="utf-8").splitlines():
        if zeile.strip() == "character_dict:":
            drin = True
            continue
        if drin:
            if not zeile.startswith("  - "):
                break
            wert = zeile[4:]
            if len(wert) >= 2 and wert[0] == wert[-1] == "'":
                wert = wert[1:-1].replace("''", "'")
            elif len(wert) >= 2 and wert[0] == wert[-1] == '"':
                wert = json.loads(wert)
            zeichen.append(wert)
    if not zeichen:
        raise RuntimeError("Wörterbuch der Texterkennung leer")
    return zeichen


class OcrModell:
    """PP-OCRv6: Zeilen finden (DB-Verfahren), dann jede Zeile lesen (CTC).

    Rund 30 MB Modelle; Bilder werden auf höchstens KANTE Pixel verkleinert
    und in Streifen erkannt, damit der Speicher je Seite begrenzt bleibt."""

    KANTE = 1600
    STREIFEN = 384

    def __init__(self) -> None:
        import cv2
        import numpy as np
        import onnxruntime as ort

        ordner = MODELLE / OCR_MODELL["kurz"]
        for name, (url, sha) in OCR_MODELL["dateien"].items():
            herunterladen(url, ordner / name, sha)
        optionen = ort.SessionOptions()
        optionen.intra_op_num_threads = THREADS
        optionen.inter_op_num_threads = 1
        optionen.enable_cpu_mem_arena = False
        self.cv2, self.np = cv2, np
        self.det = ort.InferenceSession(
            str(ordner / "det.onnx"), optionen, providers=["CPUExecutionProvider"]
        )
        self.rec = ort.InferenceSession(
            str(ordner / "rec.onnx"), optionen, providers=["CPUExecutionProvider"]
        )
        # 0 = „leer“ (CTC), am Ende das Leerzeichen – wie bei Paddle.
        self.zeichen = ["", *woerterbuch(ordner / "rec.yml"), " "]

    def zeilen_finden(self, bild, kante: int = KANTE) -> list:
        cv2, np = self.cv2, self.np
        h, w = bild.shape[:2]
        f = min(1.0, kante / max(h, w))
        nh, nw = max(32, round(h * f / 32) * 32), max(32, round(w * f / 32) * 32)
        x = cv2.resize(bild, (nw, nh)).astype(np.float32) / 255.0
        x = (x - (0.485, 0.456, 0.406)) / (0.229, 0.224, 0.225)
        x = x.transpose(2, 0, 1)[None].astype(np.float32)
        # In Streifen mit Überlappung: Der Speicher hängt an der Fläche je
        # Lauf (gemessen: ganze Seite ~+400 MB, Streifen ~+100 MB).
        karte = np.zeros((nh, nw), np.float32)
        for y in range(0, nh, self.STREIFEN - 64):
            y1 = min(nh, y + self.STREIFEN)
            teil = self.det.run(None, {"x": np.ascontiguousarray(x[:, :, y:y1])})[0][0, 0]
            karte[y:y1] = np.maximum(karte[y:y1], teil)
            if y1 == nh:
                break
        maske = (karte > 0.2).astype(np.uint8)
        konturen, _ = cv2.findContours(maske, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        kasten = []
        sx, sy = w / nw, h / nh
        for k in konturen[:3000]:
            (cx, cy), (kw, kh), winkel = cv2.minAreaRect(k)
            if min(kw, kh) < 3:
                continue
            x0, y0, bw, bh = cv2.boundingRect(k)
            teil = np.zeros((bh, bw), np.uint8)
            cv2.fillPoly(teil, [k - (x0, y0)], 1)
            if cv2.mean(karte[y0 : y0 + bh, x0 : x0 + bw], teil)[0] < 0.45:
                continue
            # Ausdehnen wie Paddles „unclip“ (für ein Rechteck genau).
            d = kw * kh * 1.4 / (2 * (kw + kh))
            punkte = cv2.boxPoints(((cx, cy), (kw + 2 * d, kh + 2 * d), winkel))
            punkte[:, 0] = np.clip(punkte[:, 0] * sx, 0, w - 1)
            punkte[:, 1] = np.clip(punkte[:, 1] * sy, 0, h - 1)
            kasten.append(punkte)
        return kasten

    def ausschneiden(self, bild, punkte):
        cv2, np = self.cv2, self.np
        # Reihenfolge: oben links, oben rechts, unten rechts, unten links.
        s, d = punkte.sum(axis=1), np.diff(punkte, axis=1).ravel()
        p = np.array(
            [punkte[s.argmin()], punkte[d.argmin()], punkte[s.argmax()], punkte[d.argmax()]],
            np.float32,
        )
        bw = int(max(np.linalg.norm(p[0] - p[1]), np.linalg.norm(p[2] - p[3])))
        bh = int(max(np.linalg.norm(p[0] - p[3]), np.linalg.norm(p[1] - p[2])))
        if bw < 2 or bh < 2:
            return None
        ziel = np.array([[0, 0], [bw, 0], [bw, bh], [0, bh]], np.float32)
        teil = cv2.warpPerspective(
            bild, cv2.getPerspectiveTransform(p, ziel), (bw, bh), borderMode=cv2.BORDER_REPLICATE
        )
        if bh / bw >= 1.5:
            teil = np.rot90(teil)
        return teil

    def lesen(self, teile: list) -> list[tuple[str, float]]:
        cv2, np = self.cv2, self.np
        aus: list[tuple[str, float]] = [("", 0.0)] * len(teile)
        folge = sorted(range(len(teile)), key=lambda i: teile[i].shape[1] / teile[i].shape[0])
        # Je Zeile einzeln: Im Stapel wächst der Speicher stark (gemessen bei
        # sechs Zeilen ~+400 MB statt ~+60 MB), schneller wird es kaum.
        for b in range(0, len(folge), REC_STAPEL):
            gruppe = folge[b : b + REC_STAPEL]
            breiten = [
                min(3200, max(8, round(48 * teile[i].shape[1] / teile[i].shape[0]))) for i in gruppe
            ]
            breit = max(320, max(breiten))
            x = np.zeros((len(gruppe), 3, 48, breit), np.float32)
            for j, i in enumerate(gruppe):
                z = cv2.resize(teile[i], (breiten[j], 48)).astype(np.float32)
                x[j, :, :, : breiten[j]] = ((z / 255.0 - 0.5) / 0.5).transpose(2, 0, 1)
            wahrsch = self.rec.run(None, {"x": x})[0]
            for j, i in enumerate(gruppe):
                idx, p = wahrsch[j].argmax(axis=1), wahrsch[j].max(axis=1)
                behalten = (idx != 0) & np.concatenate(([True], idx[1:] != idx[:-1]))
                text = "".join(self.zeichen[k] for k in idx[behalten] if k < len(self.zeichen))
                aus[i] = (text.strip(), float(p[behalten].mean()) if behalten.any() else 0.0)
        return aus

    def hochkant(self, kasten: list) -> bool:
        """Laufen die Zeilen von oben nach unten? Dann liegt die Seite quer."""
        np = self.np
        summe = [0.0, 0.0]
        for p in kasten:
            a, b = sorted((p[1] - p[0], p[2] - p[1]), key=lambda v: float(np.hypot(*v)))
            lang = float(np.hypot(*b))
            if lang >= 1.5 * float(np.hypot(*a)):
                summe[int(abs(b[1]) > abs(b[0]))] += lang
        return summe[1] > 1.5 * summe[0]

    def lesungen(self, bild) -> tuple[list[tuple], list[tuple], int]:
        """Aufgerichtet gelesen -> (Textstücke, zweite Lesung, Vierteldrehungen
        gegen den Uhrzeiger, die das Bild aufrichten).

        Quer Liegendes verschmilzt sonst Zeilen. Die zweite Lesung, nur bei
        Unsicherem, sieht das Bild kleiner: Grosse Handschrift liest PP-OCR
        so besser („Dusseldorf“ statt „Dasnldonf“)."""
        np = self.np

        def gedreht(k: int):
            return np.ascontiguousarray(np.rot90(bild, k)) if k else bild

        kasten = self.zeilen_finden(bild)
        k = int(self.hochkant(kasten))
        gerade = gedreht(k)
        erste = self.gelesen(gerade, None if k else kasten)
        text, sicher = self.zusammensetzen(erste)
        if len(text) >= 8 and sicher < (0.9 if k else FOTO_SICHER):
            andere = self.gelesen(gedreht(k + 2))
            if self.zusammensetzen(andere)[1] > sicher + 0.05:
                k, erste = k + 2, andere
                gerade = gedreht(k)
        zweite = []
        if max(bild.shape[:2]) > KANTE_KLEIN and any(s[6] is not None and len(s[4]) > 2 for s in erste):
            zweite = self.gelesen(gerade, self.zeilen_finden(gerade, KANTE_KLEIN))
        return erste, zweite, k

    def gelesen(self, bild, kasten: Optional[list] = None) -> list[tuple]:
        """BGR-Bild -> Textstücke (oben, unten, links, rechts, Text, Sicherheit,
        Ausschnitt – nur bei unsicheren, für `nachlesen`)."""
        if kasten is None:
            kasten = self.zeilen_finden(bild)
        paare = [(k, t) for k in kasten if (t := self.ausschneiden(bild, k)) is not None]
        if not paare:
            return []
        stuecke = []
        for (k, teil), (text, sicher) in zip(paare, self.lesen([t for _, t in paare])):
            # Höher als breit ist keine Zeile, sondern ein Zeichen oder Muster.
            offen = HANDSCHRIFT and sicher < HAND_AB and teil.shape[1] >= 1.5 * teil.shape[0]
            if text or offen:
                (x0, y0), (x1, y1) = k.min(axis=0), k.max(axis=0)
                stuecke.append(
                    (float(y0), float(y1), float(x0), float(x1), text, sicher,
                     teil.copy() if offen else None)
                )
        return stuecke

    @staticmethod
    def zusammensetzen(stuecke: list[tuple]) -> tuple[str, float]:
        """Textstücke -> (Text in Lesereihenfolge, Sicherheit 0..1)."""
        # Zeilen bilden: Kästen, die sich senkrecht zur Hälfte überdecken.
        stuecke = sorted((s for s in stuecke if s[4]), key=lambda s: (s[0] + s[1]) / 2)
        zeilen: list[list[tuple]] = []
        for s in stuecke:
            if zeilen:
                z = zeilen[-1][-1]
                if min(z[1], s[1]) - max(z[0], s[0]) > 0.5 * min(z[1] - z[0], s[1] - s[0]):
                    zeilen[-1].append(s)
                    continue
            zeilen.append([s])
        text = "\n".join(" ".join(s[4] for s in sorted(z, key=lambda s: s[2])) for z in zeilen)
        laenge = sum(len(s[4]) for s in stuecke)
        sicher = sum(len(s[4]) * s[5] for s in stuecke) / laenge if laenge else 0.0
        return text, sicher


ocr_modell = Verzoegert(OCR_MODELL["name"], OcrModell, mb=330)


def _handschrift() -> handschrift.Leser:
    return handschrift.Leser(modell_dateien(handschrift.MODELL), THREADS)


hand_modell = Verzoegert(handschrift.MODELL["name"], _handschrift, mb=510)


def handschrift_da() -> bool:
    """Liegt das Modell geprüft da? Bis dahin läuft alles wie ohne; die API
    legt Älteres noch einmal vor, sobald sie hier ein Ja sieht."""
    ordner = MODELLE / handschrift.MODELL["kurz"]
    return HANDSCHRIFT and all(
        (ordner / name).exists() and geprueft(ordner / name, sha)
        for name, (_, sha) in handschrift.MODELL["dateien"].items()
    )


def hand_urteil(gedruckt: str, text: str, sicher: float, vorher: float = 0.9) -> str:
    """Was von einer Zeile gilt: der Text als Handschrift, der bisherige oder
    beide. Gemessen an 189 Schildern, Trikots und Mustern in Fotos: Erfundenes
    ähnelt nie dem, was PP-OCR sah, oder ist unsicher oder kurz.

    War sich PP-OCR selbst unsicher (`vorher`), kommen ähnliche Wörter als
    zweite Lesart dazu: Für die Suche genügt es, wenn eine stimmt."""
    if len(text) < 5:
        return gedruckt
    gleich = difflib.SequenceMatcher(None, gedruckt.lower(), text.lower(), autojunk=False).ratio()
    if vorher >= 0.95 and gleich < 0.6:
        return gedruckt
    if (sicher >= 0.9 and gleich >= 0.45) or (sicher >= 0.95 and len(text) >= 15):
        return text
    if sicher >= 0.8 and gleich >= 0.6 and text != gedruckt:
        return f"{gedruckt} {text}"
    if sicher >= 0.65 and vorher < 0.9:
        da = [w for w in suchform(gedruckt).split() if len(w) >= 4]
        dazu = [
            w
            for w in text.split()
            if len(f := suchform(w)) >= 5
            and any(0.5 <= difflib.SequenceMatcher(None, d, f, autojunk=False).ratio() < 1 for d in da)
        ]
        return " ".join([gedruckt, *dazu])
    return gedruckt


def nachlesen(stuecke: list[tuple], bis: float) -> list[tuple]:
    """Unsichere Zeilen noch einmal, als Handschrift – bis zur Uhrzeit `bis`
    (time.monotonic). Erst nach dem Freigeben von PP-OCR aufrufen: Beide
    zusammen passen nicht in den Speicher des Containers."""
    if not any(s[6] is not None for s in stuecke) or time.monotonic() > bis or not handschrift_da():
        return stuecke
    aus = []
    with hand_modell.benutzen() as leser:
        for s in stuecke:
            if s[6] is not None and time.monotonic() < bis:
                text, sicher = leser.zeile(s[6])
                gilt = hand_urteil(s[4], text, sicher, s[5])
                s = (*s[:4], gilt, max(sicher, s[5]) if gilt == text else s[5], None)
            aus.append(s)
    return aus


def zurueckgedreht(kasten: tuple, k: int, w: int, h: int) -> tuple:
    """Kasten im aufgerichteten Bild -> im Original (`w` × `h`)."""
    x0, y0, x1, y1 = kasten
    if k % 4 == 1:
        return w - y1, x0, w - y0, x1
    if k % 4 == 2:
        return w - x1, h - y1, w - x0, h - y0
    if k % 4 == 3:
        return y0, h - x1, y1, h - x0
    return kasten


def beide_lesungen(erste: list[tuple], zweite: list[tuple], bis: float) -> tuple[str, float]:
    """Die sicherere Lesung ganz, aus der anderen nur, was darin fehlt."""
    fertig = [OcrModell.zusammensetzen(nachlesen(x, bis)) for x in (erste, zweite) if x]
    if not fertig:
        return "", 0.0
    fertig.sort(key=lambda f: -f[1])
    text, sicher = fertig[0]
    if len(fertig) > 1 and fertig[1][1] >= OCR_SICHER:
        text = f"{text}\n{neue_zeilen(fertig[1][0], text)}".rstrip()
    return text, sicher


def ocr(bild, bis: Optional[float] = None) -> dict:
    """Text in einem Bild (numpy: Graustufen h×w[×1] oder BGR h×w×3).

    Der eine Einstieg für gescannte PDF-Seiten und (Stufe 2) Fotos:
    PP-OCRv6 zuerst; bringt das nichts oder ist es unsicher, zusätzlich
    Tesseract, das längere Ergebnis zählt. -> {"text", "sicherheit", "werkzeug"}"""
    import numpy as np

    bild = np.ascontiguousarray(bild)
    grau = bild if bild.ndim == 2 or bild.shape[2] == 1 else None
    text, sicher, werkzeug = "", 0.0, ""
    try:
        with ocr_modell.benutzen() as modell:
            cv2 = modell.cv2
            farbig = bild if grau is None else cv2.cvtColor(grau.reshape(grau.shape[:2]), cv2.COLOR_GRAY2BGR)
            erste, zweite, _ = modell.lesungen(farbig)
        try:
            text, sicher = beide_lesungen(erste, zweite, bis or time.monotonic() + HAND_SEKUNDEN)
        except Exception as fehler:  # noqa: BLE001 – dann ohne Handschrift
            print("Handschrift nicht lesbar:", str(fehler)[:200], flush=True)
            text, sicher = OcrModell.zusammensetzen(erste)
        werkzeug = "pp-ocr"
    except Exception as fehler:  # noqa: BLE001 – dann eben Tesseract
        print("OCR (PP-OCR) fehlgeschlagen:", str(fehler)[:200], flush=True)
    if (len(text.strip()) < 20 or sicher < OCR_SICHER) and shutil.which("tesseract"):
        if grau is None:
            grau = (bild[..., :3] @ np.array([0.114, 0.587, 0.299])).astype(np.uint8)
        ersatz = tesseract(grau)
        if len(ersatz.strip()) > len(text.strip()):
            text, sicher, werkzeug = ersatz, 0.0, "tesseract"
    speicher_zurueckgeben()
    return {"text": text, "sicherheit": round(sicher, 3), "werkzeug": werkzeug}


def foto_text(bild, bis: float = 0.0) -> str:
    """Text in einem Foto. Die meisten haben keinen: Eine Vorprüfung im
    Kleinen (~0,2 s) entscheidet, ob überhaupt gelesen wird; Tesseract springt
    hier nicht ein (es sähe in Laub und Fliesen Buchstaben)."""
    with ocr_modell.benutzen() as modell:
        if not modell.zeilen_finden(bild, 736):
            return ""
        erste, zweite, _ = modell.lesungen(bild)
    text, sicher = beide_lesungen(erste, zweite, bis or time.monotonic() + HAND_SEKUNDEN / 4)
    if sicher < FOTO_SICHER or sum(z.isalnum() for z in text) < 3:
        return ""
    return text[:20_000]


def foto(pfad: str) -> dict:
    bild = bild_lesen(pfad)
    with bild_modell.benutzen() as modell:
        vektor = modell.einbetten(bild)
        teile = [modell.einbetten(zuschneiden(bild, k)) for k in HAELFTEN]
    text, hand = "", handschrift_da()
    try:
        text = foto_text(bild)
    except KeinPlatz:
        raise
    except Exception as fehler:  # noqa: BLE001 – dann ohne Text
        print("Text im Foto nicht lesbar:", str(fehler)[:200], flush=True)
    speicher_zurueckgeben()
    return {
        "modell": BILD_MODELL["name"],
        "dim": BILD_MODELL["dim"],
        "vektor": vektor,
        "ausschnitte": teile,
        "text": text,
        "handschrift": hand,
    }


def wo_im_bild(bild, frage, bekannt: Optional[list] = None) -> dict:
    """Welcher Teil des Bildes am besten zum Suchvektor passt.

    Erst die Hälften, dann die Drittel in den zwei besten (rund fünf).
    `bekannt`: die Werte des Ganzen und der neun Hälften, wenn die API sie
    aus dem Index hat – das spart zehn von fünfzehn Läufen. Gemessen: Bei gefundenen Bildern berührt der Kasten in 94 % das
    Gesuchte. Passt das Ganze ebenso gut (ein Strand), gilt das Ganze."""
    import numpy as np

    f = np.asarray(frage, np.float32)
    with bild_modell.benutzen() as modell:

        def wert(kasten) -> float:
            return float(np.dot(modell.einbetten(zuschneiden(bild, kasten)), f))

        ganz, *halbe = bekannt or [wert((0.0, 0.0, 1.0, 1.0)), *map(wert, HAELFTEN)]
        werte = sorted(zip(halbe, HAELFTEN), reverse=True)
        feine = [
            k
            for k in DRITTEL
            if any(
                -0.01 <= k[0] - h[0] <= 1 / 6 + 0.01 and -0.01 <= k[1] - h[1] <= 1 / 6 + 0.01
                for _, h in werte[:2]
            )
        ]
        # Bei fast gleichem Wert der kleinere: Er sagt mehr.
        bester, kasten = max([*werte, *((wert(k) + 0.005, k) for k in feine)])
    return {
        "kasten": [round(z, 4) for z in kasten],
        "wert": round(bester, 4),
        "ganz": ganz >= bester - 0.01,
    }


def wo(
    adresse: str, mime: str, ms: Optional[int], frage: list, bekannt: Optional[list], text: bool
) -> dict:
    """Für jemanden, der den Treffer gerade ansieht: wo im Foto bzw. im
    Videobild an `ms`; mit `text` auch die gelesenen Zeilen und ihre Lage."""
    if ms is not None:
        try:
            with ffmpeg_platz.benutzen():
                bild = video_stelle(adresse, mime, ms)
        finally:
            ffmpeg_platz.entladen()
        if bild is None:
            raise NichtLesbar("keine Stelle im Video")
    else:
        with tempfile.NamedTemporaryFile(prefix="wo-") as datei:
            # Zurück zur API, nie über einen Proxy.
            offen = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with offen.open(adresse, timeout=60) as quelle:
                shutil.copyfileobj(quelle, datei)
            datei.flush()
            bild = bild_lesen(datei.name)
    aus: dict = wo_im_bild(bild, frage, bekannt) if frage else {"kasten": None, "ganz": False}
    aus["zeilen"] = []
    if text:
        h, w = bild.shape[:2]
        with ocr_modell.benutzen() as modell:
            erste, zweite, k = modell.lesungen(bild)
        # Hier wartet jemand: nur kurz.
        bis = time.monotonic() + 8
        for y0, y1, x0, x1, zeile, *_ in nachlesen(erste, bis) + nachlesen(zweite, bis):
            if zeile:
                x0, y0, x1, y1 = zurueckgedreht((x0, y0, x1, y1), k, w, h)
                kasten = [x0 / w, y0 / h, (x1 - x0) / w, (y1 - y0) / h]
                aus["zeilen"].append({"text": zeile, "kasten": [round(float(z), 4) for z in kasten]})
    speicher_zurueckgeben()
    return aus


# ---------------------------------------------------------------- Videos
#
# ffmpeg läuft als eigener Prozess und liest per HTTP-Range nur, was es
# braucht: die Inhaltsliste und die Schlüsselbilder (`-discard nokey`, bei
# langen Videos nur die Stellen im Raster). Heraus kommen fertige kleine
# Bilder über eine Leitung – nichts landet auf der Platte.

# Nur diese Behälter, fest vorgegeben: Mit freier Erkennung könnte eine als
# Video verkleidete Abspielliste ffmpeg zu fremden Adressen schicken.
VIDEO_FORMAT = {
    "video/mp4": "mov",
    "video/quicktime": "mov",
    "video/x-m4v": "mov",
    "video/3gpp": "mov",
    "video/3gpp2": "mov",
    "video/webm": "matroska",
    "video/x-matroska": "matroska",
    "video/x-msvideo": "avi",
    "video/avi": "avi",
    "video/mpeg": "mpeg",
    "video/mp2t": "mpegts",
}
# ffmpeg bei 4K-Material auf einem Kern (gemessen, siehe DEPLOYMENT.md).
# Kein Modell, nur ein Platzhalter: So lange ffmpeg läuft, ist das vergeben.
ffmpeg_platz = Verzoegert("ffmpeg", object, mb=330)
# So viele Bilder höchstens je Abschnitt.
JE_ABSCHNITT = 20
# Mittlerer Unterschied (0..255), ab dem ein Bild als neue Szene zählt.
SZENE = 7.0


class NichtLesbar(ValueError):
    """Diese Art kann der Dienst nicht – kein Fehler (415)."""


def _ffmpeg(befehl: list[str], frist: float) -> tuple[bytes, str]:
    # Ohne Umgebung: kein Proxy, keine Überraschungen.
    try:
        fertig = subprocess.run(
            ["nice", "-n", "5", *befehl],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=frist,
            env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},
        )
    except subprocess.TimeoutExpired as fehler:
        raise RuntimeError("ffmpeg brauchte zu lange") from fehler
    text = fertig.stderr.decode("utf-8", errors="replace")
    if fertig.returncode != 0 and not fertig.stdout:
        raise ValueError("Datei nicht lesbar: " + text.strip()[-400:])
    return fertig.stdout, text


def _quelle(adresse: str, mime: str) -> list[str]:
    return [
        "-protocol_whitelist", "http,tcp",
        "-rw_timeout", "60000000",
        "-f", VIDEO_FORMAT[mime],
        "-i", adresse,
    ]  # fmt: skip


def video_info(adresse: str, mime: str) -> dict:
    roh, _ = _ffmpeg(
        ["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams",
         *_quelle(adresse, mime)],
        120,
    )  # fmt: skip
    daten = json.loads(roh or b"{}")
    bilder = [s for s in daten.get("streams", []) if s.get("codec_type") == "video"]
    if not bilder:
        raise NichtLesbar("keine Bildspur")
    form = daten.get("format", {})
    try:
        dauer = max(0, int(float(form.get("duration") or 0) * 1000))
    except ValueError:
        dauer = 0
    ort = ort_aus_tags({k.lower(): str(v) for k, v in form.get("tags", {}).items()})
    return {"dauerMs": dauer, "lat": ort and ort[0], "lon": ort and ort[1]}


def ort_aus_tags(tags: dict[str, str]) -> Optional[tuple[float, float]]:
    """GPS aus MP4/MOV: ISO 6709, etwa „+48.1370+011.5750+520/“."""
    for name in ("com.apple.quicktime.location.iso6709", "location", "location-eng"):
        m = re.match(r"([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)", tags.get(name, ""))
        if m:
            lat, lon = float(m[1]), float(m[2])
            if abs(lat) <= 90 and abs(lon) <= 180 and (lat, lon) != (0.0, 0.0):
                return lat, lon
    return None


def _bilder(
    vorweg: list[str], quelle: list[str], wahl: str, frist: float, eins: bool = False
) -> list[tuple[float, object]]:
    """ffmpeg laufen lassen -> [(Zeitstempel in s, 224×224-BGR)]."""
    import numpy as np

    k = BildModell.KANTE
    roh, meldungen = _ffmpeg(
        ["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-threads", "1", *vorweg, *quelle,
         "-map", "0:v:0", "-an", "-sn", "-dn",
         "-vf", f"{wahl}scale={k}:{k}:flags=area,format=bgr24,showinfo",
         # Nach dem ersten Bild aufhören, sonst liest ffmpeg bis ans Ende.
         *(["-frames:v", "1"] if eins else []),
         "-fps_mode", "passthrough", "-threads", "1", "-f", "rawvideo", "pipe:1"],
        frist,
    )  # fmt: skip
    zeiten = [float(t) for t in re.findall(r"pts_time:\s*(-?[\d.]+)", meldungen)]
    bilder = np.frombuffer(roh[: len(roh) // (k * k * 3) * (k * k * 3)], np.uint8).reshape(-1, k, k, 3)
    return list(zip(zeiten, bilder))


def video_auswahl(bilder: list[tuple[int, object]], hoechstens: int) -> list[tuple[int, object]]:
    """Fast gleiche Bilder hintereinander weglassen; sind es noch zu viele,
    die mit dem grössten Wechsel davor behalten (Szenenanfänge)."""
    import cv2
    import numpy as np

    behalten: list[tuple[float, int, object]] = []
    letztes = None
    for ms, bild in bilder:
        klein = cv2.resize(bild, (32, 32), interpolation=cv2.INTER_AREA).astype(np.int16)
        wechsel = 255.0 if letztes is None else float(np.abs(klein - letztes).mean())
        if wechsel >= SZENE:
            behalten.append((wechsel, ms, bild))
            letztes = klein
    behalten = sorted(behalten, key=lambda b: -b[0])[:hoechstens]
    return sorted(((ms, bild) for _, ms, bild in behalten), key=lambda b: b[0])


def video_bilder(
    adresse: str, mime: str, von: int, bis: int, schritt: int, sparsam: bool = False
) -> list[tuple[int, object]]:
    """`sparsam` (Datei auf der Storage Box): springen statt durchlesen."""
    quelle = _quelle(adresse, mime)
    s = schritt / 1000
    nur_schluessel = ["-discard", "nokey", "-skip_frame", "nokey"]
    roh: dict[int, object] = {}
    if sparsam or schritt > 10_000:
        # Lang: nur die Stellen im Raster, je ein Schlüsselbild davor.
        for t in range(von, bis, schritt):
            try:
                teil = _bilder(
                    ["-ss", f"{t / 1000:.3f}", "-noaccurate_seek", "-copyts", *nur_schluessel],
                    quelle,
                    "",
                    90,
                    eins=True,
                )
            except (ValueError, RuntimeError) as fehler:
                print("Videostelle übersprungen:", str(fehler)[:200], flush=True)
                continue
            for sek, bild in teil[:1]:
                roh[max(0, round(sek * 1000))] = bild
    else:
        ausschnitt = ["-ss", f"{von / 1000:.3f}", "-t", f"{(bis - von) / 1000:.3f}"]

        def wahl(abstand: float) -> str:
            return f"select='isnan(prev_selected_t)+gte(t-prev_selected_t,{abstand:.3f})',"

        teil = _bilder([*ausschnitt, *nur_schluessel], quelle, wahl(s / 3), 240)
        # Kaum Schlüsselbilder (Bildschirmaufnahme, Messenger-Video): Die
        # Stelle ganz dekodieren – kostet Zeit, aber kurze Videos sind kurz.
        if len(teil) * 4 * schritt < bis - von and schritt <= 5_000:
            teil = _bilder(ausschnitt, quelle, wahl(1), 300) or teil
        for sek, bild in teil:
            roh[von + max(0, round(sek * 1000))] = bild
    return video_auswahl(sorted(roh.items(), key=lambda b: b[0]), JE_ABSCHNITT)


def video_abschnitt(
    adresse: str, mime: str, von: int, bis: int, schritt: int, sparsam: bool = False
) -> dict:
    try:
        with ffmpeg_platz.benutzen():
            bilder = video_bilder(adresse, mime, von, bis, schritt, sparsam)
    finally:
        ffmpeg_platz.entladen()
    aus = []
    if bilder:
        with bild_modell.benutzen() as modell:
            aus = [{"ms": ms, "vektor": modell.einbetten(bild)} for ms, bild in bilder]
    speicher_zurueckgeben()
    return {"modell": BILD_MODELL["name"], "dim": BILD_MODELL["dim"], "bilder": aus}


# ---------------------------------------------------------------- Gesichter


def _sface() -> gesichtsteil.Sface:
    return gesichtsteil.Sface(modell_dateien(GESICHT_MODELLE["sface"]), THREADS)


def _buffalo() -> gesichtsteil.BuffaloL:
    return gesichtsteil.BuffaloL(modell_dateien(GESICHT_MODELLE["buffalo_l"]), sitzung)


def gesicht_da(modell: dict) -> bool:
    ordner = MODELLE / modell["kurz"]
    return all((ordner / name).exists() for name in modell["dateien"])


gesicht_modelle = {
    "sface": Verzoegert(GESICHT_MODELLE["sface"]["name"], _sface, mb=200),
    "buffalo_l": Verzoegert(GESICHT_MODELLE["buffalo_l"]["name"], _buffalo, mb=420),
}


def foto_gesichter(pfad: str, modell: str, bilder: bool) -> dict:
    modell_dateien(GESICHT_MODELLE[modell])  # fehlt es, erst holen (503)
    bild = bild_lesen(pfad)
    with gesicht_modelle[modell].benutzen() as m:
        gesichter = gesichtsteil.beschreiben(m, bild, bilder=bilder, vektoren=not bilder)
    del bild
    speicher_zurueckgeben()
    return {"modell": modell, "gesichter": gesichter}


def video_stelle(adresse: str, mime: str, ms: int):
    """Ein Bild in Gesichtsgrösse, möglichst genau das an `ms`: vom
    Schlüsselbild davor (oft ist es das selbst) bis zur Stelle dekodieren."""
    import cv2
    import numpy as np

    kante = gesichtsteil.KANTE
    for wahl in (f"select='gte(t,{ms / 1000 - 0.002:.3f})',", ""):
        roh, _ = _ffmpeg(
            ["ffmpeg", "-nostdin", "-v", "error", "-threads", "1",
             "-ss", f"{ms / 1000 + 0.001:.3f}", "-noaccurate_seek", "-copyts",
             *_quelle(adresse, mime), "-map", "0:v:0", "-an", "-sn", "-dn",
             "-vf", f"{wahl}scale='min({kante},iw)':'min({kante},ih)'"
                    ":force_original_aspect_ratio=decrease:flags=area",
             "-frames:v", "1", "-threads", "1", "-f", "image2pipe", "-c:v", "bmp", "pipe:1"],
            90,
        )  # fmt: skip
        if roh:
            return cv2.imdecode(np.frombuffer(roh, np.uint8), cv2.IMREAD_COLOR)
    return None


def video_gesichter(adresse: str, mime: str, stellen: list[int], modell: str) -> dict:
    modell_dateien(GESICHT_MODELLE[modell])
    aus = []
    for ms in stellen:
        try:
            with ffmpeg_platz.benutzen():
                bild = video_stelle(adresse, mime, ms)
        except KeinPlatz:
            raise
        except (ValueError, RuntimeError) as fehler:
            print("Videostelle übersprungen:", str(fehler)[:200], flush=True)
            continue
        finally:
            ffmpeg_platz.entladen()
        if bild is None:
            continue
        with gesicht_modelle[modell].benutzen() as m:
            aus.append({"ms": ms, "gesichter": gesichtsteil.beschreiben(m, bild)})
    speicher_zurueckgeben()
    return {"modell": modell, "bilder": aus}


# ---------------------------------------------------------------- Gesprochenes

TON_FORMAT = {
    **VIDEO_FORMAT,
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/mp4": "mov",
    "audio/m4a": "mov",
    "audio/x-m4a": "mov",
    "audio/3gpp": "mov",
    "audio/aac": "aac",
    "audio/x-aac": "aac",
    "audio/ogg": "ogg",
    "audio/opus": "ogg",
    "application/ogg": "ogg",
    "audio/webm": "matroska",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/wave": "wav",
    "audio/vnd.wave": "wav",
    "audio/flac": "flac",
    "audio/x-flac": "flac",
    "audio/amr": "amr",
    "audio/aiff": "aiff",
    "audio/x-aiff": "aiff",
}
# Länger ist ein Abschnitt je Anfrage nicht (ms).
TON_ABSCHNITT = 300_000
# Portionen für die Erkennung: 20 s brauchen ~400 MB (35 s: 520). So passt das
# Textmodell daneben, und eine Suche wartet nicht auf das Ende der Aufnahme.
TON_PORTION_S = 20.0
# Unter dieser Sicherheit ist es wohl keine der 14 Sprachen: nachsehen.
TON_UNSICHER = -0.15
# Darunter ist es Kauderwelsch (Gesang, fremde Sprache mittendrin).
TON_UNSINN = -0.5

_nachladen: set[str] = set()
_nachladen_schloss = threading.Lock()


def modell_dateien(modell: dict) -> Path:
    """Der Ordner mit den geprüften Dateien. Fehlt etwas, holt es ein
    Hintergrundlauf und der Auftrag kommt später wieder (503): Hunderte MB
    dauern länger, als eine Anfrage warten darf."""
    ordner = MODELLE / modell["kurz"]
    if all(geprueft(ordner / name, sha) for name, (_, sha) in modell["dateien"].items()):
        return ordner
    if not HERUNTERLADEN:
        raise RuntimeError(f"{modell['name']} fehlt und Herunterladen ist aus")
    with _nachladen_schloss:
        if modell["kurz"] not in _nachladen:
            _nachladen.add(modell["kurz"])
            threading.Thread(target=_im_hintergrund, args=(modell,), daemon=True).start()
    raise KeinPlatz(f"{modell['name']} wird noch geladen")


def modell_holen(modell: dict) -> Path:
    ordner = MODELLE / modell["kurz"]
    for name, (url, sha) in modell["dateien"].items():
        herunterladen(url, ordner / name, sha)
    return ordner


def _im_hintergrund(modell: dict) -> None:
    try:
        modell_holen(modell)
    except Exception as fehler:  # noqa: BLE001 – der nächste Auftrag stösst es wieder an
        print(modell["name"], "nicht geladen:", str(fehler)[:200], flush=True)
        time.sleep(300)
    finally:
        with _nachladen_schloss:
            _nachladen.discard(modell["kurz"])


def _cohere() -> tonteil.Cohere:
    from tokenizers import Tokenizer

    ordner = modell_dateien(TON_MODELL)
    return tonteil.Cohere(
        sitzung(ordner / "encoder_model_q4.onnx"),
        sitzung(ordner / "decoder_model_merged_q4.onnx"),
        Tokenizer.from_file(str(ordner / "tokenizer.json")),
        Tokenizer.from_file(str(ordner / "zeit.json")),
    )


def _whisper_feder() -> tonteil.WhisperFeder:
    from tokenizers import Tokenizer

    ordner = modell_dateien(TON_ERSATZ)
    gesperrt = json.loads((ordner / "generation_config.json").read_text())["suppress_tokens"]
    # Das Vorausrechnen fester Werte entpackt das Wörterbuch (gemessen: beim
    # Laden kurz 660 statt 260 MB je Decoder) – und spart dann kaum Zeit.
    ohne = ("ConstantFolding",)
    return tonteil.WhisperFeder(
        sitzung(ordner / "erster.onnx", ohne),
        sitzung(ordner / "weiter.onnx", ohne),
        Tokenizer.from_file(str(ordner / "tokenizer.json")),
        gesperrt,
    )


# Gemessen: eigener Speicher im Betrieb; die eingeblendeten Gewichte (~320 MB)
# gibt das System zurück, wenn es eng wird.
ton_ffmpeg = Verzoegert("ffmpeg (Ton)", object, mb=90)
stille_modell = Verzoegert(
    STILLE_MODELL["name"],
    lambda: tonteil.Stille(sitzung(modell_dateien(STILLE_MODELL) / "vad.onnx")),
    mb=20,
)
ton_modell = Verzoegert(TON_MODELL["name"], _cohere, mb=420)
whisper_ohr = Verzoegert(
    TON_ERSATZ["name"] + ", Hören",
    lambda: tonteil.WhisperOhr(sitzung(modell_dateien(TON_ERSATZ) / "encoder.onnx")),
    mb=380,
)
whisper_feder = Verzoegert(TON_ERSATZ["name"] + ", Schreiben", _whisper_feder, mb=580)


def ton_lesen(adresse: str, mime: str, von: int, bis: int):
    """Ein Ausschnitt als 16-kHz-Mono (float32); `None`: keine Tonspur."""
    import numpy as np

    try:
        with ton_ffmpeg.benutzen():
            roh, _ = _ffmpeg(
                ["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-v", "error", "-threads", "1",
                 "-ss", f"{von / 1000:.3f}",
                 "-protocol_whitelist", "http,tcp", "-rw_timeout", "60000000",
                 "-f", TON_FORMAT[mime], "-i", adresse, "-t", f"{(bis - von) / 1000:.3f}",
                 "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", str(tonteil.RATE),
                 "-f", "s16le", "pipe:1"],
                400,
            )  # fmt: skip
    except ValueError as fehler:
        # „Stream map '0:a:0' matches no streams. To ignore this, add …“
        if "matches no streams" in str(fehler) or "add a trailing '?'" in str(fehler):
            return None
        raise
    finally:
        ton_ffmpeg.entladen()
    return np.frombuffer(roh[: len(roh) // 2 * 2], np.int16).astype(np.float32) / 32768


# Je Modell eine kleine Funktion: `with … as x` hielte `x` bis zum Ende der
# äusseren Funktion fest, und zwei der Modelle zusammen sind zu gross.
def _mitschreiben(ton) -> tuple[list, float]:
    with ton_modell.benutzen() as cohere:
        return cohere.erkennen(ton), cohere.sicherheit


def _hoeren(teile: list) -> list:
    with whisper_ohr.benutzen() as ohr:
        return [ohr.kodieren(t) for t in teile]


def _sprachen(kodiert) -> dict[str, float]:
    with whisper_feder.benutzen() as feder:
        return feder.sprachen(kodiert)


def _schreiben(kodiert, sekunden: float, sprache: str) -> list:
    with whisper_feder.benutzen() as feder:
        return feder.schreiben(kodiert, sekunden, sprache)


def ton_abschnitt(adresse: str, mime: str, von: int, bis: int, sprache: str = "") -> dict:
    """Ein Abschnitt einer Aufnahme: Stille weg, mitschreiben, Zeiten dazu."""
    rate = tonteil.RATE
    aus = {"modell": TON_MODELL["name"], "stuecke": [], "sprache": sprache, "bisMs": bis}
    # Fehlen die Modelle noch, gar nicht erst lesen.
    modell_dateien(STILLE_MODELL)
    modell_dateien(TON_MODELL)
    ton = ton_lesen(adresse, mime, von, bis)
    if ton is None:
        return {**aus, "ende": True, "ohneTon": True}
    ende = len(ton) < (bis - von - 500) * rate // 1000
    if not ende:
        # Nicht mitten im Wort aufhören: an der leisesten Stelle der letzten
        # 10 s, der nächste Abschnitt beginnt genau dort.
        ton = ton[: tonteil.leise_stelle(ton, max(len(ton) // 2, len(ton) - 10 * rate))]
        aus["bisMs"] = von + len(ton) * 1000 // rate
    aus["ende"] = ende
    if len(ton) < rate // 5:
        return aus
    with stille_modell.benutzen() as stille:
        teile = tonteil.portionen(ton, stille.sprache(ton), TON_PORTION_S)
    if not sprache and teile:
        sprache = ton_sprache(ton, teile)
    aus["sprache"] = sprache
    worte: list[tuple[float, float, str]] = []
    if sprache in ("", "auto"):
        for a, b in teile:
            # Je Portion freigeben: Dazwischen darf eine Suche Platz schaffen.
            neu, sicherheit = _mitschreiben(ton[a:b])
            if sicherheit >= TON_UNSINN:
                worte += [(a / rate + x, a / rate + y, w) for x, y, w in neu]
    else:
        aus["modell"] = TON_ERSATZ["name"]
        # Erst alles hören, dann alles schreiben: So passt es in den Speicher.
        kodiert = _hoeren([ton[a:b] for a, b in teile])
        for (a, b), k in zip(teile, kodiert):
            saetze = _schreiben(k, (b - a) / rate, sprache)
            worte += [(a / rate + x, a / rate + y, satz) for x, y, satz in saetze]
    for s in tonteil.stuecke(worte):
        aus["stuecke"].append({**s, "von": s["von"] + von, "bis": s["bis"] + von})
    speicher_zurueckgeben()
    return aus


# Ein Satz aus einem Anruf: höchstens so lang (PCM, 16 Bit, 16 kHz, mono).
SATZ_HOECHSTENS_S = 45


def satz_mitschreiben(daten: bytes) -> dict:
    """Ein Satz fürs Protokoll eines Anrufs. Der Ton kommt im Rumpf und bleibt
    im Arbeitsspeicher: keine Datei, kein Protokolleintrag, nichts in der
    Fehlermeldung."""
    import numpy as np

    modell_dateien(TON_MODELL)
    if len(daten) % 2:
        raise ValueError("PCM mit 16 Bit erwartet")
    ton = np.frombuffer(daten, "<i2").astype(np.float32) / 32768
    if len(ton) < tonteil.RATE // 5:
        return {"text": ""}
    worte: list[str] = []
    for a, b in tonteil.portionen(ton, [(0, len(ton))], TON_PORTION_S):
        neu, sicherheit = _mitschreiben(ton[a:b])
        if sicherheit >= TON_UNSINN:
            worte += [w for _, _, w in neu]
    return {"text": " ".join(worte)}


def ton_sprache(ton, teile: list[tuple[int, int]]) -> str:
    """`auto`: Cohere kann es (es erkennt die Sprache selbst). Sonst das
    Kürzel für Whisper, `""`: noch nichts gesagt. Whisper wird dafür nur
    geladen, wenn Cohere bei einer kurzen Probe unsicher ist."""
    a, b = max(teile, key=lambda t: t[1] - t[0])
    probe = ton[a : min(b, a + 12 * tonteil.RATE)]
    worte, sicherheit = _mitschreiben(probe)
    if not worte or sicherheit >= TON_UNSICHER:
        return "auto" if worte else ""
    wahrsch = _sprachen(_hoeren([probe])[0])
    bekannt = sum(wahrsch[s] for s in tonteil.COHERE_SPRACHEN)
    return "auto" if bekannt >= 0.5 else max(wahrsch, key=lambda s: wahrsch[s])


def ocr_bereit() -> bool:
    import importlib.util

    return importlib.util.find_spec("cv2") is not None or shutil.which("tesseract") is not None


HEIF_MARKEN = {b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1", b"avif", b"avis"}
# Speicher für `heif-convert`, gemessen: 62 MB bei 12 Megapixeln vom iPhone
# (Kacheln), 217 MB bei 48, 370 MB bei 24 mit 10 Bit. Erst mit kleiner Grenze,
# damit für das übliche Foto kein Modell weichen muss; dann mit grosser.
# (Grenze des Adressraums in MB, was davon höchstens belegt wird)
heif_klein = Verzoegert("heif-convert", object, mb=180)
heif_gross = Verzoegert("heif-convert, grosses Bild", object, mb=430)
HEIF_STUFEN = ((250, heif_klein), (600, heif_gross))


def heif_bereit() -> bool:
    return shutil.which("heif-convert") is not None and shutil.which("prlimit") is not None


def heif_lesen(pfad: str):
    """HEIC/HEIF/AVIF -> BGR-Pixel in richtiger Lage (sonst ValueError).

    Die Drehung steht im Behälter und ist nach dem Umwandeln schon drin; das
    EXIF daneben behält aber seinen alten Wert – deshalb wird er ignoriert,
    sonst wäre das Bild doppelt gedreht."""
    if not heif_bereit():
        raise NichtLesbar("heif-convert fehlt")
    grund = ""
    for grenze, platz in HEIF_STUFEN:
        with tempfile.TemporaryDirectory(prefix="heif-") as ordner:
            try:
                with platz.benutzen():
                    grund = _heif_umwandeln(pfad, ordner, grenze)
            finally:
                platz.entladen()
            if not grund:
                return _heif_bild(ordner)
    raise ValueError(f"HEIC-Bild nicht lesbar: {grund}")


def _heif_umwandeln(pfad: str, ordner: str, grenze_mb: int) -> str:
    """Leer, wenn es geklappt hat, sonst der Grund."""
    mb = 1 << 20
    try:
        fertig = subprocess.run(
            ["prlimit", f"--as={grenze_mb * mb}", f"--fsize={48 * mb}", "--cpu=60", "--core=0",
             "nice", "-n", "5", "heif-convert", "--quiet", "-q", "92", pfad, f"{ordner}/bild.jpg"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=90,
            # Eine einzige Arena: Sonst reservieren die Threads so viel
            # Adressraum, dass die Grenze zu früh greift – oder es hängt.
            env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "MALLOC_ARENA_MAX": "1"},
        )  # fmt: skip
    except subprocess.TimeoutExpired:
        return "braucht zu lange"
    if fertig.returncode == 0:
        return ""
    text = (fertig.stderr or fertig.stdout).decode("utf-8", errors="replace").strip()
    return text[-200:] or f"heif-convert endete mit {fertig.returncode}"


def _heif_bild(ordner: str):
    import cv2

    # Mehrere Bilder in einer Datei heissen bild-1.jpg, bild-2.jpg …
    bilder = sorted(Path(ordner).glob("bild*.jpg"), key=lambda p: (len(p.name), p.name))
    try:
        bild = bilder and cv2.imread(
            str(bilder[0]), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION
        )
    except cv2.error as fehler:  # über 50 Megapixel
        raise ValueError("HEIC-Bild zu gross") from fehler
    if bild is None or not len(bild):
        raise ValueError("HEIC-Bild nicht lesbar")
    return bild


def bild_lesen(pfad: str):
    """Bilddatei -> BGR-Pixel, längste Kante höchstens 4000 (Fotos sind gross)."""
    import cv2

    with open(pfad, "rb") as ein:
        kopf = ein.read(12)
    if kopf[4:8] == b"ftyp" and kopf[8:12] in HEIF_MARKEN:
        bild = heif_lesen(pfad)
    elif kopf[:6] in (b"GIF87a", b"GIF89a"):
        # OpenCV liest kein GIF – das erste Bild holt ffmpeg.
        import numpy as np

        roh, _ = _ffmpeg(
            ["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
             "-f", "gif", "-i", f"file:{pfad}", "-frames:v", "1", "-f", "image2pipe",
             "-c:v", "bmp", "pipe:1"],
            30,
        )  # fmt: skip
        bild = cv2.imdecode(np.frombuffer(roh, np.uint8), cv2.IMREAD_COLOR)
    else:
        try:
            bild = cv2.imread(pfad, cv2.IMREAD_COLOR)
        except cv2.error as fehler:  # über 50 Megapixel
            raise NichtLesbar("Bild zu gross") from fehler
    if bild is None:
        # Fremde Art, beschädigt – kein Grund für neue Versuche.
        raise NichtLesbar("Bild nicht lesbar")
    f = 4000 / max(bild.shape[:2])
    if f < 1:
        bild = cv2.resize(bild, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
    return bild


def speicher_zurueckgeben() -> None:
    """Freie Blöcke an das System zurück (glibc), sonst bleibt der Spitzenwert."""
    try:
        import ctypes

        ctypes.CDLL("libc.so.6").malloc_trim(0)
    except (OSError, AttributeError):
        pass


def entfernung_km(a_lat: float, a_lon: float, b_lat: float, b_lon: float) -> float:
    r = math.radians
    x = (r(b_lon) - r(a_lon)) * math.cos((r(a_lat) + r(b_lat)) / 2)
    y = r(b_lat) - r(a_lat)
    return 6371 * math.hypot(x, y)


def lateinisch(text: str) -> bool:
    return all(ord(z) < 0x250 or not z.isalpha() for z in text)


def suchform(text: str) -> str:
    """Wie `suchform()` in der Datenbank: klein, ä→ae, ß→ss, Akzente weg."""
    t = text.lower().replace("ä", "ae").replace("ö", "oe").replace("ü", "ue").replace("ß", "ss")
    t = "".join(z for z in unicodedata.normalize("NFKD", t) if not unicodedata.combining(z))
    return re.sub(r"[^0-9a-z]+", " ", t).strip()


# ---------------------------------------------------------------- Text


def stuecke_bilden(seiten: list[str]) -> list[dict]:
    """Seiten zu Stücken von etwa `STUECK` Zeichen; `von`/`bis` sind Seiten."""
    aus: list[dict] = []
    puffer, von, gesamt = "", 1, 0
    for nr, seite in enumerate(seiten, start=1):
        seite = re.sub(r"[ \t\r\f\v]+", " ", seite).strip()
        if not seite:
            continue
        if puffer and len(puffer) + len(seite) > STUECK:
            aus.append({"von": von, "bis": nr - 1, "text": puffer})
            puffer, von = "", nr
        if not puffer:
            von = nr
        puffer = f"{puffer}\n{seite}" if puffer else seite
        # Eine sehr lange Seite: in sich teilen.
        while len(puffer) > 2 * STUECK:
            schnitt = puffer.rfind(" ", STUECK, 2 * STUECK)
            schnitt = schnitt if schnitt > 0 else STUECK
            aus.append({"von": von, "bis": nr, "text": puffer[:schnitt]})
            puffer = puffer[schnitt:].strip()
        gesamt += len(seite)
        if gesamt > MAX_TEXT:
            break
    if puffer:
        aus.append({"von": von, "bis": max(von, len(seiten)), "text": puffer})
    return aus


def xml_text(daten: bytes, absatz: tuple[str, ...]) -> str:
    """Den Text eines Office-XML in Lesereihenfolge, Absätze als Zeilen."""
    teile: list[str] = []

    def name(el) -> str:
        return el.tag.rsplit("}", 1)[-1] if isinstance(el.tag, str) else ""

    def gehen(el, tiefe: int) -> None:
        n = name(el)
        if el.text and n in ("t", "p", "h", "span", "a"):
            teile.append(el.text)
        if n in ("s", "tab", "line-break"):
            teile.append(" ")
        if tiefe < 200:
            for kind in el:
                gehen(kind, tiefe + 1)
                if kind.tail and name(kind) in ("span", "s", "tab", "a", "line-break"):
                    teile.append(kind.tail)
        if n in absatz:
            teile.append("\n")

    try:
        gehen(ElementTree.fromstring(daten), 0)
    except ElementTree.ParseError:
        pass
    return "".join(teile)


OFFICE = {
    # Endung/Art -> (Dateien im Zip, Absatzelemente)
    "docx": (r"word/(document|footnotes|endnotes)\.xml", ("p",)),
    "xlsx": (r"xl/(sharedStrings|worksheets/sheet\d+)\.xml", ("si", "row")),
    "pptx": (r"ppt/slides/slide\d+\.xml", ("p",)),
    "odf": (r"content\.xml", ("p", "h", "table-row")),
}

MIME_OFFICE = {
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "application/vnd.oasis.opendocument.text": "odf",
    "application/vnd.oasis.opendocument.spreadsheet": "odf",
    "application/vnd.oasis.opendocument.presentation": "odf",
}


OFFICE_BILD = re.compile(r"(?:(?:word|ppt|xl)/media|Pictures)/[^/]+\.(?:png|jpe?g|bmp|tiff?|webp)", re.I)


def office_bilder(z: zipfile.ZipFile, teile: list[str]) -> dict[int, list[str]]:
    """Text in den Bildern eines Dokuments, je Teil (Folie). Wohin ein Bild
    gehört, sagt die Datei `_rels` neben dem Teil; Übriges zum letzten."""
    bis = time.monotonic() + HAND_SEKUNDEN
    offen = [i for i in z.infolist() if OFFICE_BILD.fullmatch(i.filename) and 3000 < i.file_size < 25 << 20]
    ort = {}
    for nr, teil in enumerate(teile):
        ordner, _, name = teil.rpartition("/")
        with contextlib.suppress(KeyError):
            bezug = z.getinfo(f"{ordner}/_rels/{name}.rels")
            if bezug.file_size < 1 << 20:
                for ziel in re.findall(r'media/([^"/]+)"', z.read(bezug).decode("utf-8", "replace")):
                    ort.setdefault(ziel, nr)
    aus: dict[int, list[str]] = {}
    for info in offen[:OCR_SEITEN]:
        if time.monotonic() > bis:
            break
        with tempfile.NamedTemporaryFile(prefix="bild-") as datei:
            try:
                with z.open(info) as ein:
                    datei.write(ein.read(25 << 20))
                datei.flush()
                text = foto_text(bild_lesen(datei.name), bis)
            except Exception as fehler:  # noqa: BLE001 – der Text selbst zählt
                print("Bild im Dokument nicht lesbar:", str(fehler)[:200], flush=True)
                continue
        if text:
            aus.setdefault(ort.get(info.filename.rpartition("/")[2], max(len(teile) - 1, 0)), []).append(text)
    return aus


def office_text(pfad: str, art: str) -> list[str]:
    muster, absatz = OFFICE[art]
    seiten: list[str] = []
    gelesen = 0
    with zipfile.ZipFile(pfad) as z:
        namen = sorted(
            (n for n in z.namelist() if re.fullmatch(muster, n)),
            key=lambda n: [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", n)],
        )
        for name in namen:
            info = z.getinfo(name)
            # Gegen Zip-Bomben: höchstens 50 MB entpackt.
            gelesen += info.file_size
            if gelesen > 50 * 1024 * 1024:
                break
            seiten.append(xml_text(z.read(name), absatz))
        for nr, texte in office_bilder(z, namen).items():
            if nr < len(seiten):
                seiten[nr] = "\n".join([seiten[nr], *texte])
            else:
                seiten.append("\n".join(texte))
    return seiten


def klartext(pfad: str) -> list[str]:
    with open(pfad, "rb") as ein:
        roh = ein.read(MAX_TEXT * 4)
    for kodierung in ("utf-8", "cp1252"):
        try:
            return [roh.decode(kodierung)]
        except UnicodeDecodeError:
            continue
    return [roh.decode("latin-1", errors="replace")]


def pdf_massstab(breite: float, hoehe: float) -> float:
    """200 dpi, aber höchstens MAX_PDF_PIXEL.

    Die Seitengröße steht in der Datei und darf 200 Zoll je Kante sein – mit
    200 dpi wären das 1,6 Milliarden Pixel im Speicher.
    """
    flaeche = max(breite, 1.0) * max(hoehe, 1.0)
    return min(200 / 72, (MAX_PDF_PIXEL / flaeche) ** 0.5)


def neue_zeilen(gelesen: str, vorhanden: str) -> str:
    """Nur die gelesenen Zeilen, die mehr sagen als der vorhandene Text."""
    da = set(re.findall(r"\w+", vorhanden.lower()))
    return "\n".join(
        z for z in gelesen.splitlines() if any(len(w) > 2 and w not in da for w in re.findall(r"\w+", z.lower()))
    )


def pdf_hat_bilder(seite) -> bool:
    """Steht auf der Seite neben Text auch etwas Gemaltes: ein grösseres Bild
    (ab einem Zehntel der Seite) oder Eintragungen mit dem Stift?"""
    import pypdfium2.raw as roh

    breite, hoehe = seite.get_size()
    for ding in seite.get_objects(filter=[roh.FPDF_PAGEOBJ_IMAGE], max_depth=3):
        # pypdfium2 4 (Dockerfile) nennt es get_pos, 5 get_bounds.
        x0, y0, x1, y1 = getattr(ding, "get_bounds", getattr(ding, "get_pos", None))()
        if (x1 - x0) * (y1 - y0) >= 0.1 * breite * hoehe:
            return True
    for i in range(min(roh.FPDFPage_GetAnnotCount(seite), 200)):
        notiz = roh.FPDFPage_GetAnnot(seite, i)
        art = roh.FPDFAnnot_GetSubtype(notiz)
        roh.FPDFPage_CloseAnnot(notiz)
        if art == roh.FPDF_ANNOT_INK:
            return True
    return False


def pdf_text(pfad: str) -> tuple[list[str], bool]:
    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument(pfad)
    seiten: list[str] = []
    gescannt = False
    ocr_gemacht = 0
    bis = time.monotonic() + HAND_SEKUNDEN
    try:
        for i in range(len(pdf)):
            seite = pdf[i]
            text = seite.get_textpage().get_text_bounded() or ""
            # Kaum Text auf der Seite: wohl ein Scan -> OCR (begrenzt).
            if len(text.strip()) < 20 and ocr_gemacht < OCR_SEITEN:
                bild = seite.render(scale=pdf_massstab(*seite.get_size()), grayscale=True)
                text = ocr(bild.to_numpy(), bis)["text"] or text
                ocr_gemacht += 1
                gescannt = True
            elif ocr_gemacht < OCR_SEITEN and time.monotonic() < bis and pdf_hat_bilder(seite):
                # Text und Bild gemischt (Formular von Hand ausgefüllt,
                # eingeklebter Zettel): dazu, was nur im Bild steht.
                bild = seite.render(scale=pdf_massstab(*seite.get_size())).to_numpy()
                ocr_gemacht += 1
                try:
                    text = f"{text}\n{neue_zeilen(foto_text(bild[..., :3], bis), text)}".rstrip()
                    gescannt = True
                except Exception as fehler:  # noqa: BLE001 – der Text selbst zählt
                    print("Bild im PDF nicht lesbar:", str(fehler)[:200], flush=True)
            seiten.append(text)
            if sum(len(s) for s in seiten) > MAX_TEXT:
                break
    finally:
        pdf.close()
    return seiten, gescannt


def tesseract(pixel) -> str:
    """Graustufen-Pixel (numpy, h×w[×1]) über eine PGM-Datei an Tesseract."""
    hoehe, breite = pixel.shape[0], pixel.shape[1]
    with tempfile.NamedTemporaryFile(suffix=".pgm") as datei:
        datei.write(f"P5 {breite} {hoehe} 255\n".encode())
        datei.write(pixel.reshape(hoehe, -1)[:, :breite].tobytes())
        datei.flush()
        try:
            fertig = subprocess.run(
                ["nice", "-n", "5", "tesseract", datei.name, "-", "-l", "deu+eng", "--psm", "3"],
                capture_output=True,
                timeout=120,
                env={**os.environ, "OMP_THREAD_LIMIT": "1"},
            )
        except (subprocess.TimeoutExpired, OSError):
            return ""
    return fertig.stdout.decode("utf-8", errors="replace")


def art_aus_mime(mime: str) -> Optional[str]:
    mime = mime.split(";")[0].strip().lower()
    if mime == "application/pdf":
        return "pdf"
    if mime in MIME_OFFICE:
        return MIME_OFFICE[mime]
    if mime.startswith("text/") or mime in ("application/json", "application/xml", "application/rtf"):
        return "text"
    return None


def extrahieren(pfad: str, mime: str) -> dict:
    art = art_aus_mime(mime)
    ocr, hand = False, handschrift_da()
    if art == "pdf":
        seiten, ocr = pdf_text(pfad)
    elif art in OFFICE:
        seiten = office_text(pfad, art)
    elif art == "text":
        seiten = klartext(pfad)
    else:
        raise ValueError(f"Art nicht lesbar: {mime}")
    return {"stuecke": stuecke_bilden(seiten), "seiten": len(seiten), "ocr": ocr, "handschrift": hand}


# ---------------------------------------------------------------- Dienst

ampel = threading.BoundedSemaphore(PARALLEL)
# Eine Suchanfrage (ein kurzer Text) wartet nicht hinter einem Video.
such_ampel = threading.BoundedSemaphore(1)
# Jemand schaut gerade auf ein Foto und wartet auf die Gesichter darin.
warte_ampel = threading.BoundedSemaphore(1)
# Und für Sätze aus Anrufen: Sie warten nicht hinter einer langen Aufnahme.
anruf_ampel = threading.BoundedSemaphore(1)


def vorab() -> None:
    """Die Bild-, Ton- und Gesichtsmodelle im Hintergrund auf die Platte holen (nicht in den
    Speicher): Sonst liefe die erste Suche in einen Abruf von 440 MB."""
    while HERUNTERLADEN:
        try:
            bild_dateien("bild")
            bild_dateien("text")
            modell_holen(STILLE_MODELL)
            modell_holen(TON_MODELL)
            modell_holen(GESICHT_MODELLE["sface"])
            if HANDSCHRIFT:
                modell_holen(handschrift.MODELL)
            return
        except Exception as fehler:  # noqa: BLE001 – später noch einmal
            print("Modelle noch nicht geladen:", str(fehler)[:200], flush=True)
            time.sleep(600)


def aufraeumer() -> None:
    while True:
        time.sleep(30)
        jetzt = time.monotonic()
        if any([d.aufraeumen(jetzt) for d in Verzoegert.alle]):
            gc.collect()
            speicher_zurueckgeben()


class Anfrage(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args) -> None:  # leise
        pass

    def antworten(self, code: int, rumpf: dict) -> None:
        daten = json.dumps(rumpf, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(daten)))
        self.end_headers()
        self.wfile.write(daten)

    def do_GET(self) -> None:
        url = urllib.parse.urlparse(self.path)
        frage = urllib.parse.parse_qs(url.query)
        if url.path == "/health":
            return self.antworten(200, {"ok": True})
        if url.path == "/status":
            return self.antworten(
                200,
                {
                    "modelle": [
                        {"name": text_modell.name, "stufe": "text", "geladen": text_modell.geladen()},
                        {"name": ocr_modell.name, "stufe": "ocr", "geladen": ocr_modell.geladen()},
                        {"name": hand_modell.name, "stufe": "ocr", "geladen": hand_modell.geladen()},
                        {"name": bild_modell.name, "stufe": "bild", "geladen": bild_modell.geladen()},
                        {"name": bild_text_modell.name, "stufe": "bild", "geladen": bild_text_modell.geladen()},
                        {"name": ton_modell.name, "stufe": "ton", "geladen": ton_modell.geladen()},
                        {"name": TON_ERSATZ["name"], "stufe": "ton",
                         "geladen": whisper_ohr.geladen() or whisper_feder.geladen()},
                        *({"name": v.name, "stufe": "gesicht", "geladen": v.geladen()}
                          for v in gesicht_modelle.values()),
                        {"name": staedte.name, "stufe": "ort", "geladen": staedte.geladen()},
                    ],
                    "textModell": TEXT_MODELL["name"],
                    "bildModell": BILD_MODELL["name"],
                    "tonModell": TON_MODELL["name"],
                    # Welche Gesichtsmodelle liegen geprüft da?
                    "gesichtModelle": {
                        k: gesicht_da(m) for k, m in GESICHT_MODELLE.items()
                    },
                    "dim": TEXT_MODELL["dim"],
                    "grenzeMb": speicher_grenze_mb(),
                    "ramMb": rss_mb(),
                    "parallel": PARALLEL,
                    "ocr": ocr_bereit(),
                    # Daran erkennt die API, dass alte HEIC-Aufträge jetzt gehen.
                    "heif": heif_bereit(),
                    # … und dass Fotos ohne Ausschnitte noch einmal drankommen.
                    "ausschnitte": True,
                    # … und dass Handschrift gelesen wird (Älteres noch einmal).
                    "handschrift": handschrift_da(),
                    # Steigt, wenn sich das Lesen so bessert, dass die API
                    # Älteres noch einmal vorlegen soll.
                    "lesart": 2,
                    # … und dass Sätze aus Anrufen mitgeschrieben werden können.
                    "satz": True,
                },
            )
        if url.path == "/ort":
            try:
                lat = float(frage["lat"][0])
                lon = float(frage["lon"][0])
            except (KeyError, ValueError, IndexError):
                return self.antworten(400, {"fehler": "lat/lon fehlen"})
            if not STAEDTE.exists():
                return self.antworten(503, {"fehler": "keine Ortsliste"})
            with staedte.benutzen() as orte:
                ort = orte.naechste(lat, lon)
            return self.antworten(200, ort or {})
        self.antworten(404, {"fehler": "unbekannt"})

    def do_POST(self) -> None:
        url = urllib.parse.urlparse(self.path)
        laenge = int(self.headers.get("content-length") or 0)
        if url.path == "/einbetten":
            if laenge > 2 * 1024 * 1024:
                return self.antworten(413, {"fehler": "zu gross"})
            try:
                rumpf = json.loads(self.rfile.read(laenge))
                texte = [str(t)[:4000] for t in rumpf["texte"]][:64]
                fuer_bilder = rumpf.get("stufe") == "bild"
            except (ValueError, KeyError, TypeError, AttributeError):
                return self.antworten(400, {"fehler": "texte fehlt"})
            welches, daten = (
                (bild_text_modell, BILD_MODELL) if fuer_bilder else (text_modell, TEXT_MODELL)
            )
            if fuer_bilder and not bild_text_da():
                return self.antworten(503, {"fehler": "Modell wird noch geladen"})
            with such_ampel if len(texte) == 1 else ampel:
                try:
                    with welches.benutzen() as modell:
                        vektoren = modell.einbetten(texte)
                except Exception as fehler:  # noqa: BLE001 – Antwort statt Absturz
                    return self.antworten(503, {"fehler": str(fehler)})
            return self.antworten(
                200, {"modell": daten["name"], "dim": daten["dim"], "vektoren": vektoren}
            )
        if url.path == "/mitschreiben":
            if laenge > SATZ_HOECHSTENS_S * tonteil.RATE * 2:
                return self.antworten(413, {"fehler": "zu lang"})
            daten = self.rfile.read(laenge)
            return self.rechnen(lambda: satz_mitschreiben(daten), anruf_ampel)
        if url.path == "/bild":
            with tempfile.NamedTemporaryFile(prefix="bild-") as datei:
                if not self.rumpf_speichern(datei, laenge):
                    return self.antworten(413, {"fehler": "zu gross"})
                return self.rechnen(lambda: foto(datei.name))
        if url.path == "/wo":
            if laenge > 256 * 1024:
                return self.antworten(413, {"fehler": "zu gross"})
            try:
                a = json.loads(self.rfile.read(laenge))
                port, pfad, mime = int(a["port"]), str(a["pfad"]), str(a["mime"]).lower()
                ms = None if a.get("ms") is None else max(0, int(a["ms"]))
                frage = [float(z) for z in a.get("vektor") or []]
                bekannt = [float(z) for z in a.get("bekannt") or []]
                if not (0 < port < 65536 and re.fullmatch(r"/[0-9A-Za-z/_-]{1,200}", pfad)):
                    raise ValueError(pfad)
                if len(bekannt) not in (0, 1 + len(HAELFTEN)):
                    raise ValueError("bekannt")
                if len(frage) not in (0, BILD_MODELL["dim"]) or (ms is not None and mime not in VIDEO_FORMAT):
                    raise ValueError("vektor oder mime")
            except (ValueError, KeyError, TypeError, AttributeError):
                return self.antworten(400, {"fehler": "Anfrage unvollständig"})
            adresse = f"http://{self.client_address[0]}:{port}{pfad}"
            return self.rechnen(
                lambda: wo(adresse, mime, ms, frage, bekannt or None, a.get("text") is True), warte_ampel
            )
        if url.path == "/gesichter":
            frage = urllib.parse.parse_qs(url.query)
            modell = frage.get("modell", ["sface"])[0]
            if modell not in GESICHT_MODELLE:
                return self.antworten(400, {"fehler": "modell"})
            bilder = frage.get("bilder", [""])[0] == "1"
            with tempfile.NamedTemporaryFile(prefix="gesicht-") as datei:
                if not self.rumpf_speichern(datei, laenge):
                    return self.antworten(413, {"fehler": "zu gross"})
                return self.rechnen(
                    lambda: foto_gesichter(datei.name, modell, bilder),
                    warte_ampel if frage.get("gleich", [""])[0] == "1" else ampel,
                )
        if url.path in ("/video/info", "/video/bilder", "/video/gesichter", "/ton"):
            return self.video(url)
        if url.path == "/ocr":
            with tempfile.NamedTemporaryFile(prefix="ocr-") as datei:
                if not self.rumpf_speichern(datei, laenge):
                    return self.antworten(413, {"fehler": "zu gross"})
                with ampel:
                    try:
                        return self.antworten(200, ocr(bild_lesen(datei.name)))
                    except Exception as fehler:  # noqa: BLE001 – kaputtes Bild
                        return self.antworten(422, {"fehler": str(fehler)[:300]})
        if url.path == "/extrahieren":
            mime = urllib.parse.parse_qs(url.query).get("mime", [""])[0]
            if art_aus_mime(mime) is None:
                return self.antworten(415, {"fehler": "Art nicht lesbar"})
            with tempfile.NamedTemporaryFile(prefix="inhalt-") as datei:
                if not self.rumpf_speichern(datei, laenge):
                    return self.antworten(413, {"fehler": "zu gross"})
                with ampel:
                    try:
                        return self.antworten(200, extrahieren(datei.name, mime))
                    except Exception as fehler:  # noqa: BLE001 – kaputte Datei
                        return self.antworten(422, {"fehler": str(fehler)[:300]})
        self.antworten(404, {"fehler": "unbekannt"})

    def rechnen(self, arbeit: Callable[[], dict], platz=ampel) -> None:
        with platz:
            try:
                return self.antworten(200, arbeit())
            except NichtLesbar as fehler:
                return self.antworten(415, {"fehler": str(fehler)[:300]})
            except KeinPlatz as fehler:
                return self.antworten(503, {"fehler": str(fehler)})
            except ValueError as fehler:
                return self.antworten(422, {"fehler": str(fehler)[:300]})
            except Exception as fehler:  # noqa: BLE001 – Antwort statt Absturz
                return self.antworten(500, {"fehler": str(fehler)[:300]})

    def video(self, url) -> None:
        frage = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
        mime = frage.get("mime", "").split(";")[0].strip().lower()
        if mime not in (TON_FORMAT if url.path == "/ton" else VIDEO_FORMAT):
            return self.antworten(415, {"fehler": "Art nicht lesbar"})
        try:
            port, pfad = int(frage["port"]), frage["pfad"]
            if not (0 < port < 65536 and re.fullmatch(r"/[0-9A-Za-z/_-]{1,200}", pfad)):
                raise ValueError(pfad)
            if url.path == "/video/bilder":
                von, bis, schritt = (int(frage[k]) for k in ("von", "bis", "schritt"))
                if not (0 <= von < bis and schritt >= 1000 and bis - von <= schritt * JE_ABSCHNITT):
                    raise ValueError("Bereich")
            if url.path == "/video/gesichter":
                stellen = [int(s) for s in frage["stellen"].split(",")]
                modell = frage["modell"]
                if not 0 < len(stellen) <= JE_ABSCHNITT or min(stellen) < 0:
                    raise ValueError("Stellen")
                if modell not in GESICHT_MODELLE:
                    raise ValueError("Modell")
            if url.path == "/ton":
                von, bis = int(frage["von"]), int(frage["bis"])
                sprache = frage.get("sprache", "")
                if not (0 <= von < bis <= von + TON_ABSCHNITT):
                    raise ValueError("Bereich")
                if sprache not in ("", "auto", *tonteil.WHISPER_SPRACHEN):
                    raise ValueError("Sprache")
            sparsam = frage.get("sparsam") == "1"
        except (KeyError, ValueError):
            return self.antworten(400, {"fehler": "port, pfad oder Bereich fehlt"})
        # Immer nur zurück zum Anfragenden – nie zu einer Adresse aus der Anfrage.
        adresse = f"http://{self.client_address[0]}:{port}{pfad}"
        if url.path == "/video/info":
            return self.rechnen(lambda: video_info(adresse, mime))
        if url.path == "/video/gesichter":
            return self.rechnen(lambda: video_gesichter(adresse, mime, stellen, modell))
        if url.path == "/ton":
            return self.rechnen(lambda: ton_abschnitt(adresse, mime, von, bis, sprache))
        return self.rechnen(lambda: video_abschnitt(adresse, mime, von, bis, schritt, sparsam))

    def rumpf_speichern(self, datei, laenge: int) -> bool:
        """Den Rumpf (fest oder `chunked`) in die Datei – höchstens MAX_BYTES."""
        geschrieben = 0
        if self.headers.get("transfer-encoding", "").lower() == "chunked":
            while True:
                kopf = self.rfile.readline().split(b";")[0].strip()
                groesse = int(kopf or b"0", 16)
                if groesse == 0:
                    self.rfile.readline()
                    break
                geschrieben += groesse
                if geschrieben > MAX_BYTES:
                    self.close_connection = True
                    return False
                datei.write(self.rfile.read(groesse))
                self.rfile.readline()
        else:
            if laenge > MAX_BYTES:
                self.close_connection = True
                return False
            while geschrieben < laenge:
                stueck = self.rfile.read(min(1 << 20, laenge - geschrieben))
                if not stueck:
                    break
                datei.write(stueck)
                geschrieben += len(stueck)
        datei.flush()
        return True


def main(argv: list[str]) -> int:
    befehl = argv[1] if len(argv) > 1 else "dienen"
    if befehl == "laden":
        # Vorab laden (etwa ohne Netz im Betrieb): `python dienst.py laden`.
        text_modell.holen()
        ocr_modell.holen()
        bild_modell.holen()
        bild_text_modell.holen()
        for modell in (STILLE_MODELL, TON_MODELL, TON_ERSATZ, GESICHT_MODELLE["sface"]):
            modell_holen(modell)
        if HANDSCHRIFT:
            modell_holen(handschrift.MODELL)
        print("Modelle geladen:", " / ".join(v.name for v in Verzoegert.alle if v.geladen()))
        return 0
    if befehl == "pruefen":
        print(json.dumps({"ocr": ocr_bereit(), "staedte": STAEDTE.exists(), "ffmpeg": bool(shutil.which("ffmpeg")), "heif": heif_bereit()}))
        return 0
    try:
        os.nice(10)
    except OSError:
        pass
    threading.Thread(target=aufraeumer, daemon=True).start()
    threading.Thread(target=vorab, daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", zahl("INHALT_PORT", 5001)), Anfrage)
    server.daemon_threads = True
    print(f"Inhaltsdienst auf :{server.server_port}, parallel {PARALLEL}", flush=True)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
