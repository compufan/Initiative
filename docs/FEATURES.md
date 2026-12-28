# Funktionen aus Nutzersicht

Was die App kann – ohne Code, nach Modulen sortiert. Wer wissen will, wie es
technisch funktioniert, liest [ARCHITECTURE.md](ARCHITECTURE.md); wer es
erweitern will, [EXTENDING.md](EXTENDING.md).

Initiative ist eine **installierbare Web-App (PWA)**: Sie läuft im Browser,
lässt sich auf iPhone, Android und Desktop wie eine normale App auf den
Startbildschirm legen und funktioniert auch ohne Netz weiter.

---

## Konto und Anmeldung

- Registrierung mit **Benutzername, Anzeigename und Passwort** – keine
  Telefonnummer, keine E-Mail-Adresse, keine Bestätigungsmail.
- Je nach Einstellung des Servers ist die Registrierung **offen**, nur mit
  **Einladungscode** möglich oder **geschlossen**.
- Angemeldet bleibst du dauerhaft; die Sitzung erneuert sich im Hintergrund.
  Abmelden beendet sie nur auf diesem Gerät.
- **Profil**: Profilbild (direkt aus Kamera oder Galerie), Anzeigename und ein
  kurzer Text „Über mich". Beim Profilbild wählst du den quadratischen
  Ausschnitt selbst – die App schneidet nicht mehr stillschweigend die Mitte
  heraus. Wer kein Bild hinterlegt, bekommt automatisch
  Initialen in einer festen eigenen Farbe.
- **Passwort ändern** in den Einstellungen, mit Bestätigung des alten Passworts.
- **Geräte** (Einstellungen → Geräte): alle Anmeldungen mit Gerätename
  („Firefox auf Linux“), zuletzt aktiv und Anmeldezeit; das aktuelle Gerät ist
  markiert. Einzelne Geräte oder **alle anderen** lassen sich abmelden. Das
  wirkt sofort: Die Kette der Erneuerungs-Tokens des Geräts wird entfernt, sein
  Zugriffstoken abgewiesen und seine Echtzeit-Leitung geschlossen (bei mehreren
  Server-Maschinen auf den übrigen spätestens nach einer Minute bzw. beim
  nächsten Erneuern).
- **Anmelden ohne Passwort** mit Face ID, Fingerabdruck oder Geräte-PIN
  (Passkeys). Mehrere Geräte lassen sich hinterlegen und einzeln wieder
  entfernen und umbenennen. Der private Schlüssel verlässt das Gerät nie – beim
  Server liegt nur der öffentliche Teil. Anmelden geht mit Benutzername oder
  E-Mail-Adresse; ein geklontes Gerät (Zähler läuft zurück) wird abgelehnt.
- **Zweiter Faktor (Authenticator-App)**, freiwillig: Einstellungen → „Zweiter
  Faktor (Authenticator-App)“. QR-Code scannen (wird auf dem eigenen Server
  gezeichnet, kein Fremddienst), mit einem Code bestätigen, zehn Ersatzcodes
  sichern. Danach fragt die Anmeldung mit Passwort nach dem sechsstelligen
  Code (oder einem Ersatzcode); die Anmeldung mit Passkey nicht, und
  bestehende Sitzungen bleiben. Abschalten und neue Ersatzcodes brauchen
  Passwort und Code. Ein Notfall-Code vom Admin setzt ihn zurück, der
  Passwort-Link per E-Mail nicht. Admins können ihn unter Verwaltung →
  Anmeldung für Admins verpflichtend machen.
- **Konto löschen** in den Einstellungen, mit Passwort als Bestätigung. Was du
  in Chats geschrieben hast, bleibt bei den anderen stehen, aber ohne deinen
  Namen.
- **Deine Daten mitnehmen**: Unter „Deine Daten" lädst du alles, was der Dienst
  über dich gespeichert hat, als JSON herunter – ohne jemanden zu fragen.
  Datenschutzerklärung und Impressum sind von dort aus direkt erreichbar.

## Chats

- **Direktchats** mit einer Person und **Gruppen** mit beliebig vielen.
- Gruppen haben **Name, Bild, Beschreibung und Rollen**: Besitzer, Admin,
  Mitglied. Admins laden ein und entfernen; jeder kann selbst gehen.
- Die Chatliste zeigt **letzte Nachricht, Uhrzeit und Anzahl ungelesener
  Nachrichten**; angeheftete Chats stehen oben, darunter der aktuellste.
- **Personen suchen** über den Benutzernamen, um einen neuen Chat zu beginnen.
  Ein zweiter Direktchat mit derselben Person entsteht nicht – du landest im
  bestehenden.

### Stummschalten

- Ein Chat lässt sich **stumm schalten**: **8 Stunden**, **1 Woche** oder
  **Immer – bis ich es wieder einschalte** (gespeichert als fernes Datum; der
  Server nimmt Zeitpunkte in der Vergangenheit als „nicht stumm“).
- Stumm heißt: **keine Push-Benachrichtigung**. Neue Nachrichten kommen weiter
  an, der Chat wird weiter als ungelesen markiert, es bleibt nur still.
- In der Chatliste steht ein Symbol daneben, damit klar ist, warum es ruhig ist.
- Die Einstellung gilt **nur für dich** – niemand sonst merkt etwas davon.

### Archivieren

- Chats, die du nicht löschen, aber auch nicht mehr sehen willst, wandern ins
  **Archiv**.
- Archivierte Chats verschwinden aus der Hauptliste und **zählen nicht mehr in
  den Ungelesen-Zähler** der unteren Leiste.
- Sie bleiben vollständig erhalten und lassen sich jederzeit zurückholen: Der
  Filter „Archiv“ (oder das Symbol 🗄️ oben) zeigt das Archiv, zurück geht es
  über das Menü der Zeile oder die Chat-Info.
- Auch das gilt nur für dich.

### Chatliste: Filter, Ordner, Anheften, Menü und Wischen

- **Filter** über der Liste: Alle, Ungelesen, Gruppen, Direkt, Archiv – dazu
  **eigene Ordner** (Name und gewählte Chats, höchstens zehn). Ein Ordner ist
  ein Filter, kein Umzug: Ein Chat kann in mehreren stehen und bleibt unter
  „Alle“. Ein gewählter Ordner-Chip öffnet beim zweiten Tippen das Bearbeiten.
  Der zuletzt gewählte Filter bleibt auf dem Gerät gemerkt (das Archiv nicht).
- **Anheften**: bis zu **fünf** Chats oben, mit „nach oben/nach unten“ im Menü
  umzuordnen. Archivieren nimmt die Nadel heraus.
- **Als ungelesen markieren**: ein Punkt statt einer Zahl; zählt im Filter
  „Ungelesen“ und als eins am Reiter „Chats“. Beim Öffnen des Chats fällt er.
- **Menü einer Zeile**: langes Drücken, Rechtsklick, Umschalt+F10/Kontextmenü-
  Taste oder der Knopf „⋯“ – anheften, archivieren, stummschalten, gelesen/
  ungelesen, in Ordner legen, leeren, löschen.
- **Wischen** (Finger): nach links archivieren, nach rechts gelesen/ungelesen.
  Tastatur: **Entf** archiviert, **U** schaltet gelesen/ungelesen.

### Chat leeren und für mich löschen

- **Chat leeren** (Chat-Info oder Menü): Alle Nachrichten verschwinden **nur
  bei dir**; die anderen behalten alles und erfahren nichts davon. Neues kommt
  wie gewohnt an.
- **Direktchat löschen (für mich)**: geleert und aus deiner Liste, bis die
  Person wieder schreibt (oder du sie neu anschreibst). Eine Gruppe verlässt
  man – oder ihr Besitzer löscht sie.
- **Gruppe für alle löschen** (Chat-Info, nur der Besitzer): erst eine
  Rückfrage, dann den Namen der Gruppe abtippen. Weg sind Nachrichten, Dateien
  im Chat, Termine, Umfragen, Bots, Aufgaben, Dienstpläne, Kasse, Dokumente und
  WhatsApp-Importe; Dateien in eigenen Sammlungen anderer bleiben. Alle
  Mitglieder bekommen „Gruppe X wurde von Y gelöscht“. Chats ohne Mitglieder
  löscht der Server nach 7 Tagen von selbst.
- Technisch zieht das Leeren die eigene Verlaufsgrenze (`sieht_ab`) mit: Verlauf,
  Suche, Medien, Zähler, Vorschau, Zitate und Karten filtern alle schon daran.
  Ein Antrag auf den Verlauf holt Geleertes nicht zurück. Andere Geräte
  löschen ihren Zwischenspeicher beim nächsten Abgleich.

### Gruppen verwalten

- In der **Chat-Info**: Name, Bild (hochladen oder entfernen) und
  **Beschreibung** (bis 512 Zeichen). Jede Änderung steht als Systemzeile im
  Verlauf („Anna hat die Gruppe in „Grillrunde“ umbenannt“).
- Tippen auf ein Mitglied öffnet sein Blatt: **zum Admin machen**, **Admin
  entziehen**, **Besitz übergeben** (nur der Besitzer; er bleibt Admin),
  **entfernen**, **Spitzname** in dieser Gruppe, außerdem blockieren und
  melden. Es gilt die Rangordnung des Servers: Niemand ändert Gleich- oder
  Höherrangige, Admins ernennen höchstens Admins; den eigenen Spitznamen setzt
  jeder selbst.
- **Gruppeneinstellungen** (Admins): **Nur Admins dürfen senden**, **Nur Admins
  dürfen die Gruppeninfo ändern** (Voreinstellung an – so war es vorher) und
  **langsamer Modus** (10 s bis 1 h je Mitglied; Admins ausgenommen). Der Server
  prüft beides beim Senden – auch Umfragen und Spiele –, eine Wiederholung
  derselben Nachricht (Outbox) geht immer durch.
- **Einladungslinks** (Admins): mit Gültigkeit (1 Stunde bis 30 Tage oder bis
  zum Zurückziehen), höchstens N Nutzungen und optional **„Beitritt nur nach
  Freigabe“**. Teilen über das Teilen-Menü des Geräts oder Kopieren;
  zurückziehen wirkt sofort.
- **`/join/…`** zeigt vor dem Beitritt nur **Name, Bild, Beschreibung und
  Mitgliederzahl** – keine Nachricht, keine Mitglieder. Wer beitritt, sieht den
  Verlauf **ab dem Beitritt** (wie jeder, der dazukommt). Bei Freigabe entsteht
  eine **Beitrittsanfrage**, die Admins in der Chat-Info annehmen oder
  ablehnen. Ein unbekannter, abgelaufener oder ausgeschöpfter Link bekommt
  immer dieselbe Antwort, und Vorschau/Beitritt sind je Konto gebremst.

### Mitteilungen und Hintergrund je Chat

- Je Chat: **Alle**, **Nur @Erwähnungen** oder **Aus**, und **Vorschau
  anzeigen** (zusätzlich zur Einstellung des Kontos). „Nur @Erwähnungen“ prüft
  `metadata.mentions` der Nachricht; solange Erwähnungen noch nicht geschrieben
  werden, wirkt die Stufe wie „Aus“ – die Chat-Info sagt das dazu.
- **Hintergrund** je Chat aus einer kleinen Auswahl (Farben und Muster, jeweils
  für Hell und Dunkel). Gilt nur für dich, auf allen deinen Geräten.

### Blockieren und Melden

- **Blockieren** (Chat-Info eines Direktchats, Blatt eines Mitglieds):
  Die Person kann dir im Direktchat nicht mehr schreiben (du ihr auch nicht,
  bis du freigibst), dich nicht in Gruppen holen oder neu anschreiben, findet
  dich nicht in der Personensuche (und du sie nicht) und sieht weder dein Bild
  noch „zuletzt online“, deinen Online-Status oder ob du tippst. Gemeinsame
  Gruppen bleiben. Die Liste der Blockierten steht unter Einstellungen →
  Privatsphäre.
- **Melden** einer Person (Chat-Info, Mitglied) oder einer Nachricht (Menü der
  Nachricht) mit Grund und Freitext. Die **Verwaltung** sieht die Meldungen samt
  Auszug der Nachricht und setzt einen Status (offen, in Bearbeitung, erledigt,
  abgewiesen) mit Notiz. Gemeldet werden kann nur, was man sehen darf.

### Privatsphäre

- Einstellungen → Privatsphäre: **Zuletzt online** und **Online-Status** für
  alle, Kontakte (wer mit dir einen Chat teilt) oder niemand; **Lesebestätigungen**
  und **Tipp-Anzeige** an/aus.
- Lesebestätigungen und Tipp-Anzeige sind **gegenseitig** wie bei WhatsApp. Die
  Lesebestätigungen gelten **nur im Direktchat**; in Gruppen bleiben sie
  sichtbar – entschieden, weil eine Gruppe ein gemeinsamer Raum ist und „wer
  hat es gelesen“ dort Organisation ist. „Zuletzt online“ ist nicht
  gegenseitig.
- Gefiltert wird **auf dem Server**: Profile (`lastSeenAt`, bei Sperren auch
  Bild und Text), Lesezeichen in der Chatliste, Ereignisse `presence`,
  `typing` und `read.updated`. Wer „online“ verbirgt, ist für andere nie online;
  sein Gehen meldet nur „zuletzt online“, falls das erlaubt ist.

## Nachrichten

- **Text** mit Emoji, bis 8000 Zeichen.
- **Antworten** auf eine bestimmte Nachricht – die zitierte steht darüber, ein
  Tipp darauf springt zum Original.
- **Bearbeiten** eigener Textnachrichten und **Bildunterschriften** (Fotos,
  Videos, Dateien, Sprachnachrichten) **in der Eingabezeile** (wie bei
  WhatsApp): „Bearbeiten“ im Menü legt den Text in die Zeile, ✓ speichert,
  Esc oder ✕ bricht ab. Am Rechner bearbeitet **↑** in der leeren Zeile die
  letzte eigene Nachricht. Das geht **15 Minuten** nach dem Senden (das Menü
  zeigt, wie lange noch; der Server erzwingt die Frist). Die geänderte
  Nachricht ist als **bearbeitet** gekennzeichnet; ein Tipp darauf (oder
  „Bearbeitungsverlauf“ im Menü) zeigt **allen im Chat** jede frühere Fassung
  mit Zeit – Bearbeiten kann nichts still umschreiben.
- **Löschen** eigener Nachrichten – bei allen, **bis 48 Stunden** nach dem
  Senden („Nur für mich löschen“ geht immer). Statt einer Lücke bleibt „Diese
  Nachricht wurde gelöscht" stehen, damit der Verlauf nachvollziehbar bleibt;
  Text, Anhänge und Bearbeitungsverlauf sind weg. In Gruppen dürfen Besitzer
  und Admins auch fremde Nachrichten löschen – ohne Frist (Moderation), aber
  nur echt darunter: der Besitzer alles, ein Admin die von Mitgliedern,
  Ausgetretenen und gelöschten Konten, nicht die anderer Admins oder des
  Besitzers. Dann steht „Nachricht von Anna wurde von Ben (Admin) gelöscht“
  da – bei allen sofort, auch im verschlüsselten Chat (nur Angaben, kein
  Inhalt). Dateien der Nachricht verlassen nur den Chat; wer sie in eine
  eigene Sammlung gelegt hat, behält sie.
- **Gelöschte Konten**: Ihre Nachrichten bleiben als „Gelöschtes Konto“
  stehen. Dateien ohne Besitzerin entfernen Admins einer Gruppe über das
  Nachrichtenmenü („Datei eines gelöschten Kontos entfernen“) im ganzen Chat.
- **Kopieren** über das Menü der Nachricht oder für mehrere in der Auswahl.
- **Suchen** über alle Chats oder innerhalb eines Chats (siehe unten).
- Lange Verläufe laden beim Hochscrollen **automatisch nach**.
- Eine Markierung **„Neue Nachrichten"** zeigt, wo du beim letzten Mal aufgehört
  hast.

### Antworten mit einem Wisch

- Auf dem Telefon eine Nachricht **nach rechts wischen**: Ab etwa einem
  Daumenbreit gibt es einen kurzen Ruck (wo das Gerät vibrieren kann), beim
  Loslassen steht die Nachricht als Zitat über der Eingabezeile. Kürzer
  gewischt passiert nichts; senkrecht bleibt es Scrollen.
- Mit Maus und Tastatur geht dasselbe über „⋯“ → **Antworten**.

### Mehrere Nachrichten auswählen

- **Langer Druck** (oder Rechtsklick) auf eine Nachricht beginnt die
  **Auswahl**; jeder weitere Tipp nimmt eine Nachricht dazu oder heraus.
  Über „⋯“ → **Auswählen** geht es auch mit der Tastatur; Esc beendet.
- Oben stehen dann: **Antworten** (bei einer), **Speichern** (Stern),
  **Kopieren** – als Text mit Absender und Zeit, z. B.
  `[03.11.26, 14:05] Anna: Bis gleich` –, **Weiterleiten** und **Löschen**
  (für mich, oder für alle, wenn das bei jeder ausgewählten erlaubt ist).

### Weiterleiten

- Über das Menü einer Nachricht oder die Auswahl: Chats ankreuzen (mit
  Suche, bis zu 20 auf einmal) und weiterleiten.
- Darüber steht **„Weitergeleitet“** – wahlweise mit dem Namen des
  ursprünglichen Absenders („Weitergeleitet von Anna“) oder ohne. Eine
  Kette behält ihren Ursprung; wer ohne Namen weitergeleitet hat, dessen
  Herkunft bleibt auch beim nächsten Weiterleiten verborgen.
- Fotos, Videos, Sprachnachrichten und Dateien werden **nicht neu
  hochgeladen**: Der Server legt einen zweiten Verweis auf dieselbe Datei an.
- **Nicht weiterleiten** lassen sich Umfragen, Termine, Spiele und
  Systemhinweise. Ihre Karte ist nur eine Ansicht auf etwas, das an ihrem
  Chat hängt (wer abstimmen, zusagen, mitspielen darf); eine Kopie wäre
  entweder tot oder zeigte Fremden, was nur der Chat sehen soll.
- Weiterleiten darf nur, wer das Original sehen kann: Mitglied, nicht vor
  dem eigenen Beitritt, nicht gelöscht, nicht „für mich gelöscht“. In
  Gruppen, in denen nur Admins schreiben, gilt das auch fürs Weiterleiten.
  Alle gewählten Chats bekommen die Nachricht – oder keiner.

### Formatierung

- `*fett*`, `_kursiv_`, `~durchgestrichen~`, `` `Monospace` ``,
  ` ```Block``` ` (auch über mehrere Zeilen) und `||Spoiler||` – ein Spoiler
  ist verdeckt, bis man ihn antippt (oder mit Enter aufdeckt).
- Die Zeichen wirken nur am Wortanfang bzw. -ende: `2 * 3 * 4`,
  `datei_name_neu.txt` und Adressen mit Unterstrichen bleiben, wie sie sind.
  Links werden weiterhin erkannt.
- **Formatierungshilfe**: Text in der Eingabezeile markieren – darüber
  erscheinen **B**, _I_, ~~S~~, `</>` und ▒ (Spoiler). Noch einmal tippen
  nimmt die Zeichen wieder weg.
- In der **Chatliste** und in **Mitteilungen** steht der Text ohne Zeichen,
  ein Spoiler als „▒▒▒“.
- Technisch: ein eigener Parser ohne HTML (das Ergebnis sind
  React-Elemente) und in linearer Zeit, auch bei zehntausenden Sternchen.

### Reaktionen

- Im Menü einer Nachricht (langer Druck → „⋯“, oder „⋯“ direkt) stehen die
  häufigsten: 👍 ❤️ 😂 😮 😢 🙏 🎉 🔥 – und **＋** für **alle Emoji** mit
  Kategorien, „Zuletzt benutzt“ und **Suche** nach deutschen und englischen
  Namen („herz“, „heart“, „bär“, „baer“). Die Liste liegt in der App und wird
  erst geladen, wenn man ＋ antippt; es geht nichts an fremde Server.
