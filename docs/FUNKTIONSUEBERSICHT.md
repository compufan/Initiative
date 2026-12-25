# Initiative – Funktionsübersicht

Alle Funktionen der App auf einen Blick, mit je einer kurzen Erklärung.
✅ = umgesetzt · 🕒 = geplant, noch nicht gebaut.
Ausführlichere Beschreibungen stehen in [FEATURES.md](FEATURES.md), die Bots in [BOTS.md](BOTS.md).

---

## 1. Konto, Anmeldung und Profil

- ✅ **Registrierung per Einladungscode** – Admins erzeugen Codes mit begrenzter Nutzungszahl; wer einen hat, meldet sich mit E-Mail und eigenem Passwort an. Alternativ offene oder ganz geschlossene Registrierung.
- ✅ **E-Mail-Bestätigung** – die Adresse wird per Link bestätigt; bestehende Konten werden nach ihrer Adresse gefragt.
- ✅ **Passwort vergessen** – Zurücksetzen per Mail-Link.
- ✅ **Notfall-Code vom Admin** – wer keinen Zugriff mehr auf seine Mails hat, bekommt nach persönlicher Identitätsprüfung einen Einmal-Code; mit Begründung, Protokoll und Benachrichtigung an die hinterlegte Adresse.
- ✅ **Passkeys** – Anmelden mit Face ID, Fingerabdruck oder Geräte-PIN statt Passwort; mehrere Passkeys, umbenennbar.
- ✅ **Zweiter Faktor (optional)** – 6-stellige Codes aus einer Authenticator-App, dazu 10 Ersatzcodes zum Ausdrucken.
- ✅ **Sitzungen und Geräte** – angemeldete Geräte sehen und einzeln abmelden.
- ✅ **Sicherheits-Mails** – bei Anmeldung von einem neuen Gerät, Passwort- oder E-Mail-Änderung und neuem Passkey.
- ✅ **Profil** – Name, Spitzname, Profilbild mit eigenem Ausschnitt, „Über mich“, Geburtstag, Zahlungsweg (z. B. PayPal.Me); jeweils einstellbar, wer was sieht.
- ✅ **Profil anderer ansehen** – Tippen aufs Profilbild im Chat oder in der Chatliste öffnet das Profil mit den freigegebenen Angaben.
- ✅ **Chat-eigene Namen** – pro Chat eigener Spitzname, Beiname oder Titel.
- ✅ **Abwesenheit** – „Im Urlaub bis …“ am Profil, auf Wunsch mit automatischer Antwort; Mitteilungen kommen gesammelt statt einzeln.
- ✅ **Datenexport** – alle eigenen Daten per Download-Link.
- ✅ **Konto löschen** – mitsamt allem, was daran hängt; Bestätigung per Mail.

## 2. Chats

- ✅ **Direktchats und Gruppen** – Gruppen mit den Rollen Besitzer, Admin und Mitglied.
- ✅ **Gruppen verwalten** – Name, Bild, Beschreibung, Mitglieder hinzufügen/entfernen, Admins ernennen, Beitrittsanfragen, Einladungslinks.
- ✅ **„Nur Admins schreiben“** – Ankündigungsgruppen, in denen nur Admins posten.
- ✅ **Chatliste** – Filter (ungelesen, Gruppen …), Ordner, Anheften, Wisch-Aktionen, Menü je Chat.
- ✅ **Stummschalten auf Zeit und Archivieren.**
- ✅ **Chat leeren und „für mich löschen“.**
- ✅ **Mitteilungen und Hintergrund je Chat** – eigener Ton, eigene Stummschaltung, eigenes Hintergrundbild.
- ✅ **Blockieren und Melden** – Meldungen landen bei den Admins.
- ✅ **Privatsphäre** – Online-Status, „zuletzt online“, Lesebestätigungen und Profilangaben einzeln abschaltbar.
- ✅ **Zeichen der Gruppe** – eigenes Logo und Akzentfarbe für die ganze App.
- ✅ **Antwortstränge (Threads)** – Nebengespräche in großen Gruppen aus dem Hauptverlauf heraushalten.
- ✅ **Rundmail** – Admins schicken wichtige Ankündigungen zusätzlich per Mail an Mitglieder, die selten in die App schauen.
- ✅ **Ämter und Rollen** – Kassenwart, Schriftführer, Fahrdienst usw. mit passenden Rechten; Kasse, Protokoll oder Dienstpläne lassen sich einem Amt zuweisen.

