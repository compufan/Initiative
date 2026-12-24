"""Gesprochenes erkennen (Stufe 3) – die Rechenteile, ohne Dienst und Netz.

Alles rechnet auf 16-kHz-Mono-Ton (numpy float32) mit onnxruntime-Sitzungen,
die der Aufrufer (`dienst.py`) lädt und entlädt:

  * `Stille`   – Silero VAD: wo wird überhaupt gesprochen?
  * `Cohere`   – Cohere Transcribe 2 Nano, 14 Sprachen; die Zeit je Wort kommt
                 aus dem zweiten Ausgang des Encoders (CTC-Ausrichtung).
  * `WhisperOhr`, `WhisperFeder` – Whisper small: erkennt die Sprache, wenn
                 Cohere unsicher ist, und schreibt mit, was Cohere nicht kann
                 (Tschechisch, Türkisch, Ukrainisch …).

Heraus kommen Stücke `{"von", "bis", "text"}` in Millisekunden.
"""

from __future__ import annotations

import re
import unicodedata

import numpy as np

RATE = 16_000
# Sprachen von Cohere Transcribe 2 Nano; alles andere schreibt Whisper mit.
COHERE_SPRACHEN = ("ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh")
# Die 99 Sprachen von Whisper, in der Reihenfolge ihrer Tokens.
WHISPER_SPRACHEN = (
    "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur "
    "hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si "
    "km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha "
    "ba jw su"
).split()


# ---------------------------------------------------------------- Merkmale


