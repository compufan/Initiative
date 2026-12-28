# Sicherheit: wogegen was hilft

Dieses Dokument sagt für jede Schutzmassnahme, **welchen Angriff sie abwehrt und
welchen nicht**. Das ist wichtiger als eine Liste von Häkchen: Eine Massnahme,
von der man glaubt, sie decke mehr ab als sie tut, ist gefährlicher als gar
keine – weil man sich darauf verlässt.

---

## Die Angreifer, der Reihe nach

| Wer                                       | Wie wahrscheinlich                                                                 | Was ihn aufhält                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Jemand, der Passwörter durchprobiert      | **Ständig.** Passiert ab dem Tag, an dem die Domain im Zertifikatsprotokoll steht. | Argon2id, Ratenbremse (`drossel.rs`)                        |
| Ein Scanner, der bekannte Lücken abklopft | **Ständig.**                                                                       | Wenig Angriffsfläche, aktuelle Abbilder, Sicherheitsupdates |
| Ein Nutzer, der etwas Böses hochlädt      | Möglich – es sind Freunde, aber deren Geräte können übernommen sein.               | Positivliste beim Ausliefern (`media.rs`), Grössenlimits    |
| Jemand, der eine Sicherung erwischt       | **Der realistischste Datenabfluss.** Sicherungen liegen woanders und unbeobachtet. | Dateien verschlüsselt (`tresor.rs`), Abzüge mit `age`       |
| Jemand mit root auf dem laufenden Server  | Selten, aber das Ende der Fahnenstange.                                            | Nichts mehr. Nur Verhindern hilft.                          |
| netcup selbst / ein Abzug der Platte      | Sehr selten, aber genau die Sorge, um die es hier geht.                            | Teilweise – siehe unten.                                    |
| Der Hypervisor / ein Angriff auf netcup   | Sehr selten.                                                                       | Nichts. Auch Plattenverschlüsselung nicht.                  |

---

## Die Schichten

### 1. Anmeldung

- **Argon2id** mit den OWASP-Mindestwerten (m=19456 KiB, t=2, p=1). Ein
  gestohlener Hash ist damit nicht in vertretbarer Zeit umkehrbar.
- **Gleiche Antwortzeit für bekannte und unbekannte Namen.** Klingt nach
  Kleinkram, ist es nicht: Vorher antwortete der Server für ein nicht
  vorhandenes Konto in 8 Mikrosekunden und für ein vorhandenes in 505
  Millisekunden – die Mitgliederliste war mit einer Stoppuhr auslesbar.
  Geprüft in `tests/bremse.rs`.
- **Ratenbremse** je Konto **und** je Adresse getrennt (`drossel.rs`). Nur nach
  Adresse zu zählen hilft nicht gegen ein Botnetz auf ein Konto; nur nach Konto
  zu zählen erlaubt es, von einer Adresse aus tausend Konten mit demselben
  Passwort durchzuprobieren.
- **Kein Bannen.** Wer zu schnell ist, bekommt eine Absage und darf es sofort
  wieder versuchen. Ein Bann über Minuten sperrt im Zweifel den Falschen aus –
  hinter einem Mobilfunkanschluss teilen sich Hunderte dieselbe Adresse.
- **Erkennung wiederverwendeter Refresh-Token.** Taucht ein bereits
  eingelöster, aber noch nicht abgelaufener Token wieder auf und ist auch sein
  Nachfolger schon eingelöst, haben zwei Parteien dieselbe Kette – dann werden
  alle Token des Kontos verworfen. Ein uneingelöster Nachfolger heisst dagegen:
  Das Gerät hat ihn nie bekommen. Es erhält ihn noch einmal.

### 2. Was hereinkommt

- Uploads laufen durch die API (nicht mehr direkt in einen Objektspeicher),
  mit Grössenlimit je Art und einer Warteschlange von zwei gleichzeitigen
  Uploads, damit ein grosses Video nicht den Speicher aufbraucht.
- `REGISTRATION_MODE=invite` auf dem Server: Niemand legt sich ungefragt ein
  Konto an.