- Ein zweiter Tipp auf dieselbe Reaktion nimmt sie zurück.
- Unter der Nachricht stehen alle Reaktionen mit Anzahl; **„⋯“ daneben**
  zeigt, **wer womit reagiert hat** – filterbar je Emoji, die eigene lässt
  sich dort entfernen.
- Reaktionen erscheinen bei allen **sofort**, ohne die Ansicht neu zu laden.
- Der Server nimmt nur Emoji an (auch Folgen mit Hautfarbe, Familien,
  Flaggen; bis 16 Zeichen), keinen Text.

### Gespeicherte Nachrichten

- **Speichern (Stern)** im Menü einer Nachricht oder in der Auswahl. Die
  Nachricht trägt dann ein kleines ⭐.
- **Gespeicherte Nachrichten**: ⭐ oben in der Chatliste oder im Chat-Menü
  (⋮). Ein Tipp springt zum Original im Chat.
- Sterne sieht niemand sonst. Wird eine Nachricht gelöscht oder verlässt man
  den Chat, verschwindet sie aus der Liste.

### Entwürfe

- Was du in einen Chat tippst und nicht abschickst, bleibt als **Entwurf**
  stehen – auch nach dem Neuladen und **auf deinen anderen Geräten**. Die
  Chatliste zeigt „Entwurf: …“.
- Eine Antwort, an der du schreibst, bleibt mit ihrem Zitat erhalten.
- Gleichen sich zwei Geräte ab, gilt der **neueste** Stand (die Uhr des
  Geräts, das zuletzt getippt hat; eine vorgehende Uhr wird auf die Zeit
  des Servers gekappt). Hast du auf einem Gerät gerade die Eingabe im
  Fokus, überschreibt ein anderes Gerät sie nicht.
- Mit dem Senden ist der Entwurf überall weg.

### Ohne Ton senden

- **Lange auf „Senden“ drücken** (oder Rechtsklick / Kontextmenü-Taste) →
  **„Ohne Ton senden“**. Die anderen bekommen die Mitteilung leise, ohne Ton
  und Vibration; der Chat zählt trotzdem als ungelesen.

### @Erwähnungen

- **„@“ tippen** zeigt die Mitglieder des Chats (Anzeigename oder
  Benutzername, Spitzname vor Name). **↑/↓** wählen, **Enter** oder **Tab**
  übernimmt, **Esc** schliesst; antippen geht auch. Im Text steht „@Name“,
  gemerkt wird, wen er meint – wer den Namen wieder löscht, erwähnt niemanden.
- Erwähnungen sind **hervorgehoben**, die **eigene** farbig hinterlegt.
- Wer erwähnt wird, bekommt die Mitteilung **auch in einem stummgeschalteten
  Chat** und bei der Stufe **„Nur @Erwähnungen“**. Die Stufe „Aus“ bleibt aus.
- In der Chatliste steht ein **„@“**, solange eine Erwähnung ungelesen ist; im
  Chat springt der **@-Knopf** von einer ungelesenen Erwähnung zur nächsten.
- **„@alle“** gibt es für Admins in Gruppen: Es gilt bei „Nur @Erwähnungen“
  als Erwähnung jedes Mitglieds, durchbricht aber keine Stummschaltung und
  ist gebremst (drei, dann etwa eins in zwanzig Minuten je Chat).
- Erwähnen lassen sich nur Mitglieder des Chats, höchstens 50 je Nachricht.

### Anheften

- **Anheften** (Menü einer Nachricht) legt sie in den **Banner oben im Chat**
  – für alle. Bis zu **drei** je Chat; beim vierten fällt die älteste heraus.
  Ein Tipp auf den Banner springt zur Nachricht und schaltet zur nächsten
  weiter. **Lösen** im selben Menü.
- Im Direktchat dürfen beide, in einer Gruppe gilt „Nur Admins ändern
  Gruppeninfo“. Anheften hinterlässt eine Systemzeile; eine für alle
  gelöschte Nachricht ist nicht mehr angeheftet.

### Später senden

- **Lange auf „Senden“ drücken** → **„Später senden …“**: Datum und Uhrzeit
  wählen (oder „Heute 18:00“, „Morgen 8:00“). Der **Server** sendet zum
  Zeitpunkt – auch wenn dein Gerät dann aus ist; Erwähnungen, Antwortbezug
  und Link-Vorschau kommen mit.
- Die Leiste **„🕒 N geplante Nachrichten“** über der Eingabezeile (und das
  Chat-Menü) öffnet die Liste: **bearbeiten** (Text, Zeit), **jetzt senden**,
  **löschen**. Nur du siehst sie.
- Beim Senden wird noch einmal geprüft: noch Mitglied, darfst noch schreiben
  (Sperre, „Nur Admins senden“, langsamer Modus), Anhänge noch da. Sonst steht
  sie mit ⚠️ und dem Grund in der Liste. Gesendet wird genau einmal, auch
  wenn der Server mittendrin neu startet.

### Selbstlöschende Nachrichten

- Chat-Menü ⋮ → **„Selbstlöschende Nachrichten“**: aus, **24 Stunden**,
  **7 Tage**, **90 Tage**. Gilt für alle im Chat und für Nachrichten, die
  **danach** geschrieben werden. Im Direktchat dürfen beide, in Gruppen wer
  die Gruppeninfo ändern darf; jede Änderung steht als Systemzeile im Chat.
- Solche Nachrichten tragen ein **⏱**; sie verschwinden zur Ablaufzeit aus dem
  Chat, und der Server löscht sie samt Anhängen (über denselben Weg wie alles
  Gelöschte – weitergeleitete Kopien behalten ihre Datei).
- Ehrlich: Ohne Ende-zu-Ende-Verschlüsselung schützt das **nicht vor
  Kopien** (Weiterleiten, Kopieren, Bildschirmfoto). Die App sagt das dabei.

### Einmal ansehen

- **＋ → „Einmal ansehen“**: Foto oder Video aus der Galerie oder mit der
  Kamera, mit Schalter „Einmal ansehbar“ (Standard an).
- Jede Person kann es **genau einmal** öffnen – bildschirmfüllend, beim
  Schliessen ist es fort; ein zweiter Versuch sagt „Schon geöffnet“. Es gibt
  **keine Vorschau und keine Miniatur**, und es lässt sich nicht weiterleiten,
  speichern (Stern) oder in eine Sammlung legen. Der Absender sieht nur
  **„Geöffnet“** (in Gruppen mit Anzahl), nicht das Foto selbst.
- Ehrlich: **Bildschirmfotos lassen sich im Web nicht verhindern.**

### Link-Vorschau

- Nur mit **Einstellungen → Privatsphäre → „Link-Vorschauen erzeugen“**
  (Standard **aus**). Dann holt beim Schreiben eines Links **unser Server**
  Titel, Beschreibung und Bild der Seite; die Karte erscheint über der
  Eingabezeile und lässt sich mit ✕ verwerfen.
- Das Bild liegt verkleinert im eigenen Speicher, Titel und Text stehen in
  der Nachricht: **Empfänger laden nichts von der fremden Seite**.
- Abgerufen werden nur öffentliche Adressen (keine Umleitung ins interne
  Netz), höchstens 512 KB in fünf Sekunden, ohne Skripte.

### Vorlesen

- **Nachricht:** Menü → „Vorlesen“ oder „Ab hier alles vorlesen“ (mit Namen bei jedem Wechsel).
- **Jede Seite und jedes lange Blatt:** 🔊 oben (erscheint nach dem ersten Vorlesen, sonst in den
  Einstellungen einschalten) oder in der Seitensuche. Gelesen wird ab dem, was zu sehen ist; ist
  etwas markiert, nur das. PDFs: 🔊 in der Dateiansicht.
- **Auf dem Gerät:** eSpeak NG macht aus dem Text Lautschrift, eine Piper-Stimme (ONNX, rund
  60 MB je Sprache) daraus Ton (`apps/web/src/lib/vorlesen`). Der Text geht nirgends hin, es geht
  also auch in verschlüsselten Chats. Stimmen kommen vom eigenen Server
  (`stimmen_katalog.json`, gleiche Ablage wie die Sprachmodelle).
- **Sprache** je Absatz erkannt. Fehlt die Stimme, bietet die App sie an. Ohne freie Piper-Stimme
  nimmt sie eine des Geräts, wenn diese ohne Internet spricht.

### Word, Excel und PowerPoint

- **Öffnen und bearbeiten** in der App (Collabora Online auf dem eigenen Server), auch zu mehreren
  gleichzeitig. Neu anlegen: ＋ im Chat oder in einer Sammlung.
- **Rechte:** Hier angelegte Dateien bearbeiten alle, die sie sehen. Hochgeladene ändert nur, wem
  sie gehören, bis „Andere dürfen mitbearbeiten“ an ist. Wird die Freigabe zurückgezogen, endet
  auch das Bearbeiten.
- **Frühere Stände** (bis zu 20) unter ⋯ zurückholen.
- **Am Handy** öffnet eine Datei zuerst nur zum Lesen; „Bearbeiten“ schaltet um.
- **Nicht** für Ende-zu-Ende-verschlüsselte Dateien und den Tresor. Optionaler Dienst, siehe
  [DEPLOYMENT.md](DEPLOYMENT.md).

### Übersetzen

- **„Übersetzen“** im Menü einer Nachricht (Text und Bildunterschriften)
  zeigt die Übersetzung **unter dem Original** in derselben Blase, mit der
  erkannten Ausgangssprache; **„Original zeigen“** blendet sie aus,
  „Übersetzung zeigen“ holt sie ohne neue Anfrage zurück.
- **Auf dem Gerät zuerst**: Mozillas Bergamot (wie Firefox Translations)
  läuft als WebAssembly im Web Worker; der Text verlässt das Gerät nicht.
  Sprachpakete wählt jede Person selbst unter Einstellungen → Übersetzen:
  Liste aller rund 55 Sprachen (auch Griechisch, Ukrainisch, Hindi, Tamil,
  Uigurisch …) mit Grösse, Suche, Herunterladen/Entfernen, belegter Platz.
  Übersetzt wird über Englisch als Brücke. Fehlt ein Paket, bietet die Zeile
  unter der Nachricht „Herunterladen und übersetzen“ an – der Text geht dafür
  nicht an den Server. Die Modelle liefert der eigene Server aus (geprüft per
  sha256), nicht Mozilla direkt.
- **Server nur für seltene Sprachen** (Irisch, Esperanto, Koreanisch,
  Swahili, Japanisch/Chinesisch als Ausgangssprache …) oder Geräte ohne
  WebAssembly-SIMD: eigener Dienst `uebersetzer` (CTranslate2 +
  Argos-Modelle), lädt nur das gebrauchte Sprachpaar und entlädt es nach
  Leerlauf. Kein Text geht an Dritte. Ohne beide Wege fehlt die Aktion.
- **Spracherkennung** auf dem Gerät ohne Modell (Schrift + häufige Wörter);
  die erkannte Sprache steht über der Übersetzung, mit „auf diesem Gerät“,
  wenn lokal übersetzt wurde.
- **Zielsprache**: Einstellungen → Übersetzen (je Gerät), sonst die
  Browsersprache, sonst Deutsch.
- Nur was man sehen darf (Verlaufsgrenze, geleert, gelöscht, abgelaufen
  zählen; einmal ansehbare Medien nie). Formatierung wird vorher entfernt,
  Spoiler bleiben verdeckt. Bewusst **kein automatisches Übersetzen** ganzer
  Chats – das kostete Akku bzw. Rechenzeit für Nachrichten, die niemand
  übersetzt haben will.

### GIFs (GIPHY)

- **GIF-Knopf** in der Eingabezeile neben dem Sticker (nur, wenn der Betreiber
  `GIPHY_API_KEY` gesetzt hat): Blatt mit Suchfeld, beliebten GIFs als
  Mauerwerk in zwei Spalten, Nachladen beim Scrollen, **„Powered by GIPHY“**
  sichtbar. Tastatur: Tab durch die Kacheln, Enter sendet.
- Gesendet wird eine Nachricht der Art `gif` mit `metadata.gif`
  `{id, titel, breite, hoehe, quelle:'giphy', mp4, webp?, standbild?}`; der
  Server nimmt nur Adressen auf GIPHYs Medien-Hosts an. Weiterleiten geht.
- Im Verlauf ein stummes Schleifen-Video mit „GIPHY“-Marke; bei „Bewegung
  reduzieren“ erst das Standbild, Abspielen auf Tippen.
- **Datenschutz / Bedingungen:** GIPHY verbietet Proxys und Zwischenspeicher
  (developers.giphy.com/docs/api: „Do not proxy requests to GIPHY, either API
  calls or media URL loads“, „Do not cache API responses or media URLs“).
  Deshalb fragt das **Gerät direkt** bei GIPHY, und GIPHY sieht die IP-Adresse.
  **Einstellungen → Privatsphäre → „GIF-Suche anzeigen“** (Standard an)
  schaltet das ab: kein GIF-Knopf, empfangene GIFs erst auf Tippen geladen.
  Keine Analytics-Pings (nur empfohlen, nicht Pflicht). Altersfreigabe
  `GIPHY_RATING`, Vorgabe `pg-13`.

### Standort und Kontakt teilen

- **＋ → „Standort“**: Das Gerät bestimmt den Standort (mit Erlaubnis), die
  Karte zeigt Koordinaten, Genauigkeit und – über die Ortssuche des eigenen
  Servers – die Adresse. **Keine Karte von einem fremden Server**; „In
  Karten-App öffnen“ übergibt den Punkt erst auf Tipp.
- **„Live 15 min“ / „Live 60 min“**: Die Position wird nachgeführt, **nur
  solange die App offen und sichtbar ist** – geht sie in den Hintergrund oder
  wird geschlossen, endet die Freigabe, spätestens zur gewählten Zeit. Die
  anderen sehen die letzte Position mit Uhrzeit, keinen Weg. „Live-Standort
  beenden“ an der eigenen Karte.
- **＋ → „Kontakt“**: Eine Person aus deinen Kontakten (wer mit dir einen Chat
  teilt) als Karte mit Name und Bild – so, wie der Empfänger sie sehen darf.
  Auf der Karte: **„Nachricht schreiben“** und, wenn du Admin einer Gruppe
  bist, **„Zu Gruppe hinzufügen“**. Gesperrte (in beide Richtungen) lassen
  sich nicht teilen.

### Suchen im Chat und Springen

- **🔍 im Chat-Kopf**: Treffer sind markiert, **↑/↓** (oder Enter /
  Umschalt+Enter) springen von Treffer zu Treffer – auch zu älteren, die
  noch nicht geladen sind: Der Chat holt den fehlenden Verlauf in einem Zug.
- **Filter**: Medien, Links, Dateien, Sprachnachrichten und Absender; mit
  Filter darf der Suchbegriff fehlen („alle Links in diesem Chat“).
- Die **Suche über alle Chats** in der Chatliste öffnet den Chat **an der
  Stelle des Treffers**.
- **Zu Datum springen** (Chat-Menü ⋮): Tag wählen, der Chat springt zur
  ersten Nachricht ab diesem Tag.
- Was du „für mich gelöscht“ hast, findet die Suche nicht mehr.

### Lesebestätigungen

- Jede eigene Nachricht zeigt ihren Zustand: **wird gesendet** (Uhr),
  **✓ gesendet** (beim Server), **✓✓ zugestellt** (auf einem Gerät des
  Empfängers angekommen), **✓✓ blau gelesen**, oder **fehlgeschlagen**. In
  Gruppen steht ✓✓ erst, wenn es bei **allen** angekommen ist, und blau erst,
  wenn **alle** gelesen haben. Wer erst später dazugekommen ist, zählt nicht.
- „Gelesen“ ist nicht nur an der Farbe zu erkennen: Die Haken sind dann
  kräftiger, und Vorlesehilfen sagen „gelesen“.
- **Info** (Menü einer eigenen Nachricht): **Gelesen von** und **Zugestellt
  an**, jeweils mit Zeit, und wer sie noch nicht bekommen hat. Die Zeit ist
  der Augenblick, in dem die Meldung des Geräts beim Server ankam – „zugestellt“
  meldet die App gebündelt alle paar Sekunden, „gelesen“, sobald der Chat
  sichtbar unten steht. Für Lesestände von vor dieser Funktion steht „Zeit
  unbekannt“.
- **Zugestellt** heisst: Die App hat die Nachricht empfangen (über die
  Leitung, beim Nachladen oder mit der Chatliste) – auch wenn der Chat nie
  geöffnet wurde. Eine Mitteilung allein, bei geschlossener App, zählt nicht:
  Der Service Worker hat dafür keine Anmeldung.
- **Lesebestätigungen ausgeschaltet** (Einstellungen → Privatsphäre): Im
  Einzelchat gegenseitig – wer sie ausschaltet, zeigt nicht, dass er gelesen
  hat, und sieht es bei anderen auch nicht. „Zugestellt“ bleibt. In Gruppen
  bleiben sie an.
- Gelesen wird **automatisch gemeldet**, sobald eine Nachricht auf dem
  Bildschirm war – niemand muss etwas antippen.
- Daraus entstehen der **Ungelesen-Zähler** in der Chatliste und die Linie
  **„Neue Nachrichten"** an der Stelle, an der du zuletzt aufgehört hast.
- Der Lesestand wandert nur vorwärts – ein Blick in ältere Nachrichten setzt
  ihn nicht zurück. Er gleicht sich über alle deine Geräte ab.
- **Tipp-Anzeige**: Während jemand schreibt, siehst du das im Chat („tippt
  …“), während jemand eine Sprachnachricht aufnimmt, „nimmt Sprachnachricht
  auf …“. Sie verschwindet nach wenigen Sekunden von selbst, auch wenn die
  Verbindung abbricht.
- **Online-Status**: Ob ein Kontakt gerade online ist beziehungsweise wann er
  zuletzt gesehen wurde.

## Bots

Bots erledigen Wiederkehrendes im Chat – ohne Programmieren. Stufe 1 ist ein
Baukasten aus „Wenn – dann“-Regeln wie bei Kurzbefehlen/IFTTT; der
Knoten-Editor (Stufe 2) bearbeitet dieselben Regeln als verbindbare Kästchen
– für Verzweigungen und Schleifen.

**Wo:** Chat-Info → „🤖 Bots“. Alle Mitglieder sehen, welche Bots es gibt;
einrichten, ändern, pausieren und löschen dürfen in Gruppen Besitzer und
Admins, im Einzelchat beide. Höchstens zehn Bots je Chat.

**Vorlagen** (zum Anklicken, danach im Assistenten anpassbar):

| Vorlage                    | Was sie tut                                                           |
| -------------------------- | --------------------------------------------------------------------- |
| Wiederkehrende Nachricht   | z. B. jeden Montag 18:00 „Wer ist beim Training?“                     |
| Begrüßung neuer Mitglieder | Willkommen samt Gruppenregeln                                         |
| Abstimmung mit Ergebnis    | legt regelmässig eine Umfrage an und sagt das Ergebnis an             |
| Geburtstage und Termine    | gratuliert (Geburtstag im Profil), erinnert vor Terminen, meldet neue |
| Würfeln, Wer zahlt?, Essen | `/würfeln`, `/wer-zahlt`, `/essen`, `/münze`                          |
| Moderation                 | Schimpfwortfilter, eigene Wörter, langsamer Modus bei Spam            |
| Benachrichtigung von außen | Webhook: Spielstand, Wetter, „Server down“                            |
| Anmeldeliste               | `/dabei` (Bestätigung auch per E-Mail), `/raus`, `/liste`             |
| Fragebogen                 | fragt nacheinander und merkt sich die Antworten                       |
| Ausgaben am Monatsende     | wer hat wie viel bezahlt                                              |
| Nachricht bei Ereignissen  | Ausgabe eingetragen, Spiel beendet, Mitglied geht                     |
| Eigener Bot                | leer anfangen                                                         |

