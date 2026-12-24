"""Tests für den Inhaltsdienst: OCR (PP-OCRv6, Ersatz Tesseract), Bilder und
Videos (SigLIP 2, ffmpeg), Gesprochenes (ohne Modelle), Speicherverwaltung.

Aufruf: `cd deploy/inhalt && python3 -m unittest -v test_dienst.py`.
Der Rauchtest braucht numpy, opencv-python-headless, onnxruntime,
pypdfium2 und Pillow (nur für das Testbild) und lädt beim ersten Lauf die
OCR-Modelle (~31 MB, Prüfsumme fest) nach `INHALT_MODELLE`; der Bildtest
braucht dazu sentencepiece und ffmpeg und lädt SigLIP 2 (~510 MB).
"""

import importlib.util
import os
import re
import shutil
import subprocess
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

os.environ.setdefault("INHALT_MODELLE", str(Path(tempfile.gettempdir()) / "inhalt-modelle-test"))

import dienst  # noqa: E402

SCHRIFT = Path("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf")
ALLES_DA = all(
    importlib.util.find_spec(m) for m in ("numpy", "cv2", "onnxruntime", "pypdfium2", "PIL")
) and SCHRIFT.exists()


def server(test: unittest.TestCase, klasse) -> int:
    s = ThreadingHTTPServer(("127.0.0.1", 0), klasse)
    s.daemon_threads = True
    threading.Thread(target=s.serve_forever, daemon=True).start()
    test.addCleanup(s.server_close)
    test.addCleanup(s.shutdown)
    return s.server_port


def quelle_fuer(roh: bytes):
    """Wie der Zugang der API: ein Pfad, Bereiche."""

    class Quelle(BaseHTTPRequestHandler):
        def log_message(self, *_a):
            pass

        def do_GET(self):
            m = re.match(r"bytes=(\d+)-(\d*)", self.headers.get("range", "bytes=0-"))
            teil = roh[int(m[1]) : int(m[2]) + 1 if m[2] else None]
            self.send_response(206)
            self.send_header("content-length", str(len(teil)))
            self.send_header("content-range", f"bytes {m[1]}-{int(m[1]) + len(teil) - 1}/{len(roh)}")
            self.end_headers()
            try:
                self.wfile.write(teil)
            except OSError:
                pass

    return Quelle


class Woerterbuch(unittest.TestCase):
    def test_paddle_yml_ohne_yaml_bibliothek(self):
        with tempfile.TemporaryDirectory() as ordner:
            yml = Path(ordner) / "rec.yml"
            yml.write_text(
                "PostProcess:\n  name: CTCLabelDecode\n  character_dict:\n"
                "  - '!'\n  - ''''\n  - a\n  - ß\n  - ä\nAnderes:\n  - nein\n",
                encoding="utf-8",
            )
            self.assertEqual(dienst.woerterbuch(yml), ["!", "'", "a", "ß", "ä"])


@unittest.skipUnless(importlib.util.find_spec("cv2"), "opencv fehlt")
class Heif(unittest.TestCase):
    """HEIC/AVIF vom iPhone. (Echte Kachelbilder, auch gedrehte, sind von Hand
    geprüft – ein frei lizenziertes für das Repository fehlt.)"""

    @unittest.skipUnless(dienst.heif_bereit() and shutil.which("heif-enc"), "libheif-examples fehlt")
    def test_heic_wird_ein_bild_und_kaputtes_ein_fehler(self):
        import cv2
        import numpy as np

        with tempfile.TemporaryDirectory() as ordner:
            quelle, heic = f"{ordner}/a.png", f"{ordner}/a.heic"
            bild = np.zeros((480, 640, 3), np.uint8)
            bild[:, :320] = (0, 0, 220)  # links rot (BGR)
            cv2.imwrite(quelle, bild)
            if subprocess.run(["heif-enc", "-o", heic, quelle], capture_output=True).returncode:
                # Neuere libheif lädt den Encoder als eigenes Paket nach.
                self.skipTest("heif-enc ohne HEVC-Encoder")
            gelesen = dienst.bild_lesen(heic)
            self.assertEqual(gelesen.shape, (480, 640, 3))
            self.assertGreater(int(gelesen[240, 80, 2]), 180)
            self.assertLess(int(gelesen[240, 560, 2]), 40)
            Path(heic).write_bytes(Path(heic).read_bytes()[:300])
            # Kaputt heisst Fehler (422) – 415 hiesse „kann ich noch nicht“.
            with self.assertRaises(ValueError) as f:
                dienst.bild_lesen(heic)
            self.assertNotIsInstance(f.exception, dienst.NichtLesbar)

    def test_ohne_werkzeug_nicht_lesbar(self):
        with tempfile.NamedTemporaryFile() as datei:
            datei.write(b"\0\0\0\x18ftypheic" + bytes(16))
            datei.flush()
            with mock.patch.object(dienst, "heif_bereit", return_value=False):
                with self.assertRaises(dienst.NichtLesbar):
                    dienst.bild_lesen(datei.name)


