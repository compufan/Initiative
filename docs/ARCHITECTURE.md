# Architektur

Initiative ist **keine Messenger-App, sondern eine Plattform** – der Messenger ist
nur das erste Modul. Alles ist so geschnitten, dass ein neues Feature hinzugefügt
wird, ohne den Kern anzufassen – Dateien, Ausgaben und der Fotoeditor sind genau
so entstanden.

```
Initiative/
├── apps/
│   ├── api/          Rust-Backend (Axum + sqlx) – eine Binary im Container
│   └── web/          React-PWA (Vite) – statisch, von Caddy ausgeliefert
├── packages/
│   └── shared/       TypeScript-Contracts für die PWA (Typen, Zod-Schemas, Protokoll)
└── deploy/vps/       der Stapel, wie er auf dem eigenen Server läuft
```

Betrieben wird das als **ein** Docker-Compose-Stapel auf einem Server: Postgres,
API und PWA hinter einem Caddy, Dateien im Volume daneben. Getrennt betreiben
geht weiterhin, ist aber nicht mehr der empfohlene Weg –
[UMZUG.md](UMZUG.md) beschreibt den, der läuft.

Das Backend ist die **einzige Quelle der Wahrheit** für den API-Vertrag.
`packages/shared` spiegelt diesen Vertrag für die PWA: dieselben Feldnamen
(camelCase), dieselben Grenzwerte, dasselbe Realtime-Protokoll. Wer einen
Endpunkt ändert, ändert beides.

## Datenfluss

```
PWA  ──REST /api/v1──▶  Axum (Rust)  ──SQL──▶  Postgres (im Compose-Stapel)
 ▲                          │
 └──── WebSocket /ws ───────┘   Broadcast im Prozess oder über LISTEN/NOTIFY
                                Medien: lokale Platte, wahlweise S3/R2
                                Push: Web Push (VAPID) an Android & iOS 16.4+
```

- **Schreiben** geht immer über REST (idempotent per `clientId`).
- **Lesen im Betrieb** kommt über den WebSocket; REST wird nur beim Kaltstart
  und beim Nachladen älterer Nachrichten benutzt.
- **Medien** liefert die API selbst aus (`STORAGE_DRIVER=local`). Mit S3/R2
  laufen sie an ihr vorbei – presigned PUT und GET direkt beim Speicher.
- **Der Realtime-Bus** steht im Code auf `postgres` (LISTEN/NOTIFY), die
  mitgelieferte `docker-compose.yml` setzt ihn auf `memory`. Bei genau einem
  API-Prozess ist das die robustere Wahl: Der Datenbank-Bus schickt sonst
  jedes Ereignis über Postgres, auch wenn Sender und Empfänger derselbe
  Prozess sind – fällt der Kanal aus, steht die Echtzeit.

## Besitz und Leihe

Jeder Gegenstand hat einen **Besitzer** – den, der ihn angelegt oder
hochgeladen hat – und kann **verliehen** werden: an ein Gespräch, an eine
Sammlung, an die Eingeladenen eines Termins. Wer etwas sehen darf, ist damit
keine Frage der Kenntnis einer Kennung, sondern eine Frage nach einer Leihe.

Die Leihe wird **abgeleitet, nicht verbucht**. Eine Tabelle `leihen` wäre gut
nachzuschlagen und schlecht zu pflegen: Jeder Beitritt zu einer Gruppe müsste
Leihen für jeden vergangenen Anhang nachtragen, jeder Austritt sie einsammeln,
und jede vergessene Rücknahme wäre ein stiller, offener Zugriff. Abgeleitet
gilt die Leihe immer genau jetzt – der rückwirkende Entzug beim Verlassen
eines Gesprächs kostet keine Zeile Pflegearbeit.

Was einer Tabelle voraus wäre, ist die Nachvollziehbarkeit. Die liefert
`services/zugriff.rs` nach:

| Richtung  | Funktion                | Antwort                                  |
| --------- | ----------------------- | ---------------------------------------- |
| vorwärts  | `zugriff::anhang`       | darf diese Person – und **warum** (`Grund`) |
| rückwärts | `zugriff::wer_sieht_anhang` | der ganze Kreis, je Person mit Grund   |

