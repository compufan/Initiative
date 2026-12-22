"""Tests für den Speicher des Übersetzers – mit Attrappen statt echter Modelle.

Aufruf (nur Standardbibliothek): `python3 -m unittest deploy/uebersetzer/test_dienst.py`
"""

import json
import tempfile
import threading
import time
import unittest
from pathlib import Path

import dienst
from dienst import ModellSpeicher, Paketquelle, Uebersetzer, saetze


class Uhr:
    def __init__(self):
        self.jetzt = 1000.0

    def __call__(self):
        return self.jetzt


class Attrappe:
    """Ein „Modell“, das markiert statt übersetzt."""

    def __init__(self, paar):
        self.paar = paar

    def uebersetzen(self, liste):
        return [f"<{self.paar[1]}>{s}" for s in liste]


def lader_mit_zaehler(groesse=100, warten=0.0):
    geladen = []

    def lader(paar):
        if warten:
            time.sleep(warten)
        geladen.append(paar)
        return Attrappe(paar), groesse

    return lader, geladen


class SpeicherTest(unittest.TestCase):
    def test_laedt_erst_bei_bedarf_und_nur_einmal(self):
        lader, geladen = lader_mit_zaehler()
        speicher = ModellSpeicher(lader)
        self.assertEqual(geladen, [])
        with speicher.benutzen(("ga", "en")) as m:
            self.assertEqual(m.paar, ("ga", "en"))
        with speicher.benutzen(("ga", "en")):
            pass
        self.assertEqual(geladen, [("ga", "en")])

    def test_zweites_paar_kommt_dazu_ohne_das_erste_neu_zu_laden(self):
        lader, geladen = lader_mit_zaehler()
        speicher = ModellSpeicher(lader, max_paare=4)
        with speicher.benutzen(("ga", "en")):
            with speicher.benutzen(("en", "de")):
                pass
        self.assertEqual(geladen, [("ga", "en"), ("en", "de")])
        self.assertEqual(set(speicher.geladen()), {"ga>en", "en>de"})

    def test_hoechstzahl_wirft_das_am_laengsten_unbenutzte_raus(self):
        uhr = Uhr()
        lader, geladen = lader_mit_zaehler()
        speicher = ModellSpeicher(lader, max_paare=2, uhr=uhr)
        for paar in [("a", "en"), ("b", "en")]:
            uhr.jetzt += 1
            with speicher.benutzen(paar):
                pass
        uhr.jetzt += 1
        with speicher.benutzen(("a", "en")):  # a ist jetzt frischer als b
            pass
        uhr.jetzt += 1
        with speicher.benutzen(("c", "en")):
            pass
        self.assertEqual(set(speicher.geladen()), {"a>en", "c>en"})

    def test_speichergrenze_in_bytes(self):
        lader, _ = lader_mit_zaehler(groesse=600)
        speicher = ModellSpeicher(lader, max_paare=10, max_bytes=1000)
        with speicher.benutzen(("a", "en")):
            pass
        with speicher.benutzen(("b", "en")):
            pass
        self.assertEqual(list(speicher.geladen()), ["b>en"])

    def test_paar_in_benutzung_bleibt(self):
        lader, _ = lader_mit_zaehler()
        speicher = ModellSpeicher(lader, max_paare=1)
        with speicher.benutzen(("a", "en")) as a:
            with speicher.benutzen(("b", "en")):
                # Kurz über der Grenze statt eine laufende Übersetzung abzubrechen.
                self.assertEqual(set(speicher.geladen()), {"a>en", "b>en"})
            self.assertIsNotNone(a)
        with speicher.benutzen(("c", "en")):
            pass
        self.assertEqual(list(speicher.geladen()), ["c>en"])

    def test_leerlauf_entlaedt(self):
        uhr = Uhr()
        lader, geladen = lader_mit_zaehler()
        speicher = ModellSpeicher(lader, leerlauf=900, uhr=uhr)
        with speicher.benutzen(("ga", "en")):
            pass
        uhr.jetzt += 899
        self.assertEqual(speicher.aufraeumen(), [])
        uhr.jetzt += 2
        self.assertEqual(speicher.aufraeumen(), [("ga", "en")])
        self.assertEqual(speicher.geladen(), {})
        # Beim nächsten Bedarf kommt es wieder.
        with speicher.benutzen(("ga", "en")):
            pass
        self.assertEqual(len(geladen), 2)

    def test_leerlauf_entlaedt_nichts_in_benutzung(self):
        uhr = Uhr()
        lader, _ = lader_mit_zaehler()
        speicher = ModellSpeicher(lader, leerlauf=10, uhr=uhr)
        with speicher.benutzen(("ga", "en")):
            uhr.jetzt += 100
            self.assertEqual(speicher.aufraeumen(), [])

    def test_gleichzeitig_dasselbe_paar_wird_einmal_geladen(self):
        lader, geladen = lader_mit_zaehler(warten=0.05)
        speicher = ModellSpeicher(lader)

        def arbeit():
            with speicher.benutzen(("ga", "en")):
                pass

        faeden = [threading.Thread(target=arbeit) for _ in range(8)]
        for f in faeden:
            f.start()
        for f in faeden:
            f.join()
        self.assertEqual(geladen, [("ga", "en")])

    def test_anderes_paar_wartet_nicht_auf_ein_ladendes(self):
        ereignis = threading.Event()
        geladen = []

        def lader(paar):
            if paar == ("langsam", "en"):
                ereignis.wait(2)
            geladen.append(paar)
            return Attrappe(paar), 1

        speicher = ModellSpeicher(lader)
        faden = threading.Thread(target=lambda: speicher.benutzen(("langsam", "en")).__exit__())
        faden.start()
        time.sleep(0.05)
        with speicher.benutzen(("schnell", "en")):
            pass
        self.assertEqual(geladen, [("schnell", "en")])
        ereignis.set()
        faden.join()

    def test_fehler_beim_laden_hinterlaesst_nichts(self):
        def lader(paar):
            raise OSError("Platte voll")

        speicher = ModellSpeicher(lader)
        with self.assertRaises(OSError):
            speicher.benutzen(("ga", "en"))
        self.assertEqual(speicher.faecher[("ga", "en")].in_benutzung, 0)


class UebersetzerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        index = Path(self.tmp.name) / "index.json"
        eintrag = lambda v, n: {  # noqa: E731
            "from_code": v, "to_code": n, "from_name": v, "to_name": n,
            "package_version": "1.0", "links": [f"https://example.invalid/{v}_{n}"],
        }
        index.write_text(json.dumps([eintrag("ga", "en"), eintrag("en", "de"), eintrag("en", "zh"), eintrag("de", "en")]))
        self.index = index

    def tearDown(self):
        self.tmp.cleanup()

    def bauen(self, erlaubt=None):
        quelle = Paketquelle(self.index, Path(self.tmp.name) / "modelle", erlaubt)
        lader, geladen = lader_mit_zaehler()
        return Uebersetzer(quelle, ModellSpeicher(lader)), geladen

    def test_ueber_englisch_mit_zwei_paaren(self):
        u, geladen = self.bauen()
        self.assertEqual(u.uebersetzen("Dia duit", "ga", "de"), "<de><en>Dia duit")
        self.assertEqual(geladen, [("ga", "en"), ("en", "de")])

    def test_zeilen_und_saetze_bleiben_getrennt(self):
        u, _ = self.bauen()
        self.assertEqual(u.uebersetzen("Eins. Zwei!\n\nDrei", "de", "en"), "<en>Eins. <en>Zwei!\n\n<en>Drei")

    def test_unbekanntes_paar(self):
        u, _ = self.bauen()
        with self.assertRaises(KeyError):
            u.uebersetzen("x", "fr", "de")

    def test_sprachliste_mit_bcp47_codes(self):
        u, _ = self.bauen()
        codes = {s["code"]: s["targets"] for s in u.sprachen()}
        self.assertIn("zh-Hans", codes["ga"])
        self.assertIn("ga", codes)
        self.assertNotIn("zh-Hans", codes)  # zh>en fehlt: nur Ziel, nie Quelle

    def test_auswahl_begrenzt_das_angebot(self):
        u, _ = self.bauen(erlaubt={"ga"})
        self.assertEqual(set(u.quelle.eintraege), {("ga", "en")})

    def test_ohne_herunterladen_nur_vorhandenes(self):
        u, _ = self.bauen()
        u.laden_erlaubt = False
        with self.assertRaises(KeyError):
            u.uebersetzen("Dia duit", "ga", "en")


class SaetzeTest(unittest.TestCase):
    def test_saetze(self):
        self.assertEqual(saetze("Hallo. Wie geht's? Gut…  Danke"), ["Hallo.", "Wie geht's?", "Gut…", "Danke"])
        self.assertEqual(saetze("你好。我很好！"), ["你好。", "我很好！"])
        self.assertEqual(saetze("   "), [])


class IndexTest(unittest.TestCase):
    def test_eingefrorener_index_ist_lesbar(self):
        with tempfile.TemporaryDirectory() as tmp:
            quelle = Paketquelle(dienst.HIER / "argos-index.json", Path(tmp), None)
        self.assertIn(("ga", "en"), quelle.eintraege)
        self.assertTrue(all(l.startswith("https://") for e in quelle.eintraege.values() for l in e.links))


class HttpTest(unittest.TestCase):
    def test_negative_laenge_wird_abgewiesen_statt_zu_haengen(self):
        import socket
        from http.server import ThreadingHTTPServer

        server = ThreadingHTTPServer(("127.0.0.1", 0), dienst.handler_fuer(None))
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with socket.create_connection(server.server_address, timeout=5) as s:
                s.sendall(b"POST /translate HTTP/1.1\r\nHost: x\r\nContent-Length: -1\r\n\r\n")
                antwort = s.recv(200)
            self.assertIn(b" 413 ", antwort)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