- **Metadaten werden entfernt, bevor etwas den Server erreicht.** Fotos werden
  im Gerät neu gezeichnet, dabei fällt EXIF weg – Aufnahmeort, Uhrzeit,
  Seriennummer der Kamera. Bei Videos werden die Metadaten-Boxen im MP4 an Ort
  und Stelle überschrieben (`lib/videoMetadaten.ts`): Der Kasten behält seine
  Länge und heisst danach `free`, weil `stco` absolute Dateipositionen enthält
  und jede Längenänderung die Datei zerstören würde.

  Das ist **kein** Serverschutz, sondern einer für die Empfänger: Ein Foto, das
  im Chat weitergereicht wird, verrät nicht mehr, wo es aufgenommen wurde. Was
  ein unbekannter Container mitbringt, bleibt allerdings unangetastet – die
  Bereinigung greift nur bei erkannten MP4-Strukturen und lässt alles andere
  lieber unverändert durch, als es kaputtzumachen.

### 2b. Was aus Text ein Link wird: der Ort eines Termins

Der Ort eines Termins ist ein freier Text, den ein Mitglied schreibt und alle
Eingeladenen sehen. Die App erkennt darin Adressen und Webadressen und macht
Links daraus (`lib/adresse.ts`, `lib/karten.ts`) – also verwandelt sie
fremden Text in etwas, das andere antippen. Dagegen:

- **Alles Veränderliche geht durch eine einzige Funktion in eine Adresse**
  (`kodiere`). Hosts, Pfade und Parameternamen der Karten-Apps sind
  Konstanten, Koordinaten geprüfte Zahlen. Ein Ort wie `x&api=2#frag~adr.Evil`
  bleibt ein Parameterwert; `~` (bei Bing der Wegpunkt-Trenner) und
  Steuer- und Richtungszeichen werden mitkodiert beziehungsweise entfernt.
  Ein Test schleust genau solche Eingaben durch alle Apps und prüft Host,
  Parameternamen und Hash.
- **Webadressen nur mit `http` und `https`, ohne Zugangsdaten.** `javascript:`,
  `data:`, `intent:`, `file:` und `ftp:` werden nie zum Link;
  `https://bank.de@fremd.example` auch nicht, weil es vorn einen Namen zeigt
  und zu einem anderen Rechner führt. Angezeigt wird, was aus der Adresse
  abgeleitet ist – nicht der Text, den der Schreiber gewählt hat.
- **`rel="noopener noreferrer"`** an jedem fremden Link: Ohne `noreferrer` ginge
  die Herkunft (unser Server) an die Karten-App, ohne `noopener` bekäme die
  geöffnete Seite einen Zugriff auf unser Fenster.
- **Nichts vor dem Tipp.** Die Links sind `<a href>`; der Browser holt nichts,
  bis jemand tippt. Es gibt kein `prefetch`, kein `preconnect`, keine Karte und
  keine Vorschau von einem fremden Server. Die Inhaltsrichtlinie (CSP) bleibt
  deshalb unverändert. Der Browsertest zeichnet alle Anfragen auf und verlangt:
  keine an Google, Apple, OpenStreetMap, Waze oder Bing, solange niemand
  getippt hat – und beim Tippen keinen `Referer`.
- **Die Erkennung kann nicht hängen.** Die Muster sind ohne verschachtelte
  Wiederholungen gebaut, die Eingabe ist auf 300 Zeichen begrenzt, und ein Test
  hält bösartige Eingaben unter 50 ms.

Was bleibt: Nach dem Tipp geht die Adresse an den Dienst, den der Anwender
gewählt hat. Dafür haben wir mit ihm keinen Vertrag; die Datenschutzerklärung
sagt es.

### 3. Was hinausgeht — die Lücke, die der Umzug aufgemacht hat

Solange die App auf Vercel lag und die Dateien bei Cloudflare, waren das zwei
Domains. Auf dem eigenen Server ist es **eine**. Damit wird aus einer
hochgeladenen `.html` ein Dokument im Ursprung der App, das den Anmelde-Token
aus dem Browserspeicher liest. Seit dem Medien-Keks braucht es dafür ein Konto
– aber das hat jeder, dem man eine Datei schicken kann, und ein Angreifer
schickt sie gerade jemandem, der eines hat. Es genügt also weiterhin, jemandem
den Link zu schicken.