Erreichbar über `GET /api/v1/media/{id}/zugriff`, und zwar nur für den
Besitzer: Die Antwort ist eine Personenliste.

Die Regel für Sammlungen steht als **Datenbankfunktion** (`sichtbare_sammlungen`,
`wer_sieht_sammlung`, Migration 0015) und nicht in Rust – sie wird aus beiden
Richtungen gebraucht, und drei Fassungen derselben rekursiven Abfrage waren
schon einmal drei Gelegenheiten, sie unterschiedlich falsch zu beantworten.

## Erweiterungspunkte

| Punkt            | Datei                                                       | Wofür                                        |
| ---------------- | ----------------------------------------------------------- | -------------------------------------------- |
| Backend-Modul    | `apps/api/src/modules/<name>.rs` + `modules/mod.rs`         | eigene REST-Routen                           |
| Message-Expander | `impl MessageExpander` + Eintrag in `services/expanders.rs` | eigene Entitäten in Nachrichten einbetten    |
| Frontend-Modul   | `apps/web/src/modules/<name>/module.ts` + `registry.ts`     | Routen, Tab, Chat-Bubbles, Composer-Aktionen |
| Mini-Spiel       | `apps/api/src/games/<name>.rs` + `games/mod.rs`             | Regeln (Server validiert autoritativ)        |
| Spielbrett       | `apps/web/src/modules/games/boards/`                        | Darstellung eines Spiels                     |

### Backend-Modul

```rust
// apps/api/src/modules/tasks.rs
pub fn router() -> Router<AppState> {
    Router::new().route("/tasks", get(list))
}

async fn list(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Vec<TaskRow>>> {
    Ok(Json(
        sqlx::query_as::<_, TaskRow>("select * from tasks where user_id = $1")
            .bind(user.id())
            .fetch_all(&state.pool)
            .await?,
    ))
}
```

Danach eine Zeile in `modules/mod.rs`: `.merge(tasks::router())`.
`AppState` enthält `pool`, `storage`, `hub` und `bus` (Realtime), `push`,
`drossel` (Ratenbegrenzung), `config` und `speicher` (die rohen Ablagen, siehe
unten – nur der Auslagerungsdienst braucht sie).
Neue Tabellen kommen als nummerierte Datei nach `apps/api/migrations/` und
werden beim Start automatisch angewendet (sie sind in die Binary eingebettet).

### Frontend-Modul

```ts
export default defineWebModule({
  key: 'tasks',
  title: 'Aufgaben',
  nav: [{ path: '/aufgaben', label: 'Aufgaben', icon: '✅', order: 40 }],
  routes: [{ path: '/aufgaben', element: <TasksScreen /> }],
  messageRenderers: { task: TaskBubble },
  composerActions: [{ key: 'task', label: 'Aufgabe', icon: '✅', render: TaskComposer }],
});
```

## Datenmodell (Kurzfassung)

38 Tabellen, gruppiert nach dem, wozu sie gehören:

| Bereich          | Tabellen                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Konto            | `users` · `refresh_tokens` · `passkeys` · `webauthn_states` · `invite_codes` · `invite_redemptions` · `push_subscriptions` |
| Chats            | `conversations` · `conversation_members` · `messages` · `message_hidden` · `attachments` · `reactions`                     |
| Sticker          | `sticker_packs` · `stickers` · `sticker_pack_installs`                                                                     |
| Umfragen         | `polls` · `poll_options` · `poll_votes` · `poll_placements`                                                                |
| Kalender         | `calendar_events` · `event_attendees` · `event_attachments`                                                                |
| Notizen & Listen | `event_notes` · `event_note_items` · `event_note_checks` · `event_note_editors` · `event_note_item_assignees`              |
| Dateien          | `collections` · `collection_items` · `collection_grants`                                                                   |
| Ausgaben         | `expenses` · `expense_shares` · `expense_viewers` · `expense_hidden_from` · `payment_profiles`                             |
| Spiele           | `game_sessions`                                                                                                            |
| Speicher         | `storage_muell` – gelöschte Anhänge, deren Bytes noch wegzuräumen sind                                                     |
| Ablage           | `attachments.ablage` / `.prioritaet` / `.quelle_id` – wo die Bytes liegen, wie ungern sie wandern, und ob es eine Weitergabe ist |