@unittest.skipUnless(importlib.util.find_spec("numpy"), "numpy fehlt")
class Ersatz(unittest.TestCase):
    def test_tesseract_wenn_pp_ocr_nichts_bringt(self):
        import numpy as np

        bild = np.full((40, 200), 255, np.uint8)
        with (
            mock.patch.object(dienst.ocr_modell, "holen", side_effect=RuntimeError("kein Modell")),
            mock.patch.object(dienst.shutil, "which", return_value="/usr/bin/tesseract"),
            mock.patch.object(dienst, "tesseract", return_value="Größe der Wohnung: 84 m²") as t,
        ):
            erg = dienst.ocr(bild)
        t.assert_called_once()
        self.assertEqual(erg["werkzeug"], "tesseract")
        self.assertIn("Größe", erg["text"])


@unittest.skipUnless(ALLES_DA, "OCR-Abhängigkeiten oder Schrift fehlen")
class Rauchtest(unittest.TestCase):
    """Ein „Scan“ (PDF nur aus einem Bild, mit Rauschen) muss lesbar sein."""

    def test_gescannte_pdf_seite_mit_umlauten(self):
        import numpy as np
        from PIL import Image, ImageDraw, ImageFont

        seite = Image.new("L", (1654, 2339), 255)
        malen = ImageDraw.Draw(seite)
        schrift = ImageFont.truetype(str(SCHRIFT), 30)
        zeilen = [
            "Mietvertrag für die Wohnung im Erdgeschoss",
            "Größe der Wohnung: 84 Quadratmeter",
            "Die Übergabe erfolgt am Montag, den 3. März.",
        ]
        for i, zeile in enumerate(zeilen):
            malen.text((140, 200 + i * 60), zeile, font=schrift, fill=0)
        pixel = np.asarray(seite, dtype=np.int16)
        pixel = pixel + np.random.default_rng(7).normal(0, 10, pixel.shape)
        seite = Image.fromarray(np.clip(pixel, 0, 255).astype(np.uint8))
        with tempfile.NamedTemporaryFile(suffix=".pdf") as pdf:
            seite.save(pdf.name, "PDF", resolution=200)
            erg = dienst.extrahieren(pdf.name, "application/pdf")
        text = " ".join(s["text"] for s in erg["stuecke"])
        self.assertTrue(erg["ocr"])
        self.assertIn("Größe der Wohnung", text)
        self.assertIn("Übergabe", text)
        self.assertIn("März", text)

    def test_ocr_einstieg_fuer_fotos(self):
        import numpy as np
        from PIL import Image, ImageDraw, ImageFont

        bild = Image.new("RGB", (900, 200), (230, 225, 210))
        schrift = ImageFont.truetype(str(SCHRIFT), 44)
        ImageDraw.Draw(bild).text((30, 70), "Straße der größten Linden", font=schrift, fill=(20, 20, 60))
        erg = dienst.ocr(np.asarray(bild)[..., ::-1])  # BGR wie bei OpenCV
        self.assertEqual(erg["werkzeug"], "pp-ocr")
        self.assertIn("Straße der größten Linden", erg["text"])
        self.assertGreater(erg["sicherheit"], dienst.OCR_SICHER)


