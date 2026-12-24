# Vorlage: Datenschutz-Folgenabschätzung für die Personensuche

Für Betreiber einer Instanz, die Gesichter auf Fotos und in Videos
wiedererkennen lassen („Nach Inhalt suchen“, Stufe Personen). Gesichtsdaten
sind besondere Kategorien personenbezogener Daten (Art. 9 DSGVO); eine
Folgenabschätzung nach Art. 35 DSGVO ist deshalb in der Regel nötig.

**Das ist eine Vorlage, keine Rechtsberatung.** Technische Angaben sind
ausgefüllt, _kursive Stellen_ und Bewertungen ergänzt die verantwortliche Stelle.

|                               |                                                            |
| ----------------------------- | ---------------------------------------------------------- |
| Verantwortliche Stelle        | _Name, Anschrift, E-Mail (wie im Impressum)_               |
| Datenschutzbeauftragte Person | _Name oder „nicht bestellt, weil …“_                       |
| Erstellt von / am             | _…_                                                        |
| Nächste Prüfung               | _spätestens nach einem Jahr oder bei Änderungen (siehe 7)_ |

## 1. Was geschieht

1. **Einwilligung:** Ein Mitglied schaltet unter Einstellungen → „Ich auf
   Fotos“ ein, dass sein Konto mit Gesichtsdaten verknüpft werden darf
   (Vorgabe: aus), und zeigt sein Gesicht auf einem Foto. Gespeichert wird eine
   Zahlenreihe („Vorlage“, höchstens zehn je Person), nicht das Foto.
2. **Vergleich:** Der Server sucht auf nicht verschlüsselten Fotos und in
   einzelnen Videobildern Gesichter und vergleicht sie mit den Vorlagen. Dabei
   entsteht für **jedes** Gesicht kurz eine Zahlenreihe, auch für Leute ohne
   Einwilligung. Sie bleibt nur im Arbeitsspeicher und wird nach dem Vergleich
   verworfen; an der Datei steht nur, wie viele Gesichter zu sehen sind.
3. **Vermutung:** Passt eine Vorlage, steht der Name als Vermutung an der
   Datei, bis das Mitglied bestätigt oder ablehnt. Eine Ablehnung bleibt.
4. **Zuordnen durch andere** (eigene Einwilligung, Vorgabe: aus): Wer es
   erlaubt, den dürfen andere Mitglieder auf Fotos, die sie öffnen dürfen, von
   Hand zuordnen. Das bleibt ein Vorschlag mit dem Namen des Zuordnenden; eine
   Vorlage entsteht erst, wenn die Person selbst bestätigt.
5. **Suche:** Gefunden wird eine Datei nur von Leuten, die sie öffnen dürfen.

Ohne eine einzige Einwilligung läuft keine Gesichtserkennung. Markierungen von
Hand („Anna ist auf diesem Bild“) sind keine biometrischen Daten; das markierte
Mitglied kann sich selbst entfernen.

| Daten                                                                      | Wo                         | Wie lange                                                                                                                        |
| -------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Einwilligung (Zeitpunkt, Fassung des Textes)                               | Tabelle `gesicht_personen` | bis zum Widerruf                                                                                                                 |
| Vorlagen (Zahlenreihen)                                                    | `gesicht_vorlagen`         | bis Widerruf, Kontolöschung; aus Dateien: auch bis die Datei gelöscht, verschlüsselt, ausgenommen oder in den Tresor gelegt wird |
| Vermutungen, Bestätigungen, Ablehnungen (Stelle im Bild, ohne Zahlenreihe) | `gesicht_funde`            | wie oben                                                                                                                         |
| Markierungen von Hand                                                      | `personen_markierungen`    | bis entfernt oder Datei gelöscht                                                                                                 |

Gelöscht wird sofort und in derselben Transaktion. In Sicherungen bleiben die
Daten bis zu deren Ablauf: _Aufbewahrung der Sicherungen eintragen_.

**Empfänger:** keine. Es rechnet der eigene Server (_Hoster eintragen, Vertrag
zur Auftragsverarbeitung vorhanden: ja/nein_).

## 2. Zweck und Rechtsgrundlage

- Zweck: eigene Fotos und Videos nach Personen wiederfinden. _Ergänzen._
- Mitglieder mit Einschalter: ausdrückliche Einwilligung, Art. 6 Abs. 1 lit. a
  und Art. 9 Abs. 2 lit. a DSGVO.