Alle IDs sind **UUID v7** (zeitlich sortierbar) – dadurch funktioniert
Keyset-Pagination (`where id < cursor`) und `id > last_read_message_id` als
Ungelesen-Zähler ohne zusätzlichen Index.

## Realtime-Protokoll

Ein Envelope für beide Richtungen:

```json
{ "v": 1, "type": "message.new", "ts": "2026-08-24T10:00:00.000Z", "payload": {} }
```

Server → Client: `hello`, `pong`, `message.new|updated|deleted|reactions`,
`conversation.updated|removed`, `read.updated`, `typing`, `presence`,
`poll.updated`, `event.updated|deleted`, `game.updated`,
`expense.updated|deleted|settled`, `user.updated`, `sync.hint`, `error`.
Client → Server: `ping`, `typing`, `read`, `subscribe`.

Unbekannte Event-Typen werden ignoriert – ein neuer Server bricht keinen alten
Client, und neue Module bringen einfach eigene Typen mit.

## Offline

Die PWA cached Chats und die letzten 200 Nachrichten pro Chat in IndexedDB und
legt ungesendete Nachrichten (inklusive offline aufgenommener Fotos und
Sprachnachrichten) in eine Outbox, die beim Reconnect abgearbeitet wird.
Der Service Worker cached die App-Shell und alle Medien (`cache-first`, Medien
sind unveränderlich).

## Atomarität und genau-einmal

**Grundregel:** Was zusammengehört, steht in *einer* Datenbank-Transaktion;
gemeldet wird erst nach dem Commit. Kein Echtzeit-Ereignis und keine
Push-Mitteilung für etwas, das nicht festgeschrieben ist.

- **Nachrichten** – `services::messages` trennt Schreiben und Melden:
  `nachricht_anlegen(tx, …)` schreibt Nachricht, Anhangbindung und
  Chat-Zeitstempel in der Transaktion des Aufrufers und liefert ein
  `Angelegt` zurück (`#[must_use]`); `ausliefern(state, angelegt)` spielt nach
  dem Commit aus (Echtzeit, Push, Bierjunge). `create_message` ist beides mit
  eigener Transaktion. Wer neben der Nachricht etwas schreibt – Umfrage,
  Partie, Gruppe/Mitglieder samt Systemzeile, Besitzwechsel, Termin- und
  Erinnerungskarten, Weitergabe von Dateien –, legt die Nachricht in *seiner*
  Transaktion an.
- **Anhänge** einer Nachricht: alle genannten müssen fertig (`ready`), eigen
  und frei sein, sonst scheitert die ganze Nachricht (400) und nichts ist
  gebunden.
- **Genau einmal:** `clientId` ist der Wiederholungsschlüssel
  (eindeutiger Index `(conversation_id, sender_id, client_id)`, `on conflict
  do nothing`). Eine Wiederholung – auch eine gleichzeitige – bekommt das
  Original zurück, mit allen Anhängen und Karten, weil es nur ganz oder gar
  nicht existiert. Sie meldet nichts erneut. Server-Karten haben feste
  Schlüssel (`karte:…`, `erinnerung:…`, `vorab:…`).
- **Prüfen-dann-Schreiben** gibt es nur unter Sperre oder Constraint:
  Umfrage platzieren belegt zuerst den eindeutigen Platz, Karten sperren ihre
  Zeile (`for update`), Bierjunge verbraucht den Aufruf per bedingtem Update,
  Sticker zählen unter der Paketsperre, Sammlungen hängen unter einer
  Advisory-Sperre um; Bearbeiten/Löschen prüfen in der Anweisung selbst
  (`deleted_at is null`) und sind wiederholbar.
- **Dateien:** erst die Bytes, dann die Zeile (`ready`); bricht es dazwischen
  ab, räumt das Aufräumen die `pending`-Zeile samt Datei ab. Löschen: erst die
  Zeile, die Bytes über `storage_muell` (Auslöser in derselben Transaktion,
  Migration 0013/0020) – nie umgekehrt. Weitergeben sperrt das Original
  (`for share`), damit der Müll-Auslöser die geteilten Bytes nicht wegräumt.
