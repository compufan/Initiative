"""Übersetzer für Initiative – nur für Sprachen, die das Gerät nicht kann.

WARUM ein eigenes Programm statt LibreTranslate: LibreTranslate lädt beim
Start ALLE Sprachmodelle und hält sie im Speicher, solange es läuft. Dieser
Dienst lädt ein Sprachpaar erst, wenn jemand es braucht, teilt es zwischen
gleichzeitigen Anfragen (ein Prozess, mehrere Threads, kein zweiter Dienst)
und entlädt es nach einer Leerlaufzeit wieder.

WARUM nicht das Python-Paket `argostranslate`: Es zieht stanza/torch (mehrere
GB Abbild) und seit 1.10 `minisbd`, das unter der AGPL steht. Die Argos-
Modelle selbst sind CTranslate2-Modelle mit einem SentencePiece-Wörterbuch –
die lassen sich mit `ctranslate2` (MIT) und `sentencepiece` (Apache-2.0)
direkt benutzen. Sätze trennt hier ein einfacher Ausdruck statt stanza.

Schnittstelle wie LibreTranslate, soweit die API sie braucht:
  GET  /languages  -> [{"code", "name", "targets"}]
  POST /translate  {"q", "source" ("auto" oder Code), "target"}
                   -> {"translatedText", "detectedLanguage"?}
  GET  /health     -> {"ok": true}
  GET  /status     -> geladene Paare, geschätzter Speicher

Nur Standardbibliothek plus ctranslate2/sentencepiece (und langdetect für
`source: auto`). Aufruf als Kommandozeile: siehe `main()` und
docs/DEPLOYMENT.md, „Übersetzen“.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable, Optional

HIER = Path(__file__).resolve().parent

# Argos nennt einige Sprachen anders als die App (und der Browser). Nach
# aussen gelten die BCP-47-Codes, damit Gerät und Server dieselbe Sprache
# auch gleich nennen.
NACH_AUSSEN = {"zh": "zh-Hans", "zt": "zh-Hant", "pb": "pt-BR"}
NACH_INNEN = {v: k for k, v in NACH_AUSSEN.items()}
# langdetect nennt Chinesisch nach Region.
ERKANNT_NACH_INNEN = {"zh-cn": "zh", "zh-tw": "zt"}

MAX_ZEICHEN = 5000


def umgebung(name: str, vorgabe: str) -> str:
    wert = os.environ.get(name, "").strip()
    return wert or vorgabe


# --------------------------------------------------------------------------
# Paketverzeichnis (Argos-Index) und Herunterladen
# --------------------------------------------------------------------------


@dataclass
class Paketeintrag:
    von: str
    nach: str
    fassung: str
    links: list[str]
    von_name: str
    nach_name: str


class Paketquelle:
    """Der eingefrorene Argos-Index und die Ablage der entpackten Modelle.

    WARUM eingefroren (`argos-index.json` im Repo): Was der Dienst laden
    darf, ist damit Teil des geprüften Quelltexts. Der Index nennt keine
    Prüfsummen; deshalb merkt sich der Dienst beim ersten Laden die sha256
    jedes Pakets (`pruefsummen.json`) und lädt später nur dieselbe Datei
    wieder. Bekannte Summen aus `pruefsummen-fest.json` gelten vorher.
    """

    def __init__(self, index_pfad: Path, ablage: Path, erlaubt: Optional[set[str]]):
        self.ablage = ablage
        self.ablage.mkdir(parents=True, exist_ok=True)
        roh = json.loads(index_pfad.read_text(encoding="utf-8"))
        self.eintraege: dict[tuple[str, str], Paketeintrag] = {}
        for p in roh:
            if erlaubt is not None and not ({p["from_code"], p["to_code"]} - {"en"}) <= erlaubt:
                continue
            links = [l for l in p.get("links", []) if l.startswith("https://")]
            if not links:
                continue
            self.eintraege[(p["from_code"], p["to_code"])] = Paketeintrag(
                p["from_code"], p["to_code"], p["package_version"], links,
                p["from_name"], p["to_name"],
            )
        self.fest = self._json_lesen(HIER / "pruefsummen-fest.json")
        self._schloss = threading.Lock()

    @staticmethod
    def _json_lesen(pfad: Path) -> dict:
        try:
            return json.loads(pfad.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def ordner(self, paar: tuple[str, str]) -> Path:
        return self.ablage / f"{paar[0]}_{paar[1]}"

    def vorhanden(self, paar: tuple[str, str]) -> bool:
        return (self.ordner(paar) / "model" / "model.bin").is_file()

    def herunterladen(self, paar: tuple[str, str]) -> Path:
        """Lädt und entpackt ein Paket (nur Modell und Wörterbuch)."""
        ziel = self.ordner(paar)
        if self.vorhanden(paar):
            return ziel
        eintrag = self.eintraege.get(paar)
        if eintrag is None:
            raise KeyError(f"Kein Paket für {paar[0]}>{paar[1]}")
        name = f"{paar[0]}_{paar[1]}-{eintrag.fassung}"
        with tempfile.TemporaryDirectory(dir=self.ablage) as tmp:
            datei = Path(tmp) / "paket.zip"
            hasher = hashlib.sha256()
            # Eigener User-Agent: Der Paketserver weist Pythons Vorgabe ab (403).
            anfrage = urllib.request.Request(eintrag.links[0], headers={"User-Agent": "Initiative-Uebersetzer/1"})
            with urllib.request.urlopen(anfrage, timeout=600) as antwort, open(datei, "wb") as aus:
                while stueck := antwort.read(1 << 20):
                    hasher.update(stueck)
                    aus.write(stueck)
            summe = hasher.hexdigest()
            with self._schloss:
                gemerkt = self._json_lesen(self.ablage / "pruefsummen.json")
                erwartet = self.fest.get(name) or gemerkt.get(name)
                if erwartet and erwartet != summe:
                    raise ValueError(f"Prüfsumme von {name} passt nicht ({summe} statt {erwartet})")
                gemerkt[name] = summe
                (self.ablage / "pruefsummen.json").write_text(json.dumps(gemerkt, indent=1, sort_keys=True))
            entpackt = Path(tmp) / "entpackt"
            with zipfile.ZipFile(datei) as zipf:
                for info in zipf.infolist():
                    teile = Path(info.filename).parts
                    # Nur model/ und sentencepiece.model – stanza (torch) und
                    # Wörterbuchdaten braucht dieser Dienst nicht. Keine Pfade
                    # mit `..` oder absolut: Ein Paket darf nicht ausserhalb
                    # seines Ordners schreiben.
                    if len(teile) < 2 or ".." in teile or Path(info.filename).is_absolute():
                        continue
                    innen = Path(*teile[1:])
                    if innen.parts[0] not in ("model", "sentencepiece.model") or info.is_dir():
                        continue
                    pfad = entpackt / innen
                    pfad.parent.mkdir(parents=True, exist_ok=True)
                    with zipf.open(info) as ein, open(pfad, "wb") as aus:
                        shutil.copyfileobj(ein, aus)
            if not (entpackt / "model" / "model.bin").is_file() or not (entpackt / "sentencepiece.model").is_file():
                raise ValueError(f"{name}: Paket ohne Modell oder Wörterbuch")
            if ziel.exists():
                shutil.rmtree(ziel)
            os.replace(entpackt, ziel)
        return ziel


# --------------------------------------------------------------------------
# Speicher: nur geladene Paare, LRU, Leerlauf-Entladen
# --------------------------------------------------------------------------


@dataclass
class Fach:
    """Ein Sprachpaar im Speicher (oder gerade beim Laden)."""

    schloss: threading.Lock = field(default_factory=threading.Lock)
    modell: object = None
    groesse: int = 0
    zuletzt: float = 0.0
    in_benutzung: int = 0


class ModellSpeicher:
    """Hält höchstens `max_paare` Sprachpaare und `max_bytes` (geschätzt).

    - Geladen wird beim ersten Bedarf, je Paar unter einem eigenen Schloss:
      Zwei gleichzeitige Anfragen für dasselbe Paar laden es EINMAL, eine
      Anfrage für ein anderes Paar wartet darauf nicht.
    - Ist kein Platz, fliegt das am längsten unbenutzte Paar, das gerade
      niemand braucht. Ein Paar mitten in einer Übersetzung bleibt.
    - `aufraeumen()` entlädt, was länger als `leerlauf` unbenutzt ist.

    `lader(paar) -> (modell, bytes)` ist austauschbar – die Tests nehmen
    Attrappen statt echter Modelle.
    """

    def __init__(
        self,
        lader: Callable[[tuple[str, str]], tuple[object, int]],
        max_paare: int = 4,
        max_bytes: int = 1500 << 20,
        leerlauf: float = 900.0,
        uhr: Callable[[], float] = time.monotonic,
    ):
        self.lader = lader
        self.max_paare = max(1, max_paare)
        self.max_bytes = max_bytes
        self.leerlauf = leerlauf
        self.uhr = uhr
        self.faecher: dict[tuple[str, str], Fach] = {}
        self.schloss = threading.Lock()
        self.ladevorgaenge = 0

    def _platz_schaffen(self, neu: tuple[str, str], bytes_neu: int) -> None:
        """Unter `self.schloss` aufrufen."""
        while True:
            geladen = [(p, f) for p, f in self.faecher.items() if f.modell is not None and p != neu]
            belegt = sum(f.groesse for _, f in geladen)
            if len(geladen) + 1 <= self.max_paare and belegt + bytes_neu <= self.max_bytes:
                return
            frei = [(p, f) for p, f in geladen if f.in_benutzung == 0]
            if not frei:
                # Alles in Benutzung: lieber kurz über der Grenze als eine
                # laufende Übersetzung abbrechen.
                return
            p, f = min(frei, key=lambda e: e[1].zuletzt)
            f.modell = None
            f.groesse = 0

    def benutzen(self, paar: tuple[str, str]) -> "Ausleihe":
        with self.schloss:
            fach = self.faecher.setdefault(paar, Fach())
            fach.in_benutzung += 1
            fach.zuletzt = self.uhr()
        try:
            if fach.modell is None:
                with fach.schloss:
                    if fach.modell is None:
                        # Erst einen Platz frei machen, dann laden: So liegen
                        # nie mehr als `max_paare` Modelle gleichzeitig im
                        # Speicher, auch nicht für einen Augenblick.
                        with self.schloss:
                            self._platz_schaffen(paar, 0)
                        modell, groesse = self.lader(paar)
                        with self.schloss:
                            self.ladevorgaenge += 1
                            self._platz_schaffen(paar, groesse)
                            fach.modell, fach.groesse = modell, groesse
        except BaseException:
            with self.schloss:
                fach.in_benutzung -= 1
            raise
        return Ausleihe(self, paar, fach)

    def _zurueck(self, fach: Fach) -> None:
        with self.schloss:
            fach.in_benutzung -= 1
            fach.zuletzt = self.uhr()

    def aufraeumen(self) -> list[tuple[str, str]]:
        """Entlädt Paare, die länger als `leerlauf` niemand gebraucht hat."""
        jetzt = self.uhr()
        entladen = []
        with self.schloss:
            for paar, fach in self.faecher.items():
                if fach.modell is not None and fach.in_benutzung == 0 and jetzt - fach.zuletzt >= self.leerlauf:
                    fach.modell = None
                    fach.groesse = 0
                    entladen.append(paar)
        return entladen

    def geladen(self) -> dict[str, int]:
        with self.schloss:
            return {f"{p[0]}>{p[1]}": f.groesse for p, f in self.faecher.items() if f.modell is not None}


class Ausleihe:
    def __init__(self, speicher: ModellSpeicher, paar, fach: Fach):
        self.speicher, self.paar, self.fach = speicher, paar, fach

    def __enter__(self):
        return self.fach.modell

    def __exit__(self, *_):
        self.speicher._zurueck(self.fach)


# --------------------------------------------------------------------------
# Übersetzen
# --------------------------------------------------------------------------

# Satzende: . ! ? … und die CJK-Zeichen, gefolgt von Leerraum (oder bei CJK
# direkt). Kein perfekter Satztrenner – aber das Modell verträgt auch mal
# zwei Sätze am Stück, und Nachrichten sind kurz.
SATZENDE = re.compile(r"(?<=[.!?…])\s+|(?<=[。！？])")


def saetze(absatz: str) -> list[str]:
    return [s for s in (t.strip() for t in SATZENDE.split(absatz)) if s]


class EchtesModell:
    """CTranslate2 + SentencePiece für ein Paar."""

    def __init__(self, ordner: Path, threads: int):
        import ctranslate2  # spät: Die Tests brauchen es nicht
        import sentencepiece

        self.sp = sentencepiece.SentencePieceProcessor(model_file=str(ordner / "sentencepiece.model"))
        self.uebersetzer = ctranslate2.Translator(
            str(ordner / "model"), device="cpu", compute_type="int8",
            inter_threads=1, intra_threads=threads,
        )

    def uebersetzen(self, saetze_liste: list[str]) -> list[str]:
        if not saetze_liste:
            return []
        tokens = self.sp.encode(saetze_liste, out_type=str)
        ergebnis = self.uebersetzer.translate_batch(
            tokens, beam_size=2, max_decoding_length=256, replace_unknowns=True,
        )
        return [self.sp.decode(e.hypotheses[0]) for e in ergebnis]


class Uebersetzer:
    def __init__(self, quelle: Paketquelle, speicher: ModellSpeicher, laden_erlaubt: bool = True):
        self.quelle = quelle
        self.speicher = speicher
        self.laden_erlaubt = laden_erlaubt

    def sprachen(self) -> list[dict]:
        namen: dict[str, str] = {"en": "English"}
        for e in self.quelle.eintraege.values():
            namen[e.von] = e.von_name
            namen[e.nach] = e.nach_name
        codes = sorted(namen)
        liste = []
        for code in codes:
            ziele = [NACH_AUSSEN.get(z, z) for z in codes if z != code and self.weg(code, z)]
            if ziele:
                liste.append({"code": NACH_AUSSEN.get(code, code), "name": namen[code], "targets": ziele})
        return liste

    def weg(self, von: str, nach: str) -> Optional[list[tuple[str, str]]]:
        """Direkt, sonst über Englisch – wie Bergamot auf dem Gerät."""
        if (von, nach) in self.quelle.eintraege:
            return [(von, nach)]
        if (von, "en") in self.quelle.eintraege and ("en", nach) in self.quelle.eintraege:
            return [(von, "en"), ("en", nach)]
        return None

    def uebersetzen(self, text: str, von: str, nach: str) -> str:
        if von == nach:
            return text
        weg = self.weg(von, nach)
        if weg is None:
            raise KeyError(f"{von}>{nach} wird nicht angeboten")
        for paar in weg:
            if not self.quelle.vorhanden(paar) and not self.laden_erlaubt:
                raise KeyError(f"{paar[0]}>{paar[1]} ist nicht heruntergeladen")
        for paar in weg:
            text = self._ein_schritt(text, paar)
        return text

    def _ein_schritt(self, text: str, paar: tuple[str, str]) -> str:
        # Zeilen bleiben Zeilen: Jede wird für sich übersetzt, Leerzeilen
        # bleiben stehen.
        zeilen = text.split("\n")
        with self.speicher.benutzen(paar) as modell:
            alle = [saetze(z) for z in zeilen]
            flach = [s for liste in alle for s in liste]
            fertig = iter(modell.uebersetzen(flach))
            return "\n".join(" ".join(next(fertig) for _ in liste) for liste in alle)


def erkennen(text: str) -> Optional[str]:
    try:
        from langdetect import DetectorFactory, detect

        DetectorFactory.seed = 0  # gleiche Antwort für gleichen Text
        code = detect(text)
    except Exception:  # noqa: BLE001 – nicht erkannt ist kein Fehler des Dienstes
        return None
    return ERKANNT_NACH_INNEN.get(code, code)


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------


def handler_fuer(uebersetzer: Uebersetzer):
    class Handler(BaseHTTPRequestHandler):
        server_version = "Initiative-Uebersetzer"
        sys_version = ""

        def log_message(self, *_):
            # Keine Zugriffszeilen: Sie enthielten zwar keinen Text, aber
            # Zeitpunkte und Sprachpaare je Anfrage – das braucht niemand.
            pass

        def _json(self, status: int, daten) -> None:
            roh = json.dumps(daten, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(roh)))
            self.end_headers()
            self.wfile.write(roh)

        def do_GET(self):
            if self.path == "/languages":
                self._json(200, uebersetzer.sprachen())
            elif self.path == "/health":
                self._json(200, {"ok": True})
            elif self.path == "/status":
                self._json(200, {"geladen": uebersetzer.speicher.geladen()})
            else:
                self._json(404, {"error": "Not found"})

        def do_POST(self):
            if self.path != "/translate":
                return self._json(404, {"error": "Not found"})
            try:
                laenge = int(self.headers.get("Content-Length", "0"))
                # Negativ hiesse für `read`: bis die Verbindung zugeht – der
                # Faden hinge, solange der Absender sie offen hält.
                if laenge < 0 or laenge > 64 * 1024:
                    return self._json(413, {"error": "Zu gross"})
                anfrage = json.loads(self.rfile.read(laenge) or b"{}")
                text = str(anfrage.get("q", ""))
                quelle = str(anfrage.get("source", "auto"))
                ziel = NACH_INNEN.get(str(anfrage.get("target", "")), str(anfrage.get("target", "")))
            except (ValueError, TypeError):
                return self._json(400, {"error": "Ungültige Anfrage"})
            if not text.strip() or len(text) > MAX_ZEICHEN:
                return self._json(400, {"error": "Kein oder zu langer Text"})
            erkannt = None
            if quelle == "auto":
                erkannt = erkennen(text)
                if erkannt is None:
                    return self._json(400, {"error": "Ausgangssprache nicht erkannt"})
                quelle = erkannt
            else:
                quelle = NACH_INNEN.get(quelle, quelle)
            try:
                fertig = uebersetzer.uebersetzen(text, quelle, ziel)
            except KeyError as fehler:
                return self._json(400, {"error": str(fehler.args[0] if fehler.args else fehler)})
            except Exception as fehler:  # noqa: BLE001
                print(f"Übersetzen gescheitert: {type(fehler).__name__}: {fehler}", file=sys.stderr)
                return self._json(500, {"error": "Übersetzen gescheitert"})
            antwort = {"translatedText": fertig}
            if erkannt:
                antwort["detectedLanguage"] = {"language": NACH_AUSSEN.get(erkannt, erkannt), "confidence": 0}
            self._json(200, antwort)

    return Handler


def aufbauen() -> Uebersetzer:
    sprachen = umgebung("UEBERSETZER_SPRACHEN", "alle")
    erlaubt = None if sprachen == "alle" else {NACH_INNEN.get(s.strip(), s.strip()) for s in sprachen.split(",") if s.strip()}
    quelle = Paketquelle(
        Path(umgebung("UEBERSETZER_INDEX", str(HIER / "argos-index.json"))),
        Path(umgebung("UEBERSETZER_MODELLE", "/modelle")),
        erlaubt,
    )
    threads = int(umgebung("UEBERSETZER_THREADS", "2"))

    def lader(paar):
        ordner = quelle.herunterladen(paar)
        groesse = (ordner / "model" / "model.bin").stat().st_size
        # Ein int8-Modell belegt im Speicher etwa so viel wie auf der Platte,
        # dazu Arbeitspuffer – 1,2 ist gemessen grob, aber auf der sicheren Seite.
        return EchtesModell(ordner, threads), int(groesse * 1.2)

    speicher = ModellSpeicher(
        lader,
        max_paare=int(umgebung("UEBERSETZER_MAX_PAARE", "4")),
        max_bytes=int(umgebung("UEBERSETZER_SPEICHER_MB", "1500")) << 20,
        leerlauf=float(umgebung("UEBERSETZER_LEERLAUF_MIN", "15")) * 60,
    )
    return Uebersetzer(quelle, speicher, umgebung("UEBERSETZER_HERUNTERLADEN", "an") != "aus")


def main(argv: list[str]) -> int:
    uebersetzer = aufbauen()
    befehl = argv[1] if len(argv) > 1 else "dienen"
    if befehl == "laden":
        # Vorab herunterladen, z. B. `python dienst.py laden ga eo` – je
        # Sprache beide Richtungen über Englisch.
        for sprache in argv[2:]:
            code = NACH_INNEN.get(sprache, sprache)
            for paar in ((code, "en"), ("en", code)):
                if paar in uebersetzer.quelle.eintraege:
                    uebersetzer.quelle.herunterladen(paar)
                    print(f"{paar[0]}>{paar[1]}: bereit")
                else:
                    print(f"{paar[0]}>{paar[1]}: nicht im Angebot")
        return 0
    if befehl == "sprachen":
        for s in uebersetzer.sprachen():
            print(f"{s['code']:8} {s['name']}")
        return 0
    if befehl != "dienen":
        print("Befehle: dienen | laden <sprache>… | sprachen", file=sys.stderr)
        return 2

    def putzen():
        takt = max(1.0, min(60.0, uebersetzer.speicher.leerlauf / 2))
        while True:
            time.sleep(takt)
            for paar in uebersetzer.speicher.aufraeumen():
                print(f"entladen (Leerlauf): {paar[0]}>{paar[1]}", flush=True)

    threading.Thread(target=putzen, daemon=True).start()
    port = int(umgebung("UEBERSETZER_PORT", "5000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), handler_fuer(uebersetzer))
    server.daemon_threads = True
    print(f"Übersetzer lauscht auf {port}, {len(uebersetzer.quelle.eintraege)} Pakete im Angebot", flush=True)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
