# Lizenzen – was gilt, und was die GPL verlangt

Keine Rechtsberatung, sondern die Regeln, nach denen dieses Projekt arbeitet.

| Was                                                        | Lizenz                              |
| ---------------------------------------------------------- | ----------------------------------- |
| Eigener Quelltext in diesem Repository                     | MIT ([LICENSE](../LICENSE))         |
| TinyASR (`apps/web/src/lib/tinyasr`) samt Sprachmodellen   | GPL-3.0-or-later                    |
| Stockfish (`apps/web/src/lib/stockfish`)                   | GPL-3.0                             |
| eSpeak NG (npm `espeak-ng`), Lautschrift fürs Vorlesen     | GPL-3.0-or-later                    |
| Piper-Stimmen (`stimmen_katalog.json`)                     | je Stimme: CC0, Apache-2.0, CC BY   |
| TrOCR für Handschrift, nur im Inhaltsdienst auf dem Server | **AFL-3.0, darf nicht in die App**  |
| Klingel-App für Android (`apps/klingel`), eigenes Programm | MIT, darin Apache-2.0-Teile         |
| Collabora Online (CODE), eigener Container auf dem Server  | MPL-2.0, unverändertes Abbild       |
| **Die gebaute Web-App als Ganzes**, wie Geräte sie laden   | **GPL-3.0**, weil TinyASR darin ist |
| API, Inhaltsdienst, Übersetzer (laufen nur auf dem Server) | eigener Teil MIT, sonst wie genannt |

Alle fremden Teile mit Lizenztext: in der App unter Einstellungen → „Verwendete Software“,
erzeugt von `apps/web/scripts/lizenzen.mjs`.

## Was die GPL-3.0 erlaubt

Kommerziell nutzen, Geld verlangen, ändern, betreiben. Es gibt keine Gebühr.

## Was sie verlangt

Eine Web-App wird an jedes Gerät ausgeliefert, das sie öffnet. Wer sie öffnet, muss deshalb

1. den **vollständigen Quelltext** genau dieser Fassung bekommen können, kostenlos und
   öffentlich. Dafür ist das Repository öffentlich, und die App verweist darauf.
2. den **Lizenztext** und die Urhebervermerke mitbekommen (Seite „Verwendete Software“).
3. die App unter **denselben Bedingungen** ändern und weitergeben dürfen.

## Womit man sie brechen würde

- Das Repository **privat stellen**, umziehen oder löschen, solange die App online ist.
- Eine **andere Fassung ausliefern**, als veröffentlicht ist (von Hand gebaute Änderungen).
- Die App als **geschlossenes Produkt** verkaufen oder jemandem die Weitergabe verbieten.
- Einen Bestandteil in die Web-App nehmen, der **nicht zur GPL passt**: „nicht kommerziell“,
  proprietär, GPL-2.0-only, CDDL, EPL-1.0, Apple- oder Firmen-SDKs mit eigenen Bedingungen.
- Den **Verweis auf den Quelltext** oder den Lizenztext aus der App nehmen.
- Die App in **Apples App Store** stellen, ohne das vorher zu klären: Dessen Bedingungen
  gelten als schwer vereinbar mit der GPL. Installieren aus dem Browser ist davon nicht betroffen.

## Was warnt

- `lizenzen.mjs` läuft bei jedem Bau und **bricht ihn ab**, wenn ein Bestandteil nicht passt oder
  Lizenztext, Herkunft oder der Verweis auf den Quelltext fehlen.
- Der Testlauf auf GitHub (`Lizenz`) wird **rot**, wenn das Repository nicht mehr öffentlich ist.
- `CLAUDE.md` weist Claude an, vor jedem solchen Schritt zu warnen.

Was niemand automatisch merkt: Verträge, Verkauf, Weitergabe ausserhalb dieses Repositorys.

## Notausgang