- **Bots** (`services::bots`): eine Regel, eine Transaktion – Nachrichten,
  Umfrage samt Karte, Variablen, Protokoll und der Anspruch (Zeitplan
  vorrücken per bedingtem Update, „schon angesagt“ per Primärschlüssel in
  `bot_erledigt`) gelten zusammen; gemeldet wird nach dem Commit. Wortfilter
  laufen in `nachricht_anlegen` vor dem Insert, in der Transaktion der
  Nachricht. Bot-Nachrichten haben `sender_id = null` und `bot_id`.
- **Auslagern/Rückholen** sind bewusst keine Transaktion, sondern eine
  Zustandsmaschine über zwei Speicher (`lokal → wandert → fern`, Löschen der
  alten Fassung zuletzt): bei Abbruch lieber doppelt als weg.

**Client:** Die Outbox (IndexedDB) trägt den `clientId` von Anfang an.
Anhänge gehen zuerst hoch; jeder fertige Anhang wird in der Outbox gemerkt
(`hochgeladenId`), damit ein Neuversuch nichts erneut hochlädt. Erfolgreich
gesendet heisst: `outboxErledigt` nimmt den Eintrag aus der Outbox *und* legt
die Nachricht in den Verlauf – in einer IndexedDB-Transaktion über beide
Speicher. Lokale Schatten („wird gesendet“) mit demselben `clientId` wie eine
Server-Nachricht werden beim Zusammenführen verworfen. Belegt durch
`apps/api/tests/atomar.rs` (Fehlerinjektion per Auslöser),
`state/chat.genauEinmal.test.ts` und `e2e/genauEinmal.spec.ts` (Netz reisst
nach dem Festschreiben bzw. beim Hochladen, Neuladen → genau eine Nachricht).

### E-Mail-Warteschlange

Jede Mail der App geht über `mail::einreihen(conn, &config.mail, NeueMail { user_id, an,
vorlage, werte, token_id, anhaenge })` – in der Transaktion des auslösenden Vorgangs
(Migration 0057, `mail_ausgang`). Was zurückgerollt wird, verschickt nie etwas.

- **Vorlagen** stehen in `mail/vorlagen.rs` (Betreff, Absätze mit `{{platzhalter}}`,
  optional Knopf für einen Link). Eine neue Mail-Art = eine neue Vorlage + ein Aufruf.
  Werte werden im HTML maskiert, im Text roh eingesetzt.
- **Links**: `mail::token_anlegen(conn, user, zweck, adresse, stunden)` legt einen
  Token mit Zufalls-Hash an; den echten Klartext erzeugt erst der Versanddienst und
  schreibt dessen Hash zurück. Kein Token steht je im Klartext in einer Tabelle.
  Neue Zwecke brauchen einen Eintrag im `check` von `email_tokens.zweck` und einen
  Pfad in `dienst::zustellen`.
- **Anhänge** (z. B. `.ics`): `Anhang { name, typ, inhalt }`, base64 in der Zeile,
  nach dem Versand geleert. Klein halten.
- **Versand** (`mail::dienst`): beanspruchen mit `for update skip locked`, Brevo-API,
  Backoff 1–60 min, nach 6 Versuchen aufgegeben, 400 sofort. Nach 5 min hängende
  `sendet`-Zeilen werden erneut versucht (bei einem Absturz genau nach Brevos Annahme
  kann eine Mail doppelt ankommen – bewusst lieber als eine verlorene).
- **Bremse** in der Datenbank: höchstens 8 Mails je Empfänger und 15 je Konto pro
  Stunde; darüber wird still nicht eingereiht.
- **Senke** (`MAIL_MODUS=senke`, Vorgabe ausserhalb der Produktion): Mails landen im
  Speicher (`mail::senke_abholen`, `GET /api/v1/test/mails?an=`), für Tests ohne Netz.
- Log nur mit maskiertem Empfänger, Vorlage und Fehlerklasse – nie Inhalt.

## Warum Rust

- Eine statisch gelinkte Binary (~15 MB) ohne Laufzeit, OpenSSL oder libcurl –
  das Container-Image bleibt klein und startet in Millisekunden.
