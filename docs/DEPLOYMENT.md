# Deployment

Initiative besteht aus zwei Teilen:

- **API** – eine einzelne Rust-Binary (Axum). Braucht Postgres, optional S3/R2.
  Migrationen sind einkompiliert und laufen beim Start; das Schlüsselpaar für
  Web Push legt sie beim ersten Start selbst an.
- **PWA** – statische Dateien (HTML, JS, CSS). Braucht nur einen Hoster, der
  alle Pfade auf `index.html` zurückfallen lässt.

**Der empfohlene Weg ist, beide gemeinsam auf einem Server zu betreiben:**
`docker compose up -d --build` startet Postgres, die API und die fertig gebaute
PWA hinter einem Caddy. Alles liegt unter einer Domain, deshalb gibt es weder
CORS- noch Cookie-Sonderfälle, die Dateien liegen im Volume daneben, und die
Rechnung ist die des Servers – unabhängig davon, wie viele Fotos hineingehen.

| Variante                                             | Wann                               | CORS                                                                  |
| ---------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------- |
| **Eine Domain** – `docker compose up -d --build`     | der Normalfall                     | kein CORS, `VITE_API_URL` bleibt leer                                 |
| **Getrennt** – PWA und API bei verschiedenen Hostern | wenn ein Teil schon woanders liegt | `CORS_ORIGINS` muss die PWA-URL enthalten, PWA braucht `VITE_API_URL` |

> **Wer bei Null anfängt, nimmt [UMZUG.md](UMZUG.md).** Dort steht der Weg vom
> leeren VPS bis zur laufenden App unter der eigenen Domain, Schritt für
> Schritt und vom Handy aus bedienbar: Härtung, Caddy mit Zertifikat,
> Sicherung, Veröffentlichen per Push. Diese Datei hier ist die Referenz
> daneben – alle Umgebungsvariablen, die Speicher-Varianten und was nach dem
> ersten Start zu prüfen ist.

Die Reihenfolge unten: erst Datenbank, dann Medien, dann Backend, dann
Frontend, dann Push.

---

## Hilfsbefehl `setze` (einmal einrichten)

Viele Befehle in dieser Anleitung ändern die `.env` mit `setze NAME WERT`. Das
ist kein fertiger Befehl, sondern eine kleine Funktion. Einmal auf dem Server
ausführen, danach steht sie in jedem neuen Terminal bereit:

```bash
sed -i '/^setze()/d' ~/.bashrc
cat >> ~/.bashrc <<'ENDE'
setze() { if sudo grep -q "^$1=" /opt/initiative/.env; then sudo sed -i "s|^$1=.*|$1=$2|" /opt/initiative/.env; else echo "$1=$2" | sudo tee -a /opt/initiative/.env >/dev/null; fi; }
ENDE
source ~/.bashrc
type setze
```

`type setze` muss „setze is a function“ melden.

## Alle Umgebungsvariablen

Gelesen in `apps/api/src/config.rs`. Was hier nicht steht, wird nicht gelesen.

### Betrieb

| Variable            | Standard      | Bedeutung                                                                                                                           |
| ------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`          | `development` | `development` \| `test` \| `production`. In `production` ist `JWT_SECRET` Pflicht und die CORS-Ausnahme für lokale Netze fällt weg. |
| `HOST`              | `0.0.0.0`     | Bind-Adresse. Im Container so lassen.                                                                                               |
| `PORT`              | `8080`        | Port der API.                                                                                                                       |
| `LOG_LEVEL`         | `info`        | `error` \| `warn` \| `info` \| `debug` \| `trace`. `RUST_LOG` überschreibt das.                                                     |
| `RUN_MIGRATIONS`    | `true`        | Migrationen beim Start anwenden. Nur `false` schaltet ab.                                                                           |
| `MIGRATIONS_REPAIR` | –             | Notfall-Schalter, siehe [Wenn Migrationen blockieren](#wenn-migrationen-blockieren). Gehört nicht in den Dauerbetrieb.              |
| `TRUST_PROXY`       | `false`       | Nur einschalten, wenn **wirklich** ein Proxy davorsteht. Siehe die Warnung unten.                                                   |
| `RATE_LIMIT`        | `true`        | Ob die Ratenbremse greift. Im Betrieb **nicht** abschalten – der einzige gute Grund sind die Browser-Tests.                         |
| `GIT_SHA`           | `unbekannt`   | Welcher Stand läuft. Wird auf sieben Zeichen gekürzt und im Profil unter „Über" angezeigt.                                          |
| `HEALTH_DETAILS`    | `false`       | `/healthz` und `/readyz` zeigen auch ohne Anmeldung den ganzen Befund (`error`, `bus`, `push`, …).                                  |

> **`TRUST_PROXY` ist keine Bequemlichkeitseinstellung.** Ist er an, liest die
> API die Absenderadresse aus `X-Forwarded-For` – und wer direkt an der API
> vorbei anfragt, kann dort hineinschreiben, was er will. Er umgeht damit
> nicht nur die Ratenbremse, er kann auch die Adresse eines anderen eintragen
> und den aussperren. Genommen wird der **letzte** Eintrag der Kette: Was
> Caddy selbst gesehen hat, hängt es hinten an; alles davor ist frei
> erfunden. Ohne Proxy davor bleibt der Schalter aus.

### Datenbank

| Variable                | Standard                      | Bedeutung                                                                                                                                        |
| ----------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`          | – (**Pflicht**)               | Postgres-Verbindung. TLS wird über die URL gesteuert: `?sslmode=require`.                                                                        |
| `REALTIME_DATABASE_URL` | aus `DATABASE_URL` abgeleitet | Verbindung für LISTEN/NOTIFY. Muss **direkt** sein, nicht über einen Pooler – siehe Warnung unten. Bei Neon wird `-pooler` automatisch entfernt. |
| `DATABASE_POOL_MAX`     | `10`                          | Maximale Verbindungen im Pool. Bei kleinen Hostern eher senken (5).                                                                              |

> Rust-API aber **nicht** ausgewertet – TLS kommt ausschließlich aus dem
> Connection String. Neon und Supabase liefern ihn bereits mit `sslmode=require`.

### Sicherheit und Konten