## 3. Nachrichten

- ✅ **Text mit Formatierung** – fett, kursiv, durchgestrichen, Code.
- ✅ **Antworten** – auch per Wisch auf die Nachricht.
- ✅ **Bearbeiten mit Verlauf und Löschen** – für alle oder nur für mich.
- ✅ **Reaktionen** – Emoji-Reaktionen auf jede Nachricht.
- ✅ **@Erwähnungen** – mit Vorschlagsliste; Erwähnte werden auch bei stummem Chat benachrichtigt.
- ✅ **Mehrere Nachrichten auswählen** – gemeinsam weiterleiten, löschen, speichern.
- ✅ **Weiterleiten** – in andere Chats, mit Rücksicht auf Dateirechte.
- ✅ **Anheften** – wichtige Nachrichten oben im Chat.
- ✅ **Gespeicherte Nachrichten** – eigene Merkliste.
- ✅ **Entwürfe** – angefangene Nachrichten bleiben je Chat erhalten.
- ✅ **Ohne Ton senden** – kommt ohne Benachrichtigungston an (langes Drücken auf Senden).
- ✅ **Später senden** – Nachricht für einen Zeitpunkt planen.
- ✅ **Selbstlöschende Nachrichten** – je Chat einstellbare Ablaufzeit.
- ✅ **Einmal ansehen** – Fotos/Videos, die sich nach dem ersten Öffnen sperren.
- ✅ **Link-Vorschau** – Titel und Bild verlinkter Seiten.
- ✅ **Standort teilen** – einmalig oder live, dazu Kontaktkarten.
- ✅ **Lesebestätigungen, Tipp-Anzeige, Online-Status.**
- ✅ **Offline-Warteschlange** – Nachrichten warten ohne Netz und kommen danach genau einmal an.
- ✅ **Suche** – findet auch Wortteile („geh“ → „gehen“), sortier- und filterbar (Relevanz, Datum, Absender, Art), mit Sprung zu Datum und Treffer.
- ✅ **Übersetzen** – Nachricht in eine wählbare Sprache übersetzen (Quelle automatisch erkannt); Sprachpakete laufen auf dem Handy, für seltene Sprachen springt der Server ein. Sprachliste frei konfigurierbar, mit Suche.
- ✅ **Vorlesen** – einzelne Nachrichten, einen Chat ab einer Stelle, jede Seite, Markiertes und PDFs; das Handy spricht selbst (Piper, freie Stimmen für 21 Sprachen), mit Pause, Satz vor/zurück und Tempo.
- ✅ **Word, Excel und PowerPoint** – in der App anlegen, öffnen und gemeinsam bearbeiten, mit früheren Ständen (Collabora auf dem eigenen Server, sobald eingerichtet; nicht für verschlüsselte Dateien).
- ✅ **GIF-Suche (GIPHY)** – aktiv, sobald ein Schlüssel eingetragen ist.
- ✅ **Sprachnachricht als Text** – Umwandlung mit Whisper direkt auf dem Handy; nichts verlässt das Gerät. (Bessere Modelle in Arbeit.)
- ✅ **Eingabezeile** – oben Textfeld und Senden, darunter eine Fußleiste mit ＋, Mikrofon, Sticker und GIF.
- ✅ **WhatsApp-Chat importieren** – Text und Medien eines WhatsApp-Exports zeitlich richtig in den Verlauf einsortiert; WhatsApp-Namen lassen sich Mitgliedern zuordnen, auch später, mit „Das bin ich nicht“ zum Ablehnen.
- ✅ **Zuordnung bestätigen** – „Ja, das bin ich“; danach kann nur noch die Person selbst die Zuordnung aufheben.