class Speicher(unittest.TestCase):
    """Nie mehr Modelle zugleich, als unter die Grenze passen."""

    def setUp(self):
        alt = list(dienst.Verzoegert.alle)
        dienst.Verzoegert.alle.clear()
        self.addCleanup(lambda: dienst.Verzoegert.alle.__setitem__(slice(None), alt))
        for p in (
            mock.patch.object(dienst, "speicher_grenze_mb", return_value=900),
        ):
            p.start()
            self.addCleanup(p.stop)
        self.a, self.b, self.c = (dienst.Verzoegert(n, object, mb=350) for n in "abc")

    def test_das_am_laengsten_unbenutzte_geht_zuerst(self):
        self.a.holen()
        self.b.holen()
        self.a.holen()
        self.c.holen()
        self.assertEqual([v.geladen() for v in (self.a, self.b, self.c)], [True, False, True])

    def test_was_gerade_rechnet_bleibt(self):
        with self.a.benutzen(), self.b.benutzen():
            with self.assertRaises(dienst.KeinPlatz):
                dienst.platz_schaffen(350, self.c, warten=0.05)
            self.assertTrue(self.a.geladen() and self.b.geladen())
        self.c.holen()
        self.assertTrue(self.c.geladen())


class VideoAngaben(unittest.TestCase):
    def test_gps_aus_den_mp4_angaben(self):
        self.assertEqual(dienst.ort_aus_tags({"location": "+48.1370+011.5750/"}), (48.137, 11.575))
        self.assertEqual(
            dienst.ort_aus_tags({"com.apple.quicktime.location.iso6709": "-33.86+151.20+012/"}),
            (-33.86, 151.20),
        )
        self.assertIsNone(dienst.ort_aus_tags({"location": "+00.0000+000.0000/"}))
        self.assertIsNone(dienst.ort_aus_tags({}))


@unittest.skipUnless(
    ALLES_DA and importlib.util.find_spec("sentencepiece") and shutil.which("ffmpeg"),
    "sentencepiece oder ffmpeg fehlt",
)
class Bilder(unittest.TestCase):
    """Deutsche Wörter finden das richtige gemalte Bild – als Foto und als
    Stelle in einem Video, das über die echte Schnittstelle gelesen wird."""

    # Wie `vektoren::SCHWELLE_BILD` in der API.
    SCHWELLE = 0.055

    @classmethod
    def setUpClass(cls):
        from PIL import Image, ImageDraw

        cls.ordner = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.ordner.cleanup)
        kreis = Image.new("RGB", (640, 480), "white")
        ImageDraw.Draw(kreis).ellipse((180, 100, 460, 380), fill=(220, 20, 20))
        dreieck = Image.new("RGB", (640, 480), "white")
        ImageDraw.Draw(dreieck).polygon([(320, 60), (120, 420), (520, 420)], fill=(20, 60, 220))
        for name, bild in (("kreis", kreis), ("dreieck", dreieck)):
            bild.save(f"{cls.ordner.name}/{name}.png")
        cls.video = f"{cls.ordner.name}/film.mp4"
        # 8 s Kreis, 8 s Dreieck; die Inhaltsliste steht am Ende der Datei.
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y"]
            + [t for n in ("kreis", "dreieck")
               for t in ("-loop", "1", "-t", "8", "-r", "10", "-i", f"{cls.ordner.name}/{n}.png")]
            + ["-filter_complex", "[0][1]concat=n=2,format=yuv420p", "-c:v", "libx264", "-force_key_frames", "8",
               "-metadata", "location=+48.1370+011.5750/", cls.video],
            check=True,
        )  # fmt: skip
        with dienst.bild_text_modell.benutzen() as modell:
            cls.fragen = modell.einbetten(["roter Kreis", "blaues Dreieck", "Hund am Strand"])

    def punkte(self, vektor):
        return [sum(a * b for a, b in zip(f, vektor)) for f in self.fragen]

    def test_fotos(self):
        for name, treffer, daneben in (("kreis", 0, 1), ("dreieck", 1, 0)):
            erg = dienst.foto(f"{self.ordner.name}/{name}.png")
            self.assertEqual((len(erg["vektor"]), erg["text"]), (768, ""))
            p = self.punkte(erg["vektor"])
            self.assertGreater(p[treffer], self.SCHWELLE)
            self.assertGreater(p[treffer], p[daneben] + 0.02)
            self.assertLess(p[2], self.SCHWELLE)

    def test_video_ueber_die_schnittstelle(self):
        import json

        roh = Path(self.video).read_bytes()
        quelle, api = server(self, quelle_fuer(roh)), server(self, dienst.Anfrage)

        def fragen(pfad, **mehr):
            q = urllib.parse.urlencode({"port": quelle, "pfad": "/abc", "mime": "video/mp4", **mehr})
            anfrage = urllib.request.Request(f"http://127.0.0.1:{api}{pfad}?{q}", method="POST", data=b"")
            offen = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with offen.open(anfrage, timeout=120) as a:
                return json.load(a)

        info = fragen("/video/info")
        self.assertAlmostEqual(info["dauerMs"], 16000, delta=200)
        self.assertEqual((info["lat"], info["lon"]), (48.137, 11.575))
        for sparsam in (0, 1):
            erg = fragen("/video/bilder", von=0, bis=16000, schritt=3000, sparsam=sparsam)
            self.assertEqual(len(erg["bilder"]), 2, "gleiche Bilder zählen einmal")
            p = [self.punkte(b["vektor"]) for b in erg["bilder"]]
            self.assertGreater(p[0][0], p[1][0])
            self.assertGreater(p[1][1], self.SCHWELLE)
            self.assertLess(erg["bilder"][0]["ms"], 1000)
            self.assertAlmostEqual(erg["bilder"][1]["ms"], 8000, delta=1000)
        with self.assertRaises(urllib.error.HTTPError) as fehler:
            fragen("/video/info", mime="application/x-mpegurl")
        self.assertEqual(fehler.exception.code, 415)