`X-Content-Type-Options: nosniff` allein reicht dagegen **nicht**. Es
verhindert, dass der Browser den Typ rät, nicht dass er einen mitgeschickten
befolgt.

Diese Positivliste gilt auch für den **Umleitungsweg**. Mit R2/S3 antwortet
die Medienroute sonst mit einem 307, und über Typ und Darstellung entscheidet
allein der Speicher – ohne `nosniff`, ohne CSP, ohne Anhang-Kopfzeile. Dass
der Eimer meist auf einer anderen Herkunft liegt, hat das entschärft; mit
`S3_PUBLIC_BASE_URL` auf derselben Domain fiele auch das weg. Was nicht
angezeigt werden darf, geht deshalb immer durch die API.

Deshalb: eine Positivliste dessen, was dargestellt werden darf (Fotos, Videos,
Ton, PDF). Alles andere bekommt `Content-Disposition: attachment` und eine
`sandbox`-CSP. `image/*` steht bewusst **nicht** auf der Liste – `image/svg+xml`
ist ein Bild und gleichzeitig ein Dokument, in dem Skript läuft.

Dazu `X-Robots-Tag: noindex, nofollow, noarchive, noimageindex` an jeder
Auslieferung. Das schützt **nicht** vor dem, der die Adresse hat – die ist und
bleibt ein Zugriffsschlüssel. Es schützt davor, dass sie jemand _findet_, ohne
sie zu haben: Landet ein Link versehentlich in einem öffentlichen Beitrag, soll
ihn kein Suchdienst aufnehmen oder archivieren.

Siehe `tests/medien_auslieferung.rs`.

### 3b. Was gelöscht wird

Ein gelöschter Anhang muss auch als Datei verschwinden – sonst ist „für alle
löschen" eine Beruhigung und keine Löschung, und Art. 17 DSGVO steht auf dem
Papier.

Das erledigt **die Datenbank**, nicht der Anwendungscode: Ein Auslöser auf
`attachments` trägt jede gelöschte Zeile in `storage_muell` ein
(`0013_storage_muell.sql`), ein Hintergrunddienst löscht die Bytes und danach
den Eintrag (`storage/muell.rs`).

Der Weg über die Datenbank ist nicht Geschmack. `on delete cascade` löscht
Anhänge an Dutzenden Stellen mit – wenn ein Chat verschwindet, ein Termin, ein
Konto. Kein einziger dieser Fälle geht durch einen `storage.delete`-Aufruf in
Rust; ein Auslöser sieht sie alle.

Scheitert eine Löschung im Speicher, bleibt die Zeile stehen und wird erneut
versucht; nach zehn Anläufen gibt der Dienst sie auf, damit eine einzelne
kaputte Datei nicht die ganze Warteschlange blockiert. Geprüft in
`tests/muell.rs`, mit einem Speicher, der absichtlich fehlschlägt – `local`
schluckt sonst jeden Fehler, und die Prüfung wäre wertlos gewesen.

### 3c. Wer einen Termin sieht

Ein Termin gehört seinen **Eingeladenen**: Sichtbar ist er für den Ersteller und
für jede Person mit Zeile in `event_attendees` – sonst für niemanden. Die
Mitgliedschaft in einem Chat, in dem der Termin als Karte steht, verleiht nichts
(`0023_einladen.sql`). Das gilt einheitlich für Liste, Detail, Zusage, Notizen,
Unterlagen, Ausgaben am Termin, Kalender-Abo, den Zugriff auf Dateien des Termins
und den Rundruf; wer nicht eingeladen ist, bekommt `404` und erfährt auch die
Existenz nicht. Das gilt auch für die **schreibenden** Wege (Ändern, Löschen,
Ausladen, Zustellung, Sammlung verknüpfen, Terminfindung bestätigen): Dort wird
zuerst die Sichtbarkeit geprüft und erst danach die Rolle (`403`). Bekannte und
unbekannte Kennung sehen für einen Nicht-Eingeladenen gleich aus. Wer eingeladen
ist, darf sich selbst austragen; andere ausladen darf nur der Ersteller.

