"""Stufe 4: Gesichter in Fotos und Videobildern finden und beschreiben.

Zwei Modellpaare, gewählt von der API je Instanz – ihre Vektoren sind nicht
miteinander vergleichbar und tragen deshalb immer den Namen des Modells:

  * `sface` (Vorgabe): YuNet (MIT) findet, SFace (Apache-2.0) beschreibt; beide
    aus dem OpenCV Zoo, gerechnet mit OpenCV,
  * `buffalo_l`: SCRFD und ArcFace von InsightFace. Die Gewichte sind NUR für
    nicht-kommerzielle Forschung frei; sie gehören nicht zu diesem Programm und
    werden erst geholt, wenn ein globaler Admin das in der Verwaltung mit dem
    Lizenzhinweis bestätigt hat. Hier steht nur eigener Code dazu.

Der Dienst merkt sich nichts: Vektoren gehen an die API, die sie nur mit den
Vorlagen von Leuten vergleicht, die zugestimmt haben, und danach verwirft.
"""

from __future__ import annotations

# Kleiner sucht er im Bild: Ab hier rechnet YuNet sonst Sekunden und findet
# kaum mehr (gemessen, siehe docs/DEPLOYMENT.md).
KANTE = 1280
# Schmalere Gesichter (Punkte im Original) taugen nicht zum Wiedererkennen.
MIN_BREITE = 32
SICHER = 0.7
# So viele je Bild, die grössten zuerst – Gruppenfotos ja, Stadien nein.
HOECHSTENS = 60
# Wo die fünf Punkte (Augen, Nase, Mundwinkel) im 112×112-Ausschnitt liegen,
# auf den ArcFace-Modelle gelernt sind.
LAGE = (
    (38.2946, 51.6963),
    (73.5318, 51.5014),
    (56.0252, 71.7366),
    (41.5493, 92.3655),
    (70.7299, 92.2041),
)


def _laenge1(v):
    import numpy as np

    v = np.asarray(v, np.float32).reshape(-1)
    return (v / max(float(np.linalg.norm(v)), 1e-9)).astype(np.float32)


def verkleinern(bild, kante: int):
    """-> (Bild, Faktor); vergrössert nie."""
    import cv2

    f = kante / max(bild.shape[:2])
    if f >= 1:
        return bild, 1.0
    return cv2.resize(bild, None, fx=f, fy=f, interpolation=cv2.INTER_AREA), f


class Sface:
    """YuNet + SFace. Je Gesicht 15 Werte: Kasten, fünf Punkte, Sicherheit."""

    def __init__(self, ordner, threads: int = 1):
        import cv2

        cv2.setNumThreads(threads)
        self.finder = cv2.FaceDetectorYN.create(
            str(ordner / "yunet.onnx"), "", (320, 320), SICHER, 0.3, 500
        )
        self.kenner = cv2.FaceRecognizerSF.create(str(ordner / "sface.onnx"), "")

    def finden(self, bild) -> list:
        klein, f = verkleinern(bild, KANTE)
        self.finder.setInputSize((klein.shape[1], klein.shape[0]))
        _, zeilen = self.finder.detect(klein)
        aus = []
        for z in zeilen if zeilen is not None else []:
            z = z.copy()
            z[:14] /= f
            aus.append(z)
        return aus

    def vektor(self, bild, z):
        return _laenge1(self.kenner.feature(self.kenner.alignCrop(bild, z)))


class BuffaloL:
    """SCRFD (640×640) + ArcFace ResNet-50; `sitzung` baut onnxruntime-Sitzungen."""

    SEITE = 640

    def __init__(self, ordner, sitzung):
        self.finder = sitzung(ordner / "finden.onnx")
        self.kenner = sitzung(ordner / "kennen.onnx")

    def finden(self, bild) -> list:
        import cv2
        import numpy as np

        s = self.SEITE
        klein, f = verkleinern(bild, s)
        feld = np.zeros((s, s, 3), np.uint8)
        feld[: klein.shape[0], : klein.shape[1]] = klein
        x = (feld[..., ::-1].astype(np.float32) - 127.5) / 128.0
        roh = self.finder.run(None, {self.finder.get_inputs()[0].name: x.transpose(2, 0, 1)[None]})
        zeilen = scrfd_lesen(roh, s)
        if not len(zeilen):
            return []
        behalten = cv2.dnn.NMSBoxes(zeilen[:, :4].tolist(), zeilen[:, 14].tolist(), SICHER, 0.4)
        zeilen = zeilen[np.asarray(behalten).reshape(-1)]
        zeilen[:, :14] /= f
        return list(zeilen)

    def vektor(self, bild, z):
        import cv2
        import numpy as np

        von = np.asarray(z[4:14], np.float32).reshape(5, 2)
        lage, _ = cv2.estimateAffinePartial2D(
            von, np.asarray(LAGE, np.float32), method=cv2.LMEDS
        )
        if lage is None:
            raise ValueError("Gesicht nicht auszurichten")
        k = cv2.warpAffine(bild, lage, (112, 112))
        x = (k[..., ::-1].astype(np.float32) - 127.5) / 127.5
        name = self.kenner.get_inputs()[0].name
        return _laenge1(self.kenner.run(None, {name: x.transpose(2, 0, 1)[None]})[0])