**Assistent „Wenn … / Und … / Dann …“:** Jede Regel steht oben als ein Satz
(„Jeden Montag um 18:00 sendet der Bot: …“), die Felder darunter ändern ihn.
„Probelauf“ zeigt, was der Bot schreiben würde, ohne zu senden.

- **Wenn:** Befehl (`/name` mit Argumenten), Nachricht enthält (Wort, Anfang,
  genau; `*` und `?` als Platzhalter – bewusst keine regulären Ausdrücke,
  damit kein Muster den Server lahmlegt), Zeitplan (täglich, wöchentlich,
  monatlich, einmalig, mit Zeitzone), Monatsende, Geburtstag, neues
  Mitglied, Austritt, Termin angelegt, Termin naht, Umfrage beendet, Ausgabe
  eingetragen, Spiel beendet, Spam (n Nachrichten in s Sekunden), Webhook.
- **Und (optional):** Nachricht enthält … (auch die Antwort nach „Warten“),
  Person ist/ist nicht Admin, Uhrzeitfenster, Wochentag, Variable = Wert,
  Zufall %.
- **Dann:** Nachricht senden, antworten, reagieren, Umfrage anlegen, Termin
  anlegen, später erinnern, fragen und auf Antwort warten (mit Zeitlimit),
  Wert merken, zählen, Anmeldeliste, würfeln, Zufallsauswahl (auch ein
  zufälliges Mitglied), Ausgaben zusammenfassen, Nachricht markieren oder
  ausblenden, langsamer Modus für eine Weile, Webhook aufrufen, E-Mail
  senden, verzweigen (nur im Knoten-Editor).
- **Platzhalter:** `{name}`, `{datum}`, `{uhrzeit}`, `{wochentag}`, `{args}`,
  `{ergebnis}`, `{liste}`, `{anzahl}`, `{zufall:a|b|c}`, `{wert:x}`,
  `{webhook.feld}`, `{termin.titel}`, `{umfrage.ergebnis}`,
  `{geburtstagskinder}` u. a. Was eingesetzt wird, wird nicht noch einmal
  ausgewertet.

**Knoten-Editor (für Fortgeschrittene):** Je Regel umschaltbar zwischen
„Assistent“ und „Knoten-Editor“. Auslöser, Bedingungen und Schritte stehen
als Kästchen auf einer Fläche mit Raster; Linien zieht man vom Ausgang
(unten) auf ein anderes Kästchen, „Verzweigen“ hat zwei Ausgänge – grün
„ja“ (dann), rot „nein“ (sonst).

- **Bedienen:** Kästchen aus der Liste „＋ Kästchen …“ hinzufügen, ziehen
  (Maus, Stift, Finger), antippen zum Bearbeiten im Seitenblatt – mit
  denselben Feldern wie im Assistenten –, entfernen (auch Entf-Taste), eine
  Linie antippen und „Verbindung löschen“. Fläche verschieben durch Ziehen
  ins Leere, zoomen mit Mausrad oder zwei Fingern, „Einpassen“, „Anordnen“
  (von oben nach unten, „ja“ links, „nein“ rechts), „Vollbild“. Rückgängig
  und Wiederholen (auch Strg+Z / Strg+Y); schnelles Tippen in einem Feld
  zählt als ein Schritt.
- **Prüfung direkt am Kästchen:** nicht verbunden („wird nie ausgeführt“),
  fehlende oder zu lange Pflichtfelder, Endlosschleife (ein Kreis ohne
  „Fragen und auf Antwort warten“ – der Server lehnt ihn zusätzlich ab),
  Bedingungen nicht direkt hinter dem Auslöser, Grenzen (15 Schritte,
  5 Bedingungen). Solange etwas rot ist, lässt sich nicht speichern.
- **Klartext:** „So läuft die Regel“ zählt die Schritte auf – „3. Der Bot
  prüft, ob … Wenn ja: Schritt 4, sonst: Schluss.“
- **Probelauf:** hebt den durchlaufenen Pfad auf der Fläche hervor.
- **Assistent und Editor:** Der Assistent bearbeitet eine Regel nur, solange
  sie eine gerade Kette ist; eine verzweigte Regel zeigt „Diese Regel ist
  verzweigt – nur im Knoten-Editor bearbeitbar“. Die Lage der Kästchen wird
  in der Regel gespeichert (`lage`, `lagen`), sonst nichts Neues.
- **Ohne Maus:** Unter der Fläche stehen alle Kästchen auch als Liste
  („Kästchen als Liste (Tastatur)“) mit „Bearbeiten“, „Entfernen“ und je
  Ausgang einem Auswahlfeld für das Ziel. Die Kästchen selbst sind mit Tab
  erreichbar (Enter bearbeitet).
- **Handy:** auf 375 px bedienbar (Seitenblatt unter der Fläche), mit dem
  Hinweis, dass ein grosser Bildschirm bequemer ist.

**E-Mail senden:** Ein Schritt schickt eine E-Mail (Betreff und Text mit
Platzhaltern) an die auslösende Person, an alle oder an ausgewählte
Mitglieder des Chats – nur an bestätigte Adressen, nie an frei eingegebene.
Wer unter Einstellungen → E-Mail „E-Mails von Bots“ abschaltet, bekommt
keine. Höchstens 10 Mails je Bot und Tag und 3 je Person und Tag, zusätzlich
zur allgemeinen Mail-Bremse; eingereiht in derselben Transaktion wie der
übrige Lauf. Die Mail nennt Bot und Chat und verlinkt in die App.

**Wortfilter:** eigene Wörter oder Ausdrücke und eine kleine eingebaute
Schimpfwortliste (Deutsch/Englisch, eigene Zusammenstellung). Je Eintrag:
blockieren (wird nicht gesendet), ausblenden (Hinweis statt Text),
markieren oder ersetzen (durch `***` oder ein Ersatzwort), ganze Wörter,
Groß/Klein. Der Filter läuft vor dem Speichern in derselben Transaktion wie
die Nachricht – ein ersetztes Wort steht nie in der Datenbank. Auch
Bearbeiten läuft durch den Filter. Die Blase zeigt „bearbeitet durch
Bot-Filter“.

**Bot-Hinweis:** Jede Bot-Nachricht trägt „🤖 Bot: Name“ an der Blase und in
der Mitteilung. Abschaltbar unter Einstellungen → Darstellung → „Bot-Nachrichten
kennzeichnen“ (nur für die eigene Anzeige). Bot-Nachrichten haben keinen
menschlichen Absender und erscheinen nie als eigene.

**Webhook:** Jeder Bot hat eine geheime Adresse
(`POST /api/v1/bot-webhook/{id}/{geheimnis}`, JSON-Objekt bis 16 KB,
höchstens 30 Aufrufe je Minute). „Neu erzeugen“ macht die alte sofort
ungültig.

**Grenzen und Schutz:**

- Bot-Nachrichten lösen keine Nachrichten-Auslöser aus – keine Kaskaden.
- Je Lauf höchstens 30 Schritte und 5 Nachrichten, 15 Sekunden Laufzeit;
  je Bot höchstens 20 Nachrichten in der Minute.
- Nach 5 Fehlern in Folge hält der Bot an; der Grund steht in der Liste,
  „Fortsetzen“ setzt zurück. Das Protokoll zeigt die letzten 50 Läufe.
- Ein Bot schreibt nur, solange sein Ersteller selbst schreiben dürfte
  (Mitglied, „Nur Admins senden“, Sperre im Einzelchat).
- „Webhook aufrufen“ geht nur an Hosts, die der Betreiber in
  `BOT_HTTP_FREIGABE` (durch Komma getrennt) einträgt – ohne Eintrag gar
  nicht –, und auch dann durch den SSRF-Schutz der Link-Vorschau (keine
  internen Adressen, keine Umleitungen, 5 s).
- Zeitgesteuertes feuert genau einmal, auch mit mehreren Server-Instanzen;
  Ansagen („Umfrage beendet“, „Termin naht“ …) ebenfalls genau einmal.
  Termin, Umfrage beendet, Ausgabe und Spiel findet der Dienst durch
  Nachsehen alle 20 Sekunden.
- Regeln je Bot: 20, Aktionen je Regel: 15, Bedingungen: 5, Wortfilter: 200,
  Texte: 2000 Zeichen.

**Geburtstag im Profil:** freiwillig, nur Tag und Monat, sichtbar für
Kontakte (wer einen Chat mit dir teilt).

**Bekannte Grenzen:** Ein vom Bot angelegter Termin entsteht über das
Kalender-Modul in dessen eigener Transaktion (wiederholbar über einen festen
Schlüssel, aber nicht zusammen mit den übrigen Schritten der Regel). Die
Umfrage eines Bots gehört dessen Ersteller (er kann sie schliessen).
„Termin naht“ sagt bei Serienterminen jedes Vorkommen an, jedes genau
einmal.

## Medien

### Kamera

- Kamera direkt in der App, **ohne Umweg über die Foto-App**.
- Umschalten zwischen **Front- und Rückkamera**.
- **Foto aufnehmen oder Video drehen**, jeweils im Vollbild mit Live-Vorschau.
- Aufgenommenes vor dem Senden ansehen, verwerfen oder abschicken.
- Optional ein Text dazu.

### Fotos und Videos

- Auswahl aus der Galerie, auch **mehrere auf einmal**.
- Bilder werden vor dem Senden auf höchstens **1920 Pixel Kantenlänge**
  verkleinert – das spart Datenvolumen und geht auch bei schlechtem Netz zügig.
- Vom Video entsteht ein **Vorschaubild**, damit im Chat nicht nur ein schwarzes
  Rechteck steht.
- Jedes Bild kommt mit einer winzigen Unschärfe-Vorschau, die sofort da ist,
  während das eigentliche Bild noch lädt.
- Ein Tipp öffnet die **Lightbox**: Vollbild, Zoom per Doppeltipp oder zwei
  Fingern, Verschieben im gezoomten Bild, nach unten wischen zum Schließen.

### Sprachnachrichten

- Ein Tipp startet die Aufnahme, ein zweiter beendet sie – mit laufender
  **Aufnahmedauer**.
- Vor dem Senden lässt sich die Aufnahme **anhören, verwerfen oder abschicken**.
- Im Chat erscheint eine **Wellenform** mit Abspielknopf und Fortschritt.
- Aufnahme ist auch **ohne Netz** möglich; die Nachricht geht raus, sobald du
  wieder Empfang hast.

### Foto-Qualität: HD und „Als Datei“

- In Galerie und Kamera gibt es den Schalter **HD**: Standard sind 1920
  Punkte an der langen Kante, HD die Originalauflösung bis **4096 Punkte**
  mit höherer Güte. Die Wahl merkt sich das Gerät. Fotos über 1920 Punkte
  tragen im Chat ein **HD-Abzeichen**.
- Auch in HD wird das Foto neu geschrieben: Die Kameradatei trägt Angaben
  wie den **Ort der Aufnahme** mit, und die sollen nicht nebenbei mitgehen.
- **„Als Datei senden (Original)“** in der Galerie schickt Fotos und Videos
  unverändert als Dokument – in voller Grösse und mit allen Angaben; der
  Knopf sagt das dazu.

### Sprachnachrichten: gedrückt halten und weiterhören

- Das **Mikrofon** sitzt in der Eingabezeile: **gedrückt halten** nimmt auf,
  **loslassen** sendet, **nach links wischen** bricht ab, **nach oben
  wischen** sperrt die Aufnahme (dann mit „Senden“ und „Verwerfen“). Ein
  kurzer Tipp, die Eingabe- oder Leertaste öffnen wie bisher das
  Aufnahmeblatt – der Weg ohne Halten für Tastatur und Maus.
- Gespielt wird in **einem** Spieler für die ganze App: Wer den Chat
  verlässt, hört weiter. Oben erscheint eine **Mini-Leiste** mit Pause/Weiter,
  10 Sekunden zurück, **Geschwindigkeit** (1×, 1,5×, 2×) und Schliessen; ein
  Tipp auf den Namen springt zur Nachricht.
- Danach kommt die **nächste Sprachnachricht** des Chats von selbst.
- Wo man aufgehört hat, merkt sich das Gerät – beim nächsten Abspielen geht
  es dort weiter.
- Auf dem **Sperrbildschirm** und an Kopfhörern stehen Absender und Chat mit
  Abspielen, Pause und Spulen (Media Session).
- **iPhone, ehrlich:** Safari spielt erst nach einer Berührung. Die nächste
  Sprachnachricht startet meist von selbst, bei gesperrtem Telefon nicht
  immer – dann steht sie in der Leiste bereit. In der installierten App
  (Home-Bildschirm) kann der Ton je nach iOS-Stand beim Sperren aufhören; im
  Safari-Tab läuft er weiter.

### Videonachricht im Kreis

- Im Menü „＋“ → **Videonachricht**: Frontkamera, quadratisch, höchstens
  **eine Minute**, mit Fortschrittsring. Die **Kamera lässt sich mitten in
  der Aufnahme wechseln**; danach Vorschau, „Neu aufnehmen“, „Verwerfen“ oder
  „Senden“.
- Im Chat erscheint sie **rund**, läuft stumm im Kreis, solange sie zu sehen
  ist; ein Tipp spielt sie **mit Ton von vorn**, der Ring zeigt den
  Fortschritt.
- Wer „Bewegung reduzieren“ eingestellt hat, sieht sie erst nach dem Tipp
  laufen.

### Medien, Links und Dokumente eines Chats

- In der **Chat-Info** → „Medien, Links und Dokumente“: Reiter für
  **Medien** (Raster, Fotos in der Lightbox zum Durchblättern), **Dokumente**,
  **Links** (aus allen Nachrichtentexten) und **Sprachnachrichten** (spielen
  im Spieler oben). Jeder Eintrag springt auf Wunsch **zur Nachricht**.
- Zu sehen ist, was du auch im Verlauf siehst: nichts vor deinem Beitritt
  oder vor „Chat leeren“, nichts Gelöschtes, nichts Abgelaufenes und keine
  einmal ansehbaren Fotos und Videos.

### Chat exportieren

- In der **Chat-Info** → „Chat exportieren“: eine **ZIP-Datei** mit
  `chat.txt` im bekannten Format (`20.11.26, 14:03 - Anna: Hallo`) und auf
  Wunsch allen Fotos, Videos und Dateien im Ordner `medien/` (bis 2 GB, was
  darüber liegt, ist in `chat.txt` vermerkt).
- Exportiert wird **dein** Blick auf den Chat – dieselben Grenzen wie oben.
  Uhrzeiten in der Zeitzone deines Geräts.
- Der Browser lädt die Datei selbst herunter; die Adresse dafür gilt fünf
  Minuten. Höchstens drei Exporte je Stunde.

### Dateien

- Beliebige Dateien bis **4 GB**, mit Name, Größe und Symbol nach Dateityp.
- **Herunterladen** mit einem Tipp – grosse Dateien lassen sich fortsetzen,
  Videos jederzeit vorspulen, ohne erst alles zu laden.

### Grosse Dateien und Videos

- Alles über 32 MB geht **in Stücken** hoch. Die Blase zeigt **Prozent, Menge
  und Restzeit** und hat einen **Abbrechen**-Knopf.
- **Reisst das Netz ab**, wartet die App kurz und macht weiter – ohne schon
  Gesendetes noch einmal zu schicken. Kommt das Netz erst später wieder, geht
  es dann an derselben Stelle weiter.
- **Die App muss offen bleiben.** Ein Telefon lädt im Hintergrund nicht weiter
  (iOS gar nicht); die App sagt das bei grossen Dateien offen. Wird sie
  geschlossen, geht es beim nächsten Öffnen weiter – bei Dateien über 200 MB
  bittet die Blase dann einmal darum, die Datei noch einmal auszuwählen (sie
  wird absichtlich nicht ein zweites Mal im Telefon abgelegt).
- Während ein grosses Video hochlädt, gehen **Textnachrichten trotzdem raus**.
- Ein unfertiger Upload, der einen Tag lang nicht weitergeht, wird auf dem
  Server weggeräumt.

### Grenzen

| Art                     | Maximale Größe |
| ----------------------- | -------------- |
| Bild                    | 25 MB          |
| Video                   | 4 GB           |
| Sprachnachricht / Audio | 50 MB          |
| Datei                   | 4 GB           |
| Sticker                 | 4 MB           |

Bis zu 10 Anhänge pro Nachricht.

## Anrufe

- Im Kopf eines **Direktchats**: 📞 **Anrufen** und 🎥 **Videoanruf**.
- **Eingehend** klingelt es mit deinem Klingelton, mit **Annehmen** und
  **Ablehnen** – auch wenn du gerade woanders in der App bist, und genauso bei
  **Gruppenanrufen**. Ist die App zu, kommt eine Mitteilung **„Anruf von …“**
  auf alle deine Geräte und bis zu 45 Sekunden lang alle 10 Sekunden wieder;
  auf Android und am Rechner lässt sich gleich dort annehmen oder ablehnen.
  Nimmst du auf einem Gerät an oder lehnst ab, hören die anderen auf zu
  klingeln. Stummgeschaltete Gruppen klingeln nicht.
- **Klingelton:** _Profil → Einstellungen → Anrufe_ – fünf Melodien oder ein
  **eigener Ton** vom Gerät, Lautstärke, Vibration, **Gruppenanrufe klingeln**
  an oder aus, **Probe hören**. Gilt je Gerät.
- **Konferenz:** Im Gespräch zu zweit und im Gruppenanruf holt **Person
  hinzufügen** weitere Personen dazu. Bei ihnen klingelt es; sie kommen nur in
  diesen Anruf, nicht in den Chat. Auflegen heißt dann: Nur du gehst, die
  anderen sprechen weiter – erst wenn weniger als zwei übrig sind, ist die
  Konferenz vorbei. Klappt der Wechsel nicht, läuft das Gespräch zu zweit
  weiter. In verschlüsselten Chats bleibt es Ende-zu-Ende verschlüsselt, mit
  einem eigenen Schlüssel nur für den Anruf; wer keine Verschlüsselung
  eingerichtet hat, kann dort nicht dazukommen. Braucht den Medienserver
  LiveKit (siehe unten).
- **Im Gespräch:** Stumm, Kamera aus, Kamera wechseln, Lautsprecher (wo der
  Browser das kann), Auflegen, die **Dauer** und eine Anzeige der
  **Verbindungsqualität**.
- Im Chat bleibt eine Zeile: **„Verpasster Anruf“** (beim Anrufer „Anruf
  nicht angenommen“) oder **„Anruf, 3:12“**. Nach 45 Sekunden ohne Antwort
  gilt ein Anruf als verpasst; wer gerade telefoniert, ist **besetzt**.
- Wer blockiert ist oder blockiert hat, kann nicht anrufen – dieselbe Regel
  wie beim Schreiben.