Die Karte im Chat zeigt jedem Betrachter seinen **eigenen** Zustand. Wer nicht
eingeladen ist (später beigetreten, nicht ausgewählt, ausgeladen), sieht nur
„Termin nicht verfügbar“ – in der Nachrichtenliste wie im Rundruf fehlen `event`
**und** `metadata.eventId`. Die Kennung ist trotzdem kein Schlüssel mehr (siehe
unten), aber auch nichts, was Nicht-Eingeladene brauchen. Darum legt der
Server Termin-Karten selbst an; über `POST /conversations/{id}/messages` lassen
sie sich nicht mehr erzeugen, und der Expander prüft den Betrachter.

Was offen bleibt, und warum:

- `event.ics` verlangt eine Anmeldung oder eine unterschriebene Karte
  (`?k=`, `auth::terminlink`, sieben Tage, gebunden an Person und Termin). Die
  App holt die Karte über `POST /calendar/events/{id}/ics-link`. Auch mit
  Karte wird beim Abholen geprüft, ob die Person HEUTE noch eingeladen ist –
  wer ausgeladen ist, bekommt `404`. Das Kalender-Abo behält sein eigenes
  Token. Das Caddy-Protokoll schwärzt Abfragen (`?k=`, `?tv=`, `?token=`) und
  Token-Pfade (Abo, Einladungslinks), siehe `deploy/vps/Caddyfile`.
- Die Teilnehmerliste mit allen Antworten sehen alle Eingeladenen. Wer über
  Einzelchats Fremde einlädt, macht ihnen gegenseitig Namen und Antworten
  sichtbar; der Editor sagt das vor dem Senden.
- Eine Einladung legt Einzelchats an, die beim Gegenüber in der Liste
  auftauchen. Den Direktchat mit jedem Konto gab es schon vorher; neu ist, dass
  eine Einladung ihn als Nebenwirkung auslöst. Begrenzt wird das durch die
  Drossel (`EINLADEN`: 30 Anfragen, `EINZELCHATS_NEU`: 300 neue Chats je Stunde
  und Konto) und die Obergrenze von 200 Eingeladenen. Die Drossel
  `EINZELCHATS_NEU` gilt nur für Einladungen mit `zustellung`; `POST /conversations`
  und der alte Weg (`conversationId` ohne `zustellung`) legen Einzelchats ohne sie
  an – bewusst: Der Direktchat mit jedem Konto war vorher möglich, begrenzt werden
  soll die _neue_ Nebenwirkung, nicht der alte Weg. Eine Sperrliste gibt es nicht;
  `einzelchats_sichern` ist die eine Stelle, an der sie einzuhängen wäre. Wer
  eingeladen wird, ohne es zu wollen, kann sich austragen – lädt der Absender ihn
  wieder ein, muss er es wiederholen (begrenzt durch `EINLADEN`).
- Ort (300 Zeichen) und Beschreibung (4000) sind beim Anlegen **und** beim
  Ändern begrenzt: Beide stecken in jeder Karte und jeder Chatliste der
  Eingeladenen, und ohne Grenze trüge ein Fremder mit einer Einladung Megabytes in
  fremde Chats.

### 4. Die abgelegten Dateien

Mit gesetztem `MEDIA_KEY` liegen Bilder, Videos und Anhänge verschlüsselt auf
der Platte (AES-256-GCM, je Datei ein eigener abgeleiteter Schlüssel, 64-KiB-
Blöcke, damit Vorspulen in Videos schnell bleibt – `storage/tresor.rs`).

**Das hilft gegen:** eine abhandengekommene Sicherung, einen versehentlich
freigegebenen Ordner, einen fremd gelesenen Objektspeicher, einen Abzug der
Platte ohne die `.env`.

**Das hilft nicht gegen:** jemanden mit root auf der laufenden Maschine. Der
liest den Schlüssel aus der Prozessumgebung. Wer etwas anderes behauptet,
verkauft ein Placebo.

Der Schlüssel gehört deshalb **nicht** in dieselbe Sicherung wie die Dateien.

### 5. Die Sicherungen

- Der Datenbank-Abzug wird mit einem **öffentlichen** age-Schlüssel
  verschlüsselt. Der Server kann Sicherungen schreiben, aber keine einzige
  lesen – der private Schlüssel liegt nie auf der Maschine. Selbst wer sie
  vollständig übernimmt, kommt an die Abzüge von gestern nicht heran.