| Variable                 | Standard           | Bedeutung                                                                                                                                                    |
| ------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `JWT_SECRET`             | zufällig (nur Dev) | Signaturschlüssel der Access-Token (HS256). Mindestens 16 Zeichen, in `production` Pflicht. Ändern entwertet alle Sitzungen.                                 |
| `ACCESS_TOKEN_TTL`       | `900`              | Laufzeit des Access-Tokens in Sekunden. Laeuft er ab, erneuert die App ihn selbst – davon merkt man nichts.                                                  |
| `REFRESH_TOKEN_TTL_DAYS` | `60`               | **Hier stellt man die Sitzungsdauer ein.** So viele Tage bleibt man angemeldet: `365` fuer ein Jahr, `7` fuer eine Woche.                                    |
| `REGISTRATION_MODE`      | `open`             | `open` \| `invite` \| `closed`.                                                                                                                              |
| `INVITE_CODES`           | leer               | Kommaliste fest verdrahteter Codes, wirkt bei `REGISTRATION_MODE=invite`. Zusätzlich zu den Codes, die Admins in der App anlegen – gedacht als Notnagel.     |
| `ADMIN_PASSWORD`         | leer               | Schaltet den Admin-Modus frei (mind. 8 Zeichen). Ohne gesetztes Passwort ist die Verwaltung komplett aus. Gehört als Secret gesetzt, **nie** ins Repository. |
| `INSTANZEN`              | aus                | `an`: mehrere vollständig getrennte Instanzen auf diesem Server (siehe [Instanzen](#instanzen)). Aus: alles wie bisher.                                      |

### Anmelden ohne Passwort (Face ID / Fingerabdruck)

Passkeys brauchen im Normalfall keine Konfiguration. Die API leitet die nötige
Kennung („Relying Party ID") aus `PUBLIC_APP_URL` ab – deshalb muss die Variable
exakt zur Adresse passen, unter der die App im Browser läuft. Stimmt sie nicht,
lehnt das Gerät ab.

| Variable         | Standard                      | Bedeutung                                                                          |
| ---------------- | ----------------------------- | ---------------------------------------------------------------------------------- |
| `WEBAUTHN_RP_ID` | Hostname aus `PUBLIC_APP_URL` | Der Name, an den Passkeys gebunden werden. Nackter Hostname, ohne Schema und Port. |

> **Diese Entscheidung fällt einmal und lässt sich später nicht korrigieren.**
> Ein Passkey gilt für genau den Namen, unter dem er angelegt wurde. Passkeys
> von der Hauptdomain gelten auch auf jeder Unterdomain – umgekehrt nicht. Wer
> also unter `app.beispiel.de` anfängt und `WEBAUTHN_RP_ID=beispiel.de`
> einträgt, kann später umziehen; wer es lässt, sitzt dort fest. Und wer
> testweise unter dem geliehenen Hostnamen des Anbieters startet, verliert
> beim Wechsel auf die eigene Domain jeden dort angelegten Schlüssel.

Einrichten in der App unter **Profil → Einstellungen → Ohne Passwort
anmelden**, und zwar je Gerät einmal. Der private Schlüssel entsteht im Gerät
(Secure Enclave beim iPhone, Keystore bei Android) und verlässt es nie; hier
liegt nur der öffentliche Teil.

Auf dem iPhone geht das nur in der **zum Home-Bildschirm hinzugefügten App**,
nicht im normalen Safari-Tab.

### URLs und CORS

| Variable         | Standard                | Bedeutung                                                                                                 |
| ---------------- | ----------------------- | --------------------------------------------------------------------------------------------------------- |
| `PUBLIC_APP_URL` | `http://localhost:5173` | Öffentliche URL der PWA. Landet in Push-Links und ICS-Einträgen und gilt immer als erlaubter CORS-Origin. |
| `PUBLIC_API_URL` | `http://localhost:8080` | Öffentliche URL der API. Bildet die Medien-URLs in jedem DTO.                                             |
| `CORS_ORIGINS`   | leer                    | Kommaliste zusätzlicher Origins. `*` erlaubt alle (dann ohne Credentials).                                |

**Sitzungs-Kekse.** Der Refresh-Token der PWA steht in einem `HttpOnly`-Keks
(`initiative_erneuern`, Pfad nur `/api/v1/auth/refresh`, kein `Domain`); der
Browser-Speicher hält nur noch das kurzlebige Zugriffstoken. Wie der Keks
gesetzt wird, folgt aus `PUBLIC_APP_URL` und `PUBLIC_API_URL`:

| Lage                                                               | Keks                                  | Was zu tun ist                                                                  |
| ------------------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------- |
| Eine Domain (Caddy vor beidem), oder gleicher Name, anderer Port   | `SameSite=Strict`, `Secure` bei https | nichts                                                                          |
| Entwicklung: Vite auf `:5173`, API auf `:8080` (Proxy oder direkt) | `SameSite=Strict`, ohne `Secure`      | nichts – ohne `Secure`, damit es auch in Safari und im Heimnetz (http) geht     |
| Getrennte Domains über https                                       | `SameSite=None; Secure`               | `CORS_ORIGINS` = PWA-Adresse (nie `*`), `VITE_API_URL` setzen                   |
| Getrennte Domains über http                                        | keiner                                | geht nicht dauerhaft: Sitzung hält nur bis zum Neuladen (Token nur im Speicher) |

Erneuern und Abmelden über den Keks verlangen den Kopf `X-Initiative-Sitzung`
und eine bekannte `Origin` (dieselbe Liste wie CORS, ohne `*`) – Schutz gegen
CSRF zusätzlich zu `SameSite`. Ältere Clients, die den Token noch im Rumpf
schicken, funktionieren weiter und bekommen den Keks beim nächsten Erneuern
gesetzt. Die Echtzeit-Leitung holt sich ein Einmal-Ticket
(`POST /api/v1/realtime/ticket`); in Proxy-Protokollen steht in `/ws?…` also kein
Zugriffstoken mehr, sondern ein nach 30 Sekunden bzw. einmaliger Nutzung
wertloser Wert.

### Speicher

| Variable                      | Standard                     | Bedeutung                                                                                                                                                                                                   |
| ----------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STORAGE_DRIVER`              | `local`                      | `local` \| `r2` \| `s3`.                                                                                                                                                                                    |
| `LOCAL_STORAGE_DIR`           | `./.data/uploads`            | Verzeichnis bei `local`. Muss ein persistentes Volume sein.                                                                                                                                                 |
| `S3_BUCKET`                   | –                            | Pflicht bei `r2`/`s3`.                                                                                                                                                                                      |
| `S3_ACCESS_KEY_ID`            | –                            | Pflicht bei `r2`/`s3`.                                                                                                                                                                                      |
| `S3_SECRET_ACCESS_KEY`        | –                            | Pflicht bei `r2`/`s3`.                                                                                                                                                                                      |
| `S3_ENDPOINT`                 | –                            | Bei `r2` Pflicht: `https://<account-id>.r2.cloudflarestorage.com`. Bei AWS S3 leer lassen.                                                                                                                  |
| `S3_REGION`                   | `auto`                       | Bei R2 `auto`, bei AWS z. B. `eu-central-1`.                                                                                                                                                                |
| `S3_FORCE_PATH_STYLE`         | `true`                       | R2, MinIO: `true`. AWS S3: `false`.                                                                                                                                                                         |
| `S3_PUBLIC_BASE_URL`          | leer                         | Öffentliche Bucket-Domain. Gesetzt → keine signierten Download-URLs mehr.                                                                                                                                   |
| `SIGNED_URL_TTL`              | `3600`                       | Gültigkeit signierter URLs in Sekunden.                                                                                                                                                                     |
| `UPLOAD_MAX_BYTES`            | `4294967296`                 | Grösste Datei bzw. grösstes Video beim Hochladen in Stücken (4 GiB). Bild/Ton behalten ihre Grenzen.                                                                                                        |
| `UPLOAD_OFFEN_MAX_BYTES`      | `8589934592`                 | Was ein Konto gleichzeitig in unfertigen Uploads halten darf (8 GiB).                                                                                                                                       |
| `UPLOAD_TEILE_DIR`            | `<LOCAL_STORAGE_DIR>/.teile` | Halbfertige Uploads. Bei `local` auf demselben Volume lassen (Abschluss = `rename`). Bei `r2`/`s3` sonst das Temp-Verzeichnis – im Container ist `/tmp` ein 64-MB-tmpfs, dort also ein Volume angeben.      |
| `UPLOAD_PLATTE_RESERVE_BYTES` | `1073741824`                 | So viel bleibt nach allen offenen Uploads mindestens frei; sonst `507` statt voller Platte.                                                                                                                 |
| `UPLOAD_SITZUNG_STUNDEN`      | `24`                         | Nach so vielen Stunden ohne Bewegung wird ein unfertiger Upload weggeräumt.                                                                                                                                 |
| `MEDIA_KEY`                   | leer                         | 32 Bytes base64. Gesetzt → alles Neue wird verschlüsselt abgelegt (`initiative-api --generate-media-key`).                                                                                                  |
| `MEDIA_AUTH`                  | `true`                       | Medienrouten verlangen eine angemeldete Person (Medien-Keks). `false` gibt jede Datei heraus, deren Kennung man kennt.                                                                                      |
| `KALT_TREIBER`                | `aus`                        | `aus` \| `sftp` \| `lokal`. Zweite, grössere, langsamere Ablage für Anhänge. Siehe unten.                                                                                                                   |
| `KALT_GRENZE_GB`              | `100`                        | Ab wie viel app-eigenen Daten auf dem Server ausgelagert wird.                                                                                                                                              |
| `KALT_GRENZE_HOCH_GB`         | `120`                        | Ab wann auch Dateien mit Priorität „hoch" wandern.                                                                                                                                                          |
| `KALT_NOTFALL_PUFFER_GB`      | `8`                          | Notfallpuffer in GiB (1 bis 512, sonst Startfehler): so viel Luft über Reserve und offene Uploads soll die warme Platte haben, sonst lagert der Dienst auch unter der Schwelle aus. Kleine Platte: 2 bis 4. |
| `KALT_RUECKHOLEN_TAGE`        | `14`                         | Zeitfenster (1 bis 365 Tage) für das Rückholen häufig gelesener ferner Dateien.                                                                                                                             |
| `KALT_RUECKHOLEN_ZUGRIFFE`    | `5`                          | So viele Zugriffe im Fenster holen eine ferne Datei zurück auf die Platte (`hoch`: die Hälfte, mind. 2; `niedrig` nie). `0` = aus.                                                                          |
| `KALT_SFTP_WIRT`              | –                            | Pflicht bei `sftp`, z. B. `u670518.your-storagebox.de`.                                                                                                                                                     |
| `KALT_SFTP_HAFEN`             | `23`                         | Bei Hetzner **23**, nicht 22 – siehe unten.                                                                                                                                                                 |
| `KALT_SFTP_BENUTZER`          | –                            | Pflicht bei `sftp`. Am besten ein Unterkonto.                                                                                                                                                               |
| `KALT_SFTP_SCHLUESSEL`        | `/root/.ssh/storagebox_key`  | Privater Schlüssel. Passwörter gibt es hier nicht. Im Stapel `deploy/vps` fest `/run/secrets/initiative/storagebox_key`.                                                                                    |
| `KALT_SFTP_FINGERABDRUCK`     | leer                         | SHA256-Fingerabdruck des Wirtsschlüssels, ohne `SHA256:`. Leer = jeder Schlüssel wird angenommen.                                                                                                           |
| `KALT_SFTP_PFAD`              | `initiative`                 | Unterverzeichnis auf der Box.                                                                                                                                                                               |
| `KALT_SFTP_BULK_VERBINDUNGEN` | `1`                          | SSH-Verbindungen für Umzug/Löschen/Aufräumen (1 bis 3).                                                                                                                                                     |
| `KALT_SFTP_LESE_VERBINDUNGEN` | `2`                          | SSH-Verbindungen für Videostrom und Lesen (0 bis 6; `0` = alte Betriebsart, Lesen teilt sich die Bulk-Verbindung). Zusammen höchstens 8; die Box erlaubt standardmässig 10, die Vorgabe nimmt 3.            |
| `KALT_LOKAL_DIR`              | `./.data/kalt`               | Nur bei `KALT_TREIBER=lokal`.                                                                                                                                                                               |

> **`MEDIA_KEY` verschlüsselt nur, was danach hochgeladen wird.** Der Tresor
> schiebt sich vor den eigentlichen Speicher; schon vorhandene Dateien bleiben,
> wie sie sind, und werden weiter unverschlüsselt gelesen. Geht der Schlüssel
> verloren, sind alle damit abgelegten Dateien verloren – er gehört in dieselbe
> Sicherung wie `JWT_SECRET`, und keinesfalls ins Repository.

#### Grosse Dateien (bis 4 GiB)

Dateien und Videos über 32 MiB gehen in Stücken zu 8 MiB hoch
(`/media/stuecke`, siehe [API.md](API.md#hochladen-in-stücken--mediastuecke)).
Für den Betrieb heisst das:

- **Kein Proxy-Limit nötig.** Jede Anfrage trägt höchstens ein Stück; Caddy hat
  von sich aus weder eine Körpergrenze noch eine Lesefrist. Wer einen anderen
  Proxy davor hat (nginx: `client_max_body_size` ≥ 10m, `proxy_request_buffering
off`, `proxy_buffering off` für Downloads), muss das selbst einstellen. Der
  alte Weg in einer Anfrage braucht weiter bis 210 MB.
- **Platz.** Unfertige Uploads liegen als dünn besetzte Dateien in
  `UPLOAD_TEILE_DIR` und wachsen mit jedem Stück. Mit `MEDIA_KEY` liegt eine
  Datei beim Abschluss kurz zweimal da (Klartext und Geheimtext); die Prüfung
  des freien Platzes rechnet das ein. `deploy/vps/backup.sh` lässt `.teile`
  aus.
- **Speicher.** Der Server hält nie eine ganze Datei im Arbeitsspeicher –
  gemessen wuchs die Spitze bei 512 MiB um 10 MiB. Mit `r2`/`s3` geht die
  fertige Datei als Multipart-Upload (16-MiB-Teile) in den Eimer; grosse
  Uploads laufen dann also einmal durch den Server statt direkt in den Eimer.
- **Warum keine signierten Teil-Uploads direkt in S3/R2.** Bei der Zielkonfiguration
  (warm = lokale Platte, kalt = Storage Box per SFTP) wäre das sinnlos: Die Datei
  muss ohnehin erst warm landen, und der Auslagerungsdienst zieht sie später
  um. Auch bei S3 als warmer Ablage bleibt der Upload durch den Server – nur dort
  können `MEDIA_KEY` (Verschlüsselung), Inhaltsprüfung, Stück-Prüfsummen, Platz-
  und Kontogrenzen greifen, und ein lokaler S3-Ersatz zum Testen fehlt; danach
  zieht der Auslagerungsdienst die Datei wie gewohnt nach kalt.
- **Prüfsummen.** Jedes Stück geht mit seiner SHA-256 (`X-Stueck-Sha256`, per
  WebCrypto im Browser) hoch; der Server prüft sie streamend vor dem Buchen
  (`422` bei Abweichung, die App sendet das Stück noch einmal). Beim Abschluss
  rechnet der Server die Gesamt-SHA-256, legt sie in `attachments.sha256` ab
  und liefert sie in der Antwort mit. Sie dient dem Konsistenzcheck der Box
  (`/admin/storage-check/konsistenz`) und – ohne `MEDIA_KEY`, bis 256 MiB – dem
  Gegenlesen beim Auslagern. Bei grösseren Dateien und mit `MEDIA_KEY` prüft der
  Umzug nur die Grösse drüben: Gegenlesen hiesse, ein 4-GiB-Video noch einmal
  über die einzige Bulk-Verbindung zu holen, und SSH sichert die Übertragung
  schon selbst; der Tresor prüft ohnehin jeden Block beim Lesen.
- **Grenzen.** `GET /media/grenzen` nennt der App die wirksamen Grenzen
  (`UPLOAD_MAX_BYTES`, Stückgrösse, Grenzen des Wegs in einer Anfrage). Die App
  holt sie einmal je Sitzung; ohne Antwort gelten die Konstanten.
- **Im Hintergrund lädt kein Telefon.** Die App sagt das bei grossen Dateien
  offen: Sie muss im Vordergrund bleiben. Bricht es ab, geht es beim nächsten
  Öffnen an derselben Stelle weiter; nach einem Neustart der App über 200 MB
  muss die Datei einmal neu gewählt werden (sie liegt bewusst nicht in
  IndexedDB – das wäre eine zweite Kopie auf dem Telefon).

### Realtime und Push

| Variable            | Standard                                                                                        | Bedeutung                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REALTIME_BUS`      | `postgres`                                                                                      | `postgres` (LISTEN/NOTIFY, mehrere Instanzen) \| `memory` (genau eine Instanz).                                                                                 |
| `VAPID_PUBLIC_KEY`  | leer                                                                                            | Web-Push-Schlüsselpaar. Leer: Der Server erzeugt beim ersten Start ein Paar und legt es in der Datenbank ab (Tabelle `vapid_schluessel`). Gesetzt: hat Vorrang. |
| `VAPID_PRIVATE_KEY` | leer                                                                                            | siehe oben. Nur einer von beiden gesetzt ist ein Fehler (steht im Log), dann gilt das Paar aus der Datenbank.                                                   |
| `VAPID_SUBJECT`     | `mailto:$OPERATOR_EMAIL`, sonst `PUBLIC_APP_URL` (wenn https), sonst `mailto:admin@example.com` | Kontakt für die Push-Dienste. Apple lehnt offensichtliche Platzhalter teils ab – eine echte Adresse eintragen.                                                  |

### Anrufe (WebRTC)

| Variable      | Standard | Bedeutung                                                                                                                                                                                                                                                |
| ------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STUN_URLS`   | leer     | Kommagetrennt, z. B. `stun:turn.example.org:3478`. Leer: kein STUN – bewusst kein öffentlicher Dienst als Vorgabe, der erführe bei jedem Anruf die Adressen beider Seiten.                                                                               |
| `TURN_URLS`   | leer     | Kommagetrennt, z. B. `turn:turn.example.org:3478?transport=udp,turn:turn.example.org:3478?transport=tcp,turns:turn.example.org:5349`.                                                                                                                    |
| `TURN_SECRET` | leer     | Das gemeinsame Geheimnis mit coturn (`static-auth-secret`). Daraus stellt `GET /api/v1/anrufe/ice` für jede Person **zeitlich begrenzte** Zugangsdaten aus (4 Stunden, HMAC-SHA1 nach coturns `use-auth-secret`). Das Geheimnis verlässt den Server nie. |

Ohne STUN/TURN telefonieren nur Geräte, die sich direkt erreichen (gleiches
WLAN). Für Anrufe über das Internet – vor allem aus dem Mobilfunknetz, das fast
immer hinter einem NAT liegt – gehört ein TURN-Server dazu, siehe
[Anrufe: coturn](#anrufe-coturn-turn-server).

### Gruppenanrufe (LiveKit)

| Variable                 | Standard          | Bedeutung                                                                                                                                                                                             |
| ------------------------ | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LIVEKIT_URL`            | leer              | Wohin sich die Geräte verbinden, z. B. `wss://example.org/livekit` (Caddy reicht `/livekit` an LiveKit weiter). Leer: keine Gruppenanrufe, die App zeigt einen Hinweis; 1:1-Anrufe bleiben unberührt. |
| `LIVEKIT_API_KEY`        | leer              | Schlüsselname, z. B. `APIinitiative`. Dieselben zwei Werte liest der Dienst `livekit` aus der `.env`.                                                                                                 |
| `LIVEKIT_API_SECRET`     | leer              | Das Geheimnis (mindestens 32 Zeichen, `openssl rand -hex 32`). Die API unterschreibt damit kurzlebige Zugangsschlüssel (5 Minuten, nur für Mitglieder des Chats); es verlässt den Server nie.         |
| `LIVEKIT_API_URL`        | aus `LIVEKIT_URL` | Für Stummschalten/Entfernen durch Admins; Vorgabe `https://example.org/livekit`.                                                                                                                      |
| `LIVEKIT_EXTERNE_IP`     | `TURN_EXTERNE_IP` | Die öffentliche IPv4, die LiveKit den Geräten nennt. Leer: selbst ermitteln.                                                                                                                          |
| `LIVEKIT_MAX_TEILNEHMER` | `25`              | Höchstzahl je Anruf.                                                                                                                                                                                  |

### Übersetzen

| Variable                 | Standard                                  | Bedeutung                                                                                                                                                                                                                                                      |
| ------------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UEBERSETZEN_GERAET`     | `an`                                      | Übersetzen **auf dem Gerät**: Der Server liefert Mozillas Bergamot-Sprachmodelle aus (bei Bedarf von Mozillas CDN geholt, per sha256 geprüft). `aus` schaltet den Weg ab.                                                                                      |
| `UEBERSETZEN_GERAET_DIR` | `<LOCAL_STORAGE_DIR>/.uebersetzen-geraet` | Ablage der geladenen Modelle (höchstens rund 3,4 GB, wenn jemand alle Sprachen lädt).                                                                                                                                                                          |
| `UEBERSETZEN_URL`        | leer                                      | Server-Weg nur für Sprachen, die das Gerät nicht kann: der eigene Dienst `uebersetzer`, z. B. `http://uebersetzer:5000`. Leer: kein Server-Weg. Bewusst keine Vorgabe auf einen öffentlichen Dienst. Siehe [Übersetzen](#übersetzen-gerät-und-eigener-server). |

### Inhaltssuche

| Variable                           | Standard     | Bedeutung                                                                                                                                                                                                                                    |
| ---------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INHALT_URL`                       | leer         | Der Inhaltsdienst `erschliesser` für „Nach Inhalt suchen“, z. B. `http://erschliesser:5001`. Leer: nichts wird erfasst, gesucht wird nach Namen, Datum und schon erfasstem Volltext. Siehe [Inhaltssuche](#inhaltssuche-nach-inhalt-suchen). |
| `INHALT_PARALLEL`                  | `1`          | Gleichzeitige Aufträge (1–8); gilt für API und Dienst.                                                                                                                                                                                       |
| `INHALT_NACHT`                     | `1-6`        | Stunden (Europe/Berlin), in denen ältere Dateien und Dateien von der Storage Box nachgeholt werden. Neue Uploads sofort.                                                                                                                     |
| `INHALT_KALT_PAUSE_S`              | `20`         | Pause zwischen zwei Dateien von der Storage Box (dazu höchstens 4 MB/s).                                                                                                                                                                     |
| `INHALT_LEERLAUF_MIN`              | `10`         | Dienst: Modelle nach so vielen Minuten ohne Nutzung entladen.                                                                                                                                                                                |
| `INHALT_MEM_LIMIT` / `INHALT_CPUS` | `900m` / `1` | Dienst: Obergrenzen des Containers.                                                                                                                                                                                                          |

### GIF-Suche (GIPHY)

| Variable        | Standard | Bedeutung                                                                                                                                             |
| --------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GIPHY_API_KEY` | leer     | API-Schlüssel von GIPHY. Leer: GIF-Suche aus, kein GIF-Knopf, kein Abschnitt in der Datenschutzerklärung. Siehe [GIF-Suche: GIPHY](#gif-suche-giphy). |
| `GIPHY_RATING`  | `pg-13`  | Höchste Altersfreigabe der Treffer (`g`, `pg`, `pg-13`, `r`). Ein ungültiger Wert gilt als `pg-13` – ohne Angabe lieferte GIPHY alles.                |

### Bots

| Variable            | Standard | Bedeutung                                                                                                                                                                                                                                                                                                                                            |
| ------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOT_HTTP_FREIGABE` | leer     | Hosts, die die Bot-Aktion „Webhook aufrufen“ erreichen darf – genaue Namen, durch Komma getrennt (`hooks.slack.com,ntfy.sh`), keine Platzhalter. Leer: Bots rufen nichts nach aussen auf. Zusätzlich gilt der SSRF-Schutz der Link-Vorschau (keine internen Adressen, auch nicht über Weiterleitungen). Eingehende Webhooks brauchen keine Freigabe. |

### E-Mail (Brevo)

| Variable                     | Standard                                    | Bedeutung                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BREVO_API_KEY`              | leer                                        | API-Schlüssel (v3) von Brevo. Leer: in Produktion kein Mailversand, in Entwicklung Senke. Siehe [E-Mail: Brevo](#e-mail-brevo).                                                                                                                                                                                                           |
| `MAIL_ABSENDER`              | –                                           | Absenderadresse, bei Brevo bestätigt (Pflicht mit Schlüssel).                                                                                                                                                                                                                                                                             |
| `MAIL_ABSENDER_NAME`         | `Initiative`                                | Anzeigename des Absenders.                                                                                                                                                                                                                                                                                                                |
| `MAIL_MODUS`                 | automatisch                                 | `brevo`, `senke` (nur ausserhalb der Produktion) oder `aus`.                                                                                                                                                                                                                                                                              |
| `REGISTRIERUNG_MAIL_PFLICHT` | an in Produktion mit Brevo, sonst aus       | Ob die Registrierung eine E-Mail-Adresse verlangt. Aus in Entwicklung/Tests, damit die vielen Testabläufe über `POST /auth/register` ohne Adresse weiterlaufen; die Oberfläche fragt die Adresse immer ab und markiert sie nach `GET /api/v1/auth/registrierung` als Pflicht. Bestandskonten ohne Adresse werden nur bei Pflicht gefragt. |
| `MAIL_DIENST_ANGABE`         | „Brevo (Sendinblue SAS, Paris, Frankreich)“ | Text zum Auftragsverarbeiter in der Datenschutzerklärung. Beispielwerte mit `<…>` gelten als nicht gesetzt.                                                                                                                                                                                                                               |
| `BREVO_API_URL`              | `https://api.brevo.com/v3/smtp/email`       | Nur für Tests (lokale Nachahmung).                                                                                                                                                                                                                                                                                                        |
| `BETRIEB_GEHEIMNIS`          | leer (aus)                                  | Geheimnis (≥ 24 Zeichen) für `POST /api/v1/betrieb/meldung`: `backup.sh` und `kalt-sicherung.sh` melden damit einen Fehlschlag, die Admins bekommen eine Mail. Leer: Endpunkt antwortet 404. Erzeugen: `openssl rand -hex 24`.                                                                                                            |
| `PLATTE_WARNUNG_PROZENT`     | `90`                                        | Ab dieser Belegung (Upload-Platte bzw. `UPLOAD_TEILE_DIR`) „Platte fast voll“ an die Admins, höchstens einmal am Tag. Erlaubt 50–99.                                                                                                                                                                                                      |

### Impressum und Datenschutzerklärung

Beide Seiten werden vom Server gerendert und sind **ohne Anmeldung** unter
`/impressum` und `/datenschutz` erreichbar. Sie nennen nicht irgendeinen
Mustertext, sondern das, was diese Instanz tatsächlich tut: welcher Speicher
eingestellt ist, ob Dateien verschlüsselt liegen, ob Push an ist, wie lange
Sitzungen halten, ob sich jeder registrieren kann.

| Variable           | Standard | Bedeutung                                                                                       |
| ------------------ | -------- | ----------------------------------------------------------------------------------------------- |
| `OPERATOR_NAME`    | leer     | Wer betreibt das. **Pflicht**, sonst melden sich beide Seiten als unvollständig.                |
| `OPERATOR_EMAIL`   | leer     | Kontaktadresse. Ebenfalls Pflicht – die beiden gelten nur zusammen.                             |
| `OPERATOR_ADDRESS` | leer     | Ladungsfähige Anschrift. Für ein Impressum nach § 5 DDG gehört sie hin.                         |
| `OPERATOR_HOSTING` | leer     | Wo der Server steht, in einem Satz. Landet als Auftragsverarbeiter in der Datenschutzerklärung. |

`OPERATOR_NAME` und `OPERATOR_EMAIL` wirken nur **gemeinsam**: Fehlt eines von
beiden, gilt gar kein Betreiber als hinterlegt.

### PWA (Build-Zeit, `apps/web`)

| Variable             | Standard                | Bedeutung                                                                           |
| -------------------- | ----------------------- | ----------------------------------------------------------------------------------- |
| `VITE_API_URL`       | leer                    | Basis-URL der API. **Leer lassen**, wenn PWA und API unter derselben Domain liegen. |
| `VITE_DEV_API_PROXY` | `http://localhost:8080` | Ziel des Vite-Proxys, nur für `pnpm dev`.                                           |
| `VITE_APP_VERSION`   | `0.1.0`                 | Wird im Profil unter „Über" angezeigt.                                              |
| `VITE_REPO_URL`      | GitHub-URL              | Link im Profil.                                                                     |

Diese vier Werte werden **in das Bundle einkompiliert**. Nach einer Änderung muss
neu gebaut werden – ein Neustart reicht nicht.

---

## a) Datenbank

### Im Compose-Stapel (empfohlen)

Nichts zu tun: Die mitgelieferte `docker-compose.yml` startet Postgres 16 mit
einem benannten Volume, und die API bekommt ihre `DATABASE_URL` von dort. Beim
ersten Start legt sie alle Tabellen selbst an.

Zwei Dinge, die dabei leicht untergehen:

- **Das Volume ist die Datenbank.** `docker compose down -v` löscht sie. Ohne
  `-v` bleibt sie.
- **Ein Dump allein reicht nicht.** Bilder liegen nicht in der Datenbank – zu
  jeder Sicherung gehört das Upload-Verzeichnis dazu. `deploy/vps/backup.sh`
  nimmt beides.

### Eigener Postgres

```bash
sudo -u postgres createuser --pwprompt initiative
sudo -u postgres createdb --owner=initiative initiative
```

```
DATABASE_URL=postgres://initiative:PASSWORT@127.0.0.1:5432/initiative
```

Läuft Postgres auf einem anderen Rechner, unbedingt TLS erzwingen
(`?sslmode=require`) und den Port nicht ins Internet hängen.

### Gehostete Anbieter

Funktionieren, sind aber nicht mehr der Weg, den dieses Projekt geht – die
Abschnitte bleiben für den Fall, dass die Datenbank schon dort liegt.

#### Neon

1. Auf [neon.tech](https://neon.tech) ein Projekt anlegen, Region nah an der API.
2. Unter **Connection Details** die **„Pooled connection"** wählen – nicht die
   direkte. Sie sieht so aus:

   ```
   postgres://user:passwort@ep-xyz-123-pooler.eu-central-1.aws.neon.tech/initiative?sslmode=require
   ```

3. Diesen String als `DATABASE_URL` setzen. Mehr ist nicht nötig: Beim ersten
   Start legt die API alle Tabellen selbst an.

> `-pooler` im Hostnamen ist wichtig. Ohne Pooler geht Neon bei mehreren
> Verbindungen schnell in die Knie; mit Pooler `DATABASE_POOL_MAX=5` setzen.

> **Wichtig für Realtime:** Der Pooler (PgBouncer im Transaction-Mode)
> unterstützt **kein LISTEN/NOTIFY** – genau das benutzt aber
> `REALTIME_BUS=postgres`, damit neue Nachrichten sofort ankommen. Über die
> gepoolte Verbindung allein bliebe der Chat stumm: Nachrichten tauchen erst
> beim erneuten Öffnen auf, weil sie dann per REST nachgeladen werden.
> Die API leitet deshalb aus `DATABASE_URL` automatisch die direkte Verbindung
> ab (sie entfernt `-pooler` aus dem Hostnamen) und benutzt sie nur für den
> Listener. Bei anderen Anbietern – etwa Supabase mit Port `6543` – muss
> `REALTIME_DATABASE_URL` von Hand auf die **direkte** Verbindung gesetzt
> werden. Ob es klappt, zeigt `/healthz` im Feld `busConnected` – für Admins
> oder mit `HEALTH_DETAILS=1` (siehe „Was `/healthz` öffentlich zeigt“).

#### Supabase

1. Projekt anlegen, **Project Settings → Database → Connection string → URI**.
2. Den **Transaction-Pooler** (Port `6543`) nehmen und `DATABASE_POOL_MAX=5` setzen.
3. `?sslmode=require` anhängen, falls nicht schon enthalten.

Die Auth- und Storage-Dienste von Supabase werden nicht benutzt – Initiative
bringt beides selbst mit.

---

## b) Medien

### Lokale Platte (empfohlen)

```bash
STORAGE_DRIVER=local
LOCAL_STORAGE_DIR=/data/uploads
```

Mehr braucht es nicht – das Compose-Verzeichnis bringt dafür ein Volume mit.
Jedes Byte fließt dann durch den API-Container; auf einem Server, der ohnehin
die App ausliefert, ist das kein Nachteil, sondern spart die Runde zu einem
fremden Dienst.

Drei Dinge, die dazugehören:

- **Das Verzeichnis muss ein persistentes Volume sein.** Liegt es im
  Container-Dateisystem, ist beim nächsten Deploy jedes Foto weg.
- **Es gehört in die Sicherung**, zusammen mit dem Datenbank-Dump und nicht
  getrennt davon.
- **`MEDIA_KEY` setzen, wenn die Dateien verschlüsselt liegen sollen** – siehe
  oben. Ohne Schlüssel liegen sie im Klartext auf der Platte.

Ob es wirklich trägt, sagt `GET /api/v1/admin/storage-check`: Der Endpunkt legt
eine Testdatei an, liest sie zurück und löscht sie wieder.

### Cloudflare R2

Mit R2 gehen Uploads und Downloads direkt vom Browser zum Speicher, an der API
vorbei. Sinnvoll, wenn die Bandbreite des Servers das Nadelöhr ist – und der
Preis dafür ist eine Abhängigkeit mehr und eine CORS-Regel, die stimmen muss.

#### 1. Bucket anlegen

Cloudflare Dashboard → **R2** → **Create bucket**, z. B. `initiative-media`.
Location automatisch. Der Bucket bleibt **privat**.

#### 2. API-Token erzeugen

**R2 → Manage R2 API Tokens → Create API token**

- Permissions: **Object Read & Write**
- Scope: nur dieser Bucket

Cloudflare zeigt danach einmalig:

| Feld im Dashboard                              | Umgebungsvariable      |
| ---------------------------------------------- | ---------------------- |
| Access Key ID                                  | `S3_ACCESS_KEY_ID`     |
| Secret Access Key                              | `S3_SECRET_ACCESS_KEY` |
| Account ID (oben rechts / in der R2-Übersicht) | Teil von `S3_ENDPOINT` |

#### 3. Variablen setzen

```bash
STORAGE_DRIVER=r2
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=initiative-media
S3_ACCESS_KEY_ID=…
S3_SECRET_ACCESS_KEY=…
S3_FORCE_PATH_STYLE=true
SIGNED_URL_TTL=3600
```

`S3_ENDPOINT` enthält **nur** Account-ID und Domain – der Bucket-Name gehört
nicht hinein, den hängt die API selbst an (Path-Style).

#### 4. CORS-Regel

Der Browser lädt Dateien mit `PUT` direkt in den Bucket. Ohne CORS-Regel bricht
das ab. **R2 → Bucket → Settings → CORS Policy → Edit**, dann dieses JSON
einsetzen und `AllowedOrigins` auf die URL **deiner PWA** ändern:

```json
[
  {
    "AllowedOrigins": ["https://initiative.example.com"],
    "AllowedMethods": ["PUT", "GET"],
    "AllowedHeaders": ["content-type"],
    "ExposeHeaders": ["etag", "content-length"],
    "MaxAgeSeconds": 3600
  }
]
```

Mehrere Umgebungen (Produktion und Vorschau) einfach als weitere Einträge in
`AllowedOrigins` ergänzen. Ein `*` funktioniert, verschenkt aber Sicherheit ohne
Not.

> **Reihenfolge-Falle:** Diese Regel lässt sich erst richtig setzen, wenn die
> echte PWA-Domain feststeht – die kennt man aber erst nach dem ersten
> Vercel-Deploy. Steht hier noch ein Platzhalter, schlägt **jeder** Upload fehl
> (Foto, Sprachnachricht, Video, Sticker), und zwar mit einer nichtssagenden
> Meldung wie „Fetch fehlgeschlagen“: Der Browser lädt per `PUT` direkt in den
> Bucket, und ohne passende CORS-Regel bricht er ab, bevor überhaupt ein
> Statuscode zurückkommt. Also nach dem Frontend-Deploy hierher zurückkommen
> und `AllowedOrigins` auf die echte Domain setzen.

#### 5. Prüfen

Nach dem Deploy in der App ein Foto senden. Klappt der Upload, aber das Bild
bleibt grau, ist meistens `ExposeHeaders` oder `AllowedOrigins` falsch – die
Browser-Konsole nennt den Origin, den R2 abgelehnt hat.

### AWS S3 / MinIO / Backblaze

Gleiche Variablen, nur:

```bash
STORAGE_DRIVER=s3
S3_ENDPOINT=                 # bei AWS leer lassen
S3_REGION=eu-central-1
S3_FORCE_PATH_STYLE=false    # AWS: false, MinIO: true
```

### Zweite Ebene: die grosse, langsame Ablage

Ein Server mit 256 GB trägt eine ganze Weile – und irgendwann nicht mehr. Was
den Platz frisst, sind nicht die Nachrichten (Text in einer Datenbank, gegen
ein einziges Video ein Rundungsfehler), sondern die **Anhänge**. Läuft die
Platte voll, nimmt die App keine Datei mehr an, und das trifft alle zugleich.

Die Antwort darauf ist eine zweite Ablage: langsamer, dafür gross und billig.
Anhänge wandern automatisch dorthin, sobald es eng wird. **In der App ändert
sich nichts** – dieselben Adressen, dieselben Rechte, dieselben Vorschaubilder.
Nur die Ladezeit ist länger, und zwar bei der ersten Anzeige des Originals,
nicht bei den Kacheln (Miniaturbilder bleiben immer auf dem schnellen
Speicher).

**Nachrichten wandern nie.** Auch keine Datenbankinhalte. Nur Anhänge.

#### Wann welche Datei wandert

Der Dienst sieht alle 15 Minuten nach. Was er dann tut, hängt an drei Dingen:

| Priorität | Wann sie wandert                                                             |
| --------- | ---------------------------------------------------------------------------- |
| `niedrig` | **Sofort**, unabhängig vom Füllstand. Das ist die Bedeutung der Einstellung. |
| `normal`  | Ab `KALT_GRENZE_GB` (Standard 100), nach Gewicht.                            |
| `hoch`    | Erst ab `KALT_GRENZE_HOCH_GB` (Standard 120) – und dann zuletzt.             |

Innerhalb einer Klasse entscheidet das **Gewicht**: `Grösse × (1 −
2^(−Alter/30 Tage))`. Gross und alt wandert zuerst, klein und frisch zuletzt.
Eine Datei von gestern bleibt also auch dann liegen, wenn sie gross ist – sie
wird gerade noch angesehen.

Die Priorität stellt man in einer Sammlung ein und sie hängt am Anhang, nicht
am Sammlungseintrag: Es gibt die Datei nur einmal.

#### Storage Box anbinden

Schritt für Schritt, auf dem Server unter `/opt/initiative` (dort liegen
`.env` und `docker-compose.yml` aus `deploy/vps`). `uXXXXXX` ist die Kennung
der Box, `uXXXXXX-sub1` das Unterkonto.

1. **SSH einschalten.** Hetzner-Konsole → Storage Box → Einstellungen:
   _SSH-Unterstützung_ und _Externe Erreichbarkeit_ aktivieren. Ohne das
   antwortet Port 23 nicht.
2. **Unterkonto anlegen, nicht das Hauptkonto benutzen.** _Storage Box →
   Unterkonten → Unterkonto erstellen_: Basisverzeichnis z. B. `/initiative`,
   ebenfalls _SSH-Unterstützung_ an, Passwort notieren (nur für Schritt 4).
   Verliert der Server seinen Schlüssel an jemanden, ist damit nur dieses
   Verzeichnis offen und nicht die ganze Box samt Sicherungen.
3. **Schlüssel erzeugen** – ohne Passphrase, der Dienst fragt nicht nach einer:

   ```bash
   sudo mkdir -p /opt/initiative/geheim && cd /opt/initiative/geheim
   sudo ssh-keygen -t ed25519 -N "" -C initiative-kalt -f storagebox_key
   ```

4. **Öffentlichen Schlüssel auf die Box laden.** Hetzner nimmt ihn über SFTP
   in `.ssh/authorized_keys` des Unterkontos entgegen (fragt einmal nach dessen
   Passwort). **Port 23, nicht 22** – auf 22 läuft eine abgespeckte Fassung
   ohne Unterverzeichnisse:

   ```bash
   sudo ssh-copy-id -p 23 -s -i storagebox_key.pub uXXXXXX-sub1@uXXXXXX.your-storagebox.de
   sudo ssh -p 23 -i storagebox_key uXXXXXX-sub1@uXXXXXX.your-storagebox.de ls   # ohne Passwortfrage?
   ```

5. **Dateirechte für den Container.** Die API läuft als uid 10001 (siehe
   `apps/api/Dockerfile`), `docker-compose.yml` hängt `./geheim` nur lesbar
   nach `/run/secrets/initiative` ein:

   ```bash
   sudo chown -R 10001:10001 /opt/initiative/geheim
   sudo chmod 700 /opt/initiative/geheim && sudo chmod 600 /opt/initiative/geheim/storagebox_key
   ```

   root auf dem Host (Sicherung, `kalt-sicherung.sh`) liest die Datei
   trotzdem; das Skript übersetzt den Container-Pfad selbst nach
   `/opt/initiative/geheim/…`.

6. **Fingerabdruck ermitteln.** Ohne ihn nimmt der Dienst jeden
   Wirtsschlüssel an – genau die Lücke, durch die sich jemand dazwischensetzt:

   ```bash
   ssh-keyscan -p 23 uXXXXXX.your-storagebox.de 2>/dev/null | ssh-keygen -lf -
   ```

   Aus `256 SHA256:abc123… uXXXXXX… (ED25519)` gehört `SHA256:abc123…`
   (mit oder ohne Vorsilbe) in `KALT_SFTP_FINGERABDRUCK`. Mit den
   Fingerabdrücken in Hetzners Dokumentation vergleichen.

7. **`.env` eintragen:**

   ```bash
   KALT_TREIBER=sftp
   KALT_SFTP_WIRT=uXXXXXX.your-storagebox.de
   KALT_SFTP_HAFEN=23
   KALT_SFTP_BENUTZER=uXXXXXX-sub1
   KALT_SFTP_SCHLUESSEL=/run/secrets/initiative/storagebox_key   # Pfad im Container
   KALT_SFTP_PFAD=initiative            # relativ zum Basisverzeichnis des Unterkontos
   KALT_SFTP_FINGERABDRUCK=SHA256:abc123…
   KALT_HOSTING="Die Kaltablage ist eine Storage Box der Hetzner Online GmbH, Industriestr. 25, 91710 Gunzenhausen, in einem Rechenzentrum in <Land>. Der Anbieter ist Auftragsverarbeiter nach Art. 28 DSGVO."
   ```

8. **Neu starten:** `docker compose up -d api`.
9. **Prüfen:** In der App Verwaltung → „Kalte Ablage (Storage Box)“ →
   **Box prüfen (64 MiB)**. Schlägt schon das Schreiben fehl, nennt der Schritt
   die Ursache: Schlüsseldatei nicht lesbar (Mount/Besitz/Rechte),
   Schlüssel unbrauchbar (`.pub` statt privatem Schlüssel, Passphrase),
   Schlüssel nicht angenommen (`authorized_keys`), Host-Schlüssel passt nicht
   zum Fingerabdruck.

> **Nicht ins Dateisystem einhängen.** Es ist verlockend, die Box mit `sshfs`
> oder `davfs2` zu mounten und `LOCAL_STORAGE_DIR` daraufzuzeigen. Das geht bis
> zur ersten Netzstörung: Ein hängender Mount blockiert jeden Zugriff auf das
> Verzeichnis, und der API-Container friert samt aller Anfragen ein – auch
> derer, die mit Medien nichts zu tun haben. Der Dienst spricht deshalb SFTP
> direkt, mit Zeitschranken und begrenzter Zahl gleichzeitiger Verbindungen.

#### Erst einmal trocken üben

`KALT_TREIBER=lokal` legt die kalte Ablage in ein zweites Verzeichnis. Der
ganze Weg – auswählen, hinüberschreiben, nachmessen, umschreiben, löschen,
von drüben ausliefern – läuft dabei genauso ab wie über SFTP, nur schneller.
Gut, um zu sehen, was der Dienst tut, bevor man ihn auf eine echte Box
loslässt:

```bash
KALT_TREIBER=lokal
KALT_LOKAL_DIR=/data/kalt
KALT_GRENZE_GB=1        # klein setzen, damit ueberhaupt etwas wandert
```

#### Woran man sieht, dass es läuft

Im Protokoll des API-Containers:

```
Auslagerung bewegt=7 gigabyte=2.31 gescheitert=0
```

In der Datenbank:

```sql
select ablage, count(*), pg_size_pretty(sum(size)) from attachments group by 1;
```

`lokal` ist auf dem Server, `fern` auf der Box, `wandert` gerade unterwegs.
Bleibt etwas dauerhaft auf `wandert` stehen, ist ein Umzug abgebrochen – die
Datei ist weiterhin erreichbar, sie belegt nur doppelt Platz.

#### Grosse Dateien (mehrere GB): wann wo was liegt

Uploads in Stücken gehen bis `UPLOAD_MAX_BYTES` (4 GiB). Für solche Dateien
gelten diese Regeln:

| Wann                                                               | Was passiert                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Während des Hochladens                                             | Die Stücke landen in einer Teildatei in `UPLOAD_TEILE_DIR` – **immer auf der warmen Platte**, in voller Grösse.                                                                                                                                                                                                                       |
| Abschluss                                                          | `rename` in die warme Ablage (kostet keinen Platz, dauert keine Sekunde). Nie direkt auf die Box: Die Abschlussanfrage dauerte sonst Minuten.                                                                                                                                                                                         |
| Platte reicht (Reserve + alle offenen Uploads)                     | Upload wird angenommen.                                                                                                                                                                                                                                                                                                               |
| Platte knapp, Box da                                               | Upload wird angenommen, **wenn** warm liegende fertige Anhänge zusammen gross genug sind, um Platz zu schaffen und die Box (falls sie `statvfs` meldet) genug frei hat. Der Auslagerungsdienst wird sofort geweckt – ohne die Klassen zu übergehen: erst `niedrig`, dann `normal`, zuletzt `hoch`, innerhalb der Klasse nach Gewicht. |
| Platte knapp, Box nicht erreichbar / zu klein / nichts auszulagern | `507` mit Begründung, welche der beiden Seiten nicht reicht.                                                                                                                                                                                                                                                                          |
| Platte läuft während des Hochladens voll                           | Das Stück wird mit `507` abgelehnt, der Dienst angestossen; der Client setzt später fort.                                                                                                                                                                                                                                             |

**Zweite Schwelle:** Neben `KALT_GRENZE_GB` (Summe der Anhänge) prüft der
Dienst bei jedem Durchgang den _freien Platz_: `Reserve + noch ausstehende
Upload-Bytes + 8 GiB`. Liegt der freie Platz darunter, wird so viel
ausgelagert, wie fehlt – auch wenn die Anhänge unter der Grenze liegen. (Auf
256 GB bleiben bei 100 GB Grenze 156 GB für Datenbank, Sicherungen und die
Teildateien paralleler Uploads; vier, fünf 4-GiB-Uploads gleichzeitig plus
Datenbank können das ausfüllen, ohne dass die Anhänge je 100 GB erreichen.)

**Umzug einer grossen Datei:**

- Wird im Strom von der Platte geschickt, ohne zweite lokale Kopie und ohne
  die Datei im Arbeitsspeicher. (Nur eine _Objektspeicher_-Warmablage nimmt den
  Weg über den Arbeitsspeicher und verweigert dort Dateien über 512 MiB.)
- Auf der Box entsteht zuerst `<Schlüssel>.teil`; erst wenn die Grösse drüben
  stimmt, wird zu `<Schlüssel>` umbenannt. Unter dem richtigen Namen liegt nie
  eine halbe Datei.
- Reisst die Verbindung, bleibt das `.teil` stehen. Der nächste Versuch
  vergleicht dessen Anfang und Ende mit der Quelle und **schreibt dort weiter**
  (ab der letzten vollen MiB davor); passt es nicht, wird von vorn geschrieben.
  Die lokale Fassung wird erst nach dem Nachmessen und Umschreiben gelöscht.
- Zwei Fehlschläge in Folge an der Box brechen den Durchgang ab; der Dienst
  ruht dann 1, 2, 4 … bis 60 Minuten. Nichts geht verloren, die Dateien liegen
  weiter warm.
- Wird die Nachricht mitten im Umzug gelöscht, entfernt der Dienst die ferne
  Fassung selbst; `.teil`-Reste älter als 3 Tage räumt er täglich weg.
- Bei eingeschaltetem `MEDIA_KEY` wird der _Geheimtext_ übertragen und
  nachgemessen (er ist etwas grösser als die Klartext-Grösse in der
  Datenbank).

**Lesen von der Box:** Ein Video-Spulen (`Range`) springt per SFTP-Seek an die
Stelle – es wird nicht von vorn gelesen. Der Server hält dafür einen kleinen
**Verbindungsvorrat** zur Box: 1 Bulk-Verbindung (Umzug, Löschen, Aufräumen) und
2 Lese-Verbindungen (Videostrom), zusammen 3 – weit unter den 10 gleichzeitigen
Verbindungen, die eine Storage Box standardmässig erlaubt (`KALT_SFTP_BULK_VERBINDUNGEN`,
`KALT_SFTP_LESE_VERBINDUNGEN`; höchstens 8 zusammen). Ein Zuschauer, der
vorspult, wartet so nicht hinter dem Hinüberschreiben eines 4-GiB-Videos
(gemessen im Test mit Attrappen-Server: 48 ms gegen 4,9 s auf einer geteilten
Verbindung). Je Lese-Verbindung gibt es 8 Lese-Plätze (16 bei Vorgabe), solange
der Strom offen ist, getrennt von 2 Schreib-Plätzen je Bulk-Verbindung. Eine
tote Verbindung wird einzeln neu aufgebaut, die Zustände stehen in der
Admin-Probe, und beim Beenden werden alle sauber geschlossen. Miniaturen und
Poster von Videos liegen warm bzw. in der Datenbank.

**Rückholung häufiger Dateien.** Wer eine ferne Datei oft liest, hat gezeigt,
dass sie warm gehört. Der Auslagerungsdienst holt sie dann im Strom zurück
(nachmessen, erst danach `ablage = 'lokal'`, erst danach die ferne Fassung
löschen), wenn _alle_ Bedingungen stimmen:

- in den letzten `KALT_RUECKHOLEN_TAGE` Tagen (14) mindestens
  `KALT_RUECKHOLEN_ZUGRIFFE` (5) **Zugriffe** – ein Zugriff ist ein Ansehen
  (Anfragen innerhalb von 10 Minuten zählen als einer), nicht jede
  Bereichsanfrage; geschrieben wird gebündelt einmal je Minute in
  `anhang_lesen` (eine Zeile je Datei und Tag), nie in der Anfrage selbst;
- Klassen: `niedrig` wird nie zurückgeholt, `hoch` schon bei der Hälfte der
  Zugriffe (mind. 2) und zuerst;
- frühestens 7 Tage nach dem Auslagern, und nach der Rückholung mindestens 14
  Tage kein erneutes Auslagern (`attachments.zurueckgeholt_at`) – kein Ping-Pong,
  auch nicht für `niedrig`;
- Platz: warme Belegung danach mindestens 10 GiB unter `KALT_GRENZE_GB`, und die
  Platte hat danach noch Reserve + offene Uploads + Notfallpuffer frei;
- höchstens 3 Dateien / 4 GiB je Durchgang, nie bei knapper Platte (das
  Auslagern hat Vorrang und bricht eine laufende Rückholung ab), mit Backoff
  (5 Min, verdoppelnd, bis 1 Tag je Datei; 15 Min Ruhe, wenn die Box selbst
  Ärger macht).

**Probe auf der echten Box.** Zwei Wege, derselbe Endpunkt:

- **In der App:** Verwaltung (Profil → Einstellungen → Verwaltung, nach dem
  Aufschliessen mit `ADMIN_PASSWORD`) → Abschnitt „Kalte Ablage (Storage Box)“ →
  **Box prüfen (64 MiB)**. Die Anzeige nennt je Schritt Zeit und MB/s und die
  Befunde.
- **Per `curl`** – der Admin-Endpunkt läuft auf dem **Server** (die Box wird von
  dort angesprochen, nicht vom Browser) und braucht das Bearer-Token eines
  Kontos mit Verwaltungsrechten. Das Token ist das `accessToken` aus der
  Anmeldung; Verwaltungsrechte bekommt ein Konto, indem es sich einmal mit
  `ADMIN_PASSWORD` aufschliesst (`POST /admin/unlock`, in der App: Einstellungen →
  Verwaltung):

  ```bash
  API=https://initiative.example.de/api/v1
  TOKEN=$(curl -s $API/auth/login -H 'content-type: application/json' \
    -d '{"username":"du","password":"…"}' | jq -r .accessToken)
  curl -s -X POST $API/admin/unlock -H "authorization: Bearer $TOKEN" \
    -H 'content-type: application/json' -d '{"password":"<ADMIN_PASSWORD>"}'
  curl -s "$API/admin/storage-check/kalt?mib=64" -H "authorization: Bearer $TOKEN" | jq .
  ```

`GET /api/v1/admin/storage-check/kalt?mib=64` schreibt eine Datei von 64 MiB
(höchstens 512) mehrteilig auf die Box, misst nach, liest Bereiche aus Anfang,
Mitte und Ende, liest alles, löscht sie – und nennt die Übertragungsrate und
den Zustand der SSH-Verbindungen. Ohne die Platte zu füllen: die Probedatei
liegt kurz im Teile-Verzeichnis und wird sofort wieder entfernt. **Einmal nach
dem Einrichten ausführen.**

**Konsistenz Datenbank ↔ Box.** `GET /api/v1/admin/storage-check/konsistenz`
(Knopf „Konsistenz prüfen“) vergleicht alle Anhangszeilen mit `ablage = 'fern'`
mit den Objekten auf der Box: **fehlend**, **falsche Grösse** (mit `MEDIA_KEY`
wird die Länge des Geheimtexts erwartet), **verwaist** (drüben ohne Zeile),
**Reste eines Umzugs**, **Teilreste** – und liest `?stichprobe=3` zufällige
Dateien (je höchstens `?maxMib=256`) ganz, um ihre SHA-256 gegen
`attachments.sha256` zu halten. Sonst werden nur Verzeichnisse gelesen, keine
Dateien: Zehntausende Objekte brauchen Minuten, nicht Stunden. Einmal im Monat
und nach jedem Zurückspielen einer Sicherung ausführen.

#### Sicherung und Wiederherstellung

`backup.sh` sichert die _warme_ Ablage und die Datenbank. Was `fern` ist, liegt
**nur auf der Box**. Deshalb zwei Schichten:

1. **Hetzner-Snapshots der Storage Box einschalten** (Konsole → Storage Box →
   Snapshots; automatische Snapshots mit Aufbewahrung, z. B. täglich/30 Tage). Das
   ist die Empfehlung und kostet keine Konfiguration im Server.
2. **Optional eine zweite Kopie** (`deploy/vps/kalt-sicherung.sh`, von `backup.sh
--auswaerts` bzw. `--kalt` gerufen), falls auch die Box samt Snapshots
   verloren gehen darf: `KALT_SICHERUNG_ZIEL` = ein Verzeichnis (zweite Platte)
   oder `benutzer@host:pfad` (zweite Storage Box). Inkrementell (nur was fehlt
   oder eine andere Grösse hat), `rsync`/`ssh`/`sftp`; was in der Quelle fehlt,
   bleibt noch `KALT_SICHERUNG_AUFBEWAHREN_TAGE` (30) Tage im Ziel, mit
   Notbremse (leere Quelle / mehr als ein Fünftel fehlt ⇒ nichts wird
   gelöscht); danach Grössenvergleich beider Seiten und SHA-256-Stichprobe.
   Fehler sind laut: Exit-Code ungleich 0, kein Healthcheck-Ping. Bei Zielen auf
   einem anderen Host läuft jede Datei über das Zwischenverzeichnis
   `KALT_SICHERUNG_ZWISCHEN` (Platz für die grösste Datei, 4 GiB). Mit
   `MEDIA_KEY` ist die Kopie Geheimtext und ohne den Schlüssel wertlos.

**Was zu einer Wiederherstellung gehört – die Checkliste.** Alles Folgende
muss _getrennt vom Server_ aufbewahrt sein (Passwortprogramm, nicht im
Repository):

- [ ] **`MEDIA_KEY`** (aus der `.env`). Ohne ihn sind alle Dateien auf Platte
      _und_ Box unlesbar – er liegt nur in der verschlüsselten restic-Sicherung.
- [ ] **`JWT_SECRET`** und der Rest der `.env` (sonst melden sich alle neu an).
- [ ] **Die `KALT_*`-Einstellungen**: `KALT_TREIBER`, `KALT_SFTP_WIRT`,
      `_HAFEN`, `_BENUTZER`, **`KALT_SFTP_PFAD`** (genau derselbe, sonst findet
      der neue Server die Dateien nicht), `KALT_SFTP_FINGERABDRUCK`.
- [ ] **Die SSH-Schlüsseldatei** (`KALT_SFTP_SCHLUESSEL`) – und der öffentliche
      Teil muss weiter in der Box hinterlegt sein.
- [ ] **Der Datenbank-Abzug** (`db-*.dump.age` bzw. aus restic) samt dem privaten
      age-Schlüssel (`BACKUP_PUBKEY` gehört dazu), und das Upload-Verzeichnis
      (restic/Sicherung der warmen Ablage).

Wer `sicherung-einrichten.sh` benutzt, braucht nur das restic-Passwort: `.env`,
Schlüsseldatei, Abzug und Uploads liegen gemeinsam verschlüsselt auf der Box.

```bash
restic -r sftp://BENUTZER@WIRT:23/sicherung snapshots
restic -r sftp://BENUTZER@WIRT:23/sicherung restore latest --target /wiederher
```

(Mit dem Passwort der Box; der SSH-Schlüssel liegt ja in der Sicherung.)

**Reihenfolge der Wiederherstellung:**

1. Neuen Server aufsetzen (Docker, Compose-Dateien, `.env` aus der Sicherung
   mit _unverändertem_ `MEDIA_KEY`, `JWT_SECRET`, `KALT_*`; Schlüsseldatei an
   den Pfad legen, `chmod 600`).
2. **Datenbank zuerst:** Abzug mit dem age-Schlüssel entschlüsseln und mit
   `pg_restore` einspielen. Die Zeilen sagen, wo jede Datei liegt (`lokal`/`fern`).
3. **Warme Ablage:** Upload-Verzeichnis zurückspielen (restic restore).
4. **Kalte Ablage prüfen, nicht kopieren:** API starten, dann
   `/admin/storage-check/kalt` (geht die Box?) und `/admin/storage-check/konsistenz`
   (fehlt etwas?). Fehlende ferne Dateien aus Snapshot/zweiter Kopie zurück an
   denselben Pfad unter `KALT_SFTP_PFAD` legen und die Konsistenz wiederholen.
5. Erst dann die Domain umschalten. Den Auslagerungsdienst nicht vorher
   stoppen – er schreibt nichts Neues, solange die Platte unter der Schwelle ist.

**Die Wiederherstellung üben.** Eine Sicherung, die nie zurückgespielt wurde,
ist eine Behauptung. Einmal im Quartal auf einem Wegwerf-Server: Abzug
einspielen, mit der Kopie der `.env` starten, `konsistenz` ausführen, ein Video
von der Box abspielen. Ein Konsistenzcheck ohne Befund _und_ ein spielendes Video
sind der Beleg; ein Dump, der sich nicht einspielen lässt, ist es nicht.

---

## c) Backend

### Docker Compose auf eigenem Server

Die mitgelieferte `docker-compose.yml` startet Postgres, die API und die fertig
gebaute PWA hinter Caddy – alles unter **einer** Domain, `/api` und `/ws` gehen
an die API. Dadurch entfallen CORS und `VITE_API_URL`.

```bash
git clone https://github.com/compufan/Initiative.git
cd Initiative
cp .env.example .env
```

Zwei Zufallswerte erzeugen – diese Schritte laufen direkt auf dem Server
(typischerweise Linux), auf dem auch `docker compose` steht:

```bash
openssl rand -base64 24    # → POSTGRES_PASSWORD
openssl rand -base64 48    # → JWT_SECRET
```

> Bereitest du die `.env` stattdessen von einem Windows-Rechner aus vor: in
> PowerShell erzeugt `-join ((48..57) + (65..90) + (97..122) | Get-Random -Count 32 | ForEach-Object { [char]$_ })`
> denselben Zweck ohne `openssl`.

… und in die `.env` eintragen (eine `.env` kennt keine Befehlsersetzung, die
Werte müssen ausgeschrieben dastehen):

```ini
POSTGRES_PASSWORD=…
JWT_SECRET=…
PUBLIC_APP_URL=https://initiative.example.com
PUBLIC_API_URL=https://initiative.example.com
# Leer lassen: unter einer Domain gibt es keine Cross-Origin-Anfragen.
CORS_ORIGINS=
WEB_PORT=8080
VITE_API_URL=
# Genau ein API-Prozess – dann ist der Bus im Speicher die robustere Wahl.
REALTIME_BUS=memory
# Ohne diese drei melden sich /impressum und /datenschutz als unvollständig.
OPERATOR_NAME=…
OPERATOR_EMAIL=…
OPERATOR_ADDRESS=…
# Mindestens 8 Zeichen, sonst bleibt die Verwaltung stumm aus.
ADMIN_PASSWORD=…
```

`VITE_API_URL` bleibt **leer** – PWA und API liegen hier unter einer Domain.
`CORS_ORIGINS` ebenso, und niemals `*`: Das schaltet `allow_credentials` ab.
`REALTIME_BUS` schreibt sich genau so; die Prüfung ist buchstabengetreu, und
`Memory` landet bei Postgres.

```bash
docker compose up -d --build
docker compose logs -f api
curl http://localhost:8080/healthz
```

**Was `/healthz` öffentlich zeigt.** Ohne Anmeldung nur `{ status, version }`
– `status` ist `ok` oder `degraded`, danach richten sich Docker und die
Deploy-Abläufe, und `version` zeigt die App unter „Über“. Den ganzen Befund
(`error` mit dem Grund, `database`, `startupProblem`, `storage`, `bus`,
`busConnected`, `push`, `connections`) sieht, wer als Admin angemeldet ist
(`Authorization: Bearer …`), oder jeder, wenn `HEALTH_DETAILS=1` gesetzt ist.
Früher stand dort öffentlich der rohe Fehlertext der Datenbank. Den Grund für
`degraded` schreibt die API außerdem immer ins Protokoll – die Deploy-Abläufe
melden ohne den Schalter nur noch „kein Grund genannt“.

Davor gehört ein Reverse Proxy mit echtem Zertifikat, z. B. Caddy:

```caddyfile
initiative.example.com {
  reverse_proxy 127.0.0.1:8080
}
```

Caddy holt das Let's-Encrypt-Zertifikat selbst und reicht WebSocket-Upgrades
ohne Zusatzkonfiguration durch. Für grosse Dateien braucht es nichts weiter:
Uploads gehen in Stücken zu 8 MiB, und Caddy kennt von sich aus weder eine
Grenze für den Anfragekörper noch eine Frist für lange Downloads.

Nach jedem `git pull`:

```bash
docker compose up -d --build
```

Backup nicht vergessen – und zwar **beides**:

```bash
docker compose exec -T postgres pg_dump -U initiative initiative | gzip > db-$(date +%F).sql.gz
docker run --rm -v initiative_uploads:/quelle -v "$PWD":/ziel alpine \
  tar czf /ziel/uploads-$(date +%F).tar.gz -C /quelle .
```

Ein Dump allein rettet die Texte und verliert die Fotos: Bilder liegen nicht in
der Datenbank. Der Volume-Name setzt sich aus dem Verzeichnisnamen und `uploads`
zusammen – `docker volume ls` nennt den, der hier gilt. `deploy/vps/backup.sh` nimmt beides und läuft dort stündlich per
systemd-Timer.

> **Für den Dauerbetrieb gehört nicht diese Compose-Datei auf den Server,
> sondern die aus `deploy/vps/`.** Sie baut nichts, sondern holt fertige
> Abbilder aus der Registry – ein Rust-Release-Build braucht mehrere Gigabyte
> Arbeitsspeicher und Minuten an Rechenzeit. Auf einer Maschine, auf der
> gleichzeitig Postgres und die laufende App liegen, ist das kein Bauvorgang,
> sondern ein Ausfall. Veröffentlicht wird dann mit `./deploy.sh <git-sha>`,
> zurückgerollt mit derselben Zeile und der Kennung von gestern.

### Gehostete Anbieter

Die Konfigurationsdatei dafür liegt weiterhin im Repository
(`apps/api/koyeb.yaml`) – das Projekt selbst läuft aber nicht mehr dort. Der
Abschnitt bleibt für den Fall, dass jemand diesen Weg geht oder von ihm
herunter muss.

#### Koyeb (Docker-Deploy)

1. **Create Service → Docker** – oder **GitHub**, dann als Builder **Dockerfile**
   mit **Work directory** `apps/api` und Dockerfile-Pfad `Dockerfile` wählen
   (der Build-Context ist damit `apps/api`, nicht die Repo-Wurzel – die
   Dockerfile-`COPY`-Befehle erwarten genau das).
2. **Instance**: Free/Nano genügt für eine kleine Gruppe.
3. **Ports**: `8080`, Protokoll `HTTP`. Health-Check-Pfad `/healthz`.
4. **Environment variables** – Geheimnisse als _Secret_ anlegen:

   ```
   NODE_ENV=production
   HOST=0.0.0.0
   PORT=8080
   DATABASE_URL=<secret>
   JWT_SECRET=<secret>
   PUBLIC_APP_URL=https://initiative.example.com
   PUBLIC_API_URL=https://initiative-api-<org>.koyeb.app
   CORS_ORIGINS=https://initiative.example.com
   STORAGE_DRIVER=r2
   S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
   S3_BUCKET=initiative-media
   S3_ACCESS_KEY_ID=<secret>
   S3_SECRET_ACCESS_KEY=<secret>
   VAPID_PUBLIC_KEY=<secret>
   VAPID_PRIVATE_KEY=<secret>
   REALTIME_BUS=postgres
   ```

5. **Deploy**, dann `https://…koyeb.app/healthz` aufrufen.

Alternativ das fertige Image bauen und schieben – als Build-Context
`apps/api` angeben (nicht die Repo-Wurzel), das `-f` kann dann entfallen, weil
`Dockerfile` dort direkt gefunden wird:

```bash
docker build -t ghcr.io/<user>/initiative-api:latest apps/api
docker push ghcr.io/<user>/initiative-api:latest
```

---

## d) Frontend

### Im Compose-Stapel (empfohlen)

Nichts Zusätzliches zu tun: `apps/web/Dockerfile` baut die PWA und legt sie in
ein Caddy-Abbild, das sie statisch ausliefert und `/api`, `/ws`, `/healthz`,
`/readyz`, `/datenschutz` und `/impressum` an die API weiterreicht. Dort stehen
auch die Sicherheits- und Cache-Kopfzeilen (`apps/web/Caddyfile`).

`VITE_API_URL` bleibt dabei **leer** – alle Anfragen sind relativ, und der
WebSocket folgt der Domain von allein.

> **Für TLS gehört ein zweiter Caddy davor**, der nie neu gebaut wird
> (`deploy/vps/Caddyfile`). Der naheliegende Weg – im Web-Abbild die Domain
> eintragen und 443 veröffentlichen – ist eine Falle: Der Container wird bei
> jeder Frontend-Änderung ersetzt und verliert dabei seinen ACME-Zustand.
> Let's Encrypt erlaubt fünf gleiche Zertifikate pro Woche; wer mehrmals
> täglich veröffentlicht, steht nach zwei Tagen ohne gültiges Zertifikat da,
> und zwar für eine Woche.

### Gehostete Anbieter

Auch hier gilt: funktioniert, ist aber nicht der Weg, den dieses Projekt geht.
Wer die PWA getrennt hostet, braucht `VITE_API_URL` beim Bauen und die PWA-URL
in `CORS_ORIGINS`.

#### Vercel

1. **Add New → Project**, Repository auswählen.
2. Einstellungen:

   | Feld               | Wert           |
   | ------------------ | -------------- |
   | Framework Preset   | Vite           |
   | **Root Directory** | `apps/web`     |
   | Install Command    | `pnpm install` |
   | **Build Command**  | `pnpm build`   |
   | Output Directory   | `dist`         |

   Die PWA importiert `packages/shared` als `workspace:*`. Einen Schalter
   dafür gibt es nicht mehr: Vercel erkennt den pnpm-Workspace selbst an der
   `pnpm-lock.yaml` in der Repo-Wurzel und installiert von dort, auch wenn das
   Root Directory auf `apps/web` steht. Die frühere Option „Include source
   files outside of the Root Directory" existiert nicht mehr und wird auch
   nicht gebraucht.

3. **Environment Variables** (für Production _und_ Preview):

   ```
   VITE_API_URL=https://api.example.org
   ```

4. Nichts weiter zu tun: `apps/web/vercel.json` liegt bereits im Repository und
   regelt Rewrites (Deep Links wie `/chats/<id>` landen nicht im 404), die
   Cache-Header und `Permissions-Policy` für Kamera und Mikrofon.

5. Deployen, eigene Domain verbinden, danach in der API
   `PUBLIC_APP_URL` und `CORS_ORIGINS` auf genau diese Domain setzen.

#### Cloudflare Pages

1. **Workers & Pages → Create → Pages → Connect to Git**.
2. Build-Einstellungen:

   | Feld                   | Wert                                                  |
   | ---------------------- | ----------------------------------------------------- |
   | Framework preset       | None                                                  |
   | Build command          | `pnpm install && pnpm --filter @initiative/web build` |
   | Build output directory | `apps/web/dist`                                       |
   | Root directory         | _(leer – Repo-Wurzel)_                                |

3. **Environment variables**:

   ```
   VITE_API_URL=https://api.example.org
   NODE_VERSION=22
   ```

4. Deep Links sind bereits abgedeckt: `apps/web/public/_redirects` liegt im
   Repository und leitet alles außer `/assets`, `/icons`, `/sw.js` und dem
   Manifest auf `index.html` um. Sicherheits- und Cache-Header stehen in
   `apps/web/public/_headers`.

> Der Service Worker wird mit `registerType: 'prompt'` gebaut: Nach einem Deploy
> sehen Nutzer einen Hinweis „Neue Version verfügbar" und aktualisieren selbst.
> Nichts wird ihnen unter den Fingern weggetauscht.

---

## e) Web Push

**Ohne Handarbeit:** Ist nichts gesetzt, erzeugt die API beim ersten Start ein
P-256-Paar und speichert es in der Datenbank (Tabelle `vapid_schluessel`,
Migration 0030). Es überlebt Neustarts und gilt für alle Instanzen. Damit ist
Push sofort an; die Schritte unten sind nur nötig, wenn das Paar ausserhalb der
Datenbank liegen soll (etwa um es getrennt zu sichern). Die Umgebung hat immer
Vorrang. **Achtung beim Wechsel:** Wer ein bisher automatisch erzeugtes Paar
durch eines aus der Umgebung ersetzt, macht alle bestehenden Abos ungültig –
dann das gespeicherte übernehmen:
`select public_key, private_key from vapid_schluessel;`

### 1. Schlüsselpaar erzeugen (optional)

```bash
pnpm keys:vapid
```

Ausgabe:

```
VAPID_PUBLIC_KEY=BEl…
VAPID_PRIVATE_KEY=k9…
```

Das Paar gilt dauerhaft. Wird es getauscht, sind **alle** bestehenden
Abonnements ungültig und jedes Gerät muss Benachrichtigungen neu erlauben.

### 2. Setzen

Wieder als eine einzige Zeile, egal ob in PowerShell (Windows) oder Terminal
(macOS/Linux):

```bash
cd /opt/initiative
setze VAPID_PUBLIC_KEY "BEl…"
setze VAPID_PRIVATE_KEY "k9…"
setze VAPID_SUBJECT "mailto:du@example.com"
docker compose up -d --force-recreate api
```

Die PWA holt den öffentlichen Schlüssel zur Laufzeit über
`GET /api/v1/push/public-key` – ein Neubau des Frontends ist nicht nötig. Ist
kein Paar zu bekommen (Datenbank nicht erreichbar), meldet der Endpunkt
`enabled: false`, und die App sagt beim Einschalten genau das. Gehören die
beiden Schlüssel aus der Umgebung nicht zusammen, steht das beim Start als
Fehler im Log, und es gilt das Paar aus der Datenbank. Antwortet ein
Push-Dienst mit einem Fehler (etwa Apple mit `403 BadJwtToken`), steht er mit
Grund als Warnung im Log.

### 3. Testen

In der App: **Profil → Einstellungen → Benachrichtigungen** einschalten, dann
im Terminal (unter Windows-PowerShell explizit `curl.exe`, sonst greift der
`curl`-Alias von PowerShell und die Optionen unten funktionieren nicht):

```bash
curl.exe -X POST https://example.org/api/v1/push/test -H "authorization: Bearer <access-token>"
# → { "delivered": 1 }
```

### iOS-Besonderheit

Auf iPhone und iPad gilt:

- Web Push funktioniert erst ab **iOS 16.4**.
- Die App muss **über Safari zum Home-Bildschirm hinzugefügt** sein. Im Browser
  selbst gibt es keine Push-API – Chrome und Firefox auf iOS ebenso wenig.
- Die Berechtigung darf nur nach einer echten Nutzeraktion angefragt werden;
  die App macht das über den Schalter in den Einstellungen.
- Die Seite muss über **https** ausgeliefert werden.

Ist die App noch nicht installiert, zeigt die Oberfläche statt des Schalters die
Anleitung „Zum Home-Bildschirm hinzufügen".

Android/Chrome braucht keine Installation, nur https und die erteilte
Berechtigung.

---

## Anrufe: coturn (TURN-Server)

1:1-Anrufe gehen per WebRTC von Gerät zu Gerät. Finden die beiden keinen
direkten Weg (NAT, Mobilfunk, Firmen-WLAN), leitet ein **TURN-Server** Ton und
Bild weiter. Er steht als Dienst `coturn` im Profil `anrufe` in
`deploy/vps/docker-compose.yml` und wird **nur über die `.env`** eingeschaltet
– keine Datei zu bearbeiten. Die Medien sind per DTLS-SRTP Ende-zu-Ende
verschlüsselt; coturn sieht nur verschlüsselte Pakete.

**Ports** (Vorgabe; `network_mode: host`, also direkt am Server):

| Port        | Protokoll | Wofür                  |
| ----------- | --------- | ---------------------- |
| 3478        | UDP + TCP | STUN/TURN              |
| 49160–49200 | UDP       | weitergeleitete Medien |

Kein `turns:` (TLS auf 5349): coturn lädt erneuerte Zertifikate nicht von
selbst, und Caddys Zertifikatspfad hängt von Domain und Aussteller ab. TURN
über UDP/TCP 3478 reicht fast immer; nur sehr strenge Firmennetze, die
ausser 443 alles sperren, bleiben aussen vor.

**Einschalten** – im Terminal auf dem Server:

```bash
cd /opt/initiative
openssl rand -hex 32                      # → TURN_SECRET
curl -4 -s https://ifconfig.co            # → TURN_EXTERNE_IP (öffentliche IPv4)
nano .env
#   COMPOSE_PROFILES=anrufe               (mit Übersetzer: uebersetzen,anrufe)
#   TURN_SECRET=<der Wert von oben>
#   TURN_REALM=example.org                (die eigene Domain)
#   TURN_EXTERNE_IP=203.0.113.10
#   STUN_URLS=stun:example.org:3478
#   TURN_URLS=turn:example.org:3478?transport=udp,turn:example.org:3478?transport=tcp

sudo ufw allow 3478/udp
sudo ufw allow 3478/tcp
sudo ufw allow 49160:49200/udp
sudo ufw status

docker compose pull coturn
docker compose up -d                      # startet coturn, liest die API neu ein
docker compose logs --tail 30 coturn      # „listener opened on …“
```

Fehlt `TURN_SECRET`, `TURN_REALM` oder `TURN_EXTERNE_IP`, beendet sich
coturn mit einer klaren Meldung, statt ohne Geheimnis offen zu laufen. Hat
der Anbieter eine eigene Firewall (Hetzner Cloud Firewall o. Ä.), dort
dieselben Ports freigeben. Der Portbereich lässt sich mit
`TURN_PORT_MIN`/`TURN_PORT_MAX` ändern (41 Ports tragen rund 20 gleichzeitige
Gespräche über TURN); dann die ufw-Regel anpassen.

Eingebaute Schranken: kein Weiterleiten in private oder lokale Netze
(`denied-peer-ip` für 10/8, 172.16/12, 192.168/16, 127/8, 100.64/10,
169.254/16, fc00::/7, fe80::/10 u. a.) – sonst würde der TURN-Server zum
Tunnel ins eigene Netz; höchstens 12 Sitzungen je Zugang und 200 insgesamt;
Zugangsdaten nur auf Zeit (`use-auth-secret`, 4 Stunden, ausgestellt von
`GET /api/v1/anrufe/ice`).

**Ausschalten:** `anrufe` aus `COMPOSE_PROFILES`, dann
`docker compose up -d --remove-orphans`; die ufw-Regeln mit
`sudo ufw delete allow 3478/udp` usw. entfernen.

**Prüfen:** `curl -H "Authorization: Bearer …" https://…/api/v1/anrufe/ice`
liefert `iceServers` mit `username` (`Ablauf:Kennung`) und `credential`. Mit
diesen Werten zeigt die „Trickle ICE“-Seite von WebRTC (samples) einen
`relay`-Kandidaten, wenn coturn erreichbar ist.

**Grenzen, ehrlich:**

- **Nur 1:1.** Gruppenanrufe laufen über einen Medienserver, siehe
  [Gruppenanrufe: LiveKit](#gruppenanrufe-livekit-medienserver).
- **iPhone (iOS):** Kein CallKit – eine Web-App kann sich nicht als Telefon
  anmelden. Bei geschlossener App kommt nur die **Mitteilung** „Anruf von …“
  (Web Push, installierte App ab iOS 16.4); erst ein Tipp darauf öffnet die
  App, und klingeln kann sie erst dann. Gesperrter Bildschirm heisst: kein
  Klingelton, nur der Ton der Mitteilung. Im Gespräch lässt sich zwischen
  Hörmuschel und Lautsprecher nicht umschalten (`setSinkId` fehlt in Safari).
- **Android/Chrome:** Die Mitteilung bleibt stehen und vibriert; ein
  dauerhaftes Klingeln wie beim Telefon gibt es auch hier nicht.
- Wechselt das Gerät mitten im Gespräch das Netz (WLAN → Mobilfunk), bricht
  die Verbindung meist ab und muss neu aufgebaut werden.

## Gruppenanrufe: LiveKit (Medienserver)

Ab drei Personen kann nicht mehr jedes Gerät jedem anderen sein Bild
schicken. Dafür steht **LiveKit** (Apache-2.0) als Dienst `livekit` im Profil
`gruppenanrufe` in `deploy/vps/docker-compose.yml`: Jedes Gerät schickt sein
Bild einmal dorthin, LiveKit verteilt es – je Empfänger in der Stufe, die
dessen Netz trägt (Simulcast/SVC, `adaptiveStream`, `dynacast`). Läuft auf
demselben Server, eingeschaltet **nur über die `.env`**. Ohne LiveKit zeigt
die App „noch nicht eingerichtet“; 1:1-Anrufe sind unabhängig davon.

**Ports** (`network_mode: host` wie coturn, also direkt am Server – die
DOCKER-USER-Regeln aus `haerten.sh` greifen hier nicht, es zählt ufw):

| Port | Protokoll | Wofür                                                                                    |
| ---- | --------- | ---------------------------------------------------------------------------------------- |
| 7882 | UDP       | Medien, alle Teilnehmer über einen Port                                                  |
| 7881 | TCP       | Medien über TCP, wenn UDP gesperrt ist                                                   |
| 7880 | TCP       | Signalisierung – **nur** aus den Docker-Netzen (Caddy, `/livekit`), nie aus dem Internet |

Wo selbst TCP 7881 gesperrt ist, nehmen die Geräte den eigenen TURN-Server
(coturn, Profil `anrufe`) – die API gibt dieselben Zugangsdaten wie für
1:1-Anrufe mit. netcup hat von sich aus keine zusätzliche Firewall vor dem
Server; wer dort eine eingerichtet hat, gibt dieselben Ports frei.

**Einschalten** – im Terminal auf dem Server:

```bash
cd /opt/initiative
setze() { if sudo grep -q "^$1=" /opt/initiative/.env; then sudo sed -i "s|^$1=.*|$1=$2|" /opt/initiative/.env; else echo "$1=$2" | sudo tee -a /opt/initiative/.env >/dev/null; fi; }
setze LIVEKIT_API_KEY APIinitiative
setze LIVEKIT_API_SECRET "$(openssl rand -hex 32)"
setze LIVEKIT_URL "wss://$(grep '^DOMAIN=' .env | cut -d= -f2)/livekit"
# Profil anhängen, nicht überschreiben (z. B. uebersetzen,anrufe → uebersetzen,anrufe,gruppenanrufe)
P=$(grep '^COMPOSE_PROFILES=' .env | cut -d= -f2); case ",$P," in *,gruppenanrufe,*) ;; *) setze COMPOSE_PROFILES "${P:+$P,}gruppenanrufe" ;; esac
sudo ufw allow 7881/tcp
sudo ufw allow 7882/udp
sudo ufw allow from 172.16.0.0/12 to any port 7880 proto tcp
# docker-compose.yml und Caddyfile aus deploy/vps übernehmen (Dienst `livekit`, Weg `/livekit`)
cp docker-compose.yml docker-compose.yml.vorher && sudo -v
sudo cp Caddyfile Caddyfile.vorher
curl -fsSL -o docker-compose.yml https://raw.githubusercontent.com/compufan/Initiative/main/deploy/vps/docker-compose.yml
curl -fsSL -o Caddyfile https://raw.githubusercontent.com/compufan/Initiative/main/deploy/vps/Caddyfile
docker compose pull livekit proxy
docker compose up -d
docker compose logs --tail 20 livekit     # „starting LiveKit server … nodeIP: <öffentliche IP>“
```

**Prüfen:** `curl -s https://<DOMAIN>/livekit/` antwortet `OK`; in einer
Gruppe zeigt der Kopf 📞/🎥, ein Tipp startet den Anruf.

**Last** (Richtwerte nach LiveKits Angaben, nicht hier gemessen; 4 vCPU/8 GB): im Leerlauf
30–50 MB, keine Rechenzeit. Zehn Teilnehmer mit Video: rund 0,5–1 vCPU
(LiveKit leitet nur weiter, es kodiert nichts um), 200–400 MB, etwa 15–25
Mbit/s ab Server. `mem_limit`/`cpus` (`LIVEKIT_MEM_LIMIT`, `LIVEKIT_CPUS`)
begrenzen den Dienst.

**Ende-zu-Ende:** In einem verschlüsselten Chat verschlüsseln die Geräte Bild
und Ton zusätzlich selbst (Insertable Streams, Schlüssel aus dem
Epochenschlüssel des Chats) – LiveKit sieht nur Rauschen. Ein Browser ohne
diese Fähigkeit bekommt einen Hinweis statt eines unverschlüsselten Anrufs.

## Übersetzen: Gerät und eigener Server

„Übersetzen“ im Nachrichtenmenü hat zwei Wege. Die App entscheidet je
Nachricht: **Gerät zuerst**, der Server nur für Sprachen, die das Gerät nicht
kann.

### 1. Auf dem Gerät (Vorgabe, nichts einzuschalten)

Der Browser übersetzt selbst mit **Bergamot** – derselben Technik wie Firefox
Translations (Marian NMT als WebAssembly in einem Web Worker). Der Text
verlässt das Gerät nicht.

- **Laufzeit:** `bergamot-translator.js`/`.wasm` (v0.6.0, MPL-2.0) legt
  `apps/web/scripts/prepare-models.mjs` beim Bauen nach `public/models/` –
  feste Adresse, feste sha256. Fehlt sie (kein Netz beim Bauen), gibt es nur
  den Server-Weg.
- **Sprachpakete:** Die Person lädt sie in _Einstellungen → Übersetzen_
  (Liste aller Sprachen mit Grösse, Herunterladen/Entfernen, belegter Platz).
  Ein Paket ist eine Sprache in beide Richtungen über Englisch, je Richtung
  rund 35 MB. Die App fragt dafür **unseren Server**
  (`GET /api/v1/uebersetzen/geraet/datei/{sha256}`); der holt die Datei beim
  ersten Bedarf einmal von Mozillas CDN, prüft sha256 und Grösse gegen den
  festen Katalog (`apps/api/src/modules/uebersetzen/geraet_katalog.json`)
  und legt sie unter `UEBERSETZEN_GERAET_DIR` ab. Mozilla sieht so nur den
  Server, nie die Geräte. Die API braucht dafür Zugang zu
  `firefox-settings-attachments.cdn.mozilla.net`.
- **Sprachen auf dem Gerät** (Katalog vom 20.12.2026, 109 Paare): af, ar, az,
  be, bg, bn, bs, ca, cs, da, de, el, es, et, eu, fa, fi, fr, gl, gu, he, hi,
  hr, hu, id, is, it, kn, lt, lv, ml, mr, ms, nb, nl, pl, pt, ro, ru, sk, sl,
  sq, sr, sv, ta, te, th, tl, tr, ug, uk, ur, vi, zh-Hant in beide
  Richtungen; Japanisch und Chinesisch (vereinfacht) nur als Ziel.
- **Geräte ohne WebAssembly-SIMD oder mit sehr wenig Speicher** übersetzen
  nur über den Server (sofern eingeschaltet); die Einstellungen sagen das.
- **Katalog erneuern** (bewusster Schritt, neue Prüfsummen):
  `node apps/web/scripts/bergamot-katalog.mjs`, Ergebnis committen.

### 2. Auf dem eigenen Server (optional, für seltene Sprachen)

Für Irisch, Esperanto, Koreanisch, Swahili, Kirgisisch, Japanisch und
Chinesisch als Ausgangssprache usw. – oder Geräte, die nicht selbst
übersetzen können. Der Dienst `uebersetzer` (`deploy/uebersetzer/`, Abbild
`ghcr.io/<owner>/initiative-uebersetzer`) ist ein kleines Python-Programm
mit CTranslate2 und den Argos-Translate-Modellen. Er ersetzt LibreTranslate,
das beim Start **alle** Modelle lädt und im Speicher hält.

**Speicherverhalten (gemessen mit ga→en, en→de, de→en):**

- Ein Prozess, mehrere Threads. Im Leerlauf rund **25 MB**.
- Ein Sprachpaar wird erst bei der ersten Anfrage geladen – und nur dieses.
  Fragen zwei Personen gleichzeitig, teilen sie sich das geladene Paar; ein
  anderes Paar wird **zusätzlich** geladen, nicht der ganze Dienst doppelt.
  Je Paar **100–230 MB** (ga→en + en→de zusammen 335 MB).
- Höchstens `UEBERSETZER_MAX_PAARE` (4) bzw. `UEBERSETZER_SPEICHER_MB`
  (1200) gleichzeitig; ist voll, fliegt das am längsten unbenutzte Paar.
- Nach `UEBERSETZER_LEERLAUF_MIN` (15) ohne Nutzung wird ein Paar entladen.
  Nach der ersten Nutzung bleibt eine Grundlast von rund **150 MB**
  (Laufzeitbibliotheken).
- Platte: je Paar 100–160 MB im Volume `uebersetzer-modelle`, geladen erst
  bei Bedarf (oder vorab, siehe unten).

**Einschalten** – im Terminal auf dem Server:

```bash
cd /opt/initiative
nano .env
#   COMPOSE_PROFILES=uebersetzen          (mit coturn: uebersetzen,anrufe)
#   UEBERSETZEN_URL=http://uebersetzer:5000
docker compose pull uebersetzer
docker compose up -d
docker compose ps uebersetzer             # „healthy“ nach etwa 20 s
```

**Sprachen vorab laden** (sonst beim ersten Bedarf, das dauert einige
Sekunden):

```bash
docker compose exec uebersetzer python dienst.py laden ga eo ko
docker compose exec uebersetzer python dienst.py sprachen    # Angebot
```

**Beobachten:**

```bash
docker stats --no-stream $(docker compose ps -q uebersetzer)
docker compose exec uebersetzer python -c "import urllib.request;print(urllib.request.urlopen('http://127.0.0.1:5000/status').read().decode())"
docker compose logs --tail 50 uebersetzer   # „entladen (Leerlauf): …“
```

**Angebot begrenzen:** `UEBERSETZER_SPRACHEN=ga,eo,ko` (Englisch ist immer
dabei) und `docker compose up -d uebersetzer`. Ohne Netz für den Dienst:
`UEBERSETZER_HERUNTERLADEN=aus` und die Pakete vorher laden.

**Ausschalten:** `uebersetzen` aus `COMPOSE_PROFILES` und `UEBERSETZEN_URL`
leeren, dann `docker compose up -d --remove-orphans`.

**Grenzen in der API:** höchstens 5000 Zeichen je Text, 30 neue
Übersetzungen je Konto in zehn Minuten, 20 Sekunden Zeitlimit; Ergebnisse 24
Stunden im Arbeitsspeicher (nicht in der Datenbank). Sprachen, die der Dienst
nicht anbietet, schickt die API gar nicht erst hin (400). Ist er aus oder
startet gerade, antwortet sie mit 503.

**Lizenzen:** Bergamot-Laufzeit und Firefox-Modelle MPL-2.0 (Mozilla,
github.com/mozilla/translations: „The model files are distributed under the
MPL 2.0 license“). CTranslate2 MIT, SentencePiece Apache-2.0, langdetect
Apache-2.0. Die Argos-Modellpakete nennen keine eigene Lizenz (Argos
Translate selbst: MIT/CC0; Trainingsdaten aus OPUS, Namensnennung erbeten);
sie werden nur auf dem Server benutzt, nicht an Geräte weitergegeben. Das
Python-Paket `argostranslate` wird bewusst **nicht** benutzt: Es zieht
stanza/torch und seit 1.10 `minisbd` (AGPL).

## Word, Excel und PowerPoint (Collabora Online)

Der Dienst `office` läuft nur mit dem Profil `office` und
`OFFICE_URL=http://office:9980`. Ohne beides zeigt die App keinen Editor.

- **Aufbau:** Der Browser lädt den Editor von `https://DOMAIN:8443` (eigener
  Port = eigene Herkunft, der Editor kommt nicht an die Anmeldung der App). Der
  Editor holt und speichert Dateien im Netz der Dienste über
  `http://api:8080/api/v1/wopi/…`; von aussen ist dieser Weg gesperrt.
- **Einschalten** (ein Skript, jede Zeile einzeln; noch einmal ausführen schadet
  nicht):

```bash
cd /opt/initiative
sudo curl -fsSL -o office-einrichten.sh https://raw.githubusercontent.com/compufan/Initiative/claude/initiative-pwa-messenger-4b5ms6/deploy/vps/office-einrichten.sh
sudo bash office-einrichten.sh
```

  Es holt `docker-compose.yml` und `Caddyfile` in der Fassung des Repositorys
  (die alten bleiben mit Zeitstempel daneben), öffnet Port 8443/tcp, trägt
  `OFFICE_URL` und das Profil `office` in die `.env` ein, startet den Editor und
  prüft, ob er antwortet. Am Ende steht `FERTIG` oder `ABGEBROCHEN` mit Grund.

- **Arbeitsspeicher (gemessen):** 400–650 MB mit wenigen kleinen Dateien,
  Grenze 1,5 GB (`OFFICE_MEM_LIMIT`). Platte: rund 2 GB.
- **Speichern:** rund 3 Sekunden nach einer Änderung, beim Verlassen sofort.
  Frühere Stände: höchstens 20, im Abstand von mindestens 10 Minuten.
- **Neues Abbild:** Prüfsumme in `docker-compose.yml` ändern und danach mit
  echtem Collabora prüfen, ob das Speichern klappt, wenn am Handy nur jemand
  zusieht (`Oeffnen::nur_lesen` in `modules/office.rs`).
- **Grenze:** Für die freie Fassung (CODE) nennen ältere Quellen 10 Dateien und
  20 Verbindungen zugleich, neuere sagen, die Grenze gebe es nicht mehr.

## Protokolle zusammenfassen (Versuch)

Der Dienst `zusammenfasser` (llama.cpp mit Qwen3.5-4B) läuft nur mit dem Profil
`zusammenfassen` und `ZUSAMMENFASSEN_URL=http://zusammenfasser:8080`. Beide
Werte in die `.env`, danach `docker compose up -d`.

- **Erster Start:** lädt 2,7 GB und prüft die Prüfsumme. Fortschritt:
  `docker compose logs --tail 5 zusammenfasser`.
- **Arbeitsspeicher (gemessen):** beim Rechnen rund 3,6 GB, zwei Minuten danach
  noch rund 300 MB. Bei Engpässen beendet das System zuerst diesen Dienst.
- **Dauer (gemessen, zwei Kerne):** rund 80 Sekunden für 580 Wörter; eine Stunde
  Gespräch dürfte zehn Minuten und mehr brauchen.
- **Güte:** brauchbar als Vorschlag, aber Aufgaben landen manchmal bei der
  falschen Person.

**Ausschalten:** Profil und `ZUSAMMENFASSEN_URL` entfernen, dann
`docker compose up -d --remove-orphans`.

## Inhaltssuche: „Nach Inhalt suchen“

Die Dateisuche hat einen Schalter **„Nach Inhalt suchen“**. Stufe 1 findet
dann auch Text in PDFs und Dokumenten (gescannte Seiten per OCR), sucht nach
Bedeutung („Auto“ findet „Fahrzeugschein“), versteht Art-Wörter („pdf“,
„Fotos“, „Tabelle“), Datumsangaben (wie bisher) und Orte aus den GPS-Daten
von Fotos („Fotos München“). Stufe 2 findet Fotos und Videos nach dem, was zu
sehen ist („grüner Hut“), Text in Fotos und Orte aus Videos; ein Treffer im
Video öffnet es an der passenden Stelle. Stufe 3 findet Gesprochenes in
Audiodateien, Sprachnachrichten und Videos, zeigt den Satz und öffnet die
Aufnahme dort. Stufe 4 findet Personen auf Fotos und in Videos („Anna und Mark
in Riga im Dezember 2025“): markierte immer, wiedererkannte nur, wenn sie
selbst zugestimmt haben. Die Arbeit macht der optionale Dienst
`erschliesser` (`deploy/inhalt/`, Abbild `ghcr.io/<owner>/initiative-inhalt`).
Ohne ihn läuft alles weiter; die Suche findet dann Namen und Datum.

- **Was wann erfasst wird:** neue Uploads sofort, ältere Dateien nachts
  (`INHALT_NACHT`). Dateien auf der Storage Box werden dafür einmal gestreamt
  gelesen (gedrosselt, nicht zurückgeholt); neue Dateien wandern erst auf die
  Box, wenn ihr Inhalt erfasst ist (höchstens 7 Tage, bei voller Platte sofort).
- **Was der Server nie erfasst:** verschlüsselte Dateien (das tun Geräte, siehe
  [unten](#verschlüsselte-dateien-geräte-erfassen-selbst)), Tresordateien, alles „von der Kontextsuche ausgenommene“ –
  schon Erfasstes wird dann gelöscht.
- **Wo es liegt:** im Schema der Instanz (`inhalt_auftraege`, `inhalt_stuecke`,
  `inhalt_orte`, Migrationen 0117, 0119 und 0121; Gesichter siehe unten).
  Vektoren sucht die API im eigenen
  Speicher (100 000 Textstücke rund 40 MB, 100 000 Videobilder rund
  80 MB und ~40 ms je Suche, 10 000 Fotos mit ihren Ausschnitten ebenso viel); Postgres bleibt das Alpine-Abbild.
- **Texterkennung (OCR):** PP-OCRv6 small aus PaddleOCR (Zeilen finden +
  lesen, 50 Sprachen, Umlaute und ß) als ONNX; bringt es auf einer Seite
  kaum Text oder ist es unsicher, liest zusätzlich Tesseract (deu+eng), das
  längere Ergebnis zählt. Gemessen auf einem Kern (`INHALT_THREADS=1`): rund
  5 s je A4-Seite (200 dpi, ~50 Zeilen), dichte Seiten bis ~9 s. Fotos
  prüft er erst im Kleinen (~0,2 s) und liest nur, wo Schrift ist.
- **Quer und kopfüber:** Stehen die Zeilen senkrecht, dreht der Dienst das Bild,
  liest nötigenfalls beide Richtungen und Unsicheres ein zweites Mal kleiner
  (960 statt 1600 Punkte, grosse Schrift liest er so besser). `lesart` in
  `/status` steigt, wenn die API Älteres deshalb noch einmal vorlegen soll.
- **Lesefehler:** In Text aus Fotos und Scans gilt ein Wort ab sechs Buchstaben
  auch mit bis zu einem Viertel falscher Buchstaben als gefunden
  (`services/inhalt/lesefehler.rs`, braucht pg_trgm). Getipptes nur genau.
- **Handschrift:** Zeilen, bei denen PP-OCR unsicher ist (< 0,97), liest
  zusätzlich TrOCR small für deutsche Handschrift (246 MB, `handschrift.py`).
  Gemessen: nachgestellte Notizseite 91 % statt 38 % der Wörter (die Proben
  stammen aus der Trainingssammlung, Fremdes wird schlechter; Englisch rund
  30–45 %), rund 0,7 s je Zeile auf einem Kern. Es erfindet auf Schildern
  Wörter, deshalb zählt sein Text nur, wenn er zu dem von PP-OCR passt oder
  lang und sehr sicher ist: In 75 Alltagsfotos änderte sich eine Zeile. Ältere
  Fotos, PDF und Office-Dateien kommen nachts von selbst noch einmal dran. Braucht ~510 MB
  Arbeitsspeicher, nacheinander mit den anderen. Aus: `INHALT_HANDSCHRIFT=aus`.
- **Bilder in Dokumenten:** Bilder in Word-, Excel-, PowerPoint- und
  OpenDocument-Dateien sowie PDF-Seiten, auf denen neben Text ein grösseres
  Bild oder Stifteintragungen stehen, liest er mit (je Datei höchstens
  `INHALT_OCR_SEITEN`); eine Folie behält ihre Nummer.
- **Bilder:** SigLIP 2 base patch16-224 mit 4-Bit-Gewichten, Bild- und Textteil
  getrennt (die Suche braucht nur den Textteil). Verglichen an 400 freien
  Fotos mit 45 deutschen Wörtern: mittlere Genauigkeit 0,76, so gut wie das
  ungekürzte Modell; die int8-Fassungen fielen deutlich ab. Gemessen auf einem
  Kern: rund 0,7 s je Foto im Mittel, 2 s bei 12 Megapixeln mit Schrift.
- **Ausschnitte:** Von jedem Foto werden zusätzlich neun überlappende
  Ausschnitte (halbe Kante) erfasst, rund 3 s mehr je Foto. Es zählt das
  Mittel aus dem Ganzen und dem besten Ausschnitt. Gemessen an 300 Fotos
  (COCO, jedes Ding vermerkt) mit 80 deutschen Wörtern: mittlere Genauigkeit
  0,68 → 0,73, bei kleinen Dingen 0,41 → 0,46; gefunden wird die Hälfte statt
  eines Viertels, dabei passen 71 % statt 85 % der Treffer. Das grössere
  Modell (SigLIP 2 large) war nicht besser. Ältere Fotos merkt die API selbst
  noch einmal vor (nachts); bis dahin bleiben sie wie bisher auffindbar.
- **Fundstelle:** Wer einen Treffer öffnet, sieht, wo er steckt
  (`GET /dateien/{id}/fundstellen`): sofort aus dem Index, dann genauer –
  dafür liest der Dienst das Foto bzw. Videobild noch einmal (`/wo`, rund 2 s).
  In 94 % der gefundenen Testbilder berührt der Rahmen das Gesuchte.
- **HEIC/HEIF/AVIF (iPhone-Fotos):** `heif-convert` aus Debian als eigener
  Prozess setzt die Kacheln zusammen und dreht richtig; Datum und Ort liest die
  API aus dem Behälter. Gemessen: 0,6 s und ~60 MB je 12-Megapixel-Foto, bis
  ~370 MB bei 24 Megapixeln mit 10 Bit; Grenzen: 600 MB Adressraum, 60 s
  Rechenzeit, 50 Megapixel. Früher als „nicht lesbar“ abgelegte Fotos merkt
  die API selbst wieder vor, sobald der neue Dienst läuft.
- **Videos:** ffmpeg (eigener Prozess) holt Schlüsselbilder, eine Stelle alle
  3 s, höchstens 120 je Video (längere: weitere Abstände); fast gleiche Bilder
  zählen einmal. Rund 3–5 s je Videominute bei Full HD; hat ein kurzes Video
  kaum Schlüsselbilder, wird es ganz dekodiert (4K: etwas langsamer als
  Echtzeit). Das Video wird nie kopiert: Der Dienst liest per HTTP-Range nur
  die nötigen Stellen über einen kurzlebigen Zugang der API im Compose-Netz
  (zufälliger Port und Pfad, nicht veröffentlicht), von der Storage Box mit
  höchstens 4 MB/s. Nach einem Neustart geht es am nächsten Abschnitt weiter.
- **Gesprochenes:** Cohere Transcribe 2.0 Nano (4 Bit, ONNX) schreibt mit,
  Silero VAD überspringt Stille. Es erkennt seine 14 Sprachen selbst (deutsch,
  englisch, französisch, italienisch, spanisch, portugiesisch, griechisch,
  niederländisch, polnisch, arabisch, vietnamesisch, chinesisch, japanisch,
  koreanisch). Ist es bei einer Probe unsicher, bestimmt Whisper small die
  Sprache und schreibt andere Sprachen (Türkisch, Ukrainisch …) mit; es wird
  erst dann geholt. Gemessen auf einem Kern (2,1 GHz, AVX-512) an freien
  deutschen Aufnahmen, Wortfehler nach Angleichen von Gross-/Kleinschreibung und
  Satzzeichen:

  |                                         | FLEURS (110 Sätze, 26 Min.) | Europaparlament (VoxPopuli, 100, 13 Min.) | Rechenzeit je Audiominute |
  | --------------------------------------- | --------------------------- | ----------------------------------------- | ------------------------- |
  | Cohere, 4 Bit                           | 4,7 %                       | 9,5 %                                     | 13 s                      |
  | dasselbe, Ton vorher auf Opus 16 kbit/s | 4,7 %                       | 9,6 %                                     | 14 s                      |
  | Whisper small, 4 Bit                    | 12,3 %                      | 15,7 %                                    | 33–55 s                   |

  Je Aufnahme werden höchstens die ersten 3 Stunden erfasst; die Verwaltung
  zählt, wo der Rest fehlt. Erfasst wird in Abschnitten von 2 Minuten, nach
  einem Neustart geht es am nächsten weiter, nach 10 Minuten Aufnahme kommt
  erst anderes an die Reihe. Gesang und Kauderwelsch lässt der Dienst weg, wenn
  das Modell selbst unsicher ist. Der Ton wird wie das Video nur über den
  kurzlebigen Zugang gelesen.

- **Personen (Migration 0122):** YuNet findet Gesichter, SFace beschreibt sie. Ohne
  Einwilligung (Einstellungen → „Ich auf Fotos“, Vorgabe aus) läuft die Stufe
  gar nicht; gespeichert werden Vorlagen nur zu Mitgliedern, die zugestimmt haben
  (`gesicht_personen`, `gesicht_vorlagen`), und wo sie zu sehen sind
  (`gesicht_funde`, ohne Vektor). Von allen anderen bleibt nur die Zahl der
  Gesichter je Datei. Stimmt jemand neu zu, liest der Dienst nachts noch einmal
  alle Dateien, auf denen Gesichter waren. Löschen, Verschlüsseln, Tresor und
  Ausnehmen räumen per Datenbank-Auslöser in derselben Transaktion auf. Markierungen von Hand
  (`personen_markierungen`) gehen immer.

  Die Schwelle (Kosinus 0,45) stammt aus einer Messung an 423 gemeinfreien
  NASA-Fotos mit genau einem Gesicht, 59 Personen, Namen aus den Bildtiteln
  (einige davon falsch, die Zahlen sind also eher zu schlecht):

  | Schwelle                   | falsch je 1000 fremde Gesichter (1 / 3 / 5 Vorlagen) | verpasst (1 / 3 / 5 Vorlagen) |
  | -------------------------- | ---------------------------------------------------- | ----------------------------- |
  | 0,363 (Vorgabe von OpenCV) | 3,1 / 8,9 / 14,4                                     | 23 / 10 / 9 %                 |
  | 0,42                       | 0,3 / 0,9 / 1,5                                      | 30 / 15 / 13 %                |
  | **0,45**                   | 0,1 / 0,4 / 0,7                                      | 33 / 16 / 14 %                |
  | 0,50                       | 0,1 / 0,2 / 0,5                                      | 42 / 21 / 16 %                |

  Eineiige Zwillinge verwechselt es meistens (60 % der Vergleiche). Unter 64
  Punkten Breite verpasst es die Hälfte, unter 32 vergleicht es gar nicht.
  Rechenzeit auf einem Kern: 0,1 s Suchen je Foto und 0,03 s je Gesicht, mit
  Lesen 0,4 s bei 12 Megapixeln.

- **Anderes Gesichtsmodell (buffalo_l):** Nicht Teil der App. Nur ein globaler
  Admin kann eine Instanz darauf umstellen (Verwaltung → „Inhaltssuche“),
  nachdem er bestätigt hat, dass die Nutzung nicht-kommerzielle Forschung ist
  oder eine Lizenz von InsightFace vorliegt; erst dann lädt der Dienst es (191 MB). Alle
  Gesichter der Instanz werden neu erfasst, Vektoren verschiedener Modelle nie
  verglichen. Speicher und Zeit sind nur an einem Nachbau gleicher Grösse mit
  Zufallsgewichten gemessen (~390 MB, 0,3 s je Foto und 0,1 s je Gesicht), die
  Schwelle 0,5 und die Trefferquote gar nicht.
- **Private Gesichtergruppen:** Vorgabe aus. Eingeschaltet speichert der Server auch
  Gesichter von Leuten, die nicht gefragt wurden – vorher `docs/DSFA-Vorlage.md` ausfüllen.
- **Arbeitsspeicher (gemessen):** Der Dienst liest seine Grenze aus dem
  Container und entlädt vor dem Laden, was gerade niemand braucht – mit allen
  Aufgaben nacheinander höchstens ~660 MB (dazu eingeblendete Modelldateien, die das
  System bei Bedarf freigibt), `INHALT_MEM_LIMIT` bleibt bei 900m.
  Einzeln: Leerlauf ~25 MB, Textmodell ~300 MB (volle Stapel ~350), Bildteil
  ~110 MB, Suchtextteil für Bilder ~140 MB, ffmpeg ~80 MB (4K ~270), Mitschreiben ~450 MB, Whisper ~650 MB (nur für andere Sprachen), Gesichter ~190 MB, OCR geladen ~+170 MB (Spitze je Seite ~330 MB – Zeilen werden einzeln gelesen, die Seite in
  Streifen erkannt), Ortsliste ~25 MB. Auf dem VPS 1000 G12 (8 GB) passt das
  neben dem Stapel; `INHALT_MEM_LIMIT` (900m) fängt Ausreisser ab. Modelle
  einmalig ~1,55 GB im Volume `inhalt-modelle` (Text ~130 MB, OCR ~31 MB, Handschrift ~250 MB,
  Bilder ~510 MB, Gesprochenes ~550 MB, Gesichter ~39 MB; bei Bedarf Whisper ~525 MB). Bild- und
  Tonmodelle holt der Dienst nach dem Start selbst, Prüfsumme fest. Bis dahin
  sucht die App ohne sie, die Aufträge warten.
- **Lizenzen (geprüft):** Modell paraphrase-multilingual-MiniLM-L12-v2
  (Apache-2.0, Modellkarte von sentence-transformers), PP-OCRv6_small_det/rec
  (Apache-2.0, Modellkarten von PaddlePaddle; PaddleOCR Apache-2.0),
  TrOCR small für deutsche Handschrift (AFL-3.0, nur hier auf dem Server,
  siehe docs/LIZENZEN.md),
  SigLIP 2 (Apache-2.0, Modellkarten von google/siglip2-base-patch16-224 und
  der ONNX-Fassung der onnx-community; eine Lizenzdatei liegt dort nicht),
  Cohere Transcribe 2.0 Nano (Apache-2.0, Modellkarten von
  CohereLabs/cohere-transcribe-2.0-nano und der ONNX-Fassung der
  onnx-community), Whisper small (Apache-2.0, Modellkarte von
  openai/whisper-small; die Karte der ONNX-Fassung verweist nur darauf),
  Silero VAD 5.1.2 (MIT), YuNet (MIT) und SFace (Apache-2.0), beide aus dem
  OpenCV Zoo mit Lizenzdatei,
  sentencepiece (Apache-2.0), ffmpeg aus Debian 12 (GPL-2.0-or-later,
  unverändert, nur als eigener Prozess), libheif-examples aus Debian 12
  (heif-convert MIT, libheif/libde265 LGPL-3.0-or-later, mitgeladen x265
  GPL-2.0-or-later; ebenso nur als eigener Prozess), onnxruntime (MIT), opencv-python-headless (Apache-2.0), tokenizers
  (Apache-2.0), pypdfium2/PDFium (Apache-2.0/BSD-3), Tesseract und tessdata
  (Apache-2.0), GeoNames cities15000 (CC BY 4.0, genannt in der
  Datenschutzerklärung und unter „Verwendete Software“).

### Verschlüsselte Dateien: Geräte erfassen selbst

Nichts einzurichten; geht auch ohne `INHALT_URL` (dann nur ohne Bedeutung, solange
das Gerät kein Modell hat). Mitglieder schalten es je Gerät ein: Einstellungen →
„Verschlüsselte Dateien erfassen“ (Vorgabe aus, pausierbar).

- **Ablauf:** Der Server vergibt Aufträge (10 Minuten Anspruch, je Stück
  bestätigt). Geht das Gerät aus, macht es beim nächsten fehlenden Stück
  weiter; nach 7 Tagen oder wenn das Gerät entfernt wird, darf ein anderes ran.
- **Was der Server speichert:** blinde Token (`e2e_inhalt_token`, HMAC mit den
  Suchschlüsseln der Epoche) und mit dem Dateischlüssel verschlossene Stücke
  (`inhalt_stuecke`). **Er sieht:** welches Gerät welche Datei wann erfasst hat,
  Stufen, Zahl der Stücke und Token, Grösse auf 1 KiB gerundet, und ob gleiche
  Token im selben Chat/in derselben Sammlung wiederkehren. Er sieht keine
  Wörter, Texte, Mitschriften oder Vektoren.
- **Modelle:** `pnpm build` legt die Tesseract-Daten (deu) dazu. Die Suchmodelle
  (Text 127 MB, Bilder 63 MB; dieselben wie im Inhaltsdienst) holt der Server
  beim ersten Gerät selbst und gibt sie von sich aus weiter – rund 190 MB in
  derselben Ablage wie die Sprachmodelle, `SPRACHE_ZU_TEXT_QUELLE` gilt auch hier.
- **Gemessen** (Chromium ohne Oberfläche, WASM, ein Thread; ein Handy ist
  langsamer): Text-PDF 100 Seiten 3 s, mit Bedeutung ~80 s; Scan 300 dpi 2,3 s je
  Seite, mit Bedeutung 3 s; Foto 12 MP ~2 s; Video 60 s lang 28 s; 2 Minuten Ton
  65 s mit Whisper Base. Speicher des Tabs höchstens ~1,2 GB, ohne Modelle
  ~0,9 GB. Bei höchstens 2 GB Gerätespeicher bietet die App keine Modelle an.
- **Grenzen:** Text 80 MB, Bild/Video 200 MB, Ton 60 MB und 30 Minuten je Datei;
  braucht OffscreenCanvas (Safari ab 16.4) und läuft nur bei offener App.
  Suchtext für Bilder rechnet immer der Server (Modell 443 MB, zu gross fürs
  Handy). Keine Personensuche und keine Orte in verschlüsselten Dateien.

Einschalten:

```bash
cd /opt/initiative
P=$(grep '^COMPOSE_PROFILES=' .env | cut -d= -f2); case ",$P," in *,inhaltssuche,*) ;; *) setze COMPOSE_PROFILES "${P:+$P,}inhaltssuche" ;; esac
setze INHALT_URL http://erschliesser:5001
docker compose pull erschliesser
docker compose up -d
docker compose ps erschliesser            # „healthy“ nach etwa 20 s
docker compose exec erschliesser python dienst.py laden   # Modell vorab laden (optional)
```

Prüfen: Verwaltung → „Inhaltssuche“ (je Stufe erfasst/offen/fehlgeschlagen,
Restzeit, Modell, Arbeitsspeicher; dieselbe Zeile in der Übersicht).

```bash
cd /opt/initiative
docker stats --no-stream $(docker compose ps -q erschliesser)
docker compose logs --tail 50 api | grep -i inhalt
```

**Ausschalten:** `setze INHALT_URL ""`, `inhaltssuche` aus `COMPOSE_PROFILES`
nehmen, dann `docker compose up -d --remove-orphans`. Erfasstes bleibt in der
Datenbank und wird weiter durchsucht (Volltext).

## GIF-Suche: GIPHY

1. Auf <https://developers.giphy.com> ein Konto anlegen, **Create an App** →
   **API** (nicht SDK) → Plattform **Web**, Name und Beschreibung der App
   eintragen. Der angezeigte Schlüssel ist ein **Beta-Schlüssel**: höchstens
   100 Anfragen je Stunde für die ganze Installation, 50 Treffer je Suche.
2. `GIPHY_API_KEY=<Schlüssel>` (und optional `GIPHY_RATING`) in die `.env`,
   dann `./deploy.sh <sha>`. Die App zeigt den GIF-Knopf neben dem Sticker.
3. Reicht das Kontingent nicht (eine Suche tippt mehrere Seiten, jede Seite
   ist eine Anfrage), im Dashboard bei der App **Upgrade to Production**
   beantragen. GIPHY prüft die App (Bildschirmfotos mit sichtbarem
   „Powered by GIPHY“) und meldet sich ggf. wegen der Bedingungen.

**Was GIPHY verlangt** (developers.giphy.com/docs/api, Stand 12/2026) und wie
die App es umsetzt:

- _Kein Proxy, Anfragen vom Gerät:_ Suche, Trends und Medien lädt das Gerät
  direkt von `api.giphy.com` bzw. `media*.giphy.com`. Der Server gibt nur den
  Schlüssel an angemeldete Geräte (`GET /api/v1/gifs/einstellungen`). Folge:
  GIPHY sieht die IP-Adressen der Nutzer – die Datenschutzerklärung sagt das,
  und jede Person kann die GIF-Suche abschalten (dann lädt die App auch
  empfangene GIFs erst auf Tippen).
- _Nichts zwischenspeichern, Adressen nicht ändern:_ Der Server speichert
  keine Suchergebnisse und keine GIF-Dateien; der Service Worker legt nur
  Medien vom eigenen Server ab. In einer Nachricht stehen nur Kennung, Titel,
  Masse und die unveränderten Adressen – und nur Adressen auf GIPHYs
  Medien-Hosts (sonst 400).
- _„Powered by GIPHY“_ steht sichtbar in der Auswahl, „GIPHY“ an jeder Blase.
- _Analytics-Pings_ sind nur empfohlen – die App sendet keine.
- Die CSP in `apps/web/Caddyfile` erlaubt dafür `connect-src
https://api.giphy.com` sowie `img-src`/`media-src https://*.giphy.com`.

## E-Mail: Brevo

Versendet wird über Brevos HTTPS-API (kein SMTP, keine zusätzliche
Abhängigkeit). Kostenlos sind 300 Mails am Tag.

1. Konto auf <https://www.brevo.com> anlegen (Free-Plan genügt).
2. **Absender-Domain bestätigen:** _Senders, Domains & Dedicated IPs_ →
   _Domains_ → _Add a domain_ → deine Domain (z. B. `beispiel.de`). Brevo
   zeigt die DNS-Einträge an; trage sie bei deinem DNS-Anbieter ein:
   - **Brevo-Code** (TXT auf `@`): `brevo-code:…` – Nachweis der Domain.
   - **DKIM** (CNAME `brevo1._domainkey` und `brevo2._domainkey` → Ziele
     wie von Brevo angezeigt) – signiert die Mails.
   - **SPF** (TXT auf `@`): Gibt es schon einen SPF-Eintrag, `include:spf.brevo.com`
     hinzufügen, sonst `v=spf1 include:spf.brevo.com ~all`. Nur EIN
     SPF-Eintrag je Domain!
   - **DMARC** (TXT auf `_dmarc`): mindestens `v=DMARC1; p=none; rua=mailto:du@beispiel.de`,
     später `p=quarantine`.
     Prüfen auf dem Server: `dig +short TXT beispiel.de`, `dig +short TXT _dmarc.beispiel.de`,
     `dig +short CNAME brevo1._domainkey.beispiel.de`. Dann in Brevo
     _Authenticate this email domain_ klicken.
3. **Absender anlegen:** _Senders_ → _Add a sender_, z. B.
   `keine-antwort@beispiel.de`, Name „Initiative“.
4. **API-Schlüssel:** _SMTP & API_ → _API Keys_ → _Generate a new API key_.
   Der Schlüssel wird nur einmal angezeigt.
5. **Auftragsverarbeitung:** Brevos AV-Vertrag (DPA) ist Teil der AGB; die
   Anschrift von dort als `MAIL_DIENST_ANGABE` eintragen.
6. Auf dem Server in `/opt/initiative/.env`:
   ```bash
   cd /opt/initiative && nano .env
   # BREVO_API_KEY=xkeysib-…
   # MAIL_ABSENDER=keine-antwort@beispiel.de
   # MAIL_DIENST_ANGABE="Brevo (Sendinblue SAS, <Anschrift aus dem DPA>, Frankreich)"
   docker compose up -d --force-recreate api
   docker compose logs api | grep -i mail   # „Mail versendet“ / Fehlerklasse, nie Inhalte
   ```
7. Test: in der App unter _Einstellungen → E-Mail-Adresse_ eine Adresse
   hinterlegen und den Link öffnen.

**Ablauf in der App:** Registrierung mit Einladungscode (vom Admin, mit
Anzahl Nutzungen) + E-Mail + Passwort → Bestätigungslink (48 h). Unbestätigt
läuft die App, zeigt aber einen Hinweis. „Passwort vergessen?“ schickt einen
Link (1 h) nur an bestätigte Adressen. Wer keinen Zugriff mehr auf seine
E-Mails hat: **Notfall-Code** vom Admin (Verwaltung → Mitglieder →
„Notfall-Code“) nur nach persönlicher Identitätsprüfung, mit Häkchen und
Begründung; protokolliert in `passwort_code_protokoll`, das Mitglied bekommt
eine Benachrichtigungsmail. Das Einlösen schaltet auch einen eingeschalteten
**zweiten Faktor** (Authenticator-App) ab – der Link per E-Mail tut das
bewusst nicht.

**Zweiter Faktor (TOTP):** freiwillig je Mitglied, unter _Einstellungen →
Zweiter Faktor (Authenticator-App)_; unter _Verwaltung → Anmeldung_ lässt er
sich für Admins verpflichtend machen. Das Geheimnis liegt AES-GCM-verschlüsselt
in der Datenbank, der Schlüssel wird aus `MEDIA_KEY` abgeleitet, wenn gesetzt,
sonst aus `JWT_SECRET`. Wer `JWT_SECRET` wechselt (ohne `MEDIA_KEY`), macht
damit eingerichtete zweite Faktoren unlesbar – die Mitglieder kommen dann nur
noch mit Ersatzcode, Passkey oder Notfall-Code hinein.

**Weitere Mail-Arten** (Sicherheitshinweise, Termine mit `.ics`, Erinnerung,
Wochen-Zusammenfassung, Ausgaben, Verwaltung, Datenexport, Löschbestätigung)
brauchen nichts weiter als den Versand oben; was jedes Mitglied bekommt,
stellt es selbst unter _Einstellungen → E-Mails_ ein (siehe
[FEATURES.md](FEATURES.md#e-mails)). Für Verwaltungsmails braucht der Admin
eine bestätigte Adresse. Zwei Einstellungen für den Betrieb:

```bash
cd /opt/initiative
# Geheimnis für die Fehlermeldung der Sicherungsskripte
echo "BETRIEB_GEHEIMNIS=$(openssl rand -hex 24)" >> .env
# Warnschwelle der Platte (Vorgabe 90)
echo "PLATTE_WARNUNG_PROZENT=90" >> .env
docker compose up -d --force-recreate api
# Probe: muss {"gemeldet":N} liefern und den Admins eine Mail schicken
set -a; . ./.env; set +a
curl -sS --resolve "$DOMAIN:443:127.0.0.1" -X POST "https://$DOMAIN/api/v1/betrieb/meldung" \
  -H "Authorization: Bearer $BETRIEB_GEHEIMNIS" -H 'Content-Type: application/json' \
  --data '{"art":"backup","hinweis":"Probe"}'
```

`backup.sh` und `kalt-sicherung.sh` rufen den Endpunkt bei einem Fehler selbst
auf (Trap auf `ERR`, über Caddy auf `127.0.0.1`); ohne `BETRIEB_GEHEIMNIS`
oder `DOMAIN` tun sie nichts zusätzlich. Gedrosselt wird in der Datenbank
(`mail_drossel`): je Art höchstens alle 6 Stunden – nach der Probe kommt die
nächste echte `backup`-Meldung also frühestens 6 h später (zurücksetzen:
`docker compose exec -T postgres psql -U initiative -c "delete from mail_drossel"`).

**Warteschlange ansehen:**
`docker compose exec postgres psql -U initiative -c "select status, vorlage, versuche, fehler, created_at from mail_ausgang order by created_at desc limit 20"`.
`fehlgeschlagen` mit `http_401` heisst: Schlüssel falsch; `http_400`: Absender
oder Adresse ungültig.

## Instanzen

Mehrere vollständig getrennte Gemeinschaften auf einem Server: Jede Instanz hat
eigene Chats, Sammlungen, Mitglieder, Einladungscodes, Marke (Name, Logo,
Farbe, Hintergrund), App-Symbol, Push-Nachrichten und E-Mail-Absender. Wer in
mehreren Mitglied ist, wechselt unter **Profil → Einstellungen → Instanzen**;
aus der einen sieht man nichts von der anderen. Anmeldung, Passwort, Passkeys,
zweiter Faktor und Sitzungen gelten für alle Instanzen gemeinsam, das Profil
(Name, Bild, Über mich) ist je Instanz eigen.

**Ohne Schalter (Vorgabe) ändert sich nichts** – dieselben Adressen, Daten,
Token, Push und Mails. Die Migration `0109_instanzen.sql` legt nur ein kleines
Verzeichnis (Schema `konten`) an und läuft mit jedem Deploy unbeaufsichtigt in
Sekunden, auch wenn der Schalter aus bleibt. Die heutigen Daten sind die erste
Instanz („haupt“) und bleiben, wo sie sind; jede weitere Instanz bekommt ein
eigenes Schema in derselben Datenbank und den Speicherpräfix `i/<nr>/` – die
nächtliche Sicherung (`pg_dump` der ganzen Datenbank, ganzer Speicher) erfasst
sie ohne Zutun.

**Einschalten** – jederzeit, auch Stunden nach dem Deploy, ohne Wartung:

```bash
cd /opt/initiative
sudo -v
setze INSTANZEN an
docker compose up -d --force-recreate api
sleep 8
curl -s "https://$(sudo grep '^DOMAIN=' .env | cut -d= -f2)/api/v1/instanz"; echo   # {"an":true,"id":1,"slug":"haupt",…}
```

Angemeldete bleiben angemeldet. Danach in der App mit dem Admin-Passwort unter
**Profil → Verwaltung → Instanzen** eine neue Instanz anlegen (Name und
Kennung, z. B. `verein`), dort umbenennen, abschalten und Instanz-Admins
ernennen. Wer bisher Admin war, ist automatisch globaler Admin und Admin der
ersten Instanz.

| Darf                                                                                   | Globaler Admin (Admin-Passwort) | Instanz-Admin |
| -------------------------------------------------------------------------------------- | :-----------------------------: | :-----------: |
| Mitglieder, Einladungscodes, Marke, Moderation, Bots, Meldungen, Übersicht der Instanz |               ja                |   nur dort    |
| Instanzen anlegen, umbenennen, abschalten, löschen, Instanz-Admins ernennen            |               ja                |     nein      |
| Notfall-Codes, Pflicht zum zweiten Faktor, Speicher- und Box-Prüfung, Serverzustand    |               ja                |     nein      |

**Adresse und App-Symbol.** Alle Instanzen laufen unter derselben Adresse; die
Instanz steht in der Adresse als `?instanz=<kennung>` (Links aus Mails und Push
tragen sie mit). Eigenes Symbol: in die Instanz wechseln, dann „App
installieren“ bzw. „Zum Startbildschirm“. Jede Instanz liefert ein eigenes
Manifest mit eigener `id` und eigener Startadresse – auf **Android und am
Rechner (Chrome, Edge)** sind das zwei getrennte Apps, die je ihre Instanz
öffnen (im Browser-Test mit Chromium geprüft). Die Adresse zum Installieren
steht unter **Verwaltung → Instanzen** und unter **Einstellungen → App
installieren** (mit Knopf zum Kopieren und dem Weg je Browser). Samsung Internet
hat keinen Installieren-Knopf: ⋮ → „Seite hinzufügen zu“ → „Startbildschirm“ –
das Symbol stimmt, weil die Seite schon beim Laden Manifest und Symbol der
gewählten Instanz trägt. Ohne eigenes Logo bekommt jede weitere Instanz ein
erzeugtes Buchstaben-Symbol in ihrer Farbe; das Symbol der ersten bleibt nur
bei der ersten. „Symbol für Mitteilungen“ (die kleine Silhouette in der
Statusleiste) lässt sich je Instanz getrennt vom App-Symbol setzen.

**iPhone/iPad: einmal auf einem echten Gerät prüfen.** Safari nimmt für das
Symbol die Adresse der Seite im Moment von „Zum Home-Bildschirm“ (die App hält
`?instanz=` dafür in der Adresszeile). Prüfen: in Safari die zweite Instanz
öffnen → Teilen → „Zum Home-Bildschirm“, ebenso die erste; beide Symbole
schliessen und je einmal öffnen – jedes muss seinen Namen und seine Farbe
zeigen. Die Symbole teilen sich auf dem iPhone die Anmeldung nicht immer mit
Safari; einmal je Symbol anmelden ist normal.

**Ein Pfad je Instanz.** Jede Instanz läuft unter `https://<DOMAIN>/i/<kennung>/`
(die erste unter `/i/haupt/`), und genau dieser Pfad ist der Bereich (`scope`)
ihrer App. Ältere Links mit `?instanz=` gelten weiter. Apps, die vorher
installiert wurden, beanspruchen noch die ganze Adresse `/`: Solange so eine aus
Chrome installiert ist, bietet Chrome für weitere Instanzen nur „App öffnen“ an.
Abhilfe: diese eine App deinstallieren und von ihrem neuen Pfad neu installieren
(Chrome stellt sie sonst irgendwann selbst um).

**Ausweg Subdomain** (nur falls das iPhone die Instanzen nicht trennt, oder
wer eine eigene Adresse je Instanz möchte). Beim Domain-Anbieter einen A-/AAAA-
Eintrag `verein.<DOMAIN>` auf diesen Server legen, dann:

```bash
cd /opt/initiative
cp Caddyfile Caddyfile.vorher
sudo sed -i 's|^{\$DOMAIN} {|{$DOMAIN}, verein.example.org {|' Caddyfile   # eigene Subdomain eintragen
docker compose restart proxy
```

und in der App unter **Verwaltung → Instanzen → Bearbeiten → Eigene
Subdomains** `verein.example.org` eintragen. Unter der Subdomain öffnet sich
ohne Zusatz diese Instanz. Einschränkungen: Dort meldet man sich einmal eigens
an (der Anmelde-Keks gilt je Adresse), Passkeys gelten nur unter der
Hauptadresse (`WEBAUTHN_RP_ID`), Links in Mails zeigen weiter auf die
Hauptadresse mit `?instanz=`.

**Löschen** (nur globaler Admin, **Verwaltung → Instanzen → Bearbeiten →
Instanz löschen …**, Kennung eintippen und noch einmal bestätigen): Eine leere
Instanz (ausser dem eigenen Profil nichts) sofort, eine mit Inhalt erst, wenn
sie 30 Tage abgeschaltet war (die Resttage stehen dort). Weg sind danach ihr
Schema, alle Dateien unter `i/<id>/` (warm und kalt), Mitgliedschaften,
Sitzungen, Push-Abos und wartende Mails. Konten bleiben: Wer noch woanders
Mitglied ist, landet dort; wer nirgends mehr Mitglied ist, meldet sich mit dem
Einladungscode einer anderen Instanz wieder an. Die erste Instanz lässt sich
nie löschen; jeder Schritt steht im Instanzen-Protokoll.

**Ausschalten:** `setze INSTANZEN aus` und `docker compose up -d api`. Die
erste Instanz läuft wie vorher; die weiteren sind nicht mehr erreichbar, ihre
Daten bleiben unangetastet und sind nach dem Wiedereinschalten wieder da.

## f) Nach dem Deploy

### Healthcheck

Einfach `https://example.org/healthz` in einem Browser-Tab öffnen
– kein Terminal nötig. Alternativ im Terminal (unter Windows-PowerShell als
`curl.exe`, siehe oben):

```bash
curl.exe https://example.org/healthz
```

```json
{
  "status": "ok",
  "storage": "r2",
  "bus": "postgres",
  "push": true,
  "connections": 3
}
```

Kurz gelesen: `storage` sollte `r2` sein (nicht `local`), `bus` bei mehreren
Instanzen `postgres`, `push` `true` (ohne VAPID-Vorgabe, sobald das Paar aus
der Datenbank geladen ist – Sekunden nach dem Start). Bei
`"status": "degraded"` steht der Grund im Feld `error` – entweder ist die
Datenbank nicht erreichbar, oder der Start hat ein Problem gemeldet (etwa
blockierte Migrationen, siehe unten).

**`/healthz` und `/readyz` – der Unterschied ist wichtig.**

`/healthz` ist das **Lebenszeichen** und antwortet immer mit 200, solange der
Prozess überhaupt antworten kann. Genau diesen Endpunkt fragt ein Orchestrator
ab, und seine Antwort darauf entscheidet, ob der Container überhaupt Anfragen
zugestellt bekommt. Meldet er „ungesund“, nimmt der Vermittler ihn aus dem
Verkehr – Anfragen werden dann angenommen, niemand beantwortet sie, und der
Browser wartet **ohne Fehlermeldung**. Eine App mit blockierten Migrationen
liefert Chats aber tadellos aus. Sie deswegen unerreichbar zu machen,
verwandelt ein Teilproblem in einen Totalausfall. Diese Lektion stammt aus dem
Fly.io-Betrieb und hat dort einen ganzen Ausfall unsichtbar gemacht.

`/readyz` ist die **strenge** Fassung: 200 nur, wenn wirklich alles stimmt,
sonst 503 mit dem Grund. Daran hängen die Deploy-Abläufe – ein Deploy, nach dem
etwas fehlt, darf nicht grün sein. Als Container-Healthcheck gehört es
bewusst **nicht** eingetragen.

Zum Nachsehen also `/healthz` (sagt alles und ist immer erreichbar), zum
Prüfen in Skripten `/readyz`.

Ein Blick auf die Wurzel zeigt die geladenen Module – auch das reicht als
Adresse im Browser, oder im Terminal (Windows: `curl.exe`):

```bash
curl https://deine-domain.de/
# { "name": "Initiative API", "version": 1, "runtime": "rust", "modules": [ … ] }
```

### Migration 0023 (Einladen)

Sie ändert, **wer einen Termin sieht**: Bisher gab auch die Mitgliedschaft im
Chat Zugang, jetzt nur noch die Teilnehmerliste. Damit niemand seinen Termin
verliert, trägt die Migration alle **heutigen** Chatmitglieder als Teilnehmer
ein (Antwort „offen“) und legt für jede vorhandene Termin-Karte eine Zeile in
`event_placements` an. Wer **nach** dem Einspielen einer Gruppe beitritt, sieht
ältere Termine nicht mehr – das ist die neue Regel und ihr Zweck.

Was zu wissen ist:

- Sie ist wiederholbar (`if not exists`, `on conflict do nothing`); ein zweiter
  Durchlauf ändert nichts. Der Test `tests/einladen_migration.rs` belegt das an
  einem nachgestellten Altbestand.
- **Sperren bis zum Ende des Laufs.** sqlx führt die Datei in _einer_ Transaktion
  aus, und ihre Sperren gelten bis zum Commit – also bis nach Schritt 6, dem
  Nachtragen der Karten: `ACCESS EXCLUSIVE` auf `calendar_events`, `conversations`
  und `event_attendees` (der Tausch des Fremdschlüssels in Schritt 3 hängt
  Trigger an die referenzierte Tabelle) und `SHARE ROW EXCLUSIVE` auf `messages`
  (Fremdschlüssel von `event_placements`). Solange der Lauf dauert, warten alle
  Zugriffe auf `conversations` – praktisch jede Anfrage – und alle Schreibzugriffe
  auf `messages`. Die Zeit bestimmt Schritt 6: Er liest `messages` einmal
  sequentiell (es gibt keinen Index auf `type`). Gemessen an einer synthetischen
  Tabelle mit 2 Millionen Nachrichten (2000 Termin-Karten) dauerte er knapp
  3,5 Sekunden; die Zeit wächst mit der Tabelle. Darum: außerhalb der
  Hauptzeit einspielen, bei Beständen im zweistelligen Millionenbereich im
  Wartungsfenster. Die Schritte umzustellen (die Daten zuerst, den
  Fremdschlüssel zuletzt) würde die Sperre auf `conversations` kürzen, ändert
  aber die Prüfsumme der Datei – siehe „Wenn Migrationen blockieren“.
- Der Fremdschlüssel `calendar_events.conversation_id` wird auf
  `on delete set null` umgestellt (Schritt 3, im Katalog gesucht, nicht über
  seinen Namen).
- **Zurückrollen braucht einen Handgriff.** Die alten Spalten bleiben, die
  Datenbank ist für einen älteren Stand lesbar und beschreibbar – aber ein
  älteres Abbild kennt Version 23 nicht. sqlx meldet dann `VersionMissing(23)`
  („Migrationen fehlgeschlagen“), die Anwendung startet mit Startproblem,
  `/healthz` antwortet `degraded`, und die Gesundheitsprüfung des Hosters
  scheitert: Das Zurückrollen hängt. Zwei Wege: im älteren Abbild den Migrator mit
  `set_ignore_missing(true)` bauen, oder vorher die Zeile entfernen –
  `delete from _sqlx_migrations where version = 23;`. Die Datenbank bleibt dabei
  kompatibel; im älteren Stand gilt allerdings wieder die Mitgliedschaft im Chat
  als Zugang zu Terminen (er kennt `event_placements` nicht). Wer später wieder
  vorwärts geht, spielt 0023 erneut ein – sie ist wiederholbar.
- Mit `REALTIME_BUS=postgres` wird die Empfängerliste eines Rundrufs in Stücken
  zu höchstens 100 Personen verschickt, und ein zu grosser Termin-Rundruf wird
  zu einem `sync.hint` mit Kennung und Stand des Termins. Ohne diese Änderung gingen
  Live-Zusagen bei mehr als rund 70 Eingeladenen verloren. Mit `memory` tritt
  das Problem nicht auf.

### Wenn Migrationen blockieren

sqlx merkt sich zu jeder ausgeführten Migration eine Prüfsumme über den
Dateiinhalt. Passt sie später nicht mehr, verweigert sqlx **jede** Migration,
auch die neuen:

```
Error: VersionMismatch(1)
```

Das ist im Kern richtig: Eine Migration, die auf einer echten Datenbank lief,
ist Geschichte und kein Entwurf mehr. Neue Änderungen gehören in eine neue
Datei.

Zwei Ursachen kommen in Frage, und die zweite wird leicht übersehen:

1. Die Datei wurde nach dem Ausführen noch bearbeitet – und sei es ein
   Leerzeichen.
2. **Die Datenbank wurde ursprünglich von einem anderen Stand migriert.** Das
   passiert, wenn dieselbe Datenbank schon vor der jetzigen
   Repository-Geschichte in Benutzung war. Die Tabellen sind dann in Ordnung,
   nur der Vermerk stammt aus anderen Bytes.

Welcher Fall vorliegt, verrät ein Vergleich: Steht die vermerkte Prüfsumme in
keiner einzigen Fassung der Datei aus der Repository-Geschichte, ist es Fall 2.

Die API beendet sich deswegen **nicht**. Sie läuft weiter, bleibt erreichbar
und meldet über `/healthz` (mit 200, damit kein Orchestrator sie aus dem
Verkehr nimmt – `/readyz` antwortet währenddessen mit 503):

```json
{
  "status": "degraded",
  "error": "Migration 1 (0001_init.sql) wurde nach dem Ausführen verändert. …"
}
```

Das ist Absicht, und sie ist teuer erkauft. Beendet sich der Prozess, startet
die Umgebung ihn neu, wieder und wieder – bei Fly.io bis „machine has reached
its max restart count of 10“, unter Docker mit `restart: unless-stopped`
endlos. Von aussen sieht man davon nichts: Der Vermittler nimmt jede Anfrage
an, sucht einen Prozess, findet keinen und lässt den Browser ins Leere laufen.
Kein Fehlercode, keine Meldung, nur Warten. Eine App, die antwortet und sagt
was fehlt, ist in Minuten repariert; eine, die sich auflöst, kostet Stunden.

**Lösen – auf dem eigenen Server:**

```bash
cd /opt/initiative
sudo -v
setze MIGRATIONS_REPAIR 1
docker compose up -d --force-recreate api   # Migrationen laufen durch
docker compose logs api | grep -i 'prüfsumme\|pruefsumme'
sudo sed -i '/^MIGRATIONS_REPAIR=/d' .env
docker compose up -d --force-recreate api   # ohne den Schalter weiter
```

Der Schalter gehört **nicht** stehengelassen – sonst würde er künftige
Änderungen an bereits ausgeführten Migrationen stillschweigend durchwinken,
statt sie zu melden. Beide Compose-Dateien reichen die Variable ausdrücklich
durch; `environment:` ist eine Liste und keine Durchreiche, ein Eintrag in der
`.env` allein käme im Container nie an.

> Der Schalter gleicht nur die Prüfsumme an. Er kann nicht wissen, ob die Datei
> um _neues_ SQL gewachsen ist – das käme dann nie in der Datenbank an. Wenn
> die Änderung mehr war als Formatierung: Den fraglichen Teil zusätzlich als
> neue Migrationsdatei anlegen.

### Erstes Konto anlegen

Solange `REGISTRATION_MODE=open` gilt, einfach in der PWA registrieren.

### Registrierung schließen

Nachdem alle drin sind – sonst legt sich jeder ein Konto an, der die URL kennt:

```bash
cd /opt/initiative
setze REGISTRATION_MODE invite
docker compose up -d --force-recreate api
```

Ab dann laufen Einladungen am bequemsten über den **Admin-Modus** in der App:

```bash
cd /opt/initiative
setze ADMIN_PASSWORD "dein-admin-passwort"
docker compose up -d --force-recreate api
```

Danach in der App unter **Profil → Einstellungen → Verwaltung** mit diesem
Passwort freischalten. Dort lassen sich Einladungscodes erzeugen (mit Limit und
Ablaufdatum), wieder zurückziehen und Mitglieder entfernen. Der Admin-Status
hängt an der Datenbank, nicht am Browser – ein manipuliertes Frontend bekommt
dadurch keine Rechte. `INVITE_CODES` bleibt als Notnagel bestehen, falls
niemand mehr hineinkommt.

- `open` – jeder kann sich registrieren.
- `invite` – nur mit einem Code aus `INVITE_CODES` (Kommaliste, Groß-/Kleinschreibung zählt).
  Die PWA zeigt dann ein zusätzliches Feld „Einladungscode".
- `closed` – niemand mehr, auch nicht mit Code. Neue Konten legst du dann selbst
  in der Datenbank an oder schaltest kurz auf `invite` um.

Bestehende Sitzungen bleiben davon unberührt.

---

## g) Produktions-Checkliste

- [ ] **`JWT_SECRET`** ist zufällig und mindestens 32 Zeichen lang
      (macOS/Linux: `openssl rand -base64 48`; Windows-PowerShell: siehe
      Abschnitt c) Backend), liegt als Secret vor und nicht im Repository.
- [ ] **`NODE_ENV=production`** – erst dann ist `JWT_SECRET` erzwungen und die
      CORS-Ausnahme für lokale Netze abgeschaltet.
- [ ] **`CORS_ORIGINS`** ist leer (eine Domain) oder nennt genau die PWA-Domain.
      Niemals `*` – das schaltet `allow_credentials` ab, und ohne die gehen bei
      getrennten Domains weder Medien- noch Erneuerungs-Keks mit.
- [ ] **`PUBLIC_APP_URL`** und **`PUBLIC_API_URL`** zeigen auf die echten
      https-Adressen – daraus entstehen Medien-URLs, Push-Links und ICS-Einträge.
- [ ] **HTTPS überall.** Ohne https keine Kamera, kein Mikrofon, kein Service
      Worker, keine Installation, kein Push.
- [ ] **Die Domain steht fest, bevor sich jemand einen Passkey anlegt.** Ein
      Wechsel danach entwertet jeden – siehe `WEBAUTHN_RP_ID`.
- [ ] **`LOCAL_STORAGE_DIR`** liegt auf einem persistenten Volume; mit
      `STORAGE_DRIVER=s3`/`r2` ist der Bucket **privat** und die CORS-Regel
      nennt nur die eigene Domain.
- [ ] **Backups laufen und wurden einmal zurückgespielt.** Datenbank **und**
      Upload-Verzeichnis, in derselben Sicherung – ein Dump allein verliert
      jedes Foto. `deploy/vps/backup.sh` nimmt beides.
- [ ] **`MEDIA_KEY` und `JWT_SECRET` liegen in der Sicherung**, aber nicht im
      Repository. Ohne `MEDIA_KEY` ist jede damit abgelegte Datei verloren,
      ohne `JWT_SECRET` sind alle abgemeldet.
- [ ] **VAPID-Schlüssel** gesichert – aus der Umgebung oder, ohne Vorgabe,
      in der Datenbank (`vapid_schluessel`, kommt mit jeder DB-Sicherung mit).
      Gehen sie verloren, muss jedes Gerät Benachrichtigungen neu erlauben.
- [ ] **`REGISTRATION_MODE`** steht auf `invite` oder `closed`.
- [ ] **`ADMIN_PASSWORD`** hat mindestens 8 Zeichen – darunter wird es
      stillschweigend verworfen und die Verwaltung bleibt aus.
- [ ] **`OPERATOR_NAME`, `OPERATOR_EMAIL`, `OPERATOR_ADDRESS`** sind gesetzt,
      und `/impressum` und `/datenschutz` melden sich nicht als unvollständig.
- [ ] **`RATE_LIMIT`** ist **nicht** abgeschaltet.
- [ ] **`TRUST_PROXY`** nur an, wenn wirklich ein Proxy davorsteht.
- [ ] **`REALTIME_BUS`** steht auf `memory` bei genau einer Instanz, auf
      `postgres`, sobald es mehr sind.
- [ ] **`/healthz`** wird überwacht (UptimeRobot, Healthchecks.io).
- [ ] **Logs** sind erreichbar (`docker compose logs -f api`).
- [ ] **`GET /api/v1/admin/storage-check`** ist einmal grün durchgelaufen.

---

## Fehlersuche

| Symptom                                                                     | Ursache                                                                                             | Lösung                                                                                                                                                                                          |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PWA lädt, aber jede Anfrage schlägt fehl                                    | `VITE_API_URL` falsch oder fehlt                                                                    | Wert prüfen und **neu bauen** – er steckt im Bundle                                                                                                                                             |
| `blocked by CORS policy` in der Konsole                                     | Origin nicht erlaubt                                                                                | PWA-URL in `CORS_ORIGINS` **ohne** Schrägstrich am Ende                                                                                                                                         |
| Chats aktualisieren sich nicht von selbst                                   | WebSocket kommt nicht durch                                                                         | Der Proxy davor muss Upgrades durchlassen – Caddy tut das ohne Zutun                                                                                                                            |
| Neue Nachrichten erst nach erneutem Öffnen des Chats                        | `busConnected: false` in `/healthz` – der LISTEN-Kanal steht nicht, weil er über einen Pooler läuft | `REALTIME_DATABASE_URL` auf die **direkte** (nicht gepoolte) Verbindung setzen; bei Neon geschieht das automatisch                                                                              |
| Nachrichten kommen nur auf einer Instanz an                                 | `REALTIME_BUS=memory`                                                                               | auf `postgres` stellen                                                                                                                                                                          |
| Gelöschte Dateien liegen weiter im Speicher                                 | Die Müllabfuhr läuft nicht                                                                          | `select count(*) from storage_muell` – bleibt die Zahl stehen, sagt das API-Log warum                                                                                                           |
| Upload bricht mit CORS-Fehler ab                                            | R2-CORS-Regel                                                                                       | `AllowedOrigins`, `AllowedMethods` `PUT`/`GET`, `AllowedHeaders` `content-type`                                                                                                                 |
| Bilder bleiben grau                                                         | `PUBLIC_API_URL` falsch                                                                             | auf die echte API-URL setzen, Medien-URLs entstehen daraus                                                                                                                                      |
| Kein Push auf dem iPhone                                                    | Nicht installiert oder iOS < 16.4                                                                   | über Safari zum Home-Bildschirm hinzufügen                                                                                                                                                      |
| `push: false` im Healthcheck                                                | Paar noch nicht geladen (Datenbank nicht erreichbar) oder Tabelle fehlt (Migrationen aus)           | Datenbank prüfen; der Server versucht es alle 30 s erneut. Log nach `VAPID` durchsuchen                                                                                                         |
| API startet nicht, Log nennt `Konfigurationsfehler`                         | Pflichtvariable fehlt                                                                               | Meldung lesen – sie nennt die Variable im Klartext                                                                                                                                              |
| `status: degraded`                                                          | Datenbank nicht erreichbar                                                                          | `DATABASE_URL`, TLS und IP-Freigabe prüfen                                                                                                                                                      |
| `status: degraded`, Log oder `error` nennt eine Migration                   | Eine bereits ausgeführte Migrationsdatei wurde nachträglich verändert                               | `MIGRATIONS_REPAIR=1` für genau einen Neustart (siehe [Wenn Migrationen blockieren](#wenn-migrationen-blockieren))                                                                              |
| URL lädt ewig, Log zeigt `VersionMismatch(n)` und `max restart count of 10` | Derselbe Fall, nur mit einer älteren API-Version, die sich dabei noch beendet hat                   | Neu deployen (die Version danach läuft weiter statt abzustürzen), dann `MIGRATIONS_REPAIR=1`                                                                                                    |
| URL lädt ewig, Log zeigt nur `Main child exited normally with code: 0`      | Die Binary im Image ist die leere Platzhalter-Version aus der Cache-Stufe des Dockerfiles           | Im `apps/api/Dockerfile` muss vor dem zweiten `cargo build` ein `find src migrations -type f -exec touch {} +` stehen – sonst hält Cargo den echten Code für unverändert (siehe Kommentar dort) |

---

## Weiterlesen

- [ARCHITECTURE.md](ARCHITECTURE.md) – wie die Teile zusammenspielen
- [API.md](API.md) – alle Endpunkte und das Realtime-Protokoll
- [EXTENDING.md](EXTENDING.md) – eigene Module und Spiele
- [UMZUG.md](UMZUG.md) – vom leeren VPS bis zur laufenden App, Schritt für Schritt
- [SICHERHEIT.md](SICHERHEIT.md) – wogegen der Betrieb schützt und wogegen nicht