- Ton und Bild gehen direkt von Gerät zu Gerät; der Server vermittelt nur.
  Für Anrufe übers Internet braucht der Betreiber einen TURN-Server: coturn
  liegt als Profil `anrufe` im Compose-Stapel und wird allein über die `.env`
  eingeschaltet ([DEPLOYMENT.md](DEPLOYMENT.md#anrufe-coturn-turn-server)).
- **Gruppenanrufe:** Im Kopf einer **Gruppe** 📞 **Gruppenanruf** und 🎥
  **Gruppen-Videoanruf**. Läuft schon einer, steht dort grün **Beitreten**;
  die anderen bekommen „Gruppenanruf läuft – beitreten“ als Banner und als
  Mitteilung. Raster- oder Sprecheransicht (wer spricht, groß und grün
  umrandet; antippen heftet an), Stumm, Kamera, Kamera wechseln, Bildschirm
  teilen (am Rechner), Verbindungsanzeige je Person, verkleinern zur Leiste.
  Admins können jemanden stummschalten oder entfernen und den Anruf für alle
  beenden. Im Chat steht eine Karte mit Dauer und Teilnehmern. Bei
  schlechtem Netz sinkt die Auflösung, nicht die Bildrate; bricht das Netz
  kurz ab, verbindet der Anruf von selbst neu. In verschlüsselten Chats sind
  auch Bild und Ton Ende-zu-Ende verschlüsselt (🔒). Braucht den
  Medienserver LiveKit auf dem Server
  ([DEPLOYMENT.md](DEPLOYMENT.md#gruppenanrufe-livekit-medienserver)); ohne
  ihn sagt die App, dass ein Admin ihn erst einrichten muss.
- **Untertitel:** Im Anruf 💬 **Untertitel**. Das Gerät schreibt nur die eigene
  Stimme mit, die Wörter erscheinen schon beim Sprechen (TinyASR, ein Paket von
  gut 30 MB je Sprachgruppe; Sprachen ohne Paket und ältere Browser nehmen
  Whisper, dort erscheint ein Satz nach der Pause). Übersetzt wird auf dem
  Gerät der lesenden Person.
- **Protokoll:** erst, wenn **alle** zugestimmt haben; wer dazukommt, wird
  gefragt, solange ruht es. Wer es vorschlägt, wählt „nur auf den Geräten“ oder
  „mit dem Server“. Beim zweiten schickt jedes Gerät zusätzlich den Ton der
  eigenen Sätze an den Inhaltsdienst des eigenen Servers, der sie genauer
  versteht und den Ton sofort verwirft – nur, wenn alle genau **dem** zugestimmt
  haben, und nie in verschlüsselten Anrufen.
- **Zusammenfassen (Test):** Im fertigen Entwurf schreibt ein kleines
  Sprachmodell auf dem eigenen Server Beschlüsse und Aufgaben heraus – nur,
  wenn der Betreiber den Dienst eingeschaltet hat
  ([DEPLOYMENT.md](DEPLOYMENT.md#protokolle-zusammenfassen-versuch)) und alle beim
  Zustimmen darauf hingewiesen wurden. Das Ergebnis ist ein Vorschlag zum
  Nachbessern.
- **Grenzen, ehrlich:** Bei geschlossener App klingelt das Telefon mit seinem
  **Mitteilungston** und dessen Lautstärke, und „Nicht stören“ gilt – eine
  Web-App kann dort weder den eigenen Klingelton spielen noch die
  Klingelton-Lautstärke nutzen. Auf **Android** hilft die kleine
  **Klingel-App** (_Einstellungen → Anrufe_): Sie klingelt wie ein Telefon,
  auch über dem Sperrbildschirm, und öffnet beim Annehmen die Web-App
  ([apps/klingel](../apps/klingel/README.md)). Auf dem **iPhone** kein Klingeln wie beim Telefon (kein
  CallKit) – bei geschlossener App nur die Mitteilung, erst ein Tipp öffnet
  den Anruf; kein Umschalten zwischen Hörmuschel und Lautsprecher in Safari.
  Ein Klingelton braucht eine Berührung der Seite; frisch aus der Mitteilung
  geöffnet vibriert das Gerät stattdessen, wo es das kann.

## Fotos bearbeiten

Aus jedem Foto in der App heraus, über den Stift neben dem Zauberstab – und
**schon vor dem Senden**: in der Galerie-Auswahl an jeder Vorschaukachel, in
der Kamera zwischen „Neu aufnehmen" und „Senden". Ein schiefes Foto muss also
niemand erst allen zeigen, um es gerade zu rücken.

Fünf Werkzeuge, alle im Gerät – kein Bild verlässt es dabei.

- **Zuschnitt**: frei ziehen oder feste Seitenverhältnisse, drehen in
  Vierteln, spiegeln, und eine Lupe zum genauen Setzen.
- **Geraderichten**: ein Regler von −15° bis +15° für den schiefen Horizont.
  Das Bild dreht sich, der Rahmen bleibt stehen – und rückt so weit nach, dass
  keine leeren Ecken hereinschauen. Zurückdrehen holt den Ausschnitt wieder,
  Hin und Her frisst das Bild also nicht auf.
- **Ton**: elf Regler – Belichtung, Kontrast, Lichter, Tiefen, Schwarz, Wärme,
  Tönung, Sättigung, Dynamik, Schärfe, Vignette. Dazu **Vorlagen** wie „Klar",
  „Abend" oder „Kräftig" mit eigenem Stärkeregler.
- **Schwarz-Weiss mit Farbfilter**: Sobald entsättigt wird, kommen zwei
  Regler dazu, die wie ein Filter vor dem Objektiv wirken – Rot macht Himmel
  und Laub dunkel, Grün hebt Laub und senkt Rot. Ohne Filter bekämen eine rote
  Rose und ein blauer Himmel gleicher Helligkeit denselben Grauton.
- **Bereiche**: Anpassungen, die nur an einer Stelle wirken – der Himmel
  dunkler, das Gesicht heller. Die Fläche dafür entsteht als Verlauf, Ellipse,
  gemalter Pinselstrich, durch **Antippen** oder aus einem der Freistellmodelle
  („Person", „Motiv"). Bis zu vier Bereiche je Bild, jeder mit denselben
  Farbreglern, den zwei Unschärfe-Reglern (siehe unten) und einem Namen, den du
  ändern kannst.
- **Antippen**: Derselbe Griff wie im Sticker-Studio, jetzt auch für Bereiche.
  Du tippst ins Bild auf das, was in den Bereich gehört – **ohne Netz** flutet
  die App nach Farbe (auf jedem Gerät, sofort, ohne Download; die Toleranz
  hängt an einem Regler, und die Maske zieht beim Schieben mit), **mit Netz**
  versteht ein Modell, was ein Gegenstand ist, und nimmt ihn mit seiner ganzen
  Kante. „Wegnehmen" heisst dabei nicht „dieser Punkt gehört nicht dazu",
  sondern „finde, was hier liegt, und nimm es weg" – es wirkt auch gegen die
  Maske eines Freistellmodells. Der letzte Tipp lässt sich einzeln
  zurücknehmen, und beides zusammen darf in einem Bereich stehen: das Motiv
  mit dem Netz gegriffen, der Schatten daneben nach Farbe.

  Ohne Netz ist der Weg gröber – ein rotes Trikot vor einer roten Wand fliesst
  über –, aber er braucht kein Modell. Für eine Wand oder ein Stück Himmel
  zwischen zwei Ästen ist er sogar der bessere: Beides ist für kein Modell ein
  Gegenstand.

- **Weichzeichnen und Bokeh** (die Tiefenschärfe): Zwei Regler je Bereich,
  denn es sind zwei verschiedene Dinge, und beide dürfen zugleich wirken.
  **„Weichzeichnen"** macht den Bereich gleichmässig weich, wie eine
  Mattscheibe. **„Bokeh"** zeichnet unscharf wie eine Linse: Lichter werden zu
  hellen, flachen Scheiben mit scharfer Kante (sechseckig, wie von einer
  Blende mit sechs Lamellen), und die Scheibe wird grösser, wo die Maske
  stärker greift – weiter hinten ist es unschärfer.

  Beides endet an der Maske: Ausserhalb bleibt jedes Byte, wie es war, und die
  Unschärfe holt keine Farbe von draussen herein – es gibt keinen Hof um ein
  freigestelltes Motiv. Ein langer Druck auf einen Regler erklärt das, ein
  Doppeltipp setzt ihn auf 0. Mit dem Knopf **„Tiefe"** schätzt ein Modell für
  jeden Bildpunkt die Entfernung, sodass die Unschärfe mit dem Abstand
  _wächst_ (der Bereich beginnt mit Bokeh 60); **„Motiv + Tiefe"** nimmt
  zusätzlich die Kante vom Freistellmodell, damit das Motiv scharf bleibt.
  Das alles rechnet vollständig im Gerät – mit Grafikeinheit und ohne
  kommt dasselbe Bild heraus.

  Bilder und Entwürfe aus früheren Fassungen, in denen „Weichzeichnen"
  eingestellt war, zeigen den Wert jetzt als „Bokeh": Der alte Regler war eine
  Linse, und so sehen sie ähnlich aus wie vorher – nur ohne Hof und Körnung. Ein Rezept mit Weichzeichnen oder
  Bokeh gibt es nicht – es würde das scharfe Original mitschicken.

- **Malen**: Stift und Marker in mehreren Farben und Breiten, Pixelbalken zum
  Unkenntlichmachen, Radiergummi. Einzelne Striche lassen sich gezielt
  antippen und entfernen – auch alte, ohne alles danach zurückzunehmen.
- **Text**: frei platzierbar, in Farbe und Grösse einstellbar.

Rückgängig und Wiederherstellen gelten für alles; ein Zug ist ein Schritt.

## Videos bearbeiten

Derselbe Editor wie beim Foto, mit einer **Zeitleiste** darunter – schneiden
und bearbeiten an einem Ort, alles im Gerät. Angeboten für Videos bis 200 MB:
Der Editor braucht das ganze Video im Speicher des Telefons, ein Film von
Gigabytes liesse die App abstürzen. Grössere Videos werden unverändert
gesendet und abgespielt.

- **Abschnitte**: an der Wiedergabestelle teilen, Anfang und Ende ziehen,
  umstellen, entfernen, einen weiteren anhängen. Jeder Abschnitt trägt seine
  eigene Bearbeitung (Licht, Farbe, Zuschnitt).
- **Wischen zeigt das Bild unter dem Finger** – mit Bearbeitung und Bereichen,
  nicht erst beim Loslassen. Dafür legt die App beim Öffnen im Hintergrund
  kleine Bilder des ganzen Films an, grob zuerst (erst jedes 16., dann jedes
  8., 4., 2., zuletzt jedes Bild): Nach wenigen Sekunden liegt zu jeder Stelle
  eines nahe, nach ein paar Sekunden mehr alle. Beim Wischen kommen die Bilder
  aus diesem Speicher statt aus Sprüngen im Video, das Bild ist dann etwas
  weich; hält der Finger an, wird es scharf. Solange der Speicher noch nicht
  gefüllt ist („Die Wischvorschau wird noch vorbereitet“), wischt es wie
  vorher, nur ruckliger. Alles bleibt im Gerät: Der Speicher liegt im
  Arbeitsspeicher (höchstens 24 MB, nichts wird abgelegt) und verschwindet mit
  dem Blatt; während der Film läuft, beim Wischen oder Bauen und wenn das
  Fenster nicht zu sehen ist, pausiert das Füllen.
- Eine Maske, die an einem Bild noch nicht verfolgt ist, fehlt dort – beim
  Wischen steht dann über dem Bild, welche („„Motiv“ wird an diesem Bild noch
  verfolgt …“), und sie erscheint kurz nach dem Loslassen. Wo das Gerät beim
  Abspielen nicht mitkommt, zeichnet es kleiner, beim Wischen zuletzt ohne
  Bearbeitung („zum Wischen mit Bearbeitung zu langsam – sie erscheint,
  sobald du anhältst“).
- **Bereiche gehören dem Film, nicht einem Bild.** Ein Bereich (mit
  Antippen, Person, Motiv, Tiefe, Verlauf, Ellipse oder Pinsel angelegt) gilt
  entweder im **ganzen Film** oder in einem **Zeitraum** („Ab hier", „Bis
  hier", „Nur Abschnitt 2", Griffe zum Ziehen). Die App verfolgt seinen
  Gegenstand im Hintergrund über alle Bilder; läuft er aus dem Bild oder aus
  dem Zuschnitt, verschwindet die Maske dort und kommt wieder, wenn er
  zurückkehrt.
- **Jeder Bereich hat eine Bahn** unter den Abschnitten: kräftig, wo er zu
  sehen ist, eine dünne Linie, wo sein Gegenstand nicht im Bild ist,
  gestreift, wo er erst grob verfolgt ist, grau, wo noch gerechnet wird,
  rot, wo die Verfolgung den Gegenstand verloren hat (dort neu antippen). Ein
  Tipp auf die Bahn wählt den Bereich; seine Einstellungen stehen dann statt
  der Schnittknöpfe – Abspielen links und „Fertig" rechts bleiben fest, dazwischen
  liegen Name, „Ganzer Film" und „Zeitraum", Ein/Aus, Löschen und – nach
  seitlichem Schieben – „Ab hier", „Bis hier", „Zum Bereich" und „Hier
  trennen" für verschiedene Einstellungen vor und nach einer Stelle, dazu ↺. Jeder
  Bereich hat seine eigenen Regler – auch Weichzeichnen und Bokeh, ein Wert für
  seinen ganzen Lauf.
- **Mehrere Bereiche, jeder mit eigener Maske, jeder getrennt verfolgt** – wie
  beim Foto, nur über die Zeit. Zwei Gegenstände, die sich verschieden
  bewegen, bekommen je einen Bereich; im fertigen Film trägt jeder seine
  eigene Bearbeitung und keiner die des anderen.
  - **Anlegen**: im Reiter „Bereiche" mit „＋ Bereich" (oder durch den ersten
    Tipp ins Bild), und an der Zeitleiste mit ◐ („Bereich wählen") → „＋
    Bereich" – von jedem Reiter aus. Der Knopf fehlt, wo kein weiterer
    Bereich mehr geht; der Reiter sagt dann, warum.
  - **Wählen**: ein Chip im Reiter „Bereiche" oder die Bahn in der Zeitleiste
    – beides ist DIESELBE Auswahl. Die Regler, „Zeitraum", „Hier trennen" und
    Löschen gelten immer dem gewählten Bereich, und der Farbpunkt im Chip ist
    die Farbe seiner Bahn. „Fertig" in der Zeitleiste bringt die
    Schnittknöpfe zurück, ohne die Wahl im Reiter aufzuheben.
  - **Eingrenzen**: „Zeitraum" mit „Ab hier" und „Bis hier". Gilt der
    gewählte Bereich am gezeigten Bild nicht, steht im Reiter ein Satz mit
    seinem Zeitraum statt des Leerzustands – ein Tipp ins Bild legt dann
    nichts an –, und „Zum Bereich" holt die Wiedergabestelle dorthin.
  - **Benennen**: im Reiter, Feld „Name" (auch beim Foto). Der erste Name ist
    „Bereich 1", „Bereich 2" …
  - **Mehrere Gegenstände in einem Bereich**: Jeder Gegenstand, den du
    antippst, wird für sich verfolgt – er bekommt sein eigenes Teil im selben
    Bereich, und die Regler gelten allen. Soll jeder anders aussehen, gib ihm
    einen eigenen Bereich. Zwei Bereiche auf demselben Gegenstand stapeln ihre
    Wirkung. Jeder Gegenstand wird im Hintergrund für sich verfolgt – das
    kostet Rechenzeit, mit Netz deutlich mehr als nach Farbe.
  - **Formen** (Verlauf, Ellipse, Pinsel) bleiben an der Szene und folgen der
    Kamera, nicht einem Gegenstand – für etwas, das sich bewegt, ist
    „Antippen" der Weg.
- Höchstens acht Bereiche im Film und vier an einem Bild.
- **Wo die Verfolgung an ihre Grenze kommt**: Läuft ein Gegenstand vor einem
  anderen vorbei und verdeckt ihn, kann die Maske des hinteren am Verdecker
  hängen bleiben – die Bahn zeigt das nicht. Bis das behoben ist, hilft:
  den Bereich dort, wo sich die Wege treffen, mit „Hier trennen" teilen, den
  Gegenstand im hinteren Teil noch einmal antippen und die alte Maske dort
  mit „🗑 Maske" wegnehmen. Der Teil davor behält seine gute Verfolgung.
- **Genauer verfolgen** (ladbar, rund 31 MB, je Gerät): EdgeTAM merkt sich den
  Gegenstand einer Maske und erkennt ihn von Bild zu Bild wieder. Gilt für
  „Motiv" in niedriger Qualität und „Antippen mit Netz". Nach dem Laden rechnet das Gerät
  zur Probe; besteht es sie nicht oder fällt das Modell später aus, wird wie
  bisher verfolgt. Gemessen an zehn DAVIS-Szenen (Deckung mit der richtigen
  Maske, 1 = perfekt): bisher 0,44, jetzt 0,72 – auf schnellen Geräten, die
  jedes zweite statt jedes vierte Bild schaffen, 0,77.
- **Film bauen** wartet, bis alle eingeschalteten Bereiche überall verfolgt
  sind (meist ist das längst geschehen), und nimmt dann an jedem Bild die
  verfolgte Maske.

## Sticker

- **Sticker-Tastatur** im Chat: alle installierten Pakete auf einen Blick.
- **Eigene Sticker** im Studio bauen:
  - Bild aus Galerie oder Kamera als Quelle – oder nur Text, ganz ohne Bild,
  - Zuschneiden und Verschieben,
  - **beliebig viele Schriftzüge**, jeder frei auf der Fläche verschiebbar,
    mit eigener Größe, Farbe, Drehung und Kontur,
  - **weiße Kontur** mit einstellbarer Stärke,
  - fertigen Sticker in ein Paket speichern.
- **Freistellen auf fünf Arten** – vom Antippen bis zum grossen Modell:
  - **Antippen**: Du tippst an, was bleiben soll; die App flutet nach Farbe.
    Ohne Download, funktioniert auf jedem Gerät.
  - **Antippen mit Netz**: Dasselbe, aber ein Modell versteht, was ein
    Gegenstand ist – Flasche antippen, Flasche kommt, samt Glanzlicht.
  - **Person** und **Gesicht**: erkennen Menschen bzw. schneiden als Kopf zu.
  - **Niedrige Qualität**: stellt auch Gegenstände frei und rechnet auf jedem
    Gerät in Sekunden.
  - **Hohe Qualität**: deutlich genauer an Haaren, Zäunen und Brillenbügeln –
    braucht aber zwingend eine Grafikeinheit und ist der grösste Download.

  **Alles rechnet im Gerät.** Es werden keine Bilder irgendwohin geschickt.
  Die grösseren Verfahren sind von Haus aus abgeschaltet, weil sie beim ersten
  Benutzen einen Download kosten; einschalten kann man sie einzeln unter
  Profil → Einstellungen.

### Sticker mit Ton

Ein Sticker darf klingen. Beim Speichern lässt sich eine Tonspur anhängen –
selbst aufgenommen oder als Datei –, und wer sie im Chat antippt, hört sie.

- **Bis zu acht Sekunden.** Ein Sticker ist eine Geste: angetippt, gesagt,
  vorbei. Was länger dauert, ist eine Sprachnachricht.
- **Nie von selbst.** Ein Tipp startet, der nächste hält an, und es klingt
  immer nur einer – dieselbe Regel wie bei Sprachnachrichten und Videos.
  (Browser lassen automatisches Abspielen ohnehin nicht zu, und ein Chat mit
  zwanzig klingenden Stickern wäre auch sonst keine gute Idee.)
- Ein **🔊** auf der Kachel sagt schon in der Tastatur, dass dieser Sticker
  einen Ton hat.
- Ton lässt sich **nachträglich** anhängen, austauschen und wieder entfernen –
  der Sticker bleibt dabei derselbe.

### Ton zuschneiden und verbiegen

Dieselbe Werkstatt steht an zwei Stellen: beim Sticker und bei der
**Sprachnachricht**.

- **Ausschnitt wählen** an zwei Griffen auf der Wellenform. Was wegfällt,
  bleibt blass sichtbar – wer zu weit gezogen hat, sieht es.
- **✂ Stille weg** findet den Anfang und das Ende von selbst. Es misst die
  Energie in Zwanzig-Millisekunden-Fenstern und lässt vorn und hinten etwas
  stehen, damit ein „P" nicht abreisst und ein „s" nicht abgeschnitten wird.
  Findet es nichts, sagt es das – statt eine leise Aufnahme wegzuschneiden.
- **Neun Klangprofile**: Ohne, Telefon, Radio, Megafon, Roboter, Tief, Hoch,
  Halle, Unterwasser.
- **Fünf Regler**: Tonhöhe (ändert auch das Tempo), Verzerrung, Tiefen, Höhen,
  Hall.
- **Vorhören** vor dem Übernehmen, über dieselbe Kette, die danach in die
  Datei geht.

Gerechnet wird im Gerät, mit den Bausteinen, die jeder Browser mitbringt – es
wird nichts nachgeladen und nichts verschickt. Wer nichts ändert, verschickt
die Originalaufnahme unverändert: Bearbeiteter Ton wird unkomprimiert
gespeichert, deshalb steht die Werkstatt bei Sprachnachrichten nur bis
neunzig Sekunden zur Verfügung.

- **Pakete** anlegen, umbenennen, Titelbild wählen, löschen.
- Ein Paket **öffentlich** stellen, damit andere es finden und installieren
  können; installierte Pakete lassen sich jederzeit wieder entfernen.
- Öffentliche Pakete **durchsuchen** unter „Sticker entdecken".

## Dateien und Sammlungen

Ein zweiter Ort für Dinge, die sonst im Chatverlauf nach oben wandern und nie
wieder auftauchen.

- **Sammlungen sind Ordner** und dürfen ineinander liegen.
- **Der Weg hinein führt über den Chat**: Nachricht mit Anhang lange antippen →
  „Zur Sammlung hinzufügen". Das steht jedem im Chat offen, nicht nur dem, der
  die Datei geschickt hat. Die Datei wird dabei **nicht** noch einmal
  hochgeladen – sie bekommt einen zweiten Platz.
- **Direkt ablegen** geht auch, ohne Umweg über eine Nachricht.
- **Freigeben, an wen du willst**: an einzelne Personen oder an alle in einem
  Chat, wahlweise für eine ganze Sammlung oder für eine einzelne Datei. Drei
  Stufen: ansehen, ändern, verwalten.
- **Filtern und suchen** nach Art (Bilder, Videos, Ton, Dateien, Sticker), nach
  Herkunft (aus dem Chat oder direkt abgelegt) und danach, wer sie hinzugefügt
  hat.
- Ein Bild lässt sich von hier aus **bearbeiten**; die bearbeitete Fassung
  landet als neue Datei daneben, das Original bleibt.
- **Eine Sammlung zu löschen löscht keine Datei.** Die Anhänge bleiben im Chat.

### Was man mit einer einzelnen Datei tun kann

- **Mehrere auswählen**: eine Kachel lange gedrückt halten, dann tippen. Für
  die Auswahl gelten dieselben drei Handgriffe wie für eine einzelne Datei.
- **Löschen** – der Eintrag verschwindet aus dieser Sammlung. Kam die Datei aus
  einem Chat, bleibt sie dort stehen; wurde sie direkt hier abgelegt, ist sie
  danach fort. Die Rückfrage sagt, welcher der beiden Fälle vorliegt.
- **In einem Chat teilen** – auch eine Datei, die jemand anderes hochgeladen
  hat, und auch eine, die schon einmal verschickt wurde. Es wird dabei **nichts
  kopiert**: Die weitergegebene Fassung zeigt auf dieselbe Datei, ein Video von
  200 MB belegt auch nach dreimal Weitergeben einmal Platz.
- **Priorität ändern** – wann diese Datei auf den grossen, langsamen Speicher
  wandern darf. Siehe unten.

### Der grosse Speicher daneben

Ein Server hat irgendwann keinen Platz mehr, und was ihn füllt, sind die
Anhänge. Ist eine zweite Ablage eingerichtet (etwa eine Hetzner Storage Box),
wandern Dateien automatisch dorthin, sobald es eng wird.

**In der App ändert sich dadurch nichts**: dieselben Adressen, dieselben
Rechte, dieselben Vorschaubilder, Vorspulen im Video funktioniert genauso. Nur
das erste Laden des Originals dauert länger, und die Kachel sagt das mit einem
kleinen ☁️, statt einfach langsam auszusehen. Die Kacheln selbst bleiben immer
schnell – Miniaturbilder wandern nie mit.

Welche Datei zuerst geht, entscheidet ihre Grösse, ihr Alter (ältere zuerst)
und die Priorität, die man ihr gibt:

| Priorität | Bedeutung                                                                      |
| --------- | ------------------------------------------------------------------------------ |
| Niedrig   | Wandert sofort. „Diese Datei braucht auf dem schnellen Speicher keinen Platz." |
| Normal    | Der Standard. Wandert, wenn der Platz knapp wird.                              |
| Hoch      | Bleibt so lange wie möglich schnell erreichbar – wandert zuallerletzt.         |

Die Priorität hängt an der **Datei**, nicht am Sammlungseintrag: Es gibt sie
nur einmal, auch wenn sie in zwei Ordnern liegt. Ändern darf sie, wer die Datei
hochgeladen hat oder wer den Ordner pflegen darf.

**Nachrichten wandern nie.** Nur Anhänge.

## Auf den Fernseher

Fotos, Videos und Diashows auf dem grossen Bildschirm. Es gibt **drei Wege**,
und das ist Absicht: Keiner davon funktioniert überall.

| Weg                                               | Womit                                                                    | Was geht                                                                    | Wo es geht                                                                                                                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Mit einem Tipp** – Chromecast                   | Google Cast, erst nach Zustimmung                                        | Fotos, Videos, Diashow                                                      | Chrome und Edge über https, an Fernsehern mit Google Cast – **nicht auf dem iPhone**, nicht in Samsung Internet                                                                                            |
| **Mit einem Tipp** – Remote Playback bzw. AirPlay | Eingebaut im Browser                                                     | **nur Video**                                                               | Chrome/Edge an Google-Cast-Geräten, Safari/iPhone an AirPlay-Geräten                                                                                                                                       |
| **Code am Fernseher**                             | Der Browser des Fernsehers, eine Seite unter `/tv`                       | Fotos, Videos, Diashow – **in voller Grösse**, Ton nach „OK"                | Jeder Fernseher mit Browser ab Chromium 63 (Samsung ab 2019, LG webOS ab 5), dazu jeder PC, jedes Tablet, jedes zweite Telefon                                                                             |
| **Telefon spiegeln**                              | Die Bildschirmspiegelung des Telefons und die **Fernsehansicht** der App | Fotos, Videos, Diashow – mit Ton, in jedem Format, das das Telefon abspielt | Wo Telefon und Fernseher dasselbe Spiegeln können: Smart View/Miracast (Galaxy u. a. an Samsung, LG, Fire TV, Roku), Google Cast (Pixel an Chromecast), AirPlay (iPhone an Apple TV und AirPlay-Fernseher) |

**Wo man sie findet:**

- **An jedem Video** steht ein 📺 „Auf den Fernseher" – immer, auch wenn kein
  Fernseher gefunden wurde. Meldet der Browser einen Fernseher in Reichweite,
  öffnet ein Tipp sofort seine Geräteliste (das ist der Weg mit einem Tipp).
  Sonst öffnet er ein Blatt mit allen drei Wegen und der Antwort auf „Kein
  Fernseher gefunden?".
- **Im Nachrichtenmenü** „Auf den Fernseher": der Code-Weg, und am Ende des
  Blattes „📱 Telefon spiegeln".
- **In einer Sammlung** der Cast-Knopf und „Kein Chromecast? Code am
  Fernseher" – im Blatt dahinter ebenfalls „Telefon spiegeln".
- **Im Dateibetrachter** über „⋯ → Auf den Fernseher", bei Videos zusätzlich
  der 📺. Esc schliesst dort nur das oberste Blatt, nicht den Betrachter mit,
  und beim Blättern bekommt jede Datei ihren eigenen 📺 (vorher hing die
  vorbereitete Karte der vorigen Datei noch am Video).

„Telefon spiegeln" steht in diesen Blättern auch dann, wenn schon eine
Code-Diashow läuft – unter „Beenden", für einen zweiten Fernseher.

Der Code-Weg ist die Rückfallebene – und die bessere Wahl, wenn es darauf
ankommt: Er zeigt Bilder in voller Auflösung statt in 1280 × 720, und die
Diashow **läuft weiter, wenn das Telefon in der Tasche steckt** (der Fernseher
taktet sie selbst). Er braucht **kein gemeinsames WLAN**: Fernseher und
Telefon reden beide nur mit dem Server. Deshalb lässt sich `/tv` auch auf einem
PC, einem Laptop am Beamer oder einem zweiten Telefon öffnen – alles, was einen
Browser hat, kann „der Fernseher" sein.

### Mit einem Tipp – was dafür nötig ist und was sich geändert hat

Der Fernseher holt die Datei **selbst**, ohne die Anmeldung des Telefons. Die
Adresse trägt deshalb eine Eintrittskarte (gültig sechs Stunden, nur für diese
Datei und diese Person; beim Abholen prüft der Server weiter, ob die Person die
Datei sehen darf).

- **Die Karte steht jetzt VOR dem Tipp im Video** – sobald der Browser einen
  Fernseher in Reichweite meldet (für Videos, die schon im Bild waren) oder
  jemand „Auf den Fernseher" für dieses Video öffnet. Vorher wurde sie erst nach dem Tipp geholt. Das hatte zwei
  Folgen: Auf dem iPhone ging die AirPlay-Liste nie auf (der Fingertipp war bis
  dahin verbraucht), und die **eingebauten Knöpfe der Videosteuerung** – Chromes
  Cast-Symbol, Safaris AirPlay – schickten eine Adresse ohne Karte, der
  Fernseher bekam 401. Beides geht jetzt. Der Preis: Wo ein Fernseher in
  Reichweite ist, steht in der Videoblase eine Adresse, die sechs Stunden lang
  ohne Anmeldung genau diese eine Datei öffnet. Fünf Stunden, nachdem sie
  eingesetzt wurde, nimmt die App sie wieder heraus – auch wenn das Blatt, das
  sie bestellt hat, schon zu war, als sie ankam.
- **Chrome bietet Videos bis 15 Sekunden nicht zum Streamen an** – auch sein
  eigenes Cast-Symbol fehlt dann. Das Blatt sagt es; mit Chromecast (Google
  Cast) geht es trotzdem.
- **Kein stiller Abbruch mehr.** Bricht der Browser die Geräteliste sofort ab
  (kein Gerät, Video zu kurz), steht ein Satz da und das Blatt mit den anderen
  Wegen geht auf.
- **Chromecast-Ladefehler werden gemeldet.** Scheitert das Laden, heisst es
  „Dieses Videoformat kann der Fernseher nicht abspielen" statt nichts.
  iPhone-Videos (`video/quicktime`) gehen als `video/mp4` hinüber – derselbe
  Behälter; ob der Empfänger HEVC kann, entscheidet er dann selbst.
- **Samsung Internet** bringt kein Chromecast mit. Die App sagt das jetzt,
  statt einen Inhaltsblocker zu vermuten.
- **An der Videoblase im Chat** steht nach der Zustimmung auch der echte
  Cast-Knopf, sobald ein Gerät da ist.

### Formate

Der Server wandelt nichts um – jedes Video geht in dem Format auf den
Fernseher, in dem es hochgeladen wurde.

- **Die Kamera der App nimmt jetzt MP4 mit H.264 und AAC auf**, wo der Browser
  es kann (Chrome ab 126, auch auf Android, und Safari); sonst wie bisher WebM.
  MP4/H.264 spielt so gut wie jeder Empfänger – Chromecast ab der ersten
  Generation, AirPlay, Samsung, LG, Fire TV.
- **Der Video-Editor schreibt weiter VP9-WebM ohne Ton.** Dafür fehlt der App
  ein MP4-Behälter; H.264 kodieren könnten die Browser der Anwender durchaus
  (die gegenteilige Aussage stammte aus der Test-Chromium ohne Codecs).
  AirPlay und Chromecast der Generationen 1 bis 3 spielen solche Videos nicht
  ab – der Code-Weg und die Spiegelung zeigen sie.
- **iPhone-Videos** sind meist HEVC in MOV. Chromecast bis Generation 3 kann
  kein HEVC.

### Code am Fernseher – was sich geändert hat

- **Ton:** Videos beginnen stumm (ohne Tastendruck spielt kein Browser Ton),
  und im Bild steht „OK drücken oder tippen für Ton". Ein Druck auf OK – oder
  ein Tipp bzw. Klick auf den Schirm – schaltet ihn ein, für die Sitzung des
  Fernsehers. Der Tipp zählt, weil „der Fernseher" oft ein Tablet, ein zweites
  Telefon oder ein Rechner mit Maus ist und auch Fernbedienungen im
  Zeigermodus (LG Magic Remote) OK als Klick schicken.
- **Bedienen ohne Tasten:** Ein Tipp in die Mitte ist OK (Ton, sonst Pause
  und Weiter), ein Tipp ins linke bzw. rechte Viertel blättert.
- **Abspielen und Pause** (die einzelnen Tasten, etwa 415 und 19) tun, was
  draufsteht. Vorher schalteten sie um – „Abspielen" bei laufender Schau hielt
  sie an. Umschalten tun nur OK, Enter, Leertaste und die kombinierte Taste.
- **Pause und Weiter starten ein Video nicht mehr von vorn.** Der Fernseher
  holt die Liste nur noch, wenn sich ihr Inhalt geändert haben kann; Pause und
  Blättern wirken am selben Element.
- **Die Fernbedienung rechnet von der echten Stelle aus.** Der Fernseher meldet
  dem Server, wenn er selbst weiterblättert; das Telefon schickt nur noch
  „eins weiter" bzw. „eins zurück".
- **Diese Meldung überschreibt keinen Befehl mehr.** Sie sagt, auf welchem
  Stand der Fernseher beruht, und der Server nimmt sie nur an, wenn seitdem
  niemand am Telefon etwas gedrückt hat. Vorher konnte sie in den zwei
  Sekunden zwischen zwei Abfragen eine Pause vom Telefon wieder aufheben,
  „Zurück" zu „Weiter" machen und „Stattdessen dies zeigen" mitten im neuen
  Programm beginnen lassen. Die Pause meldet der Fernseher nur noch, wenn sie
  an ihm selbst gedrückt wurde.
- **Weiterblättern mitten im Video** liess am Ende des nächsten Videos ein
  Stück aus (zwei Ende-Hörer am selben Element). Behoben.
- **Videos, die der Fernseher nicht abspielen kann** (Format, abgelaufene
  Karte), hielten die Diashow auf Schwarz an und zeigten dazu „OK drücken für
  Ton". Jetzt steht „Dieses Video lässt sich hier nicht abspielen", und nach
  vier Sekunden geht es weiter. Ist nur die Karte eines langen, angehaltenen
  Videos abgelaufen, setzt der Fernseher die frische an derselben Stelle ein.
- **„Stattdessen dies zeigen":** Läuft schon etwas, bietet „Auf den Fernseher"
  an, das Neue auf demselben Fernseher zu zeigen – ohne „Beenden" und ohne den
  Code neu abzutippen. Das zählt nicht gegen die Bremse von zwanzig
  Verbindungsversuchen je Stunde; die gilt nur für fremde Codes.
- **Lange Diashows:** Der Fernseher holt nach fünf Stunden frische Karten.
  Vorher lief eine Schau, die niemand anfasste, nach sechs Stunden in 401.
- **Ältere Fernseher:** Das Blatt wird eigens für Chromium 63 gebaut
  (`apps/web/scripts/fernsehblatt.ts`) – ohne `??`, `?.`, `replaceChildren` und
  `inset`, die erst Chromium 80 bis 87 kennt. Damit laufen Samsung-Fernseher ab
  2019 (Tizen 5) und LG webOS 5 und 6. Noch ältere Geräte (Samsung 2018, LG
  webOS 4) kennen keine Modulskripte; für sie gibt es keinen Bau. Am Gerät
  geprüft ist das nicht – nur mit dem Bauergebnis.
- **Behoben:** In der zweiten Runde einer Diashow (und bei jedem Sprung auf ein
  schon gezeigtes Bild) konnte der Fernseher schwarz werden – das Bild aus dem
  Zwischenspeicher nahm sich beim Einblenden selbst die Sichtbarkeit.

### Telefon spiegeln – die Fernsehansicht

Die App kann den Bildschirm nicht selbst spiegeln – **das Betriebssystem des
Telefons kann es**: Smart View auf Galaxy-Telefonen, „Übertragen" bzw. „Screen
Cast" bei anderen Android-Herstellern, „Bildschirm übertragen" auf dem Pixel
(nur zu Chromecast und Google TV, kein Miracast),
„Bildschirmsynchronisierung" auf iPhone und iPad (Apple TV und
AirPlay-Fernseher), Windows-Taste + K am PC. Die App liefert dafür die
**Fernsehansicht**: schwarz, randlos, quer, gross, ohne Kopfzeile und Hinweise
der App, Fotos und Videos mit Ton, Diashow mit denselben Einstellungen wie
beim Code-Weg, Blättern per Wischen oder Tippen, Bildschirm bleibt wach.

- **Vorher Mitteilungen aus.** Gespiegelt wird alles, was das Telefon zeigt –
  auch Mitteilungen und Vorschauen aus anderen Chats. Beim iPhone sind sie
  während der Synchronisierung standardmässig erlaubt (Einstellungen →
  Mitteilungen → Bildschirmfreigabe). Die Anleitung in der App nennt den Weg
  je Gerät, **bevor** die Ansicht startet.
- **Das Telefon muss entsperrt bleiben und die App vorn.** Wer die App
  wechselt, zeigt das auf dem Fernseher, und die Diashow hält an.
- **Andere Medien verstummen.** Beim Start hält die Ansicht alles an, was in
  der App gerade spielt – das Video der Chatblase oder des Betrachters, von
  dem aus man sie geöffnet hat, eine Sprachnachricht. Vorher liefen zwei
  Tonspuren versetzt über den Fernseher.
- **Ein einzelnes Video** steht am Ende mit ▶ und lässt sich neu starten.
- **Die Pfeiltasten gehören der Ansicht** – der Dateibetrachter dahinter
  blättert nicht mehr mit (vorher verschwand die Ansicht dabei mitten im
  Spiegeln).
- **iPhone:** Das Vollbild der Videosteuerung übergibt ein Video beim Spiegeln
  an AirPlay – der Fernseher holt es dann selbst und bleibt oft schwarz. In der
  Fernsehansicht laufen Videos deshalb im Bild, ohne diesen Knopf und mit
  `x-webkit-wirelessvideoplaybackdisabled`.
- **Nicht überall:** Ein Pixel kann nicht auf Fernseher ohne Google Cast
  spiegeln, ein iPhone nicht auf Fire TV oder Chromecast. Dort bleibt der
  Code-Weg. Starten oder erkennen kann die App die Spiegelung nicht – keine
  Web-Schnittstelle meldet sie.
- **Auf einen PC** lässt sich ebenfalls spiegeln: Windows empfängt Miracast
  mit der optionalen Funktion „Drahtlose Anzeige", ein Mac AirPlay – ab macOS
  12 und nur auf neueren Macs (etwa ab 2018, laut Apples Liste der Macs mit
  AirPlay-Empfänger; nicht aus der Recherche). Ein anderes Telefon empfängt
  keine Spiegelung – dort ist der Code-Weg der Weg: `/tv` im Browser öffnen.

### Funktioniert Chromecast mit allen Fernsehern?

Nein. Google Cast ist **ein** Standard von mehreren. Der Stand (September 2026):

| Plattform                                                     | Google Cast                                               | AirPlay 2 | Browser am Gerät        | Bildschirmspiegelung empfangen                            |
| ------------------------------------------------------------- | --------------------------------------------------------- | --------- | ----------------------- | --------------------------------------------------------- |
| Google TV / Android TV (Sony, TCL, Hisense, Philips, Sharp …) | ja                                                        | teilweise | nein                    | Google Cast                                               |
| Chromecast-Stick / Google TV Streamer                         | ja                                                        | nein      | nein                    | Google Cast                                               |
| **Samsung** (Tizen)                                           | **nur ausgewählte Modelle**, ab 2023 einzelne, per Update | ja        | ja                      | Miracast (Smart View), AirPlay                            |
| **LG** (webOS)                                                | **ab Modelljahr 2024**, 2023er C3/G3 nachgerüstet         | ja        | ja                      | Miracast (Screen Share), AirPlay                          |
| Amazon Fire TV                                                | nein (setzt auf Matter Casting)                           | nein      | Silk, nachinstallierbar | Miracast                                                  |
| Roku                                                          | nein                                                      | ja        | nein                    | Miracast (nicht vom Pixel), AirPlay (Modelle mit AirPlay) |
| VIDAA (Hisense), Titan OS, TiVo OS                            | nein                                                      | teilweise | meist ja                | teilweise                                                 |
| Apple TV                                                      | nein                                                      | ja        | nein                    | AirPlay                                                   |

Samsung und LG – zusammen der grösste Teil der Wohnzimmer – konnten jahrelang
**kein** Google Cast, und bei Samsung gibt es es bis heute nur auf
ausgewählten Modellen. Ein Fernseher steht sieben bis zehn Jahre im Haushalt;
im Bestand ist die Lücke also deutlich grösser als bei Neugeräten.

**Der härtere Engpass liegt aber nicht beim Fernseher, sondern beim Telefon.**
Das Cast-Web-SDK läuft nur in Chrome und Edge, und auf iOS gar nicht – auch
nicht in Chrome für iOS, weil Apple dort die WebKit-Engine vorschreibt. Jede
Person mit einem iPhone kann aus dieser App heraus also nicht casten. Für die
gibt es AirPlay (nur Video), den Weg mit dem Code (alles) und die Spiegelung.

Die übrigen Standards – Matter Casting, DIAL, Miracast, DLNA – sind aus einer
Web-App technisch **nicht** erreichbar: Sie brauchen UDP-Multicast oder
Betriebssystem-Rechte, die eine Webseite nicht hat. Miracast und die
AirPlay-Bildschirmsynchronisierung kann aber das **Betriebssystem** des
Telefons – deshalb der dritte Weg.

### Lässt sich die ganze App auf den Fernseher spiegeln?

**Die App selbst nicht – das Telefon schon.** Die Spiegelung des
Betriebssystems (siehe _Telefon spiegeln_) zeigt die ganze App auf dem
Fernseher, und für Fotos und Videos gibt es dafür die Fernsehansicht. Eine
Web-App kann die Spiegelung aber weder starten noch erkennen, und aus der App
heraus lässt sich kein Bildschirm hinüberschicken. Das ist an vier Stellen
nachgeschlagen:

- **Presentation API mit einer beliebigen `https`-Adresse.** Das W3C-Wiki sagt
  „Presentation of any `https` URL is supported" – und meint den _1-UA-Modus_:
  Chrome lädt die Seite in einem unsichtbaren Tab auf dem **eigenen** Rechner
  und schickt ein Video davon hinüber. Dafür braucht es ein Desktop-Chrome
  (`chrome.tabCapture.captureOffscreenTab`). Auf einem Telefon fällt das weg.
  Wer es am Schreibtisch ausprobiert, hält es für gelöst.
- **Presentation API mit `cast:<app-id>`.** Startet den Empfänger, trägt aber
  keine Nachrichten: „the Chromecast does not implement the Presentation
  Receiver API" (offizielles Chrome-Beispiel). Also kein Fernsteuern vom
  Telefon aus – und das merkt man erst, wenn alles gebaut ist.
- **`getDisplayMedia`.** Liefert einen `MediaStream`. Ein Chromecast holt sich
  Dateien aber über eine **Adresse** und rendert selbst; ein Bildschirmmitschnitt
  hat keine. Die Remote-Playback-Spezifikation nennt genau diesen Fall
  (Abschnitt 5.2.2, „media flinging").
- **Site-Initiated Mirroring.** Ein Vorschlag für genau diesen Wunsch. Chrome
  hat 2021 ein „Intent to Prototype" geschrieben; ausgeliefert ist seither
  nichts.

Was es daneben gibt und mehr ist als Spiegelung: Der Weg mit dem Code hat
**zwei Programmarten**. Der Fernseher zeigt Fotos und Videos – und seit
Migration 0021 auch einen **Chat**. Dieselbe Sitzung, derselbe Code, dieselbe
Fernbedienung. Das läuft auf jedem Fernseher mit Browser, ist aus vier Metern
lesbar statt eine geschrumpfte Telefonoberfläche, und es läuft weiter, wenn das
Telefon in der Tasche steckt.

### Chat auf dem Fernseher

Im Chat-Menü: **„📺 Diesen Chat auf den Fernseher"**. Der Fernseher zeigt den
Namen des Gesprächs und die letzten zwölf Nachrichten mit Absender, Uhrzeit und
Bildern; die Fernbedienung am Telefon blättert seitenweise zurück und wieder
zum Neuesten.

Vier Dinge sind hier anders als bei Fotos, und jedes davon mit Absicht:

- **Die Rechte werden bei JEDEM Abruf geprüft**, nicht nur beim Einstellen. Bei
  einer Diashow wird die Liste eingefroren; ein Gesprächsverlauf wächst weiter,
  und mit ihm wüchse sonst ein Fernseher, der jemandem gehört, der längst nicht
  mehr dabei ist. **Wer die Gruppe verlässt, dessen Fernseher geht in derselben
  Sekunde dunkel.**
- **Es gibt eine Frist.** Nach einer halben Stunde, in der niemand schreibt und
  niemand blättert, fällt der Chat vom Schirm und der Fernseher zeigt wieder
  seinen Code. Eine Sitzung lebt zwölf Stunden – für Urlaubsfotos richtig, für
  Nachrichten das Gegenteil davon.
- **Das Telefon fragt einmal nach**, bevor es losgeht, und der Name des
  Gesprächs steht auf dem Fernseher, bevor die erste Nachricht kommt. Ein
  vertippter Code trifft nur mit sehr kleiner Wahrscheinlichkeit eine fremde
  Sitzung; bei Urlaubsfotos wäre das peinlich, bei Nachrichten ein Leck in eine
  fremde Wohnung.
- **Der Fernseher löst keine Gelesen-Markierung aus.** Sonst verschwänden
  Ungelesen-Punkte, weil ein Gerät mitgelaufen ist, vor dem niemand sass.

Zurückgenommene Nachrichten, für sich ausgeblendete und alles vor der eigenen
Verlaufsgrenze stehen nicht auf dem Fernseher – dieselben Filter wie in der App.

„Die gesamte App" wörtlich zu nehmen wäre trotzdem ein Versprechen, das
niemand hält: Kalender, Ausgaben, Umfragen, Spiele und der Fotoeditor wären
jeder eine eigene Fernsehansicht. Der ehrliche Zuschnitt ist eine Ansicht je
Modul, in der Reihenfolge, in der sie im Wohnzimmer Sinn ergibt – Chat zuerst,
weil danach gefragt wurde.

### Das Skript von Google

Chromecast braucht ein Skript von `gstatic.com` – das einzige fremde Skript in
dieser App. Es wird **erst nach ausdrücklicher Zustimmung** geladen, und die
lässt sich unter _Profil → Einstellungen → Deine Daten_ jederzeit wieder
zurücknehmen. Wer nie zustimmt, hat eine App, die nichts von fremden Servern
lädt – und die anderen Wege (Remote Playback/AirPlay, Code, Spiegeln) stehen
trotzdem offen.

## Ausgaben

Wer hat ausgelegt, wer schuldet wem wie viel – ohne dass jemand mitschreiben
muss.

- **Ausgabe eintragen** mit Titel, Betrag, Datum und wer ausgelegt hat.
- **Aufteilen**: gleichmäßig auf die Beteiligten oder mit festen Beträgen je
  Person. Die gleichmäßige Aufteilung geht **genau** auf – 10 € auf drei sind
  3,34 + 3,33 + 3,33, nicht dreimal 3,33 mit einem verschwundenen Cent.
- **Wer sie sieht**, entscheidest du: nur wer mitzahlt, alle im Chat, oder
  zusätzlich ausgewählte Personen. Einzelne lassen sich ausdrücklich
  ausnehmen – für das Geschenk, von dem der Beschenkte nichts wissen soll.
- **Salden je Person**: was du bekommst, was du schuldest, auf einen Blick.
- **Abhaken in zwei Schritten**, und das ist Absicht: Wer schuldet, meldet
  „bezahlt"; wer ausgelegt hat, bestätigt „ist angekommen". Erst wenn beide es
  gesagt haben, ist die Sache erledigt und niemand muss sich mehr erinnern.
  Ein zu früh gesetzter Haken lässt sich zurücknehmen.
- **Alles auf einmal ausgleichen** mit einer Person, statt Posten für Posten.
- **Zahlungsweg im Profil**: PayPal.Me-Name, IBAN, BIC, Kontoinhaber. Beim
  Ausgleichen erscheint daraus ein fertiger PayPal-Link mit dem richtigen
  Betrag, und die IBAN steht zum Kopieren bereit.

  **Über die App läuft kein Geld.** Sie rechnet und zeigt, wohin – überwiesen
  wird woanders.

- Eine Ausgabe kann **zu einem Termin gehören**; dann taucht sie dort auf.

## Kalender

- **Monatsansicht** mit Punkten an Tagen mit Terminen und **Agenda** als
  chronologische Liste.
- Termine mit **Titel, Beschreibung, Ort, Farbe** und Ganztags-Option.
- Ein Termin gehört **seinen Eingeladenen**, nicht einem Chat: Er kann als Karte
  in Chats stehen, aber wer ihn sieht, bestimmt allein die Einladung (siehe
  „Einladen“). Ohne Eingeladene bleibt er privat.
- **Zu- und Absagen**: ja, nein, vielleicht. Wer wie geantwortet hat, steht beim
  Termin. Änderungen sind jederzeit möglich.
- **Serientermine**: täglich, wöchentlich, monatlich oder jährlich, auf Wunsch
  nur jede zweite oder dritte Runde, bei wöchentlich mit festen Wochentagen.
  Ende wahlweise nie, nach einer Anzahl oder an einem Datum. Die einzelnen
  Termine der Reihe sind in der Detailansicht aufgelistet.
- **Erinnerungen** pro Termin, zum Beispiel 1 Stunde und 1 Tag vorher.
- Ein neuer Termin wird auf Wunsch **als Karte in die Chats** gepostet
  (Einzelchats und ausgewählte Gruppenchats) – dort kann direkt zu- oder
  abgesagt werden.
- **Einzelnen Termin exportieren** (`.ics`) und in jede Kalender-App übernehmen.

### Einladen

- **Wer den Termin sieht, bestimmt allein die Einladung.** Wer im Gruppenchat
  sitzt, aber nicht eingeladen ist, sieht ihn nirgends: nicht in der Liste, nicht
  im Kalender-Abo, nicht auf der Terminseite, nicht in Notizen und Unterlagen. In
  seinem Chat steht höchstens eine Karte „Termin nicht verfügbar“.
- Unter **Eingeladen** steht die **Liste aller Personen, mit denen du einen Chat
  teilst** – auch wenn noch niemand gewählt ist, ganz ohne Suchen. Das Suchfeld
  filtert sie sofort; ab zwei Zeichen findet es zusätzlich andere Personen auf
  diesem Server.
- **Schnellwahl**: „Alle“ (alle Kontakte, höchstens 200), „Niemand“ und
  „Gruppenchat …“, das dessen Mitglieder wählt – einzelne lassen sich danach
  abwählen. Mehrere Gruppenchats gehen, höchstens zehn.
- **Wohin die Einladung geht**: Jede eingeladene Person bekommt eine **Karte im
  Einzelchat** mit dir; fehlt der Chat, legt die App ihn an. Dazu kommt die Karte
  in einen **Gruppenchat – aber nur, wenn du ihn ausdrücklich gewählt hast und
  alle seine Mitglieder eingeladen sind**. „Alle“ postet in keinen Gruppenchat.
  Die Vorschau unter dem Feld sagt vorher, wohin was geht; „Dort posten“ nimmt
  einen Gruppenchat wieder heraus, „Einladung im Chat senden“ schaltet alle
  Nachrichten ab (dann sehen die Eingeladenen den Termin nur im Kalender).
  Aus dem Gruppenchat heraus angelegt, sind seine Mitglieder und er selbst schon
  vorgewählt – alles bleibt abwählbar.
- **Eine Benachrichtigung je Person**, gleich in wie vielen Chats ihre Karte
  steht. Ein stummgeschalteter Chat wird übersprungen; ist alles stumm, kommt
  keine.
- **Alles ist synchron**: Eine Zu- oder Absage in einem Chat, am Termin oder im
  Kalender gilt überall. Alle Karten, die Terminseite und der Kalender zeigen
  denselben Stand – auch in Chats, die gerade nicht offen sind.
- **Nachträglich einladen und ausladen** kann nur, wer den Termin angelegt hat.
  Wer neu dazukommt, bekommt Karte und Benachrichtigung, wer schon dabei war,
  nichts davon. Wer ausgeladen wird, verliert sofort den Zugang; seine Karte im
  Einzelchat wird gelöscht. Eine Karte im Gruppenchat bleibt stehen, zeigt dem
  Ausgeladenen aber nichts. Auch eine Zusage, die genau dann eintrifft, holt
  niemanden zurück.
- **Sich selbst austragen** kann jede eingeladene Person: auf der Terminseite
  „Aus dem Termin austragen“. Der Termin verschwindet aus ihrem Kalender und ihren
  Chats, der Zugang endet sofort. Mit „Nein“ bliebe er stehen.
- **Zeit oder Ort ändern** benachrichtigt alle Eingeladenen (der Titel nicht;
  höchstens dreimal in zehn Minuten je Termin, weitere Änderungen stehen still
  in den Karten). Bisherige Zu- und Absagen bleiben.
- **Absagen** lässt den Termin und seine Karten stehen („Abgesagt“), sperrt
  Zusagen und benachrichtigt alle (höchstens dreimal in zehn Minuten je Termin,
  wer im Wechsel absagt und wieder aufnimmt, klingelt nicht beliebig oft); man
  kann ihn wieder aufnehmen. Im Kalender-Abo und in der `.ics`-Datei steht er mit
  derselben Kennung als abgesagt (`STATUS:CANCELLED`), damit Kalender-Apps ihn
  nachführen. **Löschen** räumt auf: Der Termin und alle seine Karten
  verschwinden – auch Karten, die eine laufende Zustellung gerade noch anlegt.
- Wird eine Karte im Chat mit „Für alle löschen“ entfernt, gilt sie auch im
  Editor als weg; der Termin lässt sich dort wieder in diesen Gruppenchat posten.
- Konnten Karten nicht zugestellt werden (Verbindung weg mitten im Senden), bleibt
  der Termin gültig; auf der Terminseite steht dann „Einladungen nicht
  zugestellt“ mit „Erneut zustellen“ – auch gleich nach dem Einladen dort, nicht
  erst nach dem Neuladen. Wer denselben Termin wegen eines Funklochs noch einmal
  sendet, bekommt ihn zurück, sobald die erste Zustellung durch ist.
- **Nach einer Lücke holt die App nach**: Reißt die Verbindung ab (Bildschirm aus,
  Funkloch) oder war die App länger im Hintergrund, holt sie die Termine neu, die
  Karten, Kalender und Terminseite zeigen. Karten weit oben im Verlauf, die aus dem
  Zwischenspeicher stammen, werden einmal je Sitzung geprüft.

Was nicht geht, ehrlich:

- Wer eine Person einlädt, mit der er nur in Gruppen schreibt – oder jemanden
  über die Suche –, **legt dadurch einen neuen Einzelchat an**, der beim Gegenüber
  erscheint. Die Vorschau sagt es; eine Sperrfunktion gibt es nicht.
- **Alle Eingeladenen sehen die Teilnehmerliste mit allen Antworten.** Sie lässt
  sich nicht verbergen; wer Fremde dazuholt, zeigt ihnen damit auch die Namen der
  anderen.
- Wer einer Gruppe **nach** der Einladung beitritt, sieht den Termin nicht, wenn
  er nicht selbst eingeladen ist. Gruppen-Admins, die selbst eingeladen sind,
  ändern Inhalt, Absage und Löschen, aber keine Einladungen.
- Eine Karte im Gruppenchat, die jemandem bisher nichts zeigte, füllt sich nach
  seiner Einladung beim nächsten Öffnen des Chats, nicht schon live.
- Ein Termin aus einer **Umfrage** oder **Terminfindung** lädt weiter alle
  Mitglieder des Chats ein und postet nur dort eine Karte. Solange über den
  Zeitpunkt abgestimmt wird, lassen sich keine weiteren Personen einladen (sie
  könnten nicht abstimmen); wer ausgeladen wurde, wird beim Festlegen nicht wieder
  aufgenommen, auch wenn er mit abgestimmt hat.
- Höchstens 200 Eingeladene je Termin – ein Altbestand mit mehr lässt sich
  verkleinern, aber nicht vergrößern. Der Ort darf 300, die Beschreibung 4000
  Zeichen lang sein, beim Anlegen wie beim Ändern. Benachrichtigungen kommen nur
  an, wenn die Person sie erlaubt hat.
- Wer von einem Fremden eingeladen wird, kann sich austragen, aber nicht vorab
  ablehnen oder den Absender sperren; lädt der ihn erneut ein, muss er sich erneut
  austragen (begrenzt durch die Drossel, 30 Einladungen je Stunde).

### Erinnern an ausstehende Antworten

- Beim Anlegen oder Bearbeiten stellt der **Ersteller** ein: „Ausstehende
  erinnern“, **nach einer Weile** (1, 2, 3 Tage, 1 Woche oder eine eigene Dauer
  von 12 bis 720 Stunden) und **wie oft** (einmal, zweimal, dreimal, 5-mal oder
  bis zum Termin – nie mehr als 10-mal). Vorgabe: aus; eingeschaltet 2 Tage,
  dreimal.
- Erinnert wird **nur im Einzelchat** und **nur, wer noch nicht geantwortet
  hat**. Es kommt eine Termin-Karte mit dem Hinweis „🔔 Automatische Erinnerung“,
  Zu- und Absage gehen direkt darin; die Karte sagt nach der Antwort „Deine
  Antwort: Zugesagt.“ statt „nicht geantwortet“. Jede Antwort – auch „Vielleicht“
  – beendet das Erinnern. Im Gruppenchat erscheint nie eine Erinnerung.
- Es gibt **keine Erinnerung kurz vor dem Beginn**: Die letzten zwei Stunden
  davor werden ausgelassen. Der Editor sagt live, wie viele Erinnerungen bis zum
  Beginn passen – und „der Termin beginnt vor der ersten Erinnerung“, wenn keine.
  Bei Serien gilt der erste Termin der Serie; bei ganztägigen Terminen der
  Beginn des Tages.
- Wer abgesagt, ausgeladen oder gelöscht ist, wird nicht erinnert; bei einem
  abgesagten Termin ruht es und beginnt nach der Wiederaufnahme neu.
- Wer keine Einzelkarte bekommen hat (Einzelchats beim Einladen abgewählt),
  wird nicht erinnert – der Ersteller sieht auf der Terminseite, **wer** nicht
  erinnerbar ist und wie oft die anderen schon erinnert wurden.
- Die Erinnerung „vor dem Termin“ ist etwas anderes (siehe unten): Sie kommt zu
  einer Uhrzeit vor dem Beginn, nicht nach einer Wartezeit auf Antwort.

#### Erinnerung vor dem Termin

Die Erinnerungen „vor dem Termin“ (10 Minuten, 1 Stunde, 1 Tag … im Editor)
liefert der **Server selbst** aus – zusätzlich zum Kalenderabo (.ics), das sie
weiter als Alarm enthält:

- **Push an jeden Empfänger**: den Ersteller und alle Eingeladenen, die nicht
  abgesagt haben („Grillen beginnt in 1 Stunde“; ohne Vorschau nur „Erinnerung an
  einen Termin“; Push-Einstellung und Stummschaltung des Chats gelten).
- **Stille Karte im Einzelchat** Ersteller ↔ Eingeladener, in dem die Einladungskarte
  liegt: „🔔 Erinnerung: Beginnt in 1 Stunde“. Wer keinen solchen Einzelchat hat
  (der Ersteller selbst, nur Gruppenchat, Einzelchats beim Einladen abgewählt),
  bekommt nur den Push – es wird kein Chat angelegt und nichts in den
  Gruppenchat gepostet.
- **Genau einmal** je Person, Minutenzahl und Beginn; ein **verschobener** Termin
  erinnert zum neuen Beginn erneut.
- **Nicht rückwirkend**: Wer einen Termin erst nach dem Erinnerungszeitpunkt
  anlegt, bekommt diese Erinnerung nicht. **Nicht veraltet**: höchstens eine
  Stunde nach dem Zeitpunkt (nach einem Serverausfall kommt nichts Altes).
  Ganztägige Termine zählen ab dem Tagesbeginn (zwölf Stunden vor 12:00).
- Wer abgesagt, ausgeladen oder gelöscht ist, wird nicht erinnert. Beim Löschen,
  Absagen und Ausladen verschwinden die schon gesendeten Karten.
- Serien: Es gilt der erste Termin der Serie (wie beim Erinnern an Antworten).
- Läuft im selben Takt wie das Erinnern an Antworten (`ERINNERN_TAKT_S`, 0 = aus).
  Zum Ausprobieren: `erinnern_einmal --vorab --jetzt <Zeitpunkt>`.

### Notizen und Listen am Termin

- An jedem Termin hängen **Notizen** (ein Text) und **Listen** (Punkte zum
  Abhaken) – für „was wir mitbringen", „wer besorgt was", „Adresse und Code
  fürs Tor".
- Drei Rechte, getrennt einstellbar: wer **ändern**, wer **hinzufügen** und wer
  **abhaken** darf. Jeweils nur ich, alle Eingeladenen oder ausgewählte
  Personen – beim Abhaken zusätzlich „niemand", für eine Liste zum Nachlesen.
- **Wie viele abhaken müssen, steht am einzelnen Punkt**, nicht an der Liste.
  In derselben Liste kann „Zahnbürste" stehen, das jeder für sich abhakt, und
  „Kuchen backen", das einer übernimmt.
- **Namentlich zuweisen**: „Das übernimmt Nora." Dann ist der Punkt erledigt,
  wenn genau die Zugewiesenen abgehakt haben – nicht irgendwer.
- Wer schon abgehakt hat, steht am Punkt. Man sieht also, wer noch fehlt.

### Dateien am Termin

- **Dokumente anhängen** – Tickets, Anfahrtsskizze, Speisekarte.
- Ein Termin lässt sich mit einer **Sammlung verknüpfen**; dann liegen seine
  Dateien dort, statt ein zweites Mal irgendwo.

### Andere Kalender anzeigen

- Im Kalender oben **„＋ Google, iCloud, Outlook …"**: die geheime ICS-Adresse
  des fremden Kalenders eintragen (die App sagt, wo sie steht). Seine Termine
  erscheinen als eigene Ebene, zum Ein- und Ausblenden, mit Erinnerung.
- **Nur für die Person selbst** – anders als die Kalender einer Gruppe
  (Chat-Info → „Abonnierte Kalender"), die alle Mitglieder sehen.
- **Nur lesend**, der Server holt sie stündlich. Wie frisch die Adresse selbst
  ist, bestimmt der Anbieter. Höchstens 10 je Person.

### Kalender abonnieren

- Unter **Profil → Kalender abonnieren** gibt es eine persönliche Adresse.
- In iOS, Android, Google Kalender oder Outlook als Abo eingetragen, erscheinen
  **alle deine Termine in der Kalender-App des Handys** und aktualisieren sich
  von selbst.
- Ist die Adresse irgendwo gelandet, wo sie nicht hingehört, erzeugst du mit
  einem Tipp eine neue – die alte funktioniert danach nicht mehr.

### Adressen und Karten

- Steht beim Termin ein **Ort mit Adresse** – „Hauptstr. 5, 12345 Berlin", auch
  mit einem Namen davor („Vereinsheim, Hauptstr. 5, …"), oder **Koordinaten**
  wie „48.13743, 11.57549" –, erkennt die App sie und macht daraus einen Link.
  Das gilt in der **Detailansicht** und auf der **Chatkarte**, bei allen
  Eingeladenen. Ein Name davor bleibt Text; verlinkt wird die Adresse. Etage
  oder Aufgang dazwischen („Hauptstr. 5, 3. OG, 12345 Berlin") liegen im Link,
  gehen aber nicht an die Karten-App – strenge Suchen scheitern daran.
- Ein Tipp auf die Adresse öffnet das Blatt **„Öffnen mit"**. Es zeigt die
  Karten-Apps, die auf deinem Gerät in Frage kommen: die **Standard-Karten-App**
  (nur Android, dort fragt das System bei mehreren nach), **Apple Karten**
  (nur iPhone, iPad und Mac), **Google Maps**, **OpenStreetMap**, **Waze** und
  **Bing Karten**. Oben schaltest du zwischen **„Karte zeigen"** und **„Route
  hierher"** um; bei der Route stehen nur die Apps, die sich per Link dazu
  auffordern lassen.
- **Jeder wählt seine eigene App.** Mit „Diese Wahl merken" (vorgewählt) öffnet
  der nächste Tipp die App direkt; daneben steht **„⋯"** für „anders öffnen"
  (andere App, Route). Zurücknehmen kannst du es im Blatt mit „Jedes Mal
  fragen" oder unter **Profil → Einstellungen → Karten-App**. Die Wahl gilt nur
  für **dieses Gerät** – wer iPhone und Android-Tablet hat, will nicht auf
  beiden dieselbe App.
- **„Adresse kopieren"** legt den verlinkten Teil in die Zwischenablage.
- **Ohne erkennbare Adresse** („Stadtpark, Eingang Nord") bleibt der Ort Text,
  dahinter steht gedämpft **„Auf Karte suchen"**; das Blatt warnt dann, dass
  die Suche ins Leere laufen kann. „Zoom", „Online", „bei mir" und Ähnliches
  bekommen gar kein Kartenelement. **Webadressen** (Zoom, Teams, Meet, ein Link
  zur Anfahrt) werden zu einem Link, der im Browser aufgeht.
- Unter dem Ortsfeld von Termin, Terminfindung und Umfrage sagt eine Zeile,
  **was die App erkannt hat** – und was für ein genaueres Finden fehlt
  („Mit Postleitzahl und Ort findet die Karte sie genauer").
- **Agenda und Monatsliste** zeigen den Ort als Text: Die ganze Zeile öffnet
  den Termin, und ein Link darin wäre ein Link im Link. Die Adresse ist einen
  Tipp tiefer, in der Detailansicht.
- **Ortssuche beim Tippen:** Im Ort-Feld erscheinen ab drei Zeichen
  Vorschläge – „Willy" bietet „Willy-Brandt-Platz, 64293 Darmstadt" an. Die
  Reihenfolge der Angaben ist gleich: „Straße Nummer, PLZ Ort" und „PLZ Straße
  Nummer" finden dasselbe; eine Postleitzahl wird erst zum Ort aufgelöst und
  bevorzugt. Die Daten sind OpenStreetMap (ODbL, auch kommerziell frei, die
  Namensnennung steht unter der Liste), die Suche ist Photon (Apache-2.0). Die
  Anfrage geht **über den eigenen Server** (`GET /orte/suche`), nicht vom Gerät:
  Der Suchdienst sieht weder die Mitglieder noch ihre Eingaben, Treffer werden
  10 Minuten gemerkt, und je Konto gilt eine Bremse. Standard ist der
  öffentliche Dienst (`GEO_URL`, faire Nutzung, keine Kosten); wer viel Last
  hat, betreibt Photon selbst und trägt dessen Adresse ein. `GEO_URL` leer
  schaltet die Suche ab – das Feld bleibt ein Textfeld, ebenso bei Ausfall.
  Webadressen und Koordinaten gehen nie an den Suchdienst.
- **Was die Erkennung selbst weder tut noch kostet:** Die Erkennung läuft im Gerät, ohne
  Netz und ohne Schlüssel; es gibt keine eigene Geokodierung und keine Karte
  von einem fremden Server. Die Seite lädt nichts vor, bevor du tippst – erst
  dann geht die Adresse an die gewählte App. Das Kalender-Abo ist unverändert:
  Dort steht der Ort als Text, und die Kalender-App macht daraus selbst einen
  Kartenlink.
- **Grenzen:** Ohne Verzeichnis der Postleitzahlen und Straßen ist die
  Erkennung eine Näherung. Sie kennt deutsche, österreichische, Schweizer,
  französische, italienische, spanische, niederländische und englische
  Schreibweisen; Polen, Tschechien und Skandinavien bleiben bei „Auf Karte
  suchen". Ob ein Link aus einer auf dem Startbildschirm installierten App
  wirklich in der Karten-App landet, hängt vom System ab – dafür gibt es
  „Adresse kopieren".

## Umfragen

- Umfrage direkt im Chat: **Frage, beliebig viele Antwortmöglichkeiten**.
- **Einfach- oder Mehrfachauswahl.**
- **Anonym** möglich: dann sind nur die Zahlen sichtbar, nicht wer was gewählt hat.
- Optional dürfen alle **eigene Antworten ergänzen**.
- Balken zeigen den Stand in Echtzeit, während andere abstimmen.
- Die eigene Stimme lässt sich ändern oder zurücknehmen.
- Wer die Umfrage erstellt hat, kann sie **schließen** und wieder **öffnen**.
- **Löschen** (Knopf „Löschen“ an der Karte, mit Rückfrage): wer sie erstellt
  hat und die Admins der Gruppe, in der sie entstand. Weg sind Frage und alle
  Stimmen; die Karte zeigt in jedem Chat „Umfrage gelöscht“.
- **Quiz**: richtige Antwort(en) beim Anlegen markieren, optional eine
  **Erklärung**. Vor der eigenen Stimme sieht man weder Zahlen noch Lösung;
  danach ✓ richtig / ✗ falsch, Ergebnis und Erklärung. Im Quiz zählt die
  **erste Antwort** (keine Änderung), Antworten ergänzen geht nicht. Nach dem
  Ende sehen alle die Auflösung.

## Terminfindung

- Die Variante der Umfrage für die Frage „Wann passt es euch?".
- Mehrere **Zeitvorschläge** über einen Mini-Kalender wählen.
- Jeder antwortet je Vorschlag mit **ja / vielleicht / nein**.
- Eine Übersicht zeigt alle Personen und Vorschläge nebeneinander; der beste
  Termin ist hervorgehoben (ja zählt voll, vielleicht halb).
- Mit einem Tipp wird aus dem Gewinner ein **echter Termin im Kalender** – alle
  mit „ja" sind automatisch eingeladen, die Terminfindung wird geschlossen.

## Mini-Spiele

- **Tic Tac Toe**, **Vier gewinnt** und **Pressen** (siehe unten), direkt aus dem
  Chat gestartet.
- Die Partie erscheint als Karte im Chat und lässt sich von dort öffnen. Eine
  **Übung allein** (Pressen „gegen den Spiegel“) hat **keinen Chat und keine Karte**:
  sie startet unter **Spiele** und gehört nur dir.
- Züge sind sofort bei allen sichtbar; wer am Zug ist, steht unter dem Brett.
- **Der Server prüft jeden Zug** – Schummeln über die Entwicklerkonsole geht nicht.
- Wer am Zug ist, bekommt eine **Benachrichtigung** („Du bist am Zug").
- Partien lassen sich **abbrechen**, und nach dem Ende gibt es **Revanche**.
- Unter **Spiele** stehen alle laufenden Partien und der Spielekatalog.
- Kennt deine App-Version ein Spiel noch nicht, zeigt sie das freundlich an,
  statt abzustürzen.

### Pressen (Echtzeit oder asynchron)

Animierte Strichmännchen müssen je ein Glas Bier (0,3 l) trinken. Man schaut
**von oben auf den Tisch**, leicht geneigt, und steuert das Glas selbst:
**Pfeiltasten** bewegen es links/rechts **und vor/zurück** (auf dem Handy ein
Steuerkreuz aus vier Knöpfen), **Leertaste bzw. der Knopf „Neigen“** (gedrückt
halten) neigt es. Der Strahl fliegt in einer Parabel: je schiefer das Glas, desto
weiter nach vorn – man muss das Glas also auch in der Tiefe zum Mund passend
halten. **Nur was im Mund landet, ist getrunken**; der Mund nimmt höchstens
30 ml/s auf (25 ml auf einmal), alles andere ist **verschüttet**. Wird das Glas
leer, erscheint an wechselnder Stelle der Knopf **„Abstellen!“**; wer ihn
besonders schnell trifft (höchstens 450 ms), bekommt die Auszeichnung
**„getrümmert“** (lokal auf dem Gerät gezählt, der Lauf wird allen angezeigt).
Mit **Esc** (außerhalb des Vollbilds) oder dem Knopf darunter stellt man vorzeitig ab – der Rest im Glas
zählt als verschüttet.

- **Die Tasten haben Gewicht:** Das Glas **driftet immer leicht ab**, beschleunigt
  statt zu springen und **bleibt nach dem Loslassen nicht stehen, sondern gleitet
  gedämpft aus**. Die Bewegung ist **nicht linear**: kurz drücken = sehr langsam,
  lange halten = deutlich schneller (Neigen genauso).
- **Malus (Ermüdung):** Mit jedem gespielten Lauf wächst der Malus um 40 (höchstens
  250), nach zwei Minuten ist die Hälfte abgebaut. Er verzögert die Tasten **und**
  macht alles träger: das Glas gleitet weiter, die Haltekurve wird steiler, die
  Abdrift stärker. Eine beschriftete Anzeige „Malus (Ermüdung)“ zeigt den Wert;
  im Spiegelmodus wächst er nicht.
- **Wertung** = Zeit + Strafzeit für Verschüttetes (100 ms je ml plus ein
  quadratischer Anteil). Weder „schnell und schlampig“ noch „langsam und genau“
  gewinnt; die Tests fahren Spielerprofile durch die echte Simulation.
- **Atempo:** liegen die Wertungen unter 250 ms auseinander, wird wiederholt.
- **Modi:** _Gegen den Spiegel_ (allein üben, das zweite Männchen trinkt
  synchron – **es kommt immer Atempo heraus; jede weitere Runde beginnt mit
  „Anstoßen“**, bis man aufgibt; **ohne Chat**, startet unter _Spiele → Gegen den
  Spiegel üben_); **zu zweit**; **zu dritt**
  (der Dritte macht die **Ampel**: trinkt und stellt ab, erst dann starten die
  anderen); **ab vier eine Staffette** – zwei Teams, aus jedem läuft einer, der
  Nächste darf, sobald sein Teamkollege abgestellt hat; bei ungerader Zahl
  macht der Letzte zuerst die Ampel. Bis zu acht Personen.
- **Anstoßen:** Der Knopf heißt „Anstoßen“ und startet den Lauf **sofort** – und
  **nur er**: ein Klick ins Brett oder daneben, ein Timer oder die Leertaste
  außerhalb des Knopfs starten nichts.
- **Vollbild:** Pressen läuft im **Vollbild** (Fullscreen-Funktion des Browsers; auf
  dem iPhone ein bildschirmfüllendes Blatt), im Querformat mit der Bühne in der
  Mitte, dem Steuerkreuz links und „Neigen“ rechts. Es beginnt mit „Anstoßen“ oder dem Knopf „Vollbild“ und
  endet mit „Vollbild beenden“, **Esc** oder **Zurück** – ein Esc im Vollbild
  schließt nur das Vollbild, der Lauf geht weiter.
- **Ergebnis groß:** Nach der Runde steht groß **„Du hast gewonnen“**, **„Du wurdest
  abgeschluckt“** oder **„Atempo“** (Zuschauer: „Anna hat gewonnen“; bei der
  Staffette zählt das Team), darunter je Spieler **Zeit, verschüttetes Bier und
  Score**, die eigene Zeile hervorgehoben. Fremde Werte siehst du weiterhin erst,
  wenn die Runde feststeht.
- **Echtzeit oder asynchron – beides geht.** Vor dem Start wählt jeder
  _Zusammen (Echtzeit)_ oder _Wann ich will (asynchron)_. Bei Echtzeit
  bestätigen alle innerhalb von **10 Sekunden** (sichtbarer Countdown), dann
  zählt ein gemeinsamer Countdown 3-2-1, und die Zeit läuft für alle ab dem
  gemeinsamen Beginn: **Wer 2 s später „Anstoßen“ drückt, ist 2 s langsamer.**
  Ist der andere nach 10 s nicht bereit, spielt man unabhängig (mit Hinweis).
  Wählt auch nur einer „asynchron“, spielen alle zeitlich unabhängig, und die Zeit
  zählt ab dem eigenen „Anstoßen“. Bei Ampel und Staffette gilt der gemeinsame
  Start nur für die, die gleichzeitig loslaufen; wer auf einen Vorgänger wartet,
  stößt nach ihm an und zählt ab da.
- **Du siehst nur dein eigenes Ergebnis, bis alle fertig sind.** Bei den anderen
  steht nur „fertig“ oder „noch nicht“ – auch im Chat, in der Liste und für
  Zuschauer; der Server liefert fremde Zeiten vorher gar nicht aus.
- **Dein Strichmännchen:** Frisur, Haar- und Hautfarbe, Shirt, Bart, Brille und
  Hut, mit Vorschau („Mein Strichmännchen“ unter _Spiele_ und in den
  _Einstellungen_ – unabhängig von einer Partie oder einem Gegner). Es wird in deinem Konto
  gespeichert, gilt auf allen Geräten und in allen Spielen, und die anderen sehen
  es im Spiel. Die Figuren sind lebendig: atmen, blinzeln, schlucken, blähen die
  Wangen, erschrecken beim Verschütten, jubeln beim Sieg.
- **Das Bier lebt:** Der Füllstand sinkt weich, die Oberfläche schwappt mit jedem
  Ruck und jeder Drehung des Glases, eine Schaumkrone wächst beim Gießen und setzt
  sich wieder, Blasen steigen auf, der Strahl glänzt als Strang und löst sich gegen
  Ende in einzelne Tropfen auf. Danach hängt der letzte Tropfen am Rand und fällt
  (bis zu fünf), das leere Glas behält Schaumreste an der Wand. Danebengegangenes
  spritzt vom Tisch hoch und bleibt als Pfütze liegen, wo es landete; große Pfützen
  an der Tischkante tropfen hinunter. Der Mund schluckt, wenn wirklich etwas
  getrunken wurde (ein Schluck je 5 ml), die Wangen füllen sich mit dem Mundinhalt,
  und ein voller Mund läuft am Kinn über. Das ist reines Beiwerk: Die Physik des
  Laufs bleibt, wie sie ist. Bei „Bewegung reduzieren“ steht alles ruhig da
  (Pegel springt, nichts schwappt, keine Tropfen, Pfützen sofort in ihrer Größe).
- **Bedienelemente überall gleich:** Das Steuerkreuz (vier Pfeile) steht auf der
  **linken**, „Neigen“ auf der **rechten** Seite – in der Normalansicht, im Vollbild
  und im iPhone-Rückfall, hoch und quer. Im Querformat hängen sie links und rechts
  der Bühne am Rand (je ein Daumen), mit Abstand zu Rand und Safe-Area; alle
  Knöpfe sind mindestens 44 px groß. Die Tastatur bleibt unverändert.
- **Statistik – auch im Nachhinein:** Unter _Spiele_ → „Meine Statistik“ (und im
  Ergebnis über „Statistik“) stehen alle deine gewerteten Läufe, auch die, deren
  Partie oder Übung längst aufgeräumt ist: Läufe, Siege, Niederlagen, Atempo,
  Siegquote, beste Zeit und Wertung, Ø Zeit und Ø verschüttet, getrunkene und
  verschüttete Menge, „getrümmert“, längste Siegesserie, Rekorde mit Datum,
  Verlauf als Liniendiagramm (Wertung, Zeit oder Verschüttetes je Lauf mit
  gleitendem Mittel; Zeitraum 7 Tage / 30 Tage / Alles, Filter nach Modus),
  Verteilung der Zeiten, Aufschlüsselung nach Modus, Bilanz gegen jeden Gegner,
  Wertung nach Ermüdung (Malus), Tageszeit und Wochentag und die Liste aller Läufe
  (filtern, sortieren, nachladen) mit Einzelansicht. Jedes Diagramm hat eine
  Tabelle als Alternative. Es zählt nur, was bei Rundenende bereits offen war;
  die Läufe sieht nur dein Konto, und die Bilanz gegen Anna steht nur dir und Anna
  (jedem mit den eigenen Zahlen). Beim Löschen des Kontos verschwinden die Läufe.
- **Echtzeit, aber vom Server gewertet:** Jeder rechnet seinen Lauf selbst (so
  lagfrei wie möglich) und meldet das Ergebnis; der Server prüft es auf
  Plausibilität und entscheidet Atempo, Sieg und wer als Nächster laufen darf.
  Der Entwurf steht in [entwurf-pressen.md](entwurf-pressen.md).
- Bedienung ohne Maus: alle Tasten per Tastatur, Zustandsansagen für
  Vorlesehilfen; bei „Bewegung reduzieren“ stehen die Figuren und das Bier still
  (die Simulation selbst bleibt).

### „Bierjunge“ und „hängt“ im Chat

Schreibt jemand **„Bierjunge“** in einen Chat und ein anderes Mitglied antwortet
innerhalb von **10 Minuten** mit **„hängt“** (Groß-/Kleinschreibung egal, ganze
Wörter), startet automatisch ein **Pressen-Spiel** zwischen beiden – als
Spielkarte im selben Chat. Die Nachrichten selbst bleiben normale Nachrichten.

- **Einzelchat:** A „Bierjunge“, B „hängt“ → Spiel A gegen B.
- **Gruppe mit Namen** („Bierjunge Max“, Anzeige- oder Benutzername, auch mit
  `@`): Nur das „hängt“ des Angesprochenen startet das Spiel.
- **Gruppe ohne Namen:** Das erste „hängt“ eines anderen Mitglieds startet das
  Spiel mit dem Ausrufer; danach ist der Aufruf verbraucht.
- **„Generalbierjunge“:** Jedes andere Mitglied kann mit „hängt“ ein Spiel mit
  dem Ausrufer starten, jedes höchstens einmal, bis die 10 Minuten um sind.
- Der Ausrufer selbst zählt nie, gelöschte Aufrufe auch nicht; und wenn zwei
  „hängt“ gleichzeitig ankommen, startet nur ein Spiel.

## Diktieren

Unter dem Nachrichtenfeld: 🗣️ antippen und sprechen. Was du gerade sagst, steht
als Vorschau darunter; jeder fertige Satz kommt an die Schreibmarke im Text und
lässt sich vor dem Senden ändern. Gerechnet wird auf dem Gerät (TinyASR), der Ton
wird nicht gespeichert und nicht übertragen. Beim ersten Mal lädt die App die
Spracherkennung herunter – dieselbe wie für Untertitel in Anrufen.

## Benachrichtigungen

- **Push-Benachrichtigungen** für neue Nachrichten, auch wenn die App
  geschlossen ist.
- Antippen öffnet direkt den passenden Chat.
- Mehrere Nachrichten aus demselben Chat **ersetzen einander**, statt sich zu
  stapeln.
- In den Einstellungen wählbar: **Vorschau des Textes anzeigen** oder nur
  „Neue Nachricht", sowie **Ton an oder aus**.
- Stummgeschaltete Chats werden übersprungen.
- Ein **Testknopf** schickt dir eine Benachrichtigung, damit du siehst, dass es
  funktioniert.
- **„Kam eine Mitteilung nicht an?“** (Einstellungen → Benachrichtigungen):
  die letzten Mitteilungen je Gerät – angezeigt, schon gelesen, vom Push-Dienst
  abgelehnt oder ohne Bestätigung – und was gegen den Akkusparmodus hilft. Nur
  du siehst das; gespeichert sieben Tage, ohne Inhalt.
- **Gelesenes verschwindet**: Ist eine Nachricht woanders gelesen, nimmt das
  Gerät ihre Mitteilung weg, sobald die App nach vorn kommt oder die nächste
  Mitteilung eintrifft. Mitteilungen zu Terminen, Spielen oder Ausgaben gehen
  weg, wenn du die Seite dazu öffnest.
- Am **Rechner** gilt ein offener Chat nach zwei Minuten ohne Maus und Tastatur
  nicht mehr als gelesen – das Handy meldet sich dann wieder.
- **Auf dem iPhone** funktioniert das erst ab iOS 16.4 und nur, wenn die App
  über Safari zum Home-Bildschirm hinzugefügt wurde. Die App erklärt das an
  Ort und Stelle, statt einen toten Schalter zu zeigen.

## E-Mails

Mails gehen nur an eine **bestätigte** Adresse und über dieselbe Warteschlange
(Brevo). Jede abschaltbare Mail nennt den Weg zu **Einstellungen → E-Mails**
und trägt einen `List-Unsubscribe`-Kopf.

| Art                              | Wann                                                                                                                                                                                                                                                                                                                                                                                                   | Einstellung (Vorgabe)       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| **Sicherheitshinweise**          | Anmeldung auf einem bisher unbekannten Gerät (grob: Browser + System, z. B. „Safari auf iPhone“ – keine IP, kein Standort; das erste Gerät lernt still), Passwort geändert, Adresse geändert (an die alte Adresse), Passkey hinzugefügt/entfernt, zweiter Faktor ein-/ausgeschaltet, Ersatzcode benutzt, neue Ersatzcodes. Mit Zeit in deiner Zeitzone und Link „Warst du das nicht? Geräte abmelden“. | immer an, nicht abschaltbar |
| **Termineinladungen**            | Einladung mit `.ics` (METHOD:REQUEST), Änderung (höhere SEQUENCE), Absage/Löschen/Ausladen (METHOD:CANCEL). „Nur wenn ich selten online bin“: Einladung nur nach ≥ 7 Tagen ohne App; Änderungen und Absagen kommen dann trotzdem, damit der Kalender stimmt. Zu-/Absagen nur in der App.                                                                                                               | aus / immer / selten (aus)  |
| **Erinnerung vor Terminen**      | Zur im Termin eingestellten Vorlaufzeit, genau einmal (am Vorab-Erinnerungsdienst).                                                                                                                                                                                                                                                                                                                    | aus                         |
| **Wöchentliche Zusammenfassung** | Am gewählten Wochentag ab der gewählten Stunde, einmal je Woche, nur mit Ungelesenem: je Chat Anzahl und letzte Vorschau. Ohne stummgeschaltete, ausgeblendete und geleerte Chats, ohne selbstlöschende und einmal ansehbare Nachrichten; Vorschau nur, wenn sie auch in Mitteilungen erlaubt ist, wahlweise nur Anzahlen.                                                                             | aus                         |
| **Ausgaben**                     | Am Monatsersten ab 9 Uhr: offene Beträge je Chat („X schuldet dir …“, „Du schuldest …“), dieselbe Rechnung wie die Übersicht.                                                                                                                                                                                                                                                                          | aus                         |
| **Verwaltung** (Admins)          | Neue Meldung (nur der Grund), Beitrittsanfrage (an die Admins der Gruppe), Platte fast voll (`PLATTE_WARNUNG_PROZENT`, höchstens 1×/Tag), Sicherung gescheitert (Meldung der Host-Skripte, höchstens alle 6 h je Art), Storage Box nicht erreichbar (nach gut 7 Minuten Ruhe, höchstens alle 12 h).                                                                                                    | an                          |
| **Bots**                         | Bot-Aktion „E-Mail senden“.                                                                                                                                                                                                                                                                                                                                                                            | an                          |
| **Datenexport**                  | Einstellungen → Deine Daten → „Download-Link per E-Mail“: wird im Hintergrund erstellt; Link 24 h gültig, einmal, nur angemeldet und nur fürs eigene Konto; danach gelöscht.                                                                                                                                                                                                                           | auf Wunsch                  |
| **Kontolöschung**                | Nach dem Löschen eine letzte Bestätigung an die zuletzt bestätigte Adresse; danach wird sie nicht weiter gespeichert. Kein zusätzlicher Bestätigungslink vorher: Das Passwort bestätigt schon, und ein Mail-Schritt sperrte gerade die aus, die ihr Postfach verloren haben (Art. 17 DSGVO).                                                                                                           | immer                       |

Uhrzeiten stehen in der Zeitzone des Browsers (beim Umschalten mitgespeichert,
Vorgabe `Europe/Berlin`).

## Offline

Die App ist dafür gebaut, dass Funklöcher, U-Bahn und Flugmodus nicht stören.

- **Sie startet ohne Netz.** Die Oberfläche liegt auf dem Gerät.
- **Chats und die letzten 200 Nachrichten pro Chat** sind gespeichert und
  lesbar.
- **Bereits gesehene Bilder, Videos und Sprachnachrichten** bleiben abspielbar –
  Medien werden dauerhaft zwischengespeichert.
- **Schreiben geht weiter.** Nachrichten – auch Fotos aus der Kamera und
  Sprachnachrichten – landen in einer **Ausgangsbox** und werden mit einer Uhr
  markiert.
- **Sobald Netz da ist**, geht alles automatisch raus, in der richtigen
  Reihenfolge. Nichts wird doppelt zugestellt, auch wenn die Verbindung mitten
  im Senden abbricht.
- Scheitert eine Nachricht dauerhaft, ist sie als **fehlgeschlagen** markiert und
  lässt sich erneut senden oder verwerfen.
- Auch **Bearbeiten, Löschen, Reaktionen und Sterne** gehen offline: Sie sind
  sofort zu sehen und warten in einer eigenen Warteschlange, bis Netz da ist –
  auch über einen Neustart hinweg. Je Nachricht gilt die letzte Absicht (zweimal
  ❤️ offline heisst: keine Reaktion), und jeder Aufruf ist beim Server
  wiederholbar, ohne doppelt zu wirken. Lehnt der Server ab (etwa weil die
  Nachricht inzwischen für alle gelöscht ist), zeigt die App den wahren Stand.
- **Entwürfe** liegen auf dem Gerät und gehen mit, sobald Netz da ist.
- Ein **Verbindungsanzeiger** sagt jederzeit, woran man ist: verbunden,
  verbindet, offline.
- Nach einer Trennung holt die App **automatisch alles Verpasste** nach.
- Der Offline-Speicher lässt sich in den Einstellungen leeren, ohne sich
  abzumelden.

## Das Zeichen der Gruppe

Das Logo liegt **genau einmal** im Repository: `apps/web/public/marke/logo.png`.
Alles andere zeigt darauf oder entsteht daraus.

- **Hintergrund der App** – hinter Chats, Kalender, Dateien und jedem anderen
  Bildschirm, in drei Stufen (_Aus_, _Dezent_, _Deutlich_) unter
  _Profil → Darstellung_. Die Wahl gehört zum **Konto**, nicht zum Gerät: Wer
  sie auf dem Telefon trifft, findet sie auf dem Tablet wieder.
- **Wartebild am Fernseher**, bevor die Diashow startet, und klein im Kopf des
  Fernseh-Chats.
- **App-Symbol** auf dem Startbildschirm, in der Browserlasche und in der
  Android-Statusleiste – alle sieben Grössen rechnet
  `apps/web/scripts/marke.mjs` aus derselben Datei.

### Ein anderes Logo einsetzen

Neue Datei nach `apps/web/public/marke/logo.png` legen, dann
`pnpm --filter @initiative/web marke`. Mehr ist es nicht — und weil das Skript
auch bei `dev` und `prebuild` läuft, reicht in der Praxis das Austauschen.

Zwei Dinge sollte die Datei mitbringen:

- **Freigestellt**, also mit durchsichtigem Hintergrund. Ein Logo mit
  eingebackener schwarzer Fläche wird zu einem dunklen Klotz im Hintergrund der
  App – genau das war hier einmal der Fall.
- **PNG mit acht Bit je Kanal, nicht verschachtelt.** Was nicht passt, sagt das
  Skript in einem Satz, statt ein schiefes Bild zu erzeugen.

Die erzeugten Symbole stehen **nicht** im Repository. Das ist Absicht: Sie
wären sonst eine zweite Quelle, und zwar eine, die still veraltet — wer das
Logo tauscht und den Aufruf vergisst, hätte ein neues Logo im Hintergrund und
ein altes auf dem Startbildschirm.

## Auf dem Gerät installieren

- **iPhone/iPad**: Safari → Teilen → „Zum Home-Bildschirm". Danach startet
  Initiative im Vollbild mit eigenem Symbol.
- **Android**: Chrome zeigt „App installieren" an, oder Menü → „App
  installieren".
- **Desktop**: Chrome/Edge bieten die Installation in der Adressleiste an.
- Die App merkt sich, dass sie installiert ist, und blendet den Hinweis danach
  aus.
- **Schnellzugriffe** beim langen Drücken auf das App-Symbol: Neuer Chat,
  Kalender, Spiele.
- **Teilen-Ziel**: Aus Galerie oder einer anderen App heraus „Teilen →
  Initiative" wählen, um ein Foto direkt in einen Chat zu schicken.
- Nach einem Update fragt die App, ob sie neu laden darf – **nichts wird dir
  mitten im Tippen weggetauscht**.

## Aussehen und Bedienung

- **Hell, Dunkel oder wie das System** – umschaltbar in den Einstellungen.
- Jedes Konto hat eine **feste eigene Farbe**, an der man Profilbilder ohne Foto
  und Spielsteine sofort erkennt.
- Für Handys entworfen: **große Touch-Ziele**, untere Navigationsleiste,
  Rücksicht auf Notch und Home-Indikator.
- **Wischen und langes Drücken** statt versteckter Menüs.
- Bedienbar mit **Tastatur und Screenreader**: sinnvolle Beschriftungen,
  sichtbarer Fokus, Escape schließt jedes Sheet.
- Läuft ebenso auf dem Desktop – die Ansicht wird dort breiter, nicht anders.

## Datenschutz und Sicherheit

- **Keine Telefonnummer, keine E-Mail-Adresse, kein Adressbuch-Abgleich.**
- Passwörter werden mit **Argon2id** gespeichert – das Klartextpasswort verlässt
  nie den Anmeldevorgang.
- Zugriff auf einen Chat hat **nur, wer Mitglied ist**; jede Anfrage prüft das
  einzeln.
- Anhänge liegen hinter **nicht erratbaren Adressen**. Wichtig zu wissen: Die
  Adresse _ist_ die Berechtigung – wer sie hat, kann die Datei abrufen, auch
  ohne angemeldet zu sein. Anders lassen sich Bilder im Chat nicht anzeigen.
  Sie sind für Suchmaschinen gesperrt und dürfen in keinem fremden
  Zwischenspeicher landen.
- **Fotos verlieren beim Senden ihre Zusatzdaten**, einschliesslich des
  Aufnahmeorts – sie werden neu berechnet. **Videos ebenfalls**: Die
  Metadatenboxen im Container werden überschrieben, ohne das Video neu zu
  kodieren.
- **Gelöschtes verschwindet auch aus dem Speicher.** Wird eine Nachricht, ein
  Chat oder ein Konto gelöscht, räumt ein Dienst die zugehörigen Dateien weg.
- Die **Bildverarbeitung rechnet im Gerät**: Freistellen und Tiefenschärfe
  laden ihre Modelle vom eigenen Server und schicken keine Bilddaten irgendwohin.
- Kein Tracking, keine Werbung, keine Weitergabe an Dritte. Die Seite lädt
  **von sich aus** nichts von fremden Servern – keine Schriftart, kein Symbol,
  kein Zählpixel. Es gibt genau eine Ausnahme, und die schaltest du selbst
  ein: das Skript für Chromecast (siehe _Auf den Fernseher_). Solange du das
  nicht tust, gilt der Satz ohne Einschränkung.
- **Karten-Links geben die Adresse erst nach deinem Tipp weiter**, an die App,
  die du gewählt hast (siehe _Adressen und Karten_). Die Seite lädt nie eine
  Karte oder ein Vorschaubild von sich aus.
- **Impressum und Datenschutzerklärung** sind ohne Anmeldung erreichbar, direkt
  aus der Fusszeile des Anmeldebildschirms.
- **Verwendete fremde Software** steht vollständig in der App unter
  Profil → Einstellungen → Über – mit Rechteinhaber, Lizenz und Lizenztext.
- Der Server gehört dir: Initiative ist **selbst gehostet** (siehe
  [DEPLOYMENT.md](DEPLOYMENT.md)) und steht unter der [MIT-Lizenz](../LICENSE).

---

## Wenn du nicht weißt, was ein Knopf tut

**Drück ihn lange.** Nach einer halben Sekunde erscheint ein Satz, der sagt,
was passiert – und der Knopf löst dabei ausdrücklich **nicht** aus. Wer
wissen will, was „Löschen" tut, muss es nicht ausprobieren.

Am Rechner genügt es, mit der Maus darauf zu zeigen.

## Was (noch) nicht geht

Ehrlichkeitshalber:

- **Gruppenanrufe nur mit Medienserver** – ohne LiveKit auf dem Server nur zu zweit (siehe [Anrufe](#anrufe)).
- Keine **Ende-zu-Ende-Verschlüsselung** – der Server kann Inhalte lesen.
  Transport und Speicherung sind gesichert, aber das ist etwas anderes.
- Keine **Statusmeldungen/Stories**.
- **Lesebestätigung, Tippanzeige und Online-Status lassen sich nicht
  abschalten.** Wer einen Chat mit dir teilt, sieht, wann du zuletzt da warst
  und bis wohin du gelesen hast.
- **Dein Profil ist für jedes Konto durchsuchbar**, nicht nur für deine
  Chatpartner.
- Eine als **anonym** angelegte Umfrage zeigt die Stimmen nicht an, speichert
  sie aber dem Konto zugeordnet.
- Gelöschte Nachrichten hinterlassen sichtbar den Hinweis „gelöscht" – sie
  verschwinden nicht spurlos aus dem Verlauf.
- Der **Datenexport** unter „Deine Daten" gibt dein Konto, deine Chats,
  **deine eigenen** Nachrichten, Ausgaben und Termine als JSON heraus. Was
  andere in gemeinsamen Chats geschrieben haben, ist nicht dabei – das gehört
  ihnen. Den lesbaren Verlauf eines Chats gibt es über
  [Chat exportieren](#chat-exportieren).
- **Anhänge sind im Export gar nicht enthalten** – weder als Datei noch als
  Verweis. Fotos und Sprachnachrichten holst du dir aus dem Chat.
- In **Sammlungen** und bei **Ausgaben** gibt es keinen Papierkorb: Entferntes
  ist sofort weg (die Dateien selbst bleiben allerdings im Chat).