- Der Compiler erzwingt, dass jeder Fehlerfall behandelt wird; `AppError` ist der
  einzige Weg, wie eine Anfrage scheitern kann.
- Spielregeln, Umfragen-Auswertung, Serientermine und die Web-Push-Verschlüsselung
  sind reine Funktionen mit Unit-Tests – kein Mocking nötig.
- Speicherverbrauch bleibt auch bei vielen offenen WebSockets flach, weil jede
  Verbindung nur eine Task und einen Kanal kostet.

## Sicherheit

- Passwörter: **Argon2id** (RustCrypto, keine nativen Abhängigkeiten).
- Access-Token: HS256-JWT (selbst implementiert, Algorithmus fest verdrahtet –
  `alg: none` und Verfahrenswechsel sind damit ausgeschlossen), 15 Minuten.
  Refresh-Token: 48 zufällige Bytes, nur als SHA-256-Hash gespeichert, wird bei
  jedem Refresh rotiert und dabei entwertet.
- Jede Route prüft die Chat-Mitgliedschaft (`assert_membership`).
- Medien-URLs sind **Zugriffsschlüssel**, keine geschützten Adressen: Die
  Anhang-ID ist eine UUID v7 mit 74 Zufallsbits, und wer die URL hat, bekommt
  die Datei – ohne Anmeldung. Das ist Absicht, sonst könnten weder `<img>` noch
  der Service-Worker-Cache sie laden. Was die Auslieferung stattdessen tut:
  `X-Robots-Tag: noindex, nofollow, noarchive, noimageindex`, damit ein
  versehentlich veröffentlichter Link wenigstens nicht auffindbar wird,
  `X-Content-Type-Options: nosniff` und eine CSP mit `sandbox` – falls ein
  Browser die Antwort doch als Dokument darstellt, läuft darin kein Skript.
  Mit S3/R2 sind es stattdessen kurzlebige signierte Links.
- **Dateien im Speicher können verschlüsselt liegen** (`MEDIA_KEY`): Der
  `Tresor` schiebt sich vor den eigentlichen Speicher, alles Neue geht
  verschlüsselt hinein. Ohne Schlüssel bleibt alles wie bisher – das
  Einschalten ist eine Zeile in der Umgebung, kein Umbau.
- **Gelöschtes verschwindet auch wirklich.** Ein Auslöser in der Datenbank
  trägt jeden gelöschten Anhang in `storage_muell` ein, ein Hintergrunddienst
  löscht die Bytes. Der Weg über die Datenbank statt über den Anwendungscode
  ist der einzige, der auch `on delete cascade` mitbekommt. Seit Migration 0020
  prüft der Auslöser zusätzlich, ob noch eine andere Zeile dieselbe Datei hält
  (eine in einen Chat weitergegebene Datei ist dieselbe Datei) – sonst nähme ein
  Löschvorgang dem anderen die Bytes weg.
- **Mail-Arten** (`mail::arten`): Empfänger nur mit bestätigter Adresse
  (`arten::empfaenger`), Schalter in `settings.mail`, Ortszeit über
  `arten::ortszeit` (Postgres rechnet die Zeitzone), „genau einmal“ je Person
  und Zeitraum über `mail_einmal`, Betriebsmeldungen gedrosselt über
  `mail_drossel` (Migration 0063). Zeitgesteuertes (Zusammenfassung,
  Monatsabrechnung, Platte, Datenexport) läuft in `services::mail_dienste`,
  Termine in `services::termin_mail` (in der Transaktion des Termin-Vorgangs,
  `.ics` über `ical::build_einladung`). Vorlagen tragen einen Fuss
  (`Fuss::Sicherheit` nicht abschaltbar, `Fuss::Abschaltbar` mit Link zu
  Einstellungen → E-Mails und `List-Unsubscribe`).

### Der Speicher in drei Schichten

`create_storage` baut genau einen Stapel, und die Reihenfolge ist keine
Geschmacksfrage (`storage/mod.rs`):