- Leute ohne Einwilligung (Schritt 2, flüchtig): _Bewertung eintragen. Zu
  bedenken: Auch der kurze Vergleich ist eine Verarbeitung biometrischer Daten.
  Dagegen zu halten sind Dauer (Sekunden), Zweck (nur ausschliessen, dass es
  ein eingewilligtes Mitglied ist) und dass nichts davon bleibt._
- Kinder: _Dürfen Minderjährige Mitglied sein? Wer willigt für sie ein?_

## 3. Notwendigkeit und Verhältnismässigkeit

- Mildere Mittel stehen daneben: Markieren von Hand, Suche nach Ort, Datum und
  Bildinhalt. _Warum reicht das nicht?_
- Ohne Einwilligung entsteht kein Nachteil; alle anderen Funktionen bleiben.
- Betroffene können Dateien „von der Kontextsuche ausnehmen“.

## 4. Risiken und Massnahmen

| Risiko                                                      | Eingebaut                                                                                                                                                                                          | Restrisiko (_niedrig/mittel/hoch_) |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Verwechslung                                                | Strenge Schwelle; nur Vermutung bis zur Bestätigung; nur die Person selbst bestätigt. Gemessen: 0,7 von 1000 fremden Gesichtern falsch zugeordnet, bei nahen Verwandten (Zwillingen) aber meistens | _…_                                |
| Unterschiedliche Genauigkeit je Alter, Herkunft, Geschlecht | Nicht nach Gruppen gemessen                                                                                                                                                                        | _…_                                |
| Jemand zeigt ein fremdes Gesicht als sein eigenes           | Hinweis im Einwilligungstext; schon bestätigte Gesichter sind geschützt; technisch nicht ganz auszuschliessen                                                                                      | _…_                                |
| Andere ordnen jemandem ein falsches Gesicht zu              | Nur mit dessen gesonderter Einwilligung; nur Vorschlag, keine Vorlage ohne eigene Bestätigung; Ablehnen jederzeit, auch ohne Zugriff auf die Datei                                                 | _…_                                |
| Datenabfluss                                                | Daten nur im Schema der eigenen Instanz, nie an andere Mitglieder ausgeliefert; Zugriff auf den Server: _wer?_                                                                                     | _…_                                |
| Nutzung zu anderem Zweck (Anwesenheit, Überwachung)         | Keine solche Auswertung in der App; _organisatorisch ausschliessen_                                                                                                                                | _…_                                |
| Widerruf wirkt nicht überall                                | Löschung sofort; Sicherungen laufen ab                                                                                                                                                             | _…_                                |

## 5. Zusatz: private Gesichtergruppen (Vorgabe: aus)

Schaltet ein Admin sie ein, darf jedes Mitglied Gesichter **anderer** für sich
benennen („Oma“). Dann speichert der Server Vorlagen von Leuten, die **nicht**
eingewilligt haben. Sehen kann eine Gruppe nur, wer sie angelegt hat.
Ausschalten löscht alle Gruppen sofort.

- [ ] bleibt aus
- [ ] eingeschaltet, Rechtsgrundlage: _… (die Ausnahme für rein persönliche
      Tätigkeiten, Art. 2 Abs. 2 lit. c DSGVO, gilt für einen Verein als
      Betreiber in der Regel nicht)_

## 6. Zusatz: anderes Gesichtsmodell

Vorgabe sind YuNet (MIT) und SFace (Apache-2.0). Ein globaler Admin kann auf
InsightFace buffalo_l umstellen, wenn die Nutzung nicht-kommerzielle Forschung
ist oder eine eigene Lizenz vorliegt. Die Fehlerquoten oben gelten dafür nicht.

- [ ] Vorgabe
- [ ] buffalo_l, Grundlage der Lizenz: _…_

## 7. Ergebnis

- Rückmeldung der Betroffenen eingeholt (Art. 35 Abs. 9): _…_
- Verbleibendes Risiko: _niedrig/mittel/hoch_. Bei hohem Restrisiko zuerst die
  Aufsichtsbehörde fragen (Art. 36 DSGVO).
- Neu prüfen, wenn: private Gruppen oder das Modell umgestellt werden, der
  Einwilligungstext sich ändert, verschlüsselte Dateien auf dem Gerät
  dazukommen.

_Ort, Datum, Unterschrift der verantwortlichen Person_