- Der Abzug wird direkt aus `pg_dump` in `age` geleitet. Ohne diese Pipe läge
  der Klartext zwischendurch auf der Platte – auch für zwei Sekunden zu lang.
- Ausser Haus verschlüsselt restic zusätzlich. Das ist keine Doppelung ohne
  Sinn: Die beiden Schichten schützen zwei verschiedene Orte.

### 6. Die Container

| Massnahme                    | Wo                 | Wogegen                                                         |
| ---------------------------- | ------------------ | --------------------------------------------------------------- |
| `no-new-privileges`          | alle vier Dienste  | der übliche zweite Schritt nach einer Lücke im Dienst           |
| `cap_drop: ALL`              | api, web, proxy    | Kernel-Sonderrechte, die keiner von ihnen braucht               |
| `read_only`                  | api                | nachgeladene Programme, Hintertüren, die den Neustart überleben |
| eigener Benutzer (uid 10001) | api-Abbild         | dasselbe, eine Stufe früher                                     |
| kein `ports:` bei Postgres   | docker-compose.yml | eine offene 5432 im Internet                                    |

Postgres behält seine Capabilities: Der Einstiegspunkt des offiziellen Abbilds
richtet beim ersten Start das Datenverzeichnis ein und braucht dafür
`CHOWN`/`FOWNER`/`SETUID`. Ohne sie scheitert der allererste Start.

### 7. Der Server

`deploy/vps/haerten.sh` – SSH ohne Passwort und ohne root, ufw, fail2ban,
automatische Sicherheitsupdates, sysctl.

Die wichtigste Zeile darin ist die erste: Das Skript prüft, ob überhaupt ein
SSH-Schlüssel hinterlegt ist, und weigert sich sonst. Wer die Passwortanmeldung
abschaltet, bevor sein Schlüssel greift, sperrt sich aus – und kommt dann nur
noch über die VNC-Konsole im netcup-Kundenbereich hinein, was vom Handy aus
kein Vergnügen ist.