## 4. Ende-zu-Ende-Verschlüsselung (optional)

- ✅ **Einschaltbar je Chat, je Sammlung und je Datei** – der Server sieht dann nur Geheimtext.
- ✅ **Eine Datei, ein verschlüsseltes Objekt** – liegt eine Datei in einer verschlüsselten Sammlung, wird sie genau einmal verschlüsselt gespeichert, auch wenn sie noch in anderen Sammlungen steckt.
- ✅ **Sicherheitsnummer** – Emoji-Vergleich, um zu prüfen, dass niemand dazwischen sitzt; jedes Gerät rechnet sie selbst nach.
- ✅ **Wiederherstellungsschlüssel und Geräte-Freigabe** – neues Gerät per 12-stelligem Code von einem alten freigeben.
- ✅ **Suche in verschlüsselten Chats** – über einen blinden Index, ohne dass der Server die Wörter kennt.
- ✅ **Absender-Unterschrift** – 🔏 zeigt den bestätigten Absender, „⚠️ Absender nicht bestätigt“ warnt bei Fälschung.
- ✅ **Bots im verschlüsselten Chat** – mit eigenen Schlüsseln, klar als Bot gekennzeichnet.
- ✅ **Nacharbeit** – kein stiller Rückfall auf Klartext, Standort/Kontakt/Sticker verschlüsselt, Link-Vorschau nur auf Wunsch, sichtbare Hinweise bei Mitgliederwechsel.

## 5. Medien

- ✅ **Kamera in der App** – Foto und Video, Front-/Rückkamera, Live-Vorschau.
- ✅ **Fotos und Videos aus der Galerie** – in HD oder „als Datei“ (Original); mehrere werden als Album zusammengefasst.
- ✅ **Sprachnachrichten** – gedrückt halten zum Aufnehmen, Wischen zum Abbrechen, Einrasten zum freihändigen Sprechen, Wellenform, weiterhören beim Scrollen.
- ✅ **Videonachricht im Kreis.**
- 🕒 **Kamera deutlich ausbauen (vorgemerkt)** – beim direkten Aufnehmen im Chat und in Sammlungen; Umfang wird noch festgelegt.
- ✅ **Dateien jeder Art** – auch mehrere Gigabyte, in Stücken hochgeladen und nach Abbruch fortsetzbar.
- ✅ **Medienübersicht eines Chats** – Medien, Links und Dokumente gesammelt.
- ✅ **Chat exportieren.**
- ✅ **Offline lesbar** – geladene Medien bleiben im Gerätespeicher; entzogene Bilder verschwinden daraus.

## 6. Fotos und Videos bearbeiten

- ✅ **Fotoeditor** – Zuschneiden, Geraderichten, Licht und Farbe (Kurven), Looks, echter Schwarz-Weiß-Filter, Malen und Text.
- ✅ **Bereiche/Masken** – Pinsel, Verlauf, Motiv freistellen, Tiefenkarte aus dem Foto.
- ✅ **Tiefenschärfe (Bokeh)** – mit echter Blende, abhängig von Fokus und Tiefe.
- ✅ **Videoeditor** – Schnitt, Effekte, Masken mit Verfolgung, flüssige Vorschau beim Wischen.
- ✅ **Bearbeiten vor dem Senden** – und beim Profilbild mit eigenem Ausschnitt.

## 7. Sticker und GIFs

- ✅ **Sticker-Tastatur im Chat.**
- ✅ **Sticker-Editor** – freistellen, zuschneiden, weiße Kontur, beliebig viele Schriftzüge.
- ✅ **Sticker mit Ton** – Ton zuschneiden und verbiegen.
- ✅ **Eigene Pakete** – anlegen, teilen, installieren, entfernen.

## 8. Dateien, Sammlungen und Zugriffsrechte