def scrfd_lesen(roh: list, seite: int):
    """Die neun Ausgaben (drei Raster × Sicherheit, Kasten, Punkte; je zwei
    Anker) -> Zeilen wie bei YuNet: x, y, b, h, 5 × (x, y), Sicherheit."""
    import numpy as np

    nach_form = {(a.reshape(-1, a.shape[-1]).shape): a.reshape(-1, a.shape[-1]) for a in roh}
    teile = []
    for schritt in (8, 16, 32):
        n = seite // schritt
        try:
            sicher, kasten, punkte = (nach_form[(n * n * 2, breite)] for breite in (1, 4, 10))
        except KeyError as fehler:
            raise RuntimeError("Unerwartetes Gesichtsmodell") from fehler
        gut = sicher[:, 0] >= SICHER
        y, x = np.mgrid[:n, :n].astype(np.float32) * schritt
        mitte = np.repeat(np.stack([x, y], -1).reshape(-1, 2), 2, axis=0)[gut]
        weg, punkte = kasten[gut] * schritt, punkte[gut] * schritt
        ecke = mitte - weg[:, :2]
        teile.append(
            np.hstack([
                ecke,
                mitte + weg[:, 2:] - ecke,
                (punkte.reshape(-1, 5, 2) + mitte[:, None]).reshape(-1, 10),
                sicher[gut],
            ])
        )  # fmt: skip
    return np.concatenate(teile).astype(np.float32)


def ausschnitt(bild, z, kante: int = 160) -> str:
    """Das Gesicht mit etwas Rand als JPEG (base64) – zum Auswählen."""
    import base64

    import cv2

    hoehe, breite = bild.shape[:2]
    x, y, b, h = (float(w) for w in z[:4])
    rand = 0.35 * max(b, h)
    x0, y0 = max(0, int(x - rand)), max(0, int(y - rand))
    x1, y1 = min(breite, int(x + b + rand)), min(hoehe, int(y + h + rand))
    if x1 - x0 < 2 or y1 - y0 < 2:
        return ""
    stueck, _ = verkleinern(bild[y0:y1, x0:x1], kante)
    gut, roh = cv2.imencode(".jpg", stueck, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return base64.b64encode(roh.tobytes()).decode() if gut else ""


def beschreiben(modell, bild, bilder: bool = False, vektoren: bool = True) -> list[dict]:
    """Alle brauchbaren Gesichter, das grösste zuerst. `kasten`: x, y, Breite,
    Höhe als Anteil am (richtig gedrehten) Bild – unabhängig von der Grösse."""
    hoehe, breite = bild.shape[:2]
    gefunden = [z for z in modell.finden(bild) if min(z[2], z[3]) >= MIN_BREITE]
    gefunden.sort(key=lambda z: -float(z[2] * z[3]))
    aus = []
    for z in gefunden[:HOECHSTENS]:
        x0, y0 = max(0.0, float(z[0]) / breite), max(0.0, float(z[1]) / hoehe)
        x1 = min(1.0, float(z[0] + z[2]) / breite)
        y1 = min(1.0, float(z[1] + z[3]) / hoehe)
        if x1 <= x0 or y1 <= y0:
            continue
        g = {
            "kasten": [round(w, 5) for w in (x0, y0, x1 - x0, y1 - y0)],
            "sicherheit": round(float(z[14]), 3),
        }
        if vektoren:
            g["vektor"] = modell.vektor(bild, z).tolist()
        if bilder:
            g["bild"] = ausschnitt(bild, z)
        aus.append(g)
    return aus