TinyASR lässt sich wieder herausnehmen: `apps/web/src/lib/tinyasr` und den Katalog
`tinyasr_katalog.json` entfernen; Untertitel laufen dann mit Whisper (MIT/Apache-2.0). Ab der
nächsten Auslieferung gilt für die App wieder nur, was die übrigen Teile verlangen. Bereits
ausgelieferte Fassungen bleiben unter der GPL-3.0.

Ganz ohne GPL wird die App erst, wenn auch Stockfish (`src/lib/stockfish`, Hinweise und Computer
beim Schach) und eSpeak NG (`src/lib/vorlesen`, Vorlesen) heraus sind.

## Stimmen zum Vorlesen

Viele Piper-Stimmen sind nur nicht kommerziell frei oder aus einer solchen weitertrainiert (etwa
aus „lessac“). In `stimmen_katalog.json` stehen deshalb nur Stimmen, deren Aufnahmen **und**
Ausgangsstimme frei sind; ein Test in `sprache_zu_text.rs` prüft die Lizenzangabe. Für Türkisch
gibt es bisher keine solche Stimme.

Drei Stimmen stehen unter **CC BY 4.0**: Alba (britisches Englisch), Siwis (Französisch) und Salka
(Isländisch). Der Betreiber hat dem am 25.12.2026 zugestimmt. Die Lizenz erlaubt kommerzielle Nutzung
und verlangt nur, die Urheber zu nennen: Das geschieht je Stimme (`urheber`) in den Einstellungen
unter „Vorlesen“ und in der Lizenzliste. Diese Nennung darf nicht verschwinden.

## Handschrift lesen (AFL-3.0, nur auf dem Server)

Das Modell „TrOCR small, deutsche Handschrift“ steht unter der AFL-3.0. Sie ist kostenlos und
erlaubt kommerzielle Nutzung, gilt aber als **nicht vereinbar mit der GPL-3.0**. Der Betreiber hat
dem Einsatz am 25.12.2026 ausdrücklich nur auf dem Server zugestimmt. Daraus folgt:

- Es läuft allein in `deploy/inhalt`, einem eigenen Prozess, mit dem die API nur über HTTP spricht.
- Es darf **nie in die Web-App oder an ein Gerät** gehen, auch nicht zum Nachladen (etwa für das
  Erfassen verschlüsselter Dateien auf dem Gerät).
- Die Gewichte holt der Dienst unverändert von der Quelle, sie liegen weder im Repository noch im
  Abbild. Die Rechenpläne `handschrift_{enc,dec}.onnx` daneben sind aus dem Modell erzeugt.
- Abschalten: `INHALT_HANDSCHRIFT=aus`.

## Office-Editor (Collabora Online)

Die MPL-2.0 ist ausdrücklich mit der GPL-3.0 vereinbar und erlaubt kommerzielle Nutzung. Hier
läuft Collabora zudem als eigenes, unverändertes Programm neben der App; der Browser lädt es von
einem eigenen Port, es wird nicht in die App eingebaut. Zu tun ist deshalb nur: den Quelltext
nennen (github.com/CollaboraOnline/online) und Änderungen **an Collabora selbst** offenlegen. Name
und Logo sind Marken von Collabora; der Editor behält seine eigenen Vermerke. In Abbild und
LibreOffice-Kern stecken weitere freie Lizenzen (unter anderem LGPL), die beim unveränderten
Betreiben nichts weiter verlangen.

## Neue Bestandteile

Frei sind MIT, Apache-2.0, BSD, ISC, MPL-2.0 (unverändert), OFL (Schriften), CC-BY (Daten).
Weitere GPL-, LGPL- oder AGPL-Teile **nur nach ausdrücklicher Entscheidung des Betreibers**, mit
Eintrag und Begründung in `GEDULDET` (`lizenzen.mjs`). AGPL verlangt den Quelltext auch dann, wenn
ein Programm nur auf dem Server läuft und dort verändert wurde.