- ✅ **Jeder Chat ist eine Sammlung** – alle, die im Chat sind, sehen seine Dateien (ab ihrem Beitritt).
- ✅ **„Meine Uploads“** – eigene Sammlung mit allem, was man hochgeladen hat.
- ✅ **Beliebige weitere Sammlungen** – Dateien liegen in mehreren Sammlungen, ohne doppelt gespeichert zu werden.
- ✅ **Ohne Obergrenze** – Listen laden beim Scrollen nach; die Dateizahl ist genau.
- ✅ **Zugriff je Datei** – nur der Besitzer erweitert oder schränkt den Zugriff ein.
- ✅ **Einstellung A/B/C** – wer meine Bilder in Sammlungen legen darf: nur ich / andere, aber ohne Freigabe für Dritte / frei für alle.
- ✅ **Aus Sammlung senden** – Bild aus einer Sammlung in einen Chat schicken; es wird nur verlinkt, die Rechte gelten weiter („🔒 Freigabe fehlt“).
- ✅ **„Wo ist diese Datei?“** – der Besitzer sieht alle Orte und Personen mit Zugriff; kann einzelne Freigaben zurückziehen, Personen ausschließen, Weitergabe sperren, die Datei überall sperren oder löschen.
- ✅ **Mehrere Bilder auf einmal** in eine Sammlung legen.
- ✅ **Notizen und Listen** – auch direkt an einem Termin.
- ✅ **Großer Speicher** – selten genutzte Dateien wandern automatisch auf die Storage Box und kommen bei Bedarf zurück.
- 🕒 **Dateisuche über alle Sammlungen** – Teilbegriffe, Datumsangaben, Dateiart, nur Dateien mit Zugriff (in Arbeit).
- 🕒 **Inhaltssuche** – nach Bildinhalt, PDF-Text, Handschrift (deutsch), Tonspur und Personen (markiert, oder wiedererkannt mit Einwilligung).
- ✅ **In verschlüsselten Dateien suchen** – das eigene Gerät liest Dokumente, Scans, Bilder, Videos und Ton selbst (einschaltbar, pausierbar); der Server bekommt nur Unkenntliches. Ohne Personensuche.
- 🕒 **Von der Suche ausnehmen** – je Datei, mehrere markierte oder eigene Dateien einer Sammlung; Häkchen beim Hochladen (Verschlüsseln, Kontextsuche, normale Suche).
- 🕒 **Bearbeitete Versionen** – Verweis auf die Ausgangsdatei, Sammlung „Bearbeitete Dateien“ mit Paaren (in Arbeit).
- 🕒 **Tresor** – eigene, immer verschlüsselte Sammlung je Person, nicht teilbar, nie durchsuchbar, auf Wunsch mit eigenem Passwort oder Passkey.
- 🕒 **Notizen, Sprachnotizen und Aufnahmen in Sammlungen** – kurze Texte, Sprachnotizen (auch zusammen), Foto und Video direkt aufnehmen.

## 9. Anrufe

- ✅ **1:1-Sprach- und Videoanrufe** – mit eigenem TURN-Server für schwierige Netze.
- ✅ **Bildschirm teilen** im 1:1-Anruf.
- ✅ **Live-Untertitel** – erscheinen schon beim Sprechen, gerechnet auf dem Gerät (TinyASR), auf Wunsch übersetzt.
- ✅ **Protokoll des Anrufs** – nur mit Zustimmung aller; auf Wunsch genauer mit Hilfe des eigenen Servers, der den Ton sofort verwirft (eigene Zustimmung).
- 🧪 **Protokoll zusammenfassen** – ein kleines Sprachmodell auf dem eigenen Server schreibt Beschlüsse und Aufgaben heraus; Versuch, standardmäßig aus.
- ✅ **Gruppen-Video- und Sprachanruf (LiveKit)** – hohe Auflösung, bei schlechtem Netz sinkt die Auflösung statt zu ruckeln; Sprecheransicht, Bildschirm teilen, Admins können stummschalten/entfernen; in verschlüsselten Chats Ende-zu-Ende verschlüsselt; läuft auf dem eigenen Server (Profil `gruppenanrufe`).

## 10. Fernseher

