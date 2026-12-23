"""Tests für den Inhaltsdienst: OCR (PP-OCRv6, Ersatz Tesseract).

Aufruf: `cd deploy/inhalt && python3 -m unittest -v test_dienst.py`.
Der Rauchtest braucht numpy, opencv-python-headless, onnxruntime,
pypdfium2 und Pillow (nur für das Testbild) und lädt beim ersten Lauf die
OCR-Modelle (~31 MB, Prüfsumme fest) nach `INHALT_MODELLE`.
"""

import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

os.environ.setdefault("INHALT_MODELLE", str(Path(tempfile.gettempdir()) / "inhalt-modelle-test"))

import dienst  # noqa: E402

SCHRIFT = Path("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf")
ALLES_DA = all(
    importlib.util.find_spec(m) for m in ("numpy", "cv2", "onnxruntime", "pypdfium2", "PIL")
) and SCHRIFT.exists()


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


if __name__ == "__main__":
    unittest.main()
