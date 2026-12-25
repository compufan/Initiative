"""Handschrift lesen: eine Textzeile (Bildausschnitt) -> Text und Sicherheit.

Modell: EpsilonGreedy/TrOCR_small_german_handwritten (AFL-3.0, weitertrainiert
aus Microsofts trocr-small-handwritten mit fhswf/german_handwriting). Die
AFL-3.0 passt nicht zur GPL-3.0: Das Modell bleibt in diesem Dienst auf dem
Server, wird nie an Geräte ausgeliefert und nicht ins Abbild gelegt, sondern
beim ersten Bedarf von der Quelle geholt (docs/LIZENZEN.md).

`handschrift_enc.onnx` und `handschrift_dec.onnx` sind nur die Rechenpläne;
ihre Gewichte liest onnxruntime unverändert aus `model.safetensors` daneben.
"""

from __future__ import annotations

import shutil
from pathlib import Path

QUELLE = (
    "https://huggingface.co/EpsilonGreedy/TrOCR_small_german_handwritten/resolve/"
    "8a47330344ecaa97da08880a5223cfcb6ebdd844/"
)
MODELL = {
    "name": "TrOCR small, deutsche Handschrift",
    "kurz": "trocr-small-deutsch",
    "dateien": {
        "model.safetensors": (QUELLE + "model.safetensors", "bc441a179254942670fd351c49086c69f20635e063d0053ae31052b05482f02d"),
        "tokenizer.json": (QUELLE + "tokenizer.json", "40bc714001008e5dc62303941dc5c0584d8b9fa69c6032bea37b1deb00d77711"),
    },
}
START, ENDE = 0, 2
# Mehr Zeichenstücke hat keine Zeile; das Modell kennt höchstens 512.
LAENGE = 80


class Leser:
    def __init__(self, ordner: Path, threads: int) -> None:
        import cv2
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer

        optionen = ort.SessionOptions()
        optionen.intra_op_num_threads = threads
        optionen.inter_op_num_threads = 1
        optionen.enable_cpu_mem_arena = False
        self.cv2, self.np = cv2, np

        def plan(name: str):
            # Neben die Gewichte: onnxruntime sucht sie nur im selben Ordner.
            ziel = ordner / name
            shutil.copyfile(Path(__file__).resolve().parent / name, ziel)
            return ort.InferenceSession(str(ziel), optionen, providers=["CPUExecutionProvider"])

        self.sehen = plan("handschrift_enc.onnx")
        self.schreiben = plan("handschrift_dec.onnx")
        self.zerleger = Tokenizer.from_file(str(ordner / "tokenizer.json"))

    def zeile(self, bild) -> tuple[str, float]:
        """BGR-Ausschnitt -> (Text, mittlere Sicherheit je Zeichenstück 0..1)."""
        np = self.np
        x = self.cv2.resize(bild, (384, 384), interpolation=self.cv2.INTER_CUBIC)
        x = ((x[:, :, ::-1].astype(np.float32) / 255 - 0.5) / 0.5).transpose(2, 0, 1)[None]
        gesehen = self.sehen.run(None, {"x": np.ascontiguousarray(x)})[0]
        folge, sicher = [START], []
        for _ in range(LAENGE):
            p = self.schreiben.run(None, {"ids": np.array([folge], np.int64), "h": gesehen})[0][0]
            n = int(p.argmax())
            p = p - p.max()
            sicher.append(float(1 / np.exp(p).sum()))
            if n == ENDE:
                break
            folge.append(n)
            # Dreht es sich im Kreis, ist es keine Schrift.
            if len(folge) > 12 and folge[-4:] == folge[-8:-4] == folge[-12:-8]:
                return "", 0.0
        text = self.zerleger.decode(folge[1:], skip_special_tokens=True).strip()
        return text, float(np.mean(sicher))