- ✅ **Auf den Fernseher** – Fotos, Videos und Chats per Code oder Chromecast; das Telefon dient als Fernbedienung.
- ✅ **Telefon spiegeln / Fernsehansicht** – eigene Ansicht für große Bildschirme.

## 11. Kalender und Termine

- ✅ **Monats- und Agenda-Ansicht** – Termine mit Ort, Farbe und Erinnerungen.
- ✅ **Serientermine** – in der Zeitzone des Termins, also auch über die Zeitumstellung richtig.
- ✅ **Zu- und Absagen** – ja/nein/vielleicht direkt in der Chat-Blase; Erinnerung an ausstehende Antworten.
- ✅ **Einladung per Mail** – mit .ics-Datei für Leute, die selten in die App schauen.
- ✅ **Kalender-Abo** – für iPhone, Android, Outlook (nur die eigenen App-Termine).
- ✅ **Adresssuche mit Karte** – freie Eingabe („Willy“ → „Willy-Brandt-Platz, Darmstadt“), Karten-App mit genauer Adresse.
- ✅ **Dateien und Notizen am Termin.**
- ✅ **Mitfahrgelegenheiten** – „Ich fahre, 3 Plätze frei“ oder „Suche Mitfahrt“ am Termin.
- ✅ **Öffentliche Kalender abonnieren** – Feiertage, Ferien oder Spielpläne als ICS-Abo in einen Gruppenkalender.

## 12. Umfragen und Terminfindung

- ✅ **Umfragen** – Einfach- oder Mehrfachauswahl, optional anonym.
- ✅ **Terminfindung** – ja/vielleicht/nein je Vorschlag; aus dem besten wird mit einem Tipp ein Termin.

## 13. Organisation

- ✅ **Ausgaben** – wer hat ausgelegt, wer schuldet wem; getrennt je Währung; Ausgleich einzeln oder gesamt; Monatsabrechnung per Mail.
- ✅ **Kasse und Mitgliedsbeiträge** – wer hat für welchen Zeitraum gezahlt, offene Beträge, Erinnerungen.
- ✅ **Aufgaben** – wer macht was bis wann, Erinnerung, Abhaken, auf Wunsch an einen Termin gebunden.
- ✅ **Sitzungen** – Tagesordnung vorab sammeln, Beschlüsse mit Abstimmungsergebnis, Protokoll automatisch als Notiz oder PDF im Chat.
- ✅ **Dienstpläne** – Putz-, Fahr- oder Thekendienst rotiert automatisch, mit Tauschen und Erinnerung.
- ✅ **Gemeinsame Dokumente** – gleichzeitig bearbeiten wie bei Google Docs, mit Versionen und PDF-Druck.
- ✅ **Ausleihe und Inventar** – wer hat den Beamer, die Bierbänke, den Schlüssel: Gegenstände mit Bild, Anzahl und Lagerort, Ausleihen auch in Teilmengen, Reservierungen ohne Überschneidung, Rückgabe mit Bestätigung, Zurückfordern, Erinnerung vor dem Rückgabedatum und bei Überfälligkeit.

## 14. Bots

- ✅ **Baukasten ohne Programmieren** – Knoten-Editor: Auslöser → Bedingungen (hintereinander oder parallel) → Aktionen, mit Verzögerungen.
- ✅ **Viele Auslöser** – Nachricht/Befehl, Zeitplan, Beitritt, Termin, Aufgabe, Monatsende, Knopfdruck u. a.; mehrere je Regel.
- ✅ **Aktionen** – Nachricht mit Knöpfen, Termin, Erinnerung, Umfrage, Webhook, E-Mail (nur an bestätigte Mitglieder, gebremst).
- ✅ **Werkzeuge** – Rechnen, Text bearbeiten, Werte mit Ablaufdatum und Zähler, Zufallsweiche, Schleifen (bis 500), Teilabläufe, Daten von freigegebenen Adressen abrufen.
- ✅ **Wortfilter.**
- ✅ **Vorlagen** – Geburtstage, Terminerinnerung, Quiz, Wetter u. a.
- ✅ **Teilen** – in andere Chats kopieren, als Datei exportieren und importieren.
- ✅ **Anleitung in der App.**