```
Tresor          verschlüsselt (MEDIA_KEY), ganz aussen
  └─ Weiche     warm oder kalt? – eine Abfrage je Zugriff (storage/weiche.rs)
       ├─ warm  Platte oder S3
       └─ kalt  SFTP zur Storage Box (storage/sftp.rs) – optional
```

Der Tresor gehört **nach aussen**, weil sonst zweimal verschlüsselt würde –
einmal je Ablage – und eine Datei beim Umzug von warm nach kalt umgeschlüsselt
werden müsste. So wandert sie Byte für Byte.

Die Weiche gehört **unter alles andere**, weil `state.storage` an zwölf Stellen
benutzt wird. Eine Fallunterscheidung dort oben müsste man zwölfmal richtig
machen, und eine vergessene Stelle wäre keine Fehlermeldung, sondern eine Datei,
die nicht gefunden wird.

`services/auslagern.rs` entscheidet, was wandert: Klasse vor Gewicht, das
Gewicht ist `Grösse × (1 − 2^(−Alter/30 Tage))`. Er bekommt die **rohen**
Ablagen aus `state.speicher` und nicht `state.storage` – durch den Tresor
gelesen und wieder hineingeschrieben würde eine Datei entschlüsselt und neu
verschlüsselt, und durch die Weiche geschrieben landete sie wieder warm, also
genau dort, wo sie wegsollte.
- **Metadaten verlassen das Gerät nicht**: Fotos werden vor dem Hochladen neu
  gezeichnet (EXIF fällt dabei weg), bei Videos werden die Metadaten-Boxen im
  MP4 an Ort und Stelle überschrieben – Länge unverändert, weil `stco`
  absolute Dateipositionen enthält.
- Web Push ist nach RFC 8291 (aes128gcm) direkt implementiert; die
  Verschlüsselung ist mit einem Round-Trip-Test abgesichert.
- Ratenbegrenzung sitzt in `drossel.rs` – vor Anmeldung (je Konto und je
  Adresse), Registrierung, Token-Erneuerung, Passkeys, Passwortwechsel,
  Personensuche und dem Verwaltungsbereich.

## Tests

```bash
cargo test --manifest-path apps/api/Cargo.toml            # Unit-Tests
TEST_DATABASE_URL=postgres://… cargo test --test e2e      # kompletter API-Durchlauf
pnpm -r test                                              # Vitest
pnpm --filter @initiative/web e2e                         # Playwright im Browser
```

Zwei Browser-Tests brauchen eine besondere Umgebung und überspringen sich ohne
sie mit Grund (sie fragen nach, statt zu raten):

- `e2e/medienAnrufe.spec.ts` (Anruf, Sprach- und Videonachricht): Chromium mit
  `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream` und den
  Rechten `camera`/`microphone`. `playwright.config.ts` setzt das; eine eigene
  Konfiguration muss es selbst tun.
- `e2e/adminKalt.spec.ts` (Box- und Konsistenzprüfung): eine API mit
  `ADMIN_PASSWORD=admin-passwort-e2e` (oder `E2E_ADMIN_PASSWORT` passend) und
  `KALT_TREIBER=lokal` samt `KALT_LOKAL_DIR`, erreichbar über `E2E_API_URL`.

Der End-to-End-Test fährt den gesamten Router gegen eine echte Postgres-Datenbank
(ohne Netzwerk-Port): Registrierung, Token-Rotation, Chats, Idempotenz,
Ungelesen-Zähler, Reaktionen, Berechtigungen, Medien-Upload inklusive
Range-Requests, Sticker, Umfragen, Terminfindung → Termin, ICS-Feed und eine
komplette Partie Tic Tac Toe.

Daneben liegen in `apps/api/tests/` weitere Durchläufe, die jeweils eine Zusage
prüfen, die man sonst nur glauben müsste: `loeschen.rs` und
`betroffenenrechte.rs` (Konto weg heißt Daten weg), `muell.rs` (die Bytes
gelöschter Anhänge verschwinden auch bei einem Fehlschlag nicht aus der
Warteschlange), `tresor.rs` (verschlüsselt abgelegt, unverschlüsselt gelesen),
`medien_auslieferung.rs`, `bremse.rs`, `abrechnen.rs`, `listen.rs` und
`migrationen.rs`.