**Die ufw-Regel für Docker ist kein Beiwerk.** Docker schreibt eigene
iptables-Regeln **vor** die von ufw und umgeht sie damit. Solange kein Dienst
einen `ports:`-Eintrag hat, fällt das nicht auf. Wer später einen hinzufügt
(„nur kurz mal auf die Datenbank schauen"), stellt ihn ungewollt ins offene
Netz – und `ufw status` zeigt weiter brav an, dass alles zu ist.

---

## Was bewusst **nicht** gemacht wird

### Ende-zu-Ende-Verschlüsselung nur dort, wo man sie einschaltet

Einzelne Chats, Sammlungen, Dateien und der Tresor lassen sich Ende-zu-Ende
verschlüsseln. Alles andere kann der Server lesen: Volltextsuche,
Vorschaubilder, Push mit Inhalt und Kalenderfeeds brauchen das.

Wovor sie schützt: Wer Platte, Datenbank oder Sicherung in die Hand bekommt,
liest nichts davon. Gegen einen **übernommenen** Server schützt sie nur
eingeschränkt, denn von dort kommt auch der Programmcode der App. Dagegen
steht, was das Gerät selbst prüft:

- Die Sicherheitsnummer rechnet das Gerät aus seinem eigenen Schlüssel.
- Ändert sich der Schlüssel eines von Hand geprüften Kontakts, verteilt das
  Gerät keine neuen Schlüssel, bis die Nummer noch einmal verglichen ist.
- Sagt der Server, ein bisher verschlüsselter Chat sei es nicht mehr, geht
  nichts im Klartext hinaus, bis jemand den Hinweis bestätigt hat.
- Der Tresorschlüssel wird nur mit den Schlüsseln dieses Geräts verpackt und
  geprüft.

### Keine Verschlüsselung der Nachrichtentexte in der Datenbank

Naheliegend, aber es würde die Volltextsuche über `messages.body` erledigen –
die läuft über einen GIN-Index, und auf verschlüsselte Werte lässt sich kein
Index legen. Ein Suchfeld, das nichts findet, wäre der schlechtere Tausch.

Und der Schlüssel läge auf derselben Maschine wie die Daten. Gegen den
Angreifer, gegen den es zählen würde, hilft das nichts.

### Kein Cloudflare davor

Es wäre wirksamer DDoS-Schutz. Es würde aber bedeuten, dass wieder ein
US-Anbieter jede Anfrage im Klartext sieht – und damit genau den Grund
zunichtemachen, aus dem der Umzug stattfindet. Man kann nicht beides haben.

### Kein fail2ban für die App

Falsches Werkzeug. Die Bremse in der API kennt Konto und Adresse getrennt und
sperrt niemanden aus; fail2ban würde den ganzen Anschluss dichtmachen, hinter
dem sich im Zweifel eine ganze Wohnung teilt.

---

## Plattenverschlüsselung (LUKS): das offene Ende

Was oben **nicht** abgedeckt ist: ein Abzug der laufenden virtuellen Platte
samt `.env`. Dann sind der Medienschlüssel und die Datenbank im Klartext
zugänglich.

LUKS würde genau diesen einen Fall schliessen – und nur diesen: eine Kopie der
Platte, die **ohne den Arbeitsspeicher** entsteht. Läuft die Maschine, liegt der
Schlüssel im RAM, und wer den Hypervisor hat, hat ihn auch.

**Was es kostet:** Der Server startet nach jedem Neustart nicht mehr von allein.
Er wartet auf die Passphrase – bei jedem Kernel-Update, bei jeder Wartung durch
netcup, nach jedem Stromausfall. Mit `dropbear-initramfs` lässt sich das per SSH
erledigen, auch vom Handy:

```bash
# Auf dem Server, als root.
apt install dropbear-initramfs
# Den eigenen öffentlichen Schlüssel eintragen:
#   /etc/dropbear/initramfs/authorized_keys
# In /etc/initramfs-tools/initramfs.conf:
#   IP=:::::eth0:dhcp
update-initramfs -u
```

Danach beim Neustart: `ssh -p 22 root@<server>` → `cryptroot-unlock`.

**Die Empfehlung:** Für eine Freundesgruppe ist das den Aufwand nicht wert. Der
Gewinn ist ein enger Sonderfall, der Preis ist ein Server, der ohne dich nicht
hochkommt – und der Ausfall, den das erzeugt, ist wahrscheinlicher als der
Angriff, den es verhindert.

Wer es trotzdem will, macht es **vor** dem Umzug: Nachträglich bedeutet neu
aufsetzen. netcup bietet dafür ein Rettungssystem und eine VNC-Konsole im
Kundenbereich.

---

## Was regelmässig zu tun ist

| Wann            | Was                                                                    |
| --------------- | ---------------------------------------------------------------------- |
| automatisch     | Sicherheitsupdates (`unattended-upgrades`)                             |
| bei Gelegenheit | Neustart nach Kernel-Updates – die laufen nicht von allein             |
| monatlich       | **eine Wiederherstellung üben.** Ein ungeübtes Backup ist kein Backup. |
| monatlich       | `docker compose pull && ./deploy.sh <sha>` – neue Basis-Abbilder       |
| bei jedem Umbau | prüfen, dass kein neuer `ports:`-Eintrag ins Netz zeigt                |

---

## Wenn doch etwas passiert ist

1. **Nicht neu starten.** Der Arbeitsspeicher ist die einzige Spur, die verloren
   geht.
2. `JWT_SECRET` neu setzen – das meldet jeden ab und macht gestohlene Token
   wertlos. Danach `docker compose up -d api`.
3. Alle Refresh-Token verwerfen:
   `docker compose exec -T postgres psql -U initiative -d initiative -c "delete from refresh_tokens;"`
4. Prüfen, ob der `MEDIA_KEY` betroffen ist. Wenn ja: Er lässt sich nicht
   einfach wechseln – die alten Dateien hängen daran. Ein Wechsel bedeutet, sie
   einmal durchzuschreiben.
5. **Meldepflicht.** Art. 33 DSGVO: 72 Stunden an die Aufsichtsbehörde, wenn ein
   Risiko für die Betroffenen besteht. Bei einem Messenger einer Freundesgruppe
   ist das im Zweifel der Fall. Art. 34: die Betroffenen selbst informieren,
   wenn das Risiko hoch ist.