## 15. Spiele

- ✅ **Schach** – gegen Menschen im Chat oder allein gegen Stockfish (fünf Stärken, auch offline); Remisangebot, Hinweis vor heiklen Zügen (nur wenn beide zustimmen), Hinweis nach eigenen Fehlern (je Spieler), Analyse nach der Partie.
- ✅ **Tic Tac Toe und Vier gewinnt** – direkt aus dem Chat, der Server prüft jeden Zug.
- ✅ **Pressen** – Bier-Wetttrinken mit Strichmännchen: Echtzeit oder zeitversetzt, Übungsmodus „gegen den Spiegel“, Ampel und Staffette, Malus bei vielen Runden, Vollbild.
- ✅ **Eigenes Strichmännchen** – Frisur & Co., für alle Spiele.
- ✅ **Statistiken** – umfangreich und im Nachhinein einsehbar.
- ✅ **„Bierjunge“ / „hängt“** – startet Pressen direkt aus dem Chat.

## 16. Benachrichtigungen und E-Mails

- ✅ **Push-Benachrichtigungen** – auch bei geschlossener App, auf Android und iPhone (installiert).
- ✅ **Wöchentliche Zusammenfassung** – ungelesene Nachrichten per Mail, abschaltbar.
- ✅ **Termin-Mails** – Einladungen und Erinnerungen.
- ✅ **Monatsabrechnung** der Ausgaben per Mail.

## 17. Verwaltung und Betrieb

- ✅ **Admin-Übersicht** – aktive Nutzer, Speicher (Server und Storage Box), Dienste, Warteschlangen, Sicherung, Fehler.
- ✅ **Alarm-Mails** – volle Platte, gescheiterte Sicherung, Storage Box nicht erreichbar; der Wächter meldet, wenn der Server nicht antwortet.
- ✅ **Meldungen und Beitrittsanfragen** – Benachrichtigung an Admins.
- ✅ **Storage-Box-Prüfung** – Schreib-/Lesetest und Verbindungen auf Knopfdruck.
- ✅ **Automatisches Deploy** – nach jedem Push, mit Aufräumen alter Versionen und Zurückrollen.
- ✅ **Stündliche Sicherung** der Datenbank.
- ✅ **Datenschutz** – Datenschutzerklärung mit deinen Angaben; keine Zugangsdaten im Server-Protokoll.

## 18. Bedienung und Barrierefreiheit

- ✅ **Suche auf jeder Seite** – 🔎 im Kopf findet jeden Text der Seite; eingeklappte Bereiche klappen beim Treffer auf und beim Verlassen wieder zu.
- ✅ **Installierbar** – auf iPhone, Android und Desktop; arbeitet offline weiter.
- ✅ **Teilen-Ziel** – Fotos aus anderen Apps direkt in einen Chat.
- ✅ **Hell/Dunkel, Akzentfarbe.**
- ✅ **Langes Drücken erklärt jeden Knopf** – ohne ihn auszulösen.
- ✅ **Barrierefreiheit** – Screenreader, Schriftgröße bis „Sehr groß“, geprüfte Kontraste, Tastaturbedienung.
- ✅ **„Neue Version“** – nur bei echten Änderungen der App.
- ✅ **„Fehler melden“** – Beschreibung, Screenshot, Gerät und App-Stand gehen direkt an die Admins.
- ✅ **„Was ist neu“** – kurze Übersicht nach jedem Update, Band über der Chatliste.
- 🕒 **Vollständiges Änderungsprotokoll** – alle Updates mit Datum, aufklappbar unter „Was ist neu“.
- ✅ **Erste Schritte** – Einführung für neue Mitglieder, mit Schritt-für-Schritt-Hilfe für Push auf dem iPhone. Kommt auf jedem Gerät bei jedem Start, bis man es abwählt.
- 🕒 **Englische Oberfläche.**