@unittest.skipUnless(importlib.util.find_spec("numpy"), "numpy fehlt")
class Gesprochenes(unittest.TestCase):
    """Alles um die Erkennung herum; sie selbst läuft in der CI im Container."""

    RATE = 16000

    def setUp(self):
        import numpy as np
        import ton

        self.np, self.ton = np, ton

    def test_portionen_schneiden_lange_rede_an_leiser_stelle(self):
        rng = self.np.random.default_rng(1)
        rede = rng.standard_normal(50 * self.RATE).astype(self.np.float32) * 0.1
        rede[18 * self.RATE : 18 * self.RATE + 4000] *= 0.001
        teile = self.ton.portionen(rede, [(0, len(rede))], 20.0)
        self.assertEqual(teile[0][0], 0)
        self.assertAlmostEqual(teile[0][1] / self.RATE, 18.1, delta=0.2)
        for (_, b), (a, _) in zip(teile, teile[1:]):
            self.assertEqual(a, b, "nichts geht verloren")
        self.assertEqual(teile[-1][1], len(rede))
        self.assertTrue(all(b - a <= 20 * self.RATE for a, b in teile))
        self.assertEqual(self.ton.portionen(rede, [], 20.0), [])

    def test_ausrichten_findet_die_rahmen(self):
        np = self.np
        # Rahmen: leer A A leer B B (gleiche Marken brauchen Leere dazwischen).
        werte = np.full((7, 3), -9.0, np.float32)
        for t, m in enumerate([0, 1, 1, 0, 1, 2, 2]):
            werte[t, m] = -0.1
        self.assertEqual(self.ton.ctc_pfad(werte, [1, 1, 2], 0), [(1, 3), (4, 5), (5, 7)])
        self.assertIsNone(self.ton.ctc_pfad(werte[:2], [1, 1, 2], 0))

    def test_stuecke_enden_an_saetzen_und_pausen(self):
        worte = [(i * 0.5, i * 0.5 + 0.4, "ja" + ("." if i in (3, 30) else "")) for i in range(50)]
        s = self.ton.stuecke([*worte, (60.0, 60.5, "Später.")])
        self.assertEqual([x["von"] for x in s], [0, 15500, 60000])
        self.assertEqual(s[-1], {"von": 60000, "bis": 60500, "text": "Später."})
        self.assertTrue(all(x["bis"] - x["von"] <= 30000 for x in s))

    def test_schleifen_fallen_auf(self):
        self.assertTrue(self.ton.schleife([5, 6, 7] * 12))
        self.assertFalse(self.ton.schleife(list(range(40))))

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg fehlt")
    def test_ton_aus_dateien(self):
        with tempfile.TemporaryDirectory() as ordner:
            ziel = Path(ordner)
            ff = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi"]
            subprocess.run([*ff, "-i", "sine=440:d=4", f"{ziel}/a.wav"], check=True)
            subprocess.run([*ff, "-i", "testsrc=s=64x64:d=1", f"{ziel}/stumm.mp4"], check=True)

            def adresse(name):
                return f"http://127.0.0.1:{server(self, quelle_fuer((ziel / name).read_bytes()))}/x"

            laut = dienst.ton_lesen(adresse("a.wav"), "audio/wav", 1000, 60000)
            self.assertAlmostEqual(len(laut) / self.RATE, 3.0, delta=0.05)
            self.assertGreater(float(abs(laut).max()), 0.05)
            self.assertIsNone(dienst.ton_lesen(adresse("stumm.mp4"), "video/mp4", 0, 5000))
            with self.assertRaises(ValueError):
                dienst.ton_lesen(adresse("a.wav"), "audio/flac", 0, 5000)

    def abschnitt(self, sicherheit, sprachen=None, sprache="", dauer=30):
        """Ein Abschnitt mit nachgemachten Modellen."""
        np = self.np
        laut = np.full(dauer * self.RATE, 0.1, np.float32)
        stille = mock.MagicMock()
        stille.benutzen.return_value.__enter__.return_value.sprache.return_value = [(0, len(laut))]
        with (
            mock.patch.object(dienst, "modell_dateien"),
            mock.patch.object(dienst, "ton_lesen", return_value=laut),
            mock.patch.object(dienst, "stille_modell", stille),
            mock.patch.object(dienst, "_mitschreiben", return_value=([(0.5, 1.0, "Hallo.")], sicherheit)),
            mock.patch.object(dienst, "_hoeren", side_effect=lambda t: t) as hoeren,
            mock.patch.object(dienst, "_sprachen", return_value=sprachen),
            mock.patch.object(dienst, "_schreiben", return_value=[(0.0, 2.0, "Merhaba.")]),
        ):
            return dienst.ton_abschnitt("x", "audio/wav", 60000, 90000, sprache), hoeren.called

    def test_nur_bei_unsicherheit_fragt_er_whisper(self):
        import ton

        keine = dict.fromkeys(ton.WHISPER_SPRACHEN, 0.0)
        erg, gefragt = self.abschnitt(-0.01)
        self.assertEqual((erg["sprache"], gefragt), ("auto", False))
        self.assertEqual(erg["stuecke"][0]["von"], 60500)
        # Unsicher, aber doch Deutsch (Rauschen): Cohere bleibt.
        erg, gefragt = self.abschnitt(-0.3, {**keine, "de": 0.9})
        self.assertEqual((erg["sprache"], gefragt), ("auto", True))
        erg, _ = self.abschnitt(-0.6, {**keine, "tr": 0.9})
        self.assertEqual((erg["sprache"], erg["stuecke"][0]["text"][:8]), ("tr", "Merhaba."))
        self.assertIn("Whisper", erg["modell"])
        # Kauderwelsch kommt nicht in den Index.
        self.assertEqual(self.abschnitt(-0.9, sprache="auto")[0]["stuecke"], [])

    def test_abschnitt_endet_leise_und_kommt_voran(self):
        erg, _ = self.abschnitt(-0.01)
        self.assertFalse(erg["ende"])
        self.assertTrue(80000 <= erg["bisMs"] <= 90000)
        erg, _ = self.abschnitt(-0.01, dauer=12)
        self.assertEqual((erg["ende"], erg["bisMs"]), (True, 90000))

    def test_fehlende_modelle_holt_der_hintergrund(self):
        with tempfile.TemporaryDirectory() as ordner:
            geholt = threading.Event()
            with (
                mock.patch.object(dienst, "MODELLE", Path(ordner)),
                mock.patch.object(dienst, "HERUNTERLADEN", True),
                mock.patch.object(dienst, "modell_holen", side_effect=lambda _m: geholt.set()),
            ):
                with self.assertRaises(dienst.KeinPlatz):
                    dienst.modell_dateien(dienst.TON_ERSATZ)
                self.assertTrue(geholt.wait(5))


if __name__ == "__main__":
    unittest.main()
