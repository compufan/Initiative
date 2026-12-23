"""Inhalte erschliessen für die Dateisuche (Kontextsuche) – Stufe 1.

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
  POST /einbetten             {"texte": [...]} -> {"modell", "dim", "vektoren"}
  GET  /ort?lat=…&lon=…       -> {"name", "land", "woerter"} (offline,
                              GeoNames-Städte, CC BY 4.0)

Werkzeuge und Lizenzen (alle geprüft, siehe docs/DEPLOYMENT.md):
  * PDF-Textschicht und Seitenbilder: pypdfium2/PDFium (Apache-2.0/BSD-3),
  * OCR für gescannte Seiten: Tesseract mit tessdata_fast (Apache-2.0),
    als eigener Prozess je Seite (stürzt er ab, bleibt der Dienst stehen),
  * Office (docx, xlsx, pptx, odt, ods, odp) und Text: nur Standardbibliothek,
  * Bedeutung: paraphrase-multilingual-MiniLM-L12-v2 (Apache-2.0, 384
    Dimensionen, 50+ Sprachen, deutsche Anfragen) als int8-ONNX über
    onnxruntime (MIT) und tokenizers (Apache-2.0) – rund 120 MB Datei,
    rund 250 MB im Speicher, solange geladen.
"""

from __future__ import annotations

import gc
import hashlib
import json
import math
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

HIER = Path(__file__).resolve().parent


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


class Verzoegert:
    """Ein Ding, das erst bei Bedarf geladen und im Leerlauf entladen wird."""

    def __init__(self, name: str, laden: Callable[[], object]):
        self.name = name
        self._laden = laden
        self._ding: Optional[object] = None
        self._zuletzt = 0.0
        self._sperre = threading.Lock()

    def holen(self):
        with self._sperre:
            if self._ding is None:
                self._ding = self._laden()
            self._zuletzt = time.monotonic()
            return self._ding

    def geladen(self) -> bool:
        return self._ding is not None

    def aufraeumen(self, jetzt: float) -> bool:
        with self._sperre:
            if self._ding is not None and jetzt - self._zuletzt > LEERLAUF_S:
                self._ding = None
                return True
        return False


def herunterladen(url: str, ziel: Path, sha256: str) -> None:
    if ziel.exists() and pruefsumme(ziel) == sha256:
        return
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


class TextModell:
    def __init__(self) -> None:
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer

        ordner = MODELLE / TEXT_MODELL["kurz"]
        dateien = dict(TEXT_MODELL["dateien"])
        if os.uname().machine in ("aarch64", "arm64"):
            dateien["model.onnx"] = TEXT_MODELL["arm64"]
        for name, (pfad, sha) in dateien.items():
            herunterladen(TEXT_MODELL["basis"] + pfad, ordner / name, sha)
        optionen = ort.SessionOptions()
        optionen.intra_op_num_threads = THREADS
        optionen.inter_op_num_threads = 1
        # Ohne Arena gibt onnxruntime Speicher zwischen Aufrufen zurück
        # (gemessen: rund 150 MB weniger, kaum langsamer bei kurzen Texten).
        optionen.enable_cpu_mem_arena = False
        self.np = np
        self.sitzung = ort.InferenceSession(
            str(ordner / "model.onnx"), optionen, providers=["CPUExecutionProvider"]
        )
        self.eingaben = {e.name for e in self.sitzung.get_inputs()}
        self.tok = Tokenizer.from_file(str(ordner / "tokenizer.json"))
        self.tok.enable_truncation(max_length=256)
        self.tok.enable_padding()

    def einbetten(self, texte: list[str]) -> list[list[float]]:
        np = self.np
        aus: list[list[float]] = []
        for i in range(0, len(texte), 8):
            teil = self.tok.encode_batch(texte[i : i + 8])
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


text_modell = Verzoegert(TEXT_MODELL["name"], TextModell)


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


staedte = Verzoegert("GeoNames-Städte", Staedte)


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


def pdf_text(pfad: str) -> tuple[list[str], bool]:
    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument(pfad)
    seiten: list[str] = []
    ocr = False
    ocr_gemacht = 0
    try:
        for i in range(len(pdf)):
            seite = pdf[i]
            text = seite.get_textpage().get_text_bounded() or ""
            # Kaum Text auf der Seite: wohl ein Scan -> OCR (begrenzt).
            if len(text.strip()) < 20 and ocr_gemacht < OCR_SEITEN and shutil.which("tesseract"):
                bild = seite.render(scale=200 / 72, grayscale=True)
                text = tesseract(bild.to_numpy()) or text
                ocr_gemacht += 1
                ocr = True
            seiten.append(text)
            if sum(len(s) for s in seiten) > MAX_TEXT:
                break
    finally:
        pdf.close()
    return seiten, ocr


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
    ocr = False
    if art == "pdf":
        seiten, ocr = pdf_text(pfad)
    elif art in OFFICE:
        seiten = office_text(pfad, art)
    elif art == "text":
        seiten = klartext(pfad)
    else:
        raise ValueError(f"Art nicht lesbar: {mime}")
    return {"stuecke": stuecke_bilden(seiten), "seiten": len(seiten), "ocr": ocr}


# ---------------------------------------------------------------- Dienst

ampel = threading.BoundedSemaphore(PARALLEL)


def aufraeumer() -> None:
    while True:
        time.sleep(30)
        jetzt = time.monotonic()
        if any([d.aufraeumen(jetzt) for d in (text_modell, staedte)]):
            gc.collect()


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
                        {"name": staedte.name, "stufe": "ort", "geladen": staedte.geladen()},
                    ],
                    "textModell": TEXT_MODELL["name"],
                    "dim": TEXT_MODELL["dim"],
                    "ramMb": rss_mb(),
                    "parallel": PARALLEL,
                    "ocr": shutil.which("tesseract") is not None,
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
            ort = staedte.holen().naechste(lat, lon)
            return self.antworten(200, ort or {})
        self.antworten(404, {"fehler": "unbekannt"})

    def do_POST(self) -> None:
        url = urllib.parse.urlparse(self.path)
        laenge = int(self.headers.get("content-length") or 0)
        if url.path == "/einbetten":
            if laenge > 2 * 1024 * 1024:
                return self.antworten(413, {"fehler": "zu gross"})
            try:
                texte = [str(t)[:4000] for t in json.loads(self.rfile.read(laenge))["texte"]][:64]
            except (ValueError, KeyError, TypeError):
                return self.antworten(400, {"fehler": "texte fehlt"})
            with ampel:
                try:
                    vektoren = text_modell.holen().einbetten(texte)
                except Exception as fehler:  # noqa: BLE001 – Antwort statt Absturz
                    return self.antworten(503, {"fehler": str(fehler)})
            return self.antworten(
                200, {"modell": TEXT_MODELL["name"], "dim": TEXT_MODELL["dim"], "vektoren": vektoren}
            )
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
        print("Modell geladen:", TEXT_MODELL["name"])
        return 0
    if befehl == "pruefen":
        print(json.dumps({"ocr": shutil.which("tesseract") is not None, "staedte": STAEDTE.exists()}))
        return 0
    try:
        os.nice(10)
    except OSError:
        pass
    threading.Thread(target=aufraeumer, daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", zahl("INHALT_PORT", 5001)), Anfrage)
    server.daemon_threads = True
    print(f"Inhaltsdienst auf :{server.server_port}, parallel {PARALLEL}", flush=True)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