def mel_filter(baender: int, fenster: int) -> np.ndarray:
    """Mel-Bänder nach Slaney (wie librosa), bis 8 kHz: (Bänder, Frequenzen)."""
    knick, log_schritt = 1000.0, np.log(6.4) / 27

    def zu_mel(h):
        return np.where(h >= knick, 15 + np.log(np.maximum(h, 1e-9) / knick) / log_schritt, h * 3 / 200)

    def zu_hz(m):
        return np.where(m >= 15, knick * np.exp(log_schritt * (m - 15)), m * 200 / 3)

    f = np.linspace(0, RATE / 2, fenster // 2 + 1)
    p = zu_hz(np.linspace(zu_mel(np.float64(0)), zu_mel(np.float64(RATE / 2)), baender + 2))
    d, r = np.diff(p), p[:, None] - f[None]
    w = np.maximum(0, np.minimum(-r[:-2] / d[:-1, None], r[2:] / d[1:, None]))
    return (w * (2 / (p[2:] - p[:-2]))[:, None]).astype(np.float32)


def leistung(ton: np.ndarray, n_fft: int, fenster: np.ndarray, hop: int, spiegeln: bool) -> np.ndarray:
    """Leistungsspektrum (Rahmen, Frequenzen), Rahmen mittig wie torch.stft."""
    rand = n_fft // 2
    ton = np.pad(ton, rand, mode="reflect" if spiegeln and len(ton) > rand else "constant")
    rahmen = np.lib.stride_tricks.sliding_window_view(ton, n_fft)[::hop]
    voll = np.zeros(n_fft, np.float32)
    links = (n_fft - len(fenster)) // 2
    voll[links : links + len(fenster)] = fenster
    aus = np.empty((len(rahmen), n_fft // 2 + 1), np.float32)
    for i in range(0, len(rahmen), 512):  # in Teilen: weniger Speicher
        s = np.fft.rfft(rahmen[i : i + 512] * voll, axis=1)
        aus[i : i + 512] = s.real**2 + s.imag**2
    return aus


# ---------------------------------------------------------------- Stille


class Stille:
    """Silero VAD (v5/v6, ONNX): 32-ms-Schritte -> Wahrscheinlichkeit für Sprache."""

    SCHRITT, VORLAUF = 512, 64

    def __init__(self, sitzung) -> None:
        self.sitzung = sitzung

    def werte(self, ton: np.ndarray) -> np.ndarray:
        n = -(-len(ton) // self.SCHRITT)
        ton = np.pad(ton, (self.VORLAUF, n * self.SCHRITT - len(ton)))
        zustand = np.zeros((2, 1, 128), np.float32)
        rate = np.array(RATE, np.int64)
        aus = np.empty(n, np.float32)
        for i in range(n):
            a = i * self.SCHRITT
            x = ton[None, a : a + self.VORLAUF + self.SCHRITT]
            p, zustand = self.sitzung.run(None, {"input": x, "state": zustand, "sr": rate})
            aus[i] = p[0, 0]
        return aus

    def sprache(self, ton: np.ndarray) -> list[tuple[int, int]]:
        """Abschnitte mit Sprache (Abtastwerte). Grosszügig: 0,4 s Rand,
        Pausen unter 1,5 s bleiben drin – übersprungen wird nur echte Stille."""
        p = self.werte(ton)
        an = p >= 0.35
        if not an.any():
            return []
        kanten = np.flatnonzero(np.diff(np.concatenate(([0], an.view(np.int8), [0]))))
        rand = int(0.4 * RATE)
        aus: list[list[int]] = []
        for a, b in zip(kanten[::2], kanten[1::2]):
            # Unter 0,1 s ist es ein Knacken, kein Wort.
            if b - a < 3:
                continue
            von, bis = max(0, a * self.SCHRITT - rand), min(len(ton), b * self.SCHRITT + rand)
            if aus and von - aus[-1][1] < int(0.7 * RATE):
                aus[-1][1] = bis
            else:
                aus.append([von, bis])
        return [(a, b) for a, b in aus]


def portionen(ton: np.ndarray, sprache: list[tuple[int, int]], hoechstens_s: float) -> list[tuple[int, int]]:
    """Sprachabschnitte in Portionen von höchstens `hoechstens_s`, geschnitten
    an der leisesten Stelle der letzten 5 s – wie im Original von Cohere.
    Nahe Abschnitte (Pause unter 3 s) bleiben zusammen: mehr Zusammenhang."""
    hoechstens = int(hoechstens_s * RATE)
    aus: list[tuple[int, int]] = []
    for a, b in sprache:
        if aus and a - aus[-1][1] < 3 * RATE and b - aus[-1][0] <= hoechstens:
            aus[-1] = (aus[-1][0], b)
            continue
        while b - a > hoechstens:
            ende = leise_stelle(ton[: a + hoechstens], a + hoechstens - 5 * RATE)
            aus.append((a, ende))
            a = ende
        if b - a > RATE // 5:
            aus.append((a, b))
    return aus


# ---------------------------------------------------------------- Cohere


class Cohere:
    """Cohere Transcribe 2 Nano (Apache-2.0), gierig dekodiert."""

    ENDE = 3

    def __init__(self, encoder, decoder, tok, tok_zeit) -> None:
        self.encoder, self.decoder, self.tok, self.tok_zeit = encoder, decoder, tok, tok_zeit
        self.leer = tok_zeit.token_to_id("▁")
        self.sicherheit = 0.0
        self.mel = mel_filter(128, 512)
        self.hann = np.hanning(400).astype(np.float32)
        self.ausgaben = [a.name for a in decoder.get_outputs()]
        self.vergangen = [e for e in decoder.get_inputs() if e.name.startswith("past_key_values.")]
        # „clean“: ohne Ähs und Wiederholungen – so sucht man danach.
        self.anfang = [
            tok.token_to_id(t)
            for t in ("▁", "<|startofcontext|>", "<|startoftranscript|>", "<|pnc|>", "<|clean|>")
        ]

    def merkmale(self, ton: np.ndarray) -> np.ndarray:
        rahmen = len(ton) // 160
        x = ton + 1e-5 * np.random.default_rng(len(ton)).standard_normal(len(ton), np.float32)
        x = np.concatenate((x[:1], x[1:] - 0.97 * x[:-1])).astype(np.float32)
        s = leistung(x, 512, self.hann, 160, False)[:rahmen] @ self.mel.T
        s = np.log(s + 2**-24)
        s -= s.mean(axis=0)
        s /= np.sqrt((s**2).sum(axis=0) / max(1, rahmen - 1)) + 1e-5
        return s[None].astype(np.float32)

    def erkennen(self, ton: np.ndarray, sprache: str = "") -> list[tuple[float, float, str]]:
        """-> Wörter mit Anfang und Ende in Sekunden. `sicherheit`: mittlere
        Log-Wahrscheinlichkeit je Token – gemessen bei seinen 14 Sprachen
        selten unter −0,1, bei fremden Sprachen fast nie über −0,2."""
        self.sicherheit = 0.0
        if len(ton) < RATE // 10:
            return []
        kodiert, zeiten = self.encoder.run(
            ["last_hidden_state", "word_timestamp_logits"], {"input_features": self.merkmale(ton)}
        )
        zeichen = sprache if sprache in COHERE_SPRACHEN else "unklang"
        text = self._schreiben(kodiert, [*self.anfang, self.tok.token_to_id(f"<|{zeichen}|>")], len(ton) / RATE)
        return self._ausrichten(text, zeiten[0], len(ton) / RATE) if text else []

    def _schreiben(self, kodiert, anfang: list[int], sekunden: float) -> str:
        eingabe = {
            "encoder_hidden_states": kodiert,
            **{e.name: np.zeros((1, e.shape[1], 0, e.shape[3]), np.float32) for e in self.vergangen},
        }
        ids, neu, summe = [], anfang, 0.0
        for _ in range(min(500, 24 + int(sekunden * 14))):
            eingabe["input_ids"] = np.array([neu], np.int64)
            aus = dict(zip(self.ausgaben, self.decoder.run(None, eingabe)))
            zeile = aus["logits"][0, -1]
            wahl = int(zeile.argmax())
            summe += float(zeile[wahl] - np.logaddexp.reduce(zeile.astype(np.float64)))
            self.sicherheit = summe / (len(ids) + 1)
            if wahl == self.ENDE:
                break
            ids.append(wahl)
            if schleife(ids):
                break
            neu = [wahl]
            for name, wert in aus.items():
                if name.startswith("present."):
                    eingabe["past_key_values." + name[8:]] = wert
        return self.tok.decode(ids, skip_special_tokens=True).strip()

    def _ausrichten(self, text: str, zeiten: np.ndarray, sekunden: float) -> list[tuple[float, float, str]]:
        """Wörter auf die Zeit legen (CTC, Viterbi; 80 ms genau)."""
        # Chinesisch und Japanisch schreiben ohne Leerzeichen: je Zeichen.
        worte = text.split()
        if len(worte) * 12 < len(text):
            worte = [z for z in text if not z.isspace()]
        marken: list[int] = []
        bis = []
        for w in worte:
            normal = unicodedata.normalize("NFKC", w).casefold()
            marken += [i for i in self.tok_zeit.encode(normal, add_special_tokens=False).ids if i != self.leer]
            bis.append(len(marken))
        pfad = ctc_pfad(zeiten, marken, self.leer) if marken else None
        aus, vorher = [], 0.0
        von = 0
        for i, w in enumerate(worte):
            if pfad is None:  # gleichmässig verteilen – besser als keine Zeit
                a, b = sekunden * i / len(worte), sekunden * (i + 1) / len(worte)
            elif bis[i] == von:  # nur ein Satzzeichen
                a = b = vorher
            else:
                a, b = pfad[von][0] * 0.08, pfad[bis[i] - 1][1] * 0.08
            aus.append((min(a, sekunden), min(b, sekunden), w))
            von, vorher = bis[i], b
        return aus


def ctc_pfad(werte: np.ndarray, marken: list[int], leer: int):
    """Bester Weg der Marken durch die Rahmen -> [(erster, letzter + 1)]."""
    doppelt = sum(a == b for a, b in zip(marken, marken[1:]))
    if len(werte) < len(marken) + doppelt:
        return None
    zust = np.full(2 * len(marken) + 1, leer)
    zust[1::2] = marken
    springt = np.zeros(len(zust), bool)
    springt[2:] = (zust[2:] != leer) & (zust[2:] != zust[:-2])
    vor = np.full(len(zust), -np.inf, np.float32)
    vor[:2] = werte[0, zust[:2]]
    zurueck = np.zeros((len(werte), len(zust)), np.uint8)
    unendlich = np.float32(-np.inf)
    for t in range(1, len(werte)):
        eins = np.concatenate(([unendlich], vor[:-1]))
        zwei = np.where(springt, np.concatenate(([unendlich, unendlich], vor[:-2])), unendlich)
        wege = np.stack((vor, eins, zwei))
        zurueck[t] = wege.argmax(axis=0)
        vor = wege.max(axis=0) + werte[t, zust]
    z = len(zust) - 2 + int(vor[-1] > vor[-2])
    if not np.isfinite(vor[z]):
        return None
    weg = np.empty(len(werte), np.int32)
    for t in range(len(werte) - 1, -1, -1):
        weg[t] = z
        z -= int(zurueck[t, z])
    stellen = np.arange(1, len(zust), 2)
    return list(zip(weg.searchsorted(stellen), weg.searchsorted(stellen, side="right")))


# ---------------------------------------------------------------- Whisper


class WhisperOhr:
    """Der Encoder von Whisper small: 30 s Ton -> was gesagt wird, als Zahlen.
    Getrennt vom Schreiben, damit nie beides im Speicher liegen muss."""

    def __init__(self, sitzung) -> None:
        self.sitzung = sitzung
        self.mel = mel_filter(80, 400)
        self.hann = np.hanning(401)[:-1].astype(np.float32)

    def kodieren(self, ton: np.ndarray) -> np.ndarray:
        ton = np.pad(ton[: 30 * RATE], (0, max(0, 30 * RATE - len(ton))))
        s = leistung(ton, 400, self.hann, 160, True)[:3000] @ self.mel.T
        s = np.log10(np.maximum(s, 1e-10))
        s = (np.maximum(s, s.max() - 8) + 4) / 4
        return self.sitzung.run(["last_hidden_state"], {"input_features": s.T[None].astype(np.float32)})[0]


class WhisperFeder:
    """Die Decoder von Whisper small (OpenAI): gierig, mit Zeitmarken."""

    ENDE, START, ERSTE_SPRACHE = 50257, 50258, 50259
    SCHREIBEN, ZEIT = 50359, 50364

    def __init__(self, erster, weiter, tok, gesperrt: list[int]) -> None:
        # Zwei Decoder: Der erste rechnet auch die Encoder-Schlüssel aus, der
        # zweite nur noch je ein Wort – schneller und sparsamer als der
        # zusammengelegte (gemessen: rund 470 statt 800 MB geladen).
        self.erster, self.weiter, self.tok = erster, weiter, tok
        # Alles ausser Text, Ende und Zeitmarken ist nie erlaubt.
        self.gesperrt = np.array([*(i for i in gesperrt if i != self.ENDE), *range(self.START, self.ZEIT)])

    def _lauf(self, kodiert):
        gemerkt: dict = {}

        def schritt(ids: list[int]) -> np.ndarray:
            if gemerkt:
                sitzung, eingabe = self.weiter, dict(gemerkt)
            else:
                sitzung, eingabe = self.erster, {"encoder_hidden_states": kodiert}
            eingabe["input_ids"] = np.array([ids], np.int64)
            for a, wert in zip(sitzung.get_outputs(), sitzung.run(None, eingabe)):
                if a.name == "logits":
                    zeile = wert[0, -1]
                else:
                    gemerkt["past_key_values." + a.name.removeprefix("present.")] = wert
            return zeile

        return schritt

    def sprachen(self, kodiert: np.ndarray) -> dict[str, float]:
        """Wahrscheinlichkeit je Sprache am Anfang dieses Tons."""
        werte = self._lauf(kodiert)([self.START])
        werte = werte[self.ERSTE_SPRACHE : self.ERSTE_SPRACHE + len(WHISPER_SPRACHEN)]
        p = np.exp(werte - werte.max())
        return dict(zip(WHISPER_SPRACHEN, (p / p.sum()).tolist()))

    def schreiben(self, kodiert: np.ndarray, sekunden: float, sprache: str) -> list[tuple[float, float, str]]:
        """-> Abschnitte (Anfang, Ende in Sekunden, Text)."""
        sekunden = min(30.0, sekunden)
        schritt = self._lauf(kodiert)
        marke = self.ERSTE_SPRACHE + WHISPER_SPRACHEN.index(sprache)
        werte = schritt([self.START, marke, self.SCHREIBEN])
        ids: list[int] = []
        for nr in range(min(220, 16 + int(sekunden * 12))):
            werte = werte.copy()
            werte[self.gesperrt] = -np.inf
            zeiten = [i for i in ids if i >= self.ZEIT]
            if nr == 0:
                werte[: self.ZEIT] = -np.inf
                werte[self.ZEIT + 51 :] = -np.inf
            else:
                if zeiten:  # Zeit läuft nur vorwärts
                    werte[self.ZEIT : zeiten[-1]] = -np.inf
                if ids[-1] >= self.ZEIT and (nr == 1 or ids[-2] >= self.ZEIT):
                    werte[self.ZEIT :] = -np.inf  # nach Anfang kommt Text
                elif ids[-1] >= self.ZEIT:
                    werte[: self.ENDE] = -np.inf  # nach Ende: Anfang oder Schluss
                # Zusammen wahrscheinlicher als jedes Wort: eine Zeitmarke.
                z, t = werte[self.ZEIT :], werte[: self.ZEIT]
                if np.logaddexp.reduce(z.astype(np.float64)) > t.max():
                    werte[: self.ZEIT] = -np.inf
            wahl = int(werte.argmax())
            if wahl == self.ENDE:
                break
            ids.append(wahl)
            if schleife([i for i in ids if i < self.ENDE]):
                break
            werte = schritt([wahl])
        aus, text, von = [], [], 0.0
        for i in [*ids, self.ZEIT + 1500]:
            if i < self.ENDE:
                text.append(i)
                continue
            t = (i - self.ZEIT) * 0.02
            if text:
                satz = self.tok.decode(text, skip_special_tokens=True).strip()
                if satz:
                    aus.append((min(von, sekunden), min(t, sekunden), satz))
                text = []
            von = t
        return aus


# ---------------------------------------------------------------- Text


def leise_stelle(ton: np.ndarray, ab: int) -> int:
    """Die leisesten 0,1 s ab `ab` – dort darf man schneiden."""
    fenster = RATE // 10
    stellen = range(max(0, ab), len(ton) - fenster, fenster)
    if not stellen:
        return len(ton)
    return min(stellen, key=lambda i: float(np.mean(ton[i : i + fenster] ** 2))) + fenster // 2


def schleife(ids: list[int]) -> bool:
    """Hängt der Decoder fest („Danke. Danke. Danke.“)?"""
    n = len(ids)
    for laenge in range(1, 17):
        mal = 8 if laenge == 1 else 5
        if n >= laenge * mal and all(ids[-laenge:] == ids[n - laenge * (k + 1) : n - laenge * k] for k in range(1, mal)):
            return True
    return False


# So lang (Sekunden) ist ein Stück höchstens; kürzer, wenn ein Satz endet.
# Lang genug, dass zwei Suchwörter und ein Sinn darin Platz haben; die genaue
# Stelle rechnet die Suche aus der Lage des Worts im Stück.
STUECK_S, STUECK_AB_S = 30.0, 12.0


def stuecke(worte: list[tuple[float, float, str]]) -> list[dict]:
    """Wörter oder Sätze mit Zeiten -> Stücke für den Index (ms)."""
    aus: list[dict] = []
    offen: list[tuple[float, float, str]] = []

    def fertig() -> None:
        if offen:
            # Chinesisch, Japanisch: Zeichen ohne Leerzeichen dazwischen.
            eng = all(len(w) == 1 for _, _, w in offen) and len(offen) > 3
            text = ("" if eng else " ").join(w for _, _, w in offen)
            aus.append({"von": round(offen[0][0] * 1000), "bis": round(offen[-1][1] * 1000), "text": text})
            offen.clear()

    for w in worte:
        if offen and (w[0] - offen[-1][1] > 4 or w[1] - offen[0][0] > STUECK_S):
            fertig()
        offen.append(w)
        if re.search(r"[.!?…。！？]$", w[2]) and w[1] - offen[0][0] >= STUECK_AB_S:
            fertig()
    fertig()
    return aus
