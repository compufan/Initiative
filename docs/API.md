# API-Referenz

Alles unter `/api/v1`. Die Rust-API (`apps/api`) ist die Quelle der Wahrheit;
`packages/shared` spiegelt denselben Vertrag für die PWA, und
`apps/web/src/lib/api.ts` ist der getippte Client, den alle Frontend-Module
benutzen.

```
Basis-URL:   {PUBLIC_API_URL}/api/v1        z. B. https://deine-domain.de/api/v1
WebSocket:   {PUBLIC_API_URL}/ws            außerhalb des Präfixes
Healthcheck: {PUBLIC_API_URL}/healthz       außerhalb des Präfixes
```

## Grundregeln

- **Format**: JSON in beide Richtungen, Feldnamen in **camelCase**, Zeitangaben
  als RFC 3339 in UTC (`2026-08-24T10:00:00Z`), IDs als **UUID v7** – zeitlich
  sortierbar, deshalb funktioniert Keyset-Pagination ohne Extra-Index.
- **Authentifizierung**: `Authorization: Bearer <accessToken>`.
  Der WebSocket nimmt ein Einmal-Ticket in der Adresse (siehe
  [Realtime-Protokoll](#realtime-protokoll)); Medien gehen über den Medien-Keks.
- **Listen** antworten immer als `{ "items": [...], "nextCursor": "…" | null }`.
  Fehlt `nextCursor`, ist die Liste vollständig.
- **Löschen** antwortet mit `204` ohne Rumpf, **Anlegen** mit `201`.
- **Schreiben** geht über REST, **Lesen im Betrieb** über den WebSocket. REST
  wird nur beim Kaltstart und zum Nachladen älterer Nachrichten gebraucht.

## Authentifizierung im Detail

|                  |                                                                                  |
| ---------------- | -------------------------------------------------------------------------------- |
| Passwort-Hash    | Argon2id                                                                         |
| Access-Token     | HS256-JWT, **15 Minuten** (`ACCESS_TOKEN_TTL`)                                   |
| Refresh-Token    | 48 Zufallsbytes, nur als SHA-256-Hash gespeichert, **rotiert bei jedem Refresh** |
| Refresh-Laufzeit | 60 Tage (`REFRESH_TOKEN_TTL_DAYS`)                                               |

```bash
# 1. Anmelden
curl -X POST https://api.example.com/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"anna","password":"passwort123"}'
```

```json
{
  "accessToken": "eyJhbGciOiJIUzI1NiIs…",
  "expiresIn": 900,
  "refreshToken": "9f2c…",
  "user": { "id": "018f…", "username": "anna", "displayName": "Anna Berger", "…": "…" }
}
```

```bash
# 2. Damit arbeiten
curl https://api.example.com/api/v1/conversations \
  -H "authorization: Bearer $ACCESS_TOKEN"

# 3. Vor Ablauf erneuern – der alte Refresh-Token ist danach entwertet
curl -X POST https://api.example.com/api/v1/auth/refresh \
  -H 'content-type: application/json' \
  -d '{"refreshToken":"9f2c…"}'
```

Der Client in `apps/web/src/lib/api.ts` erneuert automatisch, sobald weniger als
30 Sekunden Restlaufzeit bleiben, und wiederholt eine `401` genau einmal nach
einem Refresh.

### Refresh-Token im Keks (Browser)

Ein Browser-Client hält den Refresh-Token **nicht** selbst: Er steht in einem
Keks, den kein Skript der Seite lesen kann.

```
Set-Cookie: initiative_erneuern=<token>; Path=/api/v1/auth/refresh; Max-Age=<60 Tage>;
            HttpOnly; SameSite=Strict[; Secure]
```

- **Pfad** nur `/api/v1/auth/refresh`: `POST` erneuert, `DELETE` meldet ab.
  Keine andere Anfrage trägt den Keks. Kein `Domain` – er gilt nur für den
  Namen, der ihn gesetzt hat.
- **SameSite=Strict**, wenn App und API unter demselben Namen laufen (auch mit
  verschiedenen Häfen, etwa der Vite-Proxy). Getrennte Domains über https:
  `SameSite=None; Secure` – dann muss `CORS_ORIGINS` die App ausdrücklich nennen.
  Getrennte Domains über http: kein Keks, der Token kommt wie früher im Rumpf.
- **Secure**, sobald `PUBLIC_API_URL` https ist. Über http (Entwicklung) fehlt
  es, damit der Keks auch in Safari und im Heimnetz ankommt.
- **CSRF**: Wer mit dem Keks erneuert oder abmeldet, schickt den Kopf
  `X-Initiative-Sitzung: keks`; eine mitgeschickte `Origin` muss eine bekannte
  Herkunft sein (`PUBLIC_APP_URL`, `PUBLIC_API_URL`, `CORS_ORIGINS` ohne `*`,
  ausserhalb von `production` die lokalen Adressen). Sonst `403`.

Mit dem Kopf `X-Initiative-Sitzung` schicken auch `login`, `register` und
`passkeys/login/finish` den Token **nicht** im Rumpf, wenn der Keks gesetzt
werden konnte (`refreshToken` fehlt dann in der `AuthSession`). Ohne den Kopf
(ältere Clients, `curl`) bleibt alles wie oben – **Übergang**: Wer den Token im
Rumpf schickt, wird weiter bedient und bekommt den Keks zusätzlich gesetzt. Der
Web-Client legt einen alten Token aus `localStorage` beim ersten Erneuern ein
letztes Mal im Rumpf vor und schreibt den Eintrag danach ohne ihn neu.

```bash
# Erneuern über den Keks (Browser macht das mit credentials: 'include')
curl -X POST https://api.example.com/api/v1/auth/refresh \
  -H 'x-initiative-sitzung: keks' -H 'origin: https://app.example.com' \
  -H 'content-type: application/json' -d '{}' \
  --cookie 'initiative_erneuern=…'
```

Ein gerade rotierter Refresh-Token gilt **30 Sekunden** lang noch einmal und
liefert dann dieselbe neue Sitzung (denselben neuen Refresh-Token, ein frisches
Zugriffstoken) – für eine Antwort, die unterwegs verloren ging, oder zwei Tabs,
die gleichzeitig erneuern. **Danach** nur noch, solange den neuen
Token niemand eingelöst hat (das Gerät hat ihn nie bekommen, etwa weil iOS die
App mitten im Erneuern eingefroren hat). Ist auch er schon eingelöst, gilt das
als Wiederverwendung: Alle Sitzungen des Kontos enden.

---

## Fehlerstruktur

Jeder Fehler – egal aus welchem Modul – sieht gleich aus:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Eingabe konnte nicht verarbeitet werden",
    "details": [
      { "path": "username", "message": "mindestens 3 Zeichen" },
      { "path": "password", "message": "mindestens 8 Zeichen" }
    ]
  }
}
```

`details` fehlt, wenn es nichts zu ergänzen gibt.

| HTTP | `code`                   | Wann                                                                                           |
| ---- | ------------------------ | ---------------------------------------------------------------------------------------------- |
| 400  | `bad_request`            | Anfrage ergibt fachlich keinen Sinn (unbekanntes Spiel, ungültiger Zug, veralteter Spielstand) |
| 401  | `unauthorized`           | Kein, abgelaufenes oder falsches Token (`Nicht angemeldet`, `Sitzung abgelaufen`)              |
| 403  | `forbidden`              | Angemeldet, aber nicht berechtigt (kein Chat-Mitglied, fremder Anhang)                         |
| 404  | `not_found`              | Objekt existiert nicht – oder darf nicht einmal erahnt werden                                  |
| 409  | `conflict`               | Kollision, z. B. Benutzername vergeben                                                         |
| 413  | `payload_too_large`      | Datei über dem Limit der jeweiligen Art                                                        |
| 415  | `unsupported_media_type` | MIME-Typ für diese Anhangsart nicht erlaubt                                                    |
| 422  | `validation_failed`      | Feldprüfung fehlgeschlagen, `details` nennt jedes Feld                                         |
| 500  | `internal_error`         | Unerwartet. Details stehen nur im Serverlog, nie in der Antwort                                |

Der Client ergänzt zwei eigene Codes, die nie vom Server kommen:
`offline` (Status `0`, kein Netz) und `request_failed` (Antwort war kein JSON).

---

## Auth

| Methode | Pfad                          | Auth   | Request-Body                                       | Antwort                          |
| ------- | ----------------------------- | ------ | -------------------------------------------------- | -------------------------------- |
| POST    | `/auth/register`              | –      | `{ username, password, displayName, inviteCode? }` | `201` `AuthSession`              |
| POST    | `/auth/login`                 | –      | `{ username, password }`                           | `200` `AuthSession`              |
| POST    | `/auth/refresh`               | Keks¹  | `{ refreshToken? }`                                | `200` `AuthSession` (neues Paar) |
| DELETE  | `/auth/refresh`               | Keks¹  | –                                                  | `204`, löscht beide Kekse        |
| POST    | `/auth/logout`                | –      | `{ refreshToken }`                                 | `204`                            |
| GET     | `/auth/me`                    | Bearer | –                                                  | `200` `SelfUser`                 |
| POST    | `/auth/password`              | Bearer | `{ currentPassword, newPassword }`                 | `204`                            |
| POST    | `/auth/calendar-token/rotate` | Bearer | –                                                  | `200` `{ calendarToken }`        |

¹ Keks `initiative_erneuern` plus Kopf `X-Initiative-Sitzung` (siehe
[Refresh-Token im Keks](#refresh-token-im-keks-browser)); ein `refreshToken` im
Rumpf geht vor und braucht weder Keks noch Kopf.

`inviteCode` ist nur bei `REGISTRATION_MODE=invite` nötig; bei `closed` lehnt die
Registrierung grundsätzlich ab. `rotate` entwertet das alte ICS-Abo – praktisch,
wenn der Feed-Link irgendwo gelandet ist, wo er nicht hingehört.

**AuthSession**

```json
{
  "accessToken": "…",
  "expiresIn": 900,
  "refreshToken": "…",
  "user": { "…": "SelfUser" }
}
```

`refreshToken` fehlt, wenn die Anfrage `X-Initiative-Sitzung` trug und der
Keks gesetzt wurde.

**SelfUser** = `User` + `calendarToken` + `settings` (freies JSON-Objekt der PWA).

**User**

```json
{
  "id": "018f…",
  "username": "anna",
  "displayName": "Anna Berger",
  "avatarUrl": "https://api.example.com/api/v1/media/018f…",
  "bio": "Wandert gern.",
  "accent": "#4f7cff",
  "lastSeenAt": "2026-08-24T09:58:12Z",
  "createdAt": "2026-06-01T12:00:00Z"
}
```

## Passkeys

Anmelden ohne Passwort, nach WebAuthn. Der Server hält den Zustand einer
laufenden Registrierung oder Anmeldung in `webauthn_states`; jeder Ablauf
besteht deshalb aus zwei Anfragen.

| Methode | Pfad                        | Auth   | Request                             | Antwort                        |
| ------- | --------------------------- | ------ | ----------------------------------- | ------------------------------ |
| GET     | `/passkeys`                 | Bearer | –                                   | `200` `Passkey[]`              |
| DELETE  | `/passkeys/{id}`            | Bearer | –                                   | `200` `{ removed: true }`      |
| PATCH   | `/passkeys/{id}`            | Bearer | `{ label }`                         | `200` `Passkey`                |
| POST    | `/passkeys/register/start`  | Bearer | –                                   | `200` `{ requestId, options }` |
| POST    | `/passkeys/register/finish` | Bearer | `{ requestId, label?, credential }` | `200` `Passkey`                |
| POST    | `/passkeys/login/start`     | –      | `{ username }` (Name oder E-Mail)   | `200` `{ requestId, options }` |
| POST    | `/passkeys/login/finish`    | –      | `{ requestId, credential }`         | `200` `AuthSession`            |

`login/start` antwortet für **jeden** Namen gleich – auch für einen ohne
Passkey oder einen, den es nicht gibt. Dort steht in `allowCredentials` eine
aus dem Namen abgeleitete Schein-Kennung (bei jeder Anfrage dieselbe); das
Gerät findet dazu keinen Schlüssel, und `login/finish` endet mit `401`. Sonst
ließe sich abfragen, welche Namen es gibt und wer Passkeys nutzt.

`options` ist unverändert das, was `navigator.credentials` erwartet
(`PublicKeyCredentialCreationOptions` bzw. `…RequestOptions`); `credential` ist
unverändert das, was das Gerät zurückgibt. `requestId` verknüpft beide Hälften.

**Passkey** = `{ id, label, lastUsedAt, createdAt }`. Zwei Abweichungen von den
Grundregeln oben, die hier so gewachsen sind: `GET /passkeys` antwortet mit
einem nackten Array statt `{ items }`, und `DELETE` mit `200 { removed: true }`
statt `204`.

Die Anmeldung mit Passkey fragt **nicht** nach dem zweiten Faktor.

Die **Relying Party ID** ist der nackte Hostname der App und lässt sich über
`WEBAUTHN_RP_ID` auf eine übergeordnete Ebene setzen. Ein Passkey gilt für
genau den Namen, unter dem er angelegt wurde – wer unter einer Unterdomain
anfängt, kann später nicht mehr auf die Hauptdomain umziehen, ohne dass alle
ihre Schlüssel verlieren. Diese Entscheidung fällt einmal.

## Zweiter Faktor (TOTP)

Freiwillig, RFC 6238 (SHA1, sechs Stellen, 30 s, ±1 Schritt). Ist er an,
antwortet `POST /auth/login` nach richtigem Passwort mit
`200 { zweiterFaktor: { anfrage, gueltigBis } }` statt einer Sitzung; die
Anfrage gilt fünf Minuten und fünf Versuche.

| Methode | Pfad                          | Auth   | Request              | Antwort                                                 |
| ------- | ----------------------------- | ------ | -------------------- | ------------------------------------------------------- |
| POST    | `/auth/login/zweiter-faktor`  | –      | `{ anfrage, code }`  | `200` `AuthSession`                                     |
| GET     | `/zweiter-faktor`             | Bearer | –                    | `200` `{ aktiv, aktivSeit, ersatzcodesOffen, pflicht }` |
| POST    | `/zweiter-faktor/einrichten`  | Bearer | `{ passwort }`       | `200` `{ schluessel, uri, qrSvg }`                      |
| POST    | `/zweiter-faktor/aktivieren`  | Bearer | `{ code }`           | `200` `{ ersatzcodes }` (nur dieses Mal)                |
| POST    | `/zweiter-faktor/ersatzcodes` | Bearer | `{ passwort, code }` | `200` `{ ersatzcodes }`                                 |
| POST    | `/zweiter-faktor/aus`         | Bearer | `{ passwort, code }` | `204`                                                   |
| GET/PUT | `/admin/zweiter-faktor`       | Admin  | `{ adminsPflicht }`  | `200` `{ adminsPflicht }`                               |

`code` ist ein Code aus der App oder ein Ersatzcode (`XXXX-XXXX-XXXX`, je
einmal gültig). Ein schon benutzter Zeitschritt gilt nicht noch einmal.

## Benutzer

| Methode | Pfad               | Auth   | Request                                                  | Antwort                   |
| ------- | ------------------ | ------ | -------------------------------------------------------- | ------------------------- |
| GET     | `/users`           | Bearer | Query `q` (Pflicht), `limit` (Standard 20)               | `200` `{ items: User[] }` |
| GET     | `/users/batch`     | Bearer | Query `ids` (kommagetrennt)                              | `200` `{ items: User[] }` |
| GET     | `/users/{id}`      | Bearer | –                                                        | `200` `User`              |
| PATCH   | `/users/me`        | Bearer | `{ displayName?, bio?, avatarAttachmentId?, settings? }` | `200` `SelfUser`          |
| GET     | `/users/me/export` | Bearer | –                                                        | `200` `application/json`  |
| DELETE  | `/users/me`        | Bearer | `{ password }`                                           | `204`                     |

`bio` und `avatarAttachmentId` verstehen `null` als „löschen"; fehlt das Feld,
bleibt es unverändert. Eine Profiländerung wird als `user.updated` an alle
Kontakte gesendet.

`/users/batch` holt viele Profile in einer Anfrage – die App braucht das für
Absendernamen, sobald sie einen Chat aus dem Offline-Cache öffnet.

**Auskunft und Löschung** (Art. 15 und 17 DSGVO) sind Endpunkte, keine
E-Mail-Adresse: `/users/me/export` gibt alles heraus, was zum Konto gespeichert
ist; `DELETE /users/me` löscht es. Was dabei mitgeht und was bleibt, prüft
`apps/api/tests/betroffenenrechte.rs` – unter anderem, dass gelöschte Anhänge
in `storage_muell` landen und ihre Bytes anschließend verschwinden. Eine
Ausnahme gibt es: Das **letzte** Konto mit Verwaltungsrechten darf nicht gehen,
sonst käme niemand mehr in die Verwaltung – erst jemand anderen zum Verwalter
machen.

## Chats

| Methode      | Pfad                                       | Auth           | Request                                                                                                                                                | Antwort                                                                     |
| ------------ | ------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| GET          | `/conversations`                           | Bearer         | Query `archived` (`true`/`false`)                                                                                                                      | `200` `{ items: Conversation[] }`                                           |
| POST         | `/conversations`                           | Bearer         | `{ type: 'direct'\|'group', memberIds[], title?, avatarAttachmentId? }`                                                                                | `201` `Conversation` (`200`, wenn der Direktchat schon existiert)           |
| GET          | `/conversations/{id}`                      | Bearer         | –                                                                                                                                                      | `200` `Conversation`                                                        |
| PATCH        | `/conversations/{id}`                      | Bearer         | `{ title?, avatarAttachmentId?, description?, settings?, mutedUntil?, archived?, pinned?, markedUnread?, notifyLevel?, notifyPreview?, hintergrund? }` | `200` `Conversation`                                                        |
| POST         | `/conversations/{id}/members`              | Bearer         | `{ memberIds[] }`                                                                                                                                      | `200` `Conversation`                                                        |
| PATCH        | `/conversations/{id}/members/{userId}`     | Bearer         | `{ role?, nickname? }`                                                                                                                                 | `200` `Conversation`                                                        |
| DELETE       | `/conversations/{id}/members/{userId}`     | Bearer         | –                                                                                                                                                      | `204`                                                                       |
| POST         | `/conversations/{id}/read`                 | Bearer         | `{ messageId }`                                                                                                                                        | `200` `{ ok: true }`                                                        |
| POST         | `/conversations/{id}/leeren`               | Bearer         | –                                                                                                                                                      | `200` `Conversation` (geleert, nur für mich)                                |
| POST         | `/conversations/{id}/ausblenden`           | Bearer         | – (nur Direktchat)                                                                                                                                     | `204` – geleert und aus der Liste, bis Neues kommt                          |
| PUT          | `/conversations/angeheftet`                | Bearer         | `{ ids[] }` (oben zuerst, höchstens 5)                                                                                                                 | `204`                                                                       |
| GET/POST     | `/chat-ordner`                             | Bearer         | `{ name, chats[] }`                                                                                                                                    | `200` `{ items: Ordner[] }` / `201` `Ordner`                                |
| PATCH/DELETE | `/chat-ordner/{id}`                        | Bearer         | `{ name?, chats?, position? }`                                                                                                                         | `200` `Ordner` / `204`                                                      |
| GET/POST     | `/conversations/{id}/einladungen`          | Bearer (Admin) | `{ gueltigStunden?, maxUses?, freigabe }`                                                                                                              | `200` Liste / `201` Link                                                    |
| DELETE       | `/conversations/{id}/einladungen/{linkId}` | Bearer (Admin) | –                                                                                                                                                      | `204`                                                                       |
| GET          | `/conversations/{id}/anfragen`             | Bearer (Admin) | –                                                                                                                                                      | `200` `{ items: Anfrage[] }`                                                |
| POST         | `/conversations/{id}/anfragen/{anfrageId}` | Bearer (Admin) | `{ annehmen }`                                                                                                                                         | `204`                                                                       |
| GET          | `/beitritt/{token}`                        | Bearer         | – (gebremst)                                                                                                                                           | `200` Vorschau (Name, Bild, Beschreibung, Mitgliederzahl) / `404`           |
| POST         | `/beitritt/{token}`                        | Bearer         | – (gebremst)                                                                                                                                           | `200` `{ status: 'beigetreten'\|'angefragt'\|'mitglied', conversationId? }` |

**Je Mitglied** (nur für mich, Rundruf nur an meine Geräte): `mutedUntil`,
`archived`, `pinned` (höchstens 5, sonst `409`), `markedUnread` (fällt beim
Lesen), `notifyLevel` (`alle`/`erwaehnungen`/`aus`), `notifyPreview`,
`hintergrund` (Kennung aus `HINTERGRUENDE`). **Je Gruppe**: `description` (≤ 512)
und `settings` `{ nurAdminsSenden, nurAdminsInfo, langsamerModus }` – die
Schalter nur Admins; Titel/Bild/Beschreibung bei `nurAdminsInfo: false` auch
Mitglieder. Jede Gruppenänderung schreibt eine Systemzeile
(`conversation.renamed`, `conversation.avatar`, `conversation.avatar.removed`,
`conversation.description`, `conversation.settings`, `member.promoted`,
`member.demoted`, `owner.transferred`, `member.joined`, `member.approved`).

**Senden** (`POST …/messages`, Umfragen, Spiele) prüft `senden_erlaubt`:
`403` bei „nur Admins senden“ oder einer Sperre im Direktchat, `429` im
langsamen Modus; eine Wiederholung mit bekanntem `clientId` geht immer durch.

`mutedUntil` und `archived` gelten **pro Mitglied**, nicht für den ganzen Chat:
Wer stummschaltet, stört damit niemanden sonst. `mutedUntil: null` hebt die
Stummschaltung auf. Sich selbst zu entfernen bedeutet „Gruppe verlassen".

**Rangordnung**: `owner` > `admin` > `member`. Niemand ändert oder entfernt ein
gleich- oder höherrangiges Mitglied (sich selbst verlassen geht immer), und
die eigene Rolle ändert man nicht selbst. Ernannt wird bis zum eigenen Rang;
`role: "owner"` ist die **Übergabe** und geht nur vom Besitzer aus – er wird
dabei `admin`. Titel, Bild, Spitznamen anderer und Entfernen gibt es nur in
Gruppen; im Direktchat antworten sie mit `403`.

**Nachfolge**: Verlässt der Besitzer eine Gruppe oder löscht er sein Konto,
wird in derselben Transaktion der dienstälteste `admin` Besitzer, ohne Admin das
dienstälteste Mitglied (`joined_at`, bei Gleichstand die Kennung). Alle
Mitglieder bekommen `conversation.updated` und eine Systemzeile
`owner.changed` (Handelnder: der Nachfolger). Herabstufen kann sich der
Besitzer nicht selbst – abgeben geht nur als Übergabe oder durch Austritt.

**Conversation**

```json
{
  "id": "018f…",
  "type": "group",
  "title": "Wandergruppe",
  "avatarUrl": null,
  "createdBy": "018f…",
  "createdAt": "2026-06-01T12:00:00Z",
  "updatedAt": "2026-08-24T09:00:00Z",
  "members": [
    {
      "userId": "018f…",
      "role": "owner",
      "joinedAt": "2026-06-01T12:00:00Z",
      "nickname": null,
      "lastReadMessageId": "018f…",
      "user": { "…": "User" }
    }
  ],
  "lastMessage": { "…": "Message" },
  "unreadCount": 3,
  "mutedUntil": null,
  "archived": false
}
```

## Sperren, Meldungen, Geräte

| Methode | Pfad                     | Auth   | Request                                     | Antwort                                        |
| ------- | ------------------------ | ------ | ------------------------------------------- | ---------------------------------------------- |
| GET     | `/blockiert`             | Bearer | –                                           | `200` `{ items: User[] }`                      |
| PUT     | `/users/{id}/block`      | Bearer | –                                           | `204`                                          |
| DELETE  | `/users/{id}/block`      | Bearer | –                                           | `204`                                          |
| POST    | `/meldungen`             | Bearer | `{ userId?, messageId?, grund, freitext? }` | `201`                                          |
| GET     | `/admin/meldungen`       | Admin  | Query `status`                              | `200` `{ items: Meldung[] }`                   |
| PATCH   | `/admin/meldungen/{id}`  | Admin  | `{ status?, notiz? }`                       | `200` `Meldung`                                |
| GET     | `/auth/sitzungen`        | Bearer | –                                           | `200` `{ items: Sitzung[] }` (aktuelle zuerst) |
| DELETE  | `/auth/sitzungen/{id}`   | Bearer | –                                           | `204`                                          |
| POST    | `/auth/sitzungen/andere` | Bearer | –                                           | `200` `{ beendet }`                            |

Privatsphäre steht in `settings.privacy` (`PATCH /users/me`):
`{ lastSeen, online: 'alle'|'kontakte'|'niemand', readReceipts, typing: boolean }`.
Der Server filtert danach Profile, Lesezeichen und die Ereignisse `presence`,
`typing`, `read.updated`.

## Nachrichten

| Methode | Pfad                           | Auth   | Request                                                              | Antwort                                  |
| ------- | ------------------------------ | ------ | -------------------------------------------------------------------- | ---------------------------------------- |
| GET     | `/conversations/{id}/messages` | Bearer | Query `limit` (Standard 50, max 100), `before`, `after`              | `200` `{ items: Message[], nextCursor }` |
| POST    | `/conversations/{id}/messages` | Bearer | `{ type?, body?, attachmentIds?, replyToId?, clientId?, metadata? }` | `201` `Message`                          |
| GET     | `/messages/{id}`               | Bearer | –                                                                    | `200` `Message`                          |
| PATCH   | `/messages/{id}`               | Bearer | `{ body }`                                                           | `200` `Message`                          |
| DELETE  | `/messages/{id}`               | Bearer | –                                                                    | `204`                                    |
| PUT     | `/messages/{id}/reactions`     | Bearer | `{ emoji }`                                                          | `200` `{ reactions: Reaction[] }`        |
| DELETE  | `/messages/{id}/reactions`     | Bearer | Query `emoji`                                                        | `200` `{ reactions: Reaction[] }`        |
| GET     | `/search/messages`             | Bearer | Query `q` (Pflicht), `conversationId?`, `limit?`                     | `200` `{ items: Message[] }`             |

**Blättern.** `before=<messageId>` liefert ältere Nachrichten (rückwärts),
`after=<messageId>` neuere (zum Aufholen nach einer Trennung). `nextCursor` wird
nur beim Rückwärtsblättern gesetzt und enthält die ID der ältesten gelieferten
Nachricht.

**Idempotenz.** `clientId` ist eine vom Client erzeugte Kennung. Wird dieselbe
Nachricht zweimal gesendet – etwa weil die Outbox nach einem Verbindungsabbruch
erneut zuschlägt – kommt die bereits gespeicherte Nachricht zurück, statt einer
zweiten.

**Typen**: `text`, `image`, `video`, `audio`, `file`, `sticker`, `poll`, `event`,
`game`, `system`, `location`, `contact`. `system` kann nicht gesendet werden – das macht der Server bei
Ereignissen wie „X ist der Gruppe beigetreten".

Eine Nachricht braucht mindestens eines von: Text, Anhang oder einen Sticker
(`metadata.stickerId`). Grenzen: Text max. 8000 Zeichen, max. 10 Anhänge,
`clientId` max. 64 Zeichen ohne `:` (der gehört den Schlüsseln des Servers).

`metadata` vom Client ist eine **Positivliste**: `stickerId`, `forwardedFrom`
(`{ conversationId, messageId }`) und `module` (Objekt), zusammen höchstens
4 KB. `system`, `eventId`, `erinnerung`, `pollId` und `gameSessionId` setzt nur
der Server; jeder andere Schlüssel ergibt `400`. Ein Sticker geht nur in den
Chat, wenn sein Paket öffentlich, eigen oder installiert ist oder er in diesem
Chat schon sichtbar gesendet wurde.

**Message**

```json
{
  "id": "018f…",
  "conversationId": "018f…",
  "senderId": "018f…",
  "type": "image",
  "body": "Aussicht vom Gipfel",
  "attachments": [{ "…": "Attachment" }],
  "replyToId": null,
  "replyTo": null,
  "metadata": {},
  "reactions": [{ "emoji": "👍", "userIds": ["018f…"] }],
  "clientId": "c-8f21…",
  "createdAt": "2026-08-24T09:00:00Z",
  "editedAt": null,
  "deletedAt": null
}
```

Nachrichten mit Bezug tragen zusätzlich das aufgelöste Objekt: `poll`, `event`,
`game` oder `sticker`. Das erledigen die **Message-Expander** der Module – der
Messenger-Kern weiß nichts von Umfragen oder Spielen (siehe
[EXTENDING.md](EXTENDING.md)).

Gelöschte Nachrichten verschwinden nicht aus der Liste: `deletedAt` ist gesetzt,
`body` und `attachments` sind leer – so bleibt der Verlauf lückenlos.

### Zweite Welle: Erwähnungen, Bearbeiten, Anheften, Geplant, Selbstlöschen, Einmal, Vorschau, Standort

| Methode      | Pfad                                 | Request                                                                        | Antwort / Regeln                                                                                                                                         |
| ------------ | ------------------------------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PATCH        | `/messages/{id}`                     | `{ body, mentions? }`                                                          | Text und Bildunterschriften, **15 min** nach dem Senden; alte Fassung → `message_edits`; sonst `403`                                                     |
| GET          | `/messages/{id}/bearbeitungen`       | –                                                                              | `{ items: [{ body, am }], aktuell, gesendetAm }` – für alle, die die Nachricht sehen                                                                     |
| DELETE       | `/messages/{id}?scope=all`           | –                                                                              | eigene **48 h**, Admins in Gruppen ohne Frist; sonst `403`                                                                                               |
| GET          | `/conversations/{id}/erwaehnungen`   | –                                                                              | `{ items: messageId[] }` – ungelesene Erwähnungen (max. 50)                                                                                              |
| PUT/DELETE   | `/messages/{id}/anheften`            | –                                                                              | `201`/`200` bzw. `204`; max. 3 je Chat (älteste fällt heraus); Rechte: Direktchat beide, Gruppe nach `nurAdminsInfo`; Ereignis `conversation.angeheftet` |
| GET          | `/conversations/{id}/angeheftet`     | –                                                                              | `{ items: Message[] }`, neueste zuerst                                                                                                                   |
| GET/POST     | `/conversations/{id}/geplant`        | `{ type?, body?, attachmentIds?, replyToId?, metadata?, sendenUm, zeitzone? }` | nur eigene; `sendenUm` > jetzt + 30 s, ≤ 1 Jahr                                                                                                          |
| PATCH/DELETE | `/geplant/{id}`                      | `{ body?, sendenUm?, zeitzone? }`                                              | nur `geplant`/`fehlgeschlagen`; Löschen räumt ungebundene Anhänge                                                                                        |
| POST         | `/geplant/{id}/jetzt`                | –                                                                              | `{ messageId }` (Wiederholung: dieselbe); Wiederholungsschlüssel `geplant:<id>`                                                                          |
| PUT          | `/conversations/{id}/selbstloeschen` | `{ sekunden: 86400 \| 604800 \| 7776000 \| null }`                             | `Conversation`; Systemzeile; neue Nachrichten bekommen `expiresAt`                                                                                       |
| GET          | `/messages/{id}/einmal/{anhangId}`   | –                                                                              | Bytes, `Cache-Control: no-store`; je Person genau einmal, danach `410`; Absender `403`                                                                   |
| POST         | `/link-vorschau`                     | `{ url }`                                                                      | `{ url, titel, beschreibung, seite, bildId, bildUrl }`; nur mit `settings.linkVorschauen`; `400` interne/ungültige Adresse, `502` nicht abrufbar         |
| PUT          | `/messages/{id}/standort`            | `{ lat, lon, genauigkeit? }`                                                   | nur eigene laufende Live-Freigabe; danach `410`                                                                                                          |
| POST         | `/messages/{id}/standort/beenden`    | –                                                                              | beendet die Live-Freigabe                                                                                                                                |
| GET          | `/orte/rueckwaerts`                  | Query `lat`, `lon`                                                             | `{ item: Ort \| null, quelle }` (Photon reverse, Punkt auf 4 Stellen gerundet)                                                                           |

Neue `metadata`-Schlüssel vom Client: `mentions` (Kennungen, nur Mitglieder,
max. 50), `mentionsAlle` (`true`, nur Admins in Gruppen, gebremst),
`einmalAnsehen` (`true`, nur `image`/`video` ohne Text), `linkVorschau`
(`{ url, titel?, beschreibung?, seite?, bildId? }` – `url` muss im Text stehen,
`bildId` ein eigener freier Anhang), `kontakt` (`{ userId }`, nur bei Typ
`contact`, nur eigene Kontakte ohne Sperre), `standort` (`{ lat, lon,
genauigkeit?, adresse?, live?: { minuten: 15 | 60 } }`, nur bei Typ `location`;
`live.bis` setzt der Server). Vom Server ergänzt: `einmalStatus`,
`linkVorschau.bildUrl`, `kontaktProfil`. `Conversation` trägt zusätzlich
`selbstloeschenS` und `ungeleseneErwaehnungen`; `Poll` trägt `quiz` und – nach
der eigenen Stimme, für die Erstellerin oder nach dem Ende – `aufloesung`
(`{ richtig: optionId[], erklaerung }`).

## Medien

| Methode | Pfad                               | Auth           | Request                                                                                 | Antwort                                                                                                                                                               |
| ------- | ---------------------------------- | -------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST    | `/media/uploads`                   | Bearer         | `{ kind, mime, size, fileName? }`                                                       | `201` `CreateUploadResult`                                                                                                                                            |
| POST    | `/media/uploads/{id}/data`         | Bearer         | `multipart/form-data`, Feld `file`                                                      | `200` `Attachment`                                                                                                                                                    |
| POST    | `/media/uploads/{id}/complete`     | Bearer         | `{ width?, height?, durationMs?, waveform?, previewDataUrl? }`                          | `200` `Attachment`                                                                                                                                                    |
| GET     | `/media/grenzen`                   | Bearer         | –                                                                                       | `200` `{ maxUploadBytes{art}, direktUploadMax{art}, stueckGroesse, uploadMaxBytes }` – die wirksamen Grenzen (`UPLOAD_MAX_BYTES`); die App lädt sie einmal je Sitzung |
| POST    | `/media/stuecke`                   | Bearer         | `{ kind, mime, size, fileName?, sha256? }`                                              | `201` Stand (siehe unten)                                                                                                                                             |
| GET     | `/media/stuecke/{id}`              | Bearer         | –                                                                                       | `200` Stand – welche Stücke schon da sind                                                                                                                             |
| PUT     | `/media/stuecke/{id}`              | Bearer         | Rumpf roh, Header `Content-Range: bytes a-b/size`, optional `X-Stueck-Sha256: <64 Hex>` | `200` Stand; bei falscher Summe `422` und das Stück ist **nicht** gebucht (Client sendet es noch einmal)                                                              |
| POST    | `/media/stuecke/{id}/abschliessen` | Bearer         | `{ width?, height?, durationMs?, waveform?, previewDataUrl? }`                          | `200` `Attachment` plus `sha256` – die Gesamt-Prüfsumme, die der Server beim Abschluss gerechnet und in `attachments.sha256` abgelegt hat                             |
| DELETE  | `/media/stuecke/{id}`              | Bearer         | –                                                                                       | `204` – Sitzung, Teildatei und Anhang weg                                                                                                                             |
| GET     | `/media/{id}`                      | – (Capability) | Header `Range` erlaubt                                                                  | `200`/`206` Binärdaten oder `302` auf eine signierte URL                                                                                                              |
| GET     | `/media/{id}/bytes`                | – (Capability) | Header `Range` erlaubt                                                                  | wie oben, aber **nie** als Weiterleitung                                                                                                                              |
| GET     | `/media/{id}/download`             | – (Capability) | –                                                                                       | wie oben, mit `Content-Disposition: attachment`                                                                                                                       |
| GET     | `/media/{id}/zugriff`              | Bearer         | –                                                                                       | Wer diese Datei sieht und warum – nur für den Besitzer                                                                                                                |
| DELETE  | `/media/{id}`                      | Bearer         | –                                                                                       | `204` (nur eigene, noch nicht gesendete Anhänge)                                                                                                                      |
| PATCH   | `/media/prioritaet`                | Bearer         | `{ ids: string[], prioritaet }`                                                         | `200` `{ geaendert, abgelehnt: string[] }`                                                                                                                            |
| POST    | `/media/teilen`                    | Bearer         | `{ ids: string[], conversationId, body? }`                                              | `200` `Message` – dieselben Dateien, eine neue Nachricht                                                                                                              |

### `PATCH /media/prioritaet` – wann eine Datei ausgelagert wird

`prioritaet` ist `niedrig`, `normal` (Standard) oder `hoch`. Sie entscheidet,
wann eine Datei auf den grossen, langsamen Speicher wandert – siehe
[DEPLOYMENT.md](DEPLOYMENT.md#zweite-ebene-die-grosse-langsame-ablage).

Ändern darf sie, wer die Datei **hochgeladen** hat oder wer **Änderungsrecht
auf einem Sammlungseintrag** hat, in dem sie liegt. Ansehen genügt nicht.

Es gibt **keinen Fehler für die ganze Liste**: Was nicht geht, steht in
`abgelehnt`. Wer zwanzig Dateien auswählt und bei einer das Recht nicht hat,
bekommt die neunzehn – und erfährt, dass eine übrig blieb.

### `POST /media/teilen` – dieselbe Datei in einen anderen Chat

Der gewöhnliche Weg (`attachmentIds` beim Senden einer Nachricht) geht hier
nicht: Er verlangt einen Anhang, der an keiner Nachricht hängt und vom Absender
selbst hochgeladen wurde. Beides ist richtig so und schliesst das Weitergeben
aus.

Weitergeben legt deshalb eine **zweite Zeile auf derselben Datei** an – gleicher
`storage_key`, `quelle_id` aufs Original. Ein Video von 200 MB, dreimal
weitergegeben, belegt einmal Platz. Wer eine der Zeilen löscht, rührt die Bytes
nicht an, solange eine andere steht.

Wer die Quelldatei nicht sehen darf, bekommt `403` – sonst wäre „teilen" ein Weg
an jeder Zugriffsprüfung vorbei.

**Ablauf in drei Schritten**

```
1. POST /media/uploads          → { attachmentId, strategy, uploadUrl, headers, expiresAt }
2. strategy = "presigned"       → PUT uploadUrl mit den gelieferten headers (direkt zu R2/S3)
   strategy = "direct"          → POST uploadUrl als multipart/form-data, Feld "file"
3. POST /media/uploads/{id}/complete   → Maße, Dauer, Wellenform, Vorschau nachreichen
4. attachmentId in attachmentIds der Nachricht mitschicken
```

Bei `strategy: "direct"` (also `STORAGE_DRIVER=local`) erledigt Schritt 2 den
Abschluss gleich mit – Schritt 3 ist dann nur für Metadaten nötig.
`apps/web/src/lib/upload.ts` kapselt beide Wege.

**Arten und Grenzen**

| `kind`    | in einer Anfrage | in Stücken                 | Erlaubte MIME-Typen                                                              |
| --------- | ---------------- | -------------------------- | -------------------------------------------------------------------------------- |
| `image`   | 25 MB            | 25 MB                      | `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/avif`, `image/heic` |
| `video`   | 200 MB           | 4 GiB (`UPLOAD_MAX_BYTES`) | `video/mp4`, `video/webm`, `video/quicktime`, `video/x-matroska`                 |
| `audio`   | 50 MB            | 50 MB                      | `audio/webm`, `audio/ogg`, `audio/mpeg`, `audio/mp4`, `audio/aac`, `audio/wav`   |
| `file`    | 100 MB           | 4 GiB (`UPLOAD_MAX_BYTES`) | alle                                                                             |
| `sticker` | 4 MB             | – (nur in einer Anfrage)   | `image/webp`, `image/png`, `image/gif`                                           |

### Hochladen in Stücken – `/media/stuecke`

Für alles über 32 MiB (`LIMITS.stueckUploadAb`) nimmt die App diesen Weg; der
in einer Anfrage bleibt für kleine Dateien und ältere Clients bestehen. Der
Server hält dabei nie die Datei im Speicher: Jedes Stück geht im Strom an seine
Stelle einer dünn besetzten Teildatei (`UPLOAD_TEILE_DIR`), gemessen wuchs die
Speicherspitze bei 512 MiB um 10 MiB.

```
1. POST /media/stuecke { kind, mime, size, fileName?, sha256? }
     → 201 { sitzungId, attachmentId, groesse, stueckGroesse, anzahl,
             empfangen: [], empfangenBytes, status: "offen", ablaufAt }
2. je fehlendem Stück nr (0 … anzahl-1), gern 2–3 gleichzeitig, in jeder Reihenfolge:
     PUT /media/stuecke/{sitzungId}
       Content-Range: bytes {nr*stueckGroesse}-{ende}/{size}
       Rumpf: genau dieses Stück (das letzte ist kürzer)
     → 200 Stand
3. nach Abbruch / Neustart: GET /media/stuecke/{sitzungId} → `empfangen` sagt, was fehlt
4. POST /media/stuecke/{sitzungId}/abschliessen { width?, … } → Attachment (status "ready")
5. attachmentId wie gewohnt in attachmentIds der Nachricht
```

- **Stückgrösse** 8 MiB (`stueckGroesse` aus der Antwort benutzen, nicht
  festschreiben). Ein Stück muss auf einer Grenze anfangen und genau ein Stück
  lang sein, sonst `400`. Mehr Bytes als angesagt: `413`.
- **Doppelt** ist harmlos: Ein schon gebuchtes Stück wird angenommen und
  verworfen. Gebucht wird erst, wenn es vollständig auf der Platte ist – ein
  abgerissenes Stück fehlt einfach und wird wiederholt.
- **Abschliessen** prüft: alle Stücke da (sonst `409`, Sitzung bleibt offen),
  die ersten Bytes passen zur Art (Video/Ton/Bild; sonst `415`), die Prüfsumme
  stimmt (sonst `422` – die Sitzung ist dann verworfen, die Datei muss neu).
  Ein wiederholter Abschluss liefert denselben Anhang; läuft gerade einer,
  kommt `409` („gleich noch einmal fragen“).
- **Rechte:** Nur wer die Sitzung angelegt hat, sieht sie – für alle anderen
  `404`. Der unfertige Anhang ist wie bisher nur für den Hochladenden abrufbar.
- **Bremsen:** `413`, wenn die offenen Sitzungen eines Kontos zusammen über
  `UPLOAD_OFFEN_MAX_BYTES` lägen (Vorgabe 8 GiB); `429` ab 20 offenen
  Sitzungen; `507 insufficient_storage`, wenn auf der Platte nach allen offenen
  Sitzungen weniger als `UPLOAD_PLATTE_RESERVE_BYTES` frei bliebe.
- **Ablauf:** Nach `UPLOAD_SITZUNG_STUNDEN` (24) ohne Bewegung räumt ein
  stündlicher Dienst Sitzung, Teildatei und unfertigen Anhang weg (`ablaufAt`).

**Ausliefern grosser Dateien.** `GET /media/{id}` und `/download` streamen
immer (auch verschlüsselt nur die berührten Blöcke) und beantworten `Range`
mit `206` – `bytes=a-b`, `bytes=a-` (fortsetzbarer Download) und `bytes=-n`;
ein Anfang hinter dem Ende gibt `416`. Der Service Worker legt Antworten über
50 MB nicht in seinem Medienspeicher ab.

**Wie sich `<img src>` ausweist.** `<img>`, `<video>`, ein Download-Anker und
der Service Worker können keinen `Authorization`-Header setzen. Deshalb setzt
jede Sitzungsantwort (Registrieren, Anmelden, Erneuern) zusätzlich einen
**Medien-Keks**:

```
Set-Cookie: initiative_medien=<JWT typ=medien>; Path=/api/v1/media; HttpOnly; SameSite=Lax; Secure
```

Den schickt der Browser bei genau diesen Anfragen von selbst mit. Er trägt
`typ: "medien"` und nicht den Zugangstoken: Wer ihn abgreift, kommt damit an
keine andere Route, und ein Zugangstoken taugt umgekehrt nicht im Keks.
`Path` grenzt ein, wohin er überhaupt geschickt wird; `Abmelden` nimmt ihn
wieder weg.

Liegen App und API auf **fremden Stellen**, wird daraus `SameSite=None; Secure`
— das setzt `CORS_ORIGINS` mit ausdrücklichen Adressen voraus (bei `*` schaltet
der Server `allow_credentials(false)` ab, und der Browser verwirft die
Antwort). Ohne TLS ist dieser Fall nicht zu lösen; dort bleibt die
Medienanmeldung aus, statt die Bilder zu verlieren.

Wer darf was sehen? Eigene Anhänge immer; alles an einer Nachricht die
**heutigen** Mitglieder des Gesprächs (ein Austritt entzieht rückwirkend);
Profilbilder jede angemeldete Person; Gruppenbilder deren Mitglieder; Sticker
wie jedes andere Medium (öffentliches Paket, eigenes Paket, oder in einer
Nachricht eines eigenen Gesprächs); Sammlungsdateien nach den Rechten der
Sammlung einschliesslich eines Rechts an genau dieser Datei; Termindokumente,
wer den Termin sehen darf. Fehlt das Recht, antwortet die Route `404` – ob es
eine Datei mit dieser Kennung gibt, geht den Fragenden nichts an.

Mit `MEDIA_AUTH=false` lässt sich das abschalten; dann gilt wieder, dass die
Kennung allein genügt. Die Antwort trägt weiterhin `X-Robots-Tag: noindex,
nofollow, noarchive, noimageindex`, `X-Content-Type-Options: nosniff` und
(außer bei PDF) eine CSP mit `sandbox`. Mit R2/S3 antwortet der Endpunkt mit einer
Weiterleitung auf eine kurzlebige signierte URL (`SIGNED_URL_TTL`), lokal
streamt er selbst – inklusive `Range`-Unterstützung, damit man in ein Video
springen kann.

`/media/{id}/bytes` liefert dieselben Daten, aber **garantiert** durch die API.
Für `<img src>` ist die Umleitung zum Speicher richtig; für alles, was die
Bilddaten _lesen_ muss – Fotoeditor, Sticker daraus schneiden – ist sie ein
Problem: Nach einer Umleitung auf eine andere Herkunft schickt der Browser
`Origin: null`, und eine CORS-Regel auf die Adresse der App greift dann nicht
mehr. Das Ergebnis wäre ein Bild, das man sehen, aber nicht anfassen kann. Der
gerade Weg kostet Bandbreite – aber nur beim Bearbeiten, nicht beim Anschauen.

**Attachment**

```json
{
  "id": "018f…",
  "kind": "audio",
  "mime": "audio/webm",
  "size": 48213,
  "fileName": null,
  "width": null,
  "height": null,
  "durationMs": 7400,
  "waveform": [0.1, 0.8, 0.4],
  "previewDataUrl": null,
  "url": "https://api.example.com/api/v1/media/018f…",
  "status": "ready",
  "prioritaet": "normal",
  "ablage": "lokal",
  "createdAt": "2026-08-24T09:00:00Z"
}
```

`ablage` sagt, wo die Bytes gerade liegen: `lokal` auf dem Server, `fern` auf
dem grossen Speicher, `wandert` gerade unterwegs. Für den Abruf ändert das
nichts – dieselbe Adresse, dieselben Rechte, `Range` funktioniert genauso. Nur
das erste Laden dauert bei `fern` länger, und die Oberfläche kann das sagen,
statt langsam auszusehen.

## Medienübersicht und Export

| Methode | Pfad                                                                           | Zweck                                                                           |
| ------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `GET`   | `/conversations/{id}/anhaenge?art=medien\|dokumente\|links\|audio&vor=&limit=` | Eine Seite der Medienübersicht (neueste zuerst, `nextCursor` → `vor`).          |
| `POST`  | `/conversations/{id}/export`                                                   | `{ mitMedien, zeitzoneVersatz }` → `{ url, gueltigBis }` – fünf Minuten gültig. |
| `GET`   | `/chat-export/{karte}?medien=0\|1&tz=`                                         | Das ZIP im Strom (ohne Kopf: die Karte in der Adresse genügt).                  |

Sichtbar ist, was die fragende Person im Verlauf sieht: ab ihrer
Verlaufsgrenze (`sieht_ab`, auch nach „Chat leeren“), ohne „für mich
gelöscht“, ohne Gelöschtes, Abgelaufenes (`expires_at`) und einmal
Ansehbares (`metadata.einmalAnsehen`). `medien` sind Fotos und Videos,
`dokumente` Dateien, `audio` Sprachnachrichten und Audio; ein Eintrag ist
`{ messageId, senderId, createdAt, attachment }`. `links` liefert
`{ messageId, senderId, createdAt, url, text }` – Links werden beim Lesen aus
den Texten gezogen (`http(s)://`, `www.`). Der Export ist ein ZIP ohne
Kompression mit `chat.txt` (`TT.MM.JJ, HH:MM - Name: Text`) und optional
`medien/0001-name.ext` (höchstens 2 GiB); drei je Stunde und Person, zwei
gleichzeitig (sonst 429). Nichtmitglieder: 403; eine abgelaufene oder fremde
Karte: 401.

## Klingel-App für Android

| Methode         | Pfad               | Zweck                                                                                                                       |
| --------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `GET`           | `/klingel/app.apk` | Die App, vom Server unterschrieben. Ohne Anmeldung.                                                                         |
| `GET`, `DELETE` | `/klingel`         | Ist sie mit dieser Sitzung gekoppelt? / Kopplung lösen.                                                                     |
| `POST`          | `/klingel/code`    | Einmal-Code (15 Minuten) samt VAPID-Schlüssel.                                                                              |
| `POST`          | `/klingel/koppeln` | App: `{ code, endpoint, p256dh, auth, geraet }` → `{ geraet, name }`. Das Abo bekommt nur Anrufe und endet mit der Sitzung. |
| `POST`          | `/klingel/probe`   | App: `{ geraet, auth }` – einmal klingeln.                                                                                  |
| `POST`          | `/klingel/adresse` | App: neue Push-Adresse melden.                                                                                              |
| `POST`          | `/klingel/loesen`  | App: Kopplung lösen.                                                                                                        |

## Anrufe (1:1, WebRTC)

| Methode          | Pfad                                     | Zweck                                                                                                                                                                                               |
| ---------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`            | `/anrufe/ice`                            | `{ iceServers, gueltigBis, klingelnS }` für `RTCPeerConnection`; TURN mit Benutzer `Ablauf:Kennung` und Passwort `base64(HMAC-SHA1(TURN_SECRET, Benutzer))` (coturn `use-auth-secret`, 4 h).        |
| `GET`            | `/anrufe/{id}`                           | Zustand und SDPs eines Anrufs – nur für die beiden Beteiligten (sonst 404).                                                                                                                         |
| `GET`            | `/anrufe/{id}/mitschrift`                | `{ moeglich, sprachen }`: Kann der Server in diesem Anruf (auch Gruppenanruf) Sätze fürs Protokoll mitschreiben? Verschlüsselt oder ohne Inhaltsdienst: `false`.                                    |
| `POST`           | `/anrufe/{id}/mitschrift`                | Rohes PCM (16 kHz, mono, Int16 LE, höchstens 45 s) → `{ text }`. Nur für Anwesende, höchstens 40 je Minute; weder Ton noch Text werden gespeichert oder protokolliert.                              |
| `GET`            | `/office`                                | `{ an, endungen }`: Ist der Office-Editor eingerichtet, und was öffnet er?                                                                                                                          |
| `POST`           | `/office`                                | `{ art: "docx" \| "xlsx" \| "pptx", name }` → leere Datei als Anhang; alle, die sie sehen, dürfen sie bearbeiten.                                                                                   |
| `POST`           | `/office/{id}/oeffnen`                   | `{ sprache?, nurLesen? }` → Adresse des Editors und Ausweis (10 h, nur für diese Datei, Person und Sitzung). 404 ohne Zugriff, 403 bei verschlüsselten Dateien.                                     |
| `PUT`            | `/office/{id}/mitbearbeiten`             | Dürfen andere schreiben? Nur, wem die Datei gehört.                                                                                                                                                 |
| `GET` / `POST`   | `/office/{id}/fassungen[/{fassung}]`     | Frühere Stände; `POST` holt einen zurück.                                                                                                                                                           |
| `GET` / `POST`   | `/wopi/files/{instanz~datei}[/contents]` | WOPI, nur für den Editor im Netz der Dienste; der äussere Proxy sperrt den Weg.                                                                                                                     |
| `GET`            | `/zusammenfassung`                       | `{ an, hoechstens }`: Ist der Dienst `zusammenfasser` eingerichtet, und wie viele Zeichen gehen?                                                                                                    |
| `POST`           | `/zusammenfassung`                       | `{ conversationId, text }` → `202 { id }`. Nur Mitglieder, nie für verschlüsselte Chats, ein Auftrag je Person.                                                                                     |
| `GET` / `DELETE` | `/zusammenfassung/{id}`                  | `{ stand: "laeuft" \| "fertig" \| "gescheitert", text? }`, nur für die Person, die gefragt hat; `DELETE` bricht ab bzw. vergisst. Alles nur im Arbeitsspeicher, höchstens 30 Minuten nach dem Ende. |

Die Signalisierung läuft über die Echtzeit-Leitung (siehe unten). Der Server
leitet nur zwischen den beiden Mitgliedern eines **Direktchats** weiter, die
einander schreiben dürfen (Sperren in beide Richtungen). Zustände:
`klingelt → verbunden → beendet`, `klingelt → verpasst | abgelehnt`,
`besetzt`. Jeder Endzustand schreibt **genau eine** Systemzeile
(`metadata.system.kind = "anruf"`, `metadata.anruf = { id, status, video,
dauerS }`, Text „Verpasster Anruf“ oder „Anruf, 3:12“). Nach 45 s Klingeln ist
ein Anruf verpasst. Push: `kind: "anruf"` mit `tag: "anruf:{id}"` an alle
Geräte des Angerufenen; `anruf-ende`/`anruf-verpasst` ersetzen sie.

## Sticker

| Methode | Pfad                                        | Auth   | Request                                 | Antwort                                                  |
| ------- | ------------------------------------------- | ------ | --------------------------------------- | -------------------------------------------------------- |
| GET     | `/stickers/packs`                           | Bearer | –                                       | `200` `{ items: StickerPack[] }` (eigene + installierte) |
| POST    | `/stickers/packs`                           | Bearer | `{ name, isPublic? }`                   | `201` `StickerPack`                                      |
| GET     | `/stickers/discover`                        | Bearer | Query `q?`                              | `200` `{ items: StickerPack[] }` (öffentliche Pakete)    |
| GET     | `/stickers/packs/{id}`                      | Bearer | –                                       | `200` `StickerPack`                                      |
| PATCH   | `/stickers/packs/{id}`                      | Bearer | `{ name?, isPublic?, coverStickerId? }` | `200` `StickerPack`                                      |
| DELETE  | `/stickers/packs/{id}`                      | Bearer | –                                       | `204`                                                    |
| POST    | `/stickers/packs/{id}/stickers`             | Bearer | `{ attachmentId, emoji? }`              | `201` `StickerPack`                                      |
| DELETE  | `/stickers/packs/{id}/stickers/{stickerId}` | Bearer | –                                       | `204`                                                    |
| POST    | `/stickers/packs/{id}/install`              | Bearer | –                                       | `200` `StickerPack`                                      |
| DELETE  | `/stickers/packs/{id}/install`              | Bearer | –                                       | `204`                                                    |

Ändern und Löschen darf nur der Besitzer. Max. 120 Sticker pro Paket, Name max.
60 Zeichen. Der `attachmentId` muss ein Anhang sein, den **du selbst** hochgeladen
hast – sonst `403`. Anhänge der Art `sticker` dürfen 2 MB groß sein und müssen
`image/webp` oder `image/png` sein.

## Kalender

| Methode | Pfad                                           | Auth           | Request                                             | Antwort                                                                                          |
| ------- | ---------------------------------------------- | -------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| GET     | `/calendar/events`                             | Bearer         | Query `from?`, `to?`, `conversationId?`             | `200` `{ items: CalendarEvent[] }`                                                               |
| POST    | `/calendar/events`                             | Bearer         | siehe unten                                         | `201` `CalendarEvent` (+ `zustellung`), `200` bei Wiederholung                                   |
| GET     | `/calendar/events/{id}`                        | Bearer         | –                                                   | `200` `CalendarEvent`                                                                            |
| PATCH   | `/calendar/events/{id}`                        | Bearer         | Teilmenge der Anlegen-Felder, dazu `status`         | `200` `CalendarEvent` (+ `zustellung`)                                                           |
| DELETE  | `/calendar/events/{id}`                        | Bearer         | –                                                   | `204`                                                                                            |
| POST    | `/calendar/events/{id}/rsvp`                   | Bearer         | `{ status: 'yes'\|'no'\|'maybe'\|'pending' }`       | `200` `CalendarEvent`                                                                            |
| GET     | `/calendar/events/{id}/occurrences`            | Bearer         | Query `from?`, `to?` (Standard: jetzt bis +90 Tage) | `200` `{ items: [{ index, startsAt, endsAt }] }`                                                 |
| GET     | `/calendar/events/{id}/event.ics`              | Bearer / `?k=` | –                                                   | `200` `text/calendar`; ohne Anmeldung `401`, Karte ungültig `403`, nicht eingeladen `404`        |
| POST    | `/calendar/events/{id}/ics-link`               | Bearer         | –                                                   | `200` `{ token, expiresAt }`: Karte für `event.ics?k=`, 7 Tage, nur für Eingeladene              |
| GET     | `/calendar/{calendarToken}/feed.ics`           | – (Token)      | –                                                   | `200` `text/calendar`, persönliches Abo                                                          |
| POST    | `/calendar/planning`                           | Bearer         | `{ conversationId, title, slots[], alsoIn?, … }`    | `201` `CalendarEvent` mit angehängter Terminfindung                                              |
| POST    | `/calendar/events/{id}/confirm`                | Bearer         | `{ optionId?, closePoll? }`                         | `200` `CalendarEvent`                                                                            |
| DELETE  | `/calendar/events/{id}/attendees/{userId}`     | Bearer         | –                                                   | `200` `CalendarEvent` – jemanden wieder ausladen (nur Ersteller)                                 |
| GET     | `/calendar/events/{id}/zustellung`             | Bearer         | –                                                   | `200` `{ gruppen, einzelNutzerIds, ausstehend }` – wo der Termin als Karte steht (nur Ersteller) |
| POST    | `/calendar/events/{id}/zustellung/nachliefern` | Bearer         | –                                                   | `200` `CalendarEvent` + `zustellung` – holt nicht angekommene Karten nach (nur Ersteller)        |

**Termin anlegen**

```json
{
  "conversationId": "018f…",
  "title": "Wanderung Zugspitze",
  "description": "Treffpunkt am Parkplatz",
  "location": "Eibsee",
  "startsAt": "2026-09-05T06:00:00Z",
  "endsAt": "2026-09-05T16:00:00Z",
  "allDay": false,
  "rrule": "FREQ=WEEKLY;BYDAY=SA;COUNT=6",
  "color": "#4f7cff",
  "reminderMinutes": [60, 1440],
  "attendeeIds": ["018f…", "018f…"],
  "announce": true
}
```

`announce: true` (Standard bei gesetzter `conversationId`) schickt zusätzlich
eine Chat-Nachricht vom Typ `event` in den Chat. Ohne `conversationId` ist der
Termin privat. Serientermine werden über `rrule` (RFC 5545) beschrieben und
serverseitig in `/occurrences` aufgelöst.

`description`, `location`, `rrule` und `color` verstehen im PATCH `null` als
„löschen"; ein fehlendes Feld bleibt unverändert.

**Einladen: wer, wohin.** Wer den Termin sieht, bestimmt allein die
Teilnehmerliste (und der Ersteller). Ein Chat, in dem der Termin als Karte
steht, verleiht **keinen** Zugang: Liste, Detail, Zusage, Notizen, Unterlagen,
Ausgaben, Kalender-Abo und Rundruf folgen der Teilnehmerzeile; wer nicht
eingeladen ist, bekommt `404`. Die Karte in einem Chat ist ein _Ort_, an dem der
Termin angezeigt wird. Sie zeigt jedem Betrachter seinen eigenen Zustand; wer
nicht eingeladen ist, sieht „Termin nicht verfügbar“ – ohne `event` und ohne
`metadata.eventId` in der Nachricht.

Mit dem Feld `zustellung` legt der Client ausdrücklich fest, wohin die Einladung
geht:

```json
{
  "title": "Grillen",
  "startsAt": "…",
  "endsAt": "…",
  "attendeeIds": ["018f…", "018f…"],
  "zustellung": {
    "senden": true,
    "einzelchats": true,
    "gruppenChatIds": ["018f…"]
  },
  "clientId": "018f…"
}
```

- `attendeeIds` ist dann die **volle** Liste ohne den Ersteller; leer heisst
  niemand. Der Chat fügt nichts hinzu.
- `einzelchats` (Vorgabe `true`): Jede eingeladene Person bekommt eine Karte im
  Einzelchat mit dem Ersteller. Fehlt der Chat, legt ihn der Server an.
- `gruppenChatIds` (höchstens 10): Gruppenchats, in die die Karte soll – **nur
  dort, wo alle Mitglieder** (ausser dem Ersteller) eingeladen sind. Sonst
  steht der Chat unter `ausgelassen` der Antwort. Ein nicht genannter
  Gruppenchat bekommt nie eine Karte, auch wenn zufällig alle Mitglieder
  eingeladen sind. `conversationId` neben `zustellung` ist nur erlaubt, wenn er
  unter `gruppenChatIds` steht; `conversationId` des Termins ist dann der erste
  Gruppenchat mit Karte, sonst `null`.
- `senden: false`: niemand bekommt eine Karte oder Benachrichtigung; die
  Eingeladenen finden den Termin nur im Kalender.
- `clientId` (höchstens 64 Zeichen): Wiederholungsschutz. Dieselbe Eingabe mit
  demselben Schlüssel liefert den schon angelegten Termin (`200`), ohne dass
  Karten oder Benachrichtigungen ein zweites Mal entstehen.

Die Antwort ist der Termin auf oberster Ebene, dazu:

```json
{
  "id": "…",
  "stand": 7,
  "…": "…",
  "zustellung": {
    "gruppen": [{ "conversationId": "018f…", "nachrichtId": "018f…" }],
    "einzelchats": 2,
    "neueEinzelchats": 1,
    "ausgelassen": [{ "conversationId": "018f…", "fehlend": ["018f…"] }],
    "ausstehend": 0,
    "benachrichtigt": 2
  }
}
```

`ausstehend` zählt Karten, deren Nachricht nicht angelegt werden konnte
(Teilausfall): Der Termin steht, `POST …/zustellung/nachliefern` holt sie nach.
Fehlt `zustellung` im Anfragekörper, gilt der **alte Weg**: `conversationId`
bestimmt den Chat, alle seine Mitglieder werden eingeladen, eine Karte kommt
dorthin – wie bisher, ohne `zustellung` in der Antwort.

**Eine Benachrichtigung je Person.** Alle Einladungskarten sind stumm; die
Einladung meldet sich einmal je Person, über ihren Einzelchat, sonst über den
ersten Gruppenchat mit Karte – nie über einen stummgeschalteten Chat.

**Ändern und Einladungen.** Im `PATCH` ist `attendeeIds` der Sollzustand der
Eingeladenen. Hinzugefügte bekommen Einzelkarte und Benachrichtigung (nur sie,
gesteuert durch `zustellung.senden`/`einzelchats`); Entfernte verlieren sofort
den Zugang, ihre Einzelkarte wird gelöscht, eine Gruppenkarte bleibt (für sie
ohne Inhalt). `zustellung.gruppenChatIds` ist der Sollzustand der Gruppenkarten;
**fehlt es, bleiben sie unverändert.** Einladungen ändern (`attendeeIds`,
`zustellung`, Ausladen, `…/zustellung`) darf nur der Ersteller (`403`); Inhalt
ändern und Löschen auch ein Admin eines Gruppenchats, in dem der Termin als
Karte steht, sofern er selbst eingeladen ist. Änderungen an Zeit oder Ort (nicht
am Titel) benachrichtigen die Eingeladenen, gedrosselt auf drei je zehn Minuten
und Termin; Antworten bleiben erhalten.

**Absagen.** `PATCH { "status": "cancelled" }` sagt den Termin ab: Die Karten
bleiben und zeigen „Abgesagt“, Zusagen sind gesperrt (`409`), alle ausser dem
Auslöser und denen, die abgesagt haben, werden benachrichtigt.
`{ "status": "confirmed" }` nimmt ihn wieder auf. Ein Termin in Abstimmung
(`planning`) lässt sich nicht absagen (`400`).
**Löschen** entfernt Termin und alle Karten (als gelöschte Nachrichten).

| Fall                                                    | Status | Text                                                                                |
| ------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------- |
| mehr als 200 Eingeladene                                | `400`  | Zu viele Eingeladene (höchstens 200).                                               |
| unbekannte Kennung unter `attendeeIds`                  | `400`  | Unbekannte Personen unter den Eingeladenen.                                         |
| neu Eingeladene ohne gemeinsamen Chat mit dem Ersteller | `400`  | Einladen lassen sich nur Personen, mit denen du einen Chat teilst.                  |
| mehr als 10 `gruppenChatIds`                            | `400`  | Zu viele Gruppenchats (höchstens 10).                                               |
| Einzelchat unter `gruppenChatIds`                       | `400`  | Nur Gruppenchats lassen sich als Ziel wählen.                                       |
| nicht Mitglied eines gewählten Gruppenchats             | `403`  | Du bist kein Mitglied dieses Chats                                                  |
| `conversationId` passt nicht zu `gruppenChatIds`        | `400`  | Bei „zustellung“ bestimmen die Gruppenchats den Chat des Termins.                   |
| Nicht-Ersteller ändert Einladungen                      | `403`  | Nur wer den Termin angelegt hat, kann Einladungen ändern                            |
| Absage eines Termins in Abstimmung                      | `400`  | Ein Termin in Abstimmung lässt sich nicht absagen – lege zuerst den Zeitpunkt fest. |
| Zusage bei abgesagtem Termin                            | `409`  | Der Termin ist abgesagt.                                                            |
| zu viele Einladungen in kurzer Zeit (30 je Stunde)      | `429`  | Zu viele Einladungen in kurzer Zeit. Warte einen Moment.                            |
| zu viele neue Einzelchats (300 je Stunde)               | `429`  | Zu viele neue Chats in kurzer Zeit. Warte einen Moment.                             |
| Termin-Karte über `POST /conversations/{id}/messages`   | `400`  | Termin-Karten legt nur die Termin-Funktion an.                                      |

Jede Fassung eines Termins trägt einen `stand`, der bei **jeder** Änderung
hochgezählt wird, auch bei Zu- und Absagen. Zwei Rundrufe können einander
überholen; wer zwei Fassungen hat, nimmt die mit dem höheren Stand.

**`attendeeIds` ist der Sollzustand, kein Nachtrag.** Wer nicht in der Liste
steht, wird ausgeladen – nur der Veranstalter bleibt in jedem Fall drin. Wer
jemanden **hinzufügen** will, schickt die bisherigen Teilnehmer mit. Das war
einmal andersherum, und ein Feld mit zwei Bedeutungen je nach Aufrufer hat
genau den Fehler erzeugt, den man erwartet: Im Termin-Editor liess sich
niemand ausladen, die Meldung sagte trotzdem „gespeichert".

**ICS-Abo.** Der `calendarToken` steckt in `SelfUser`. Der Link
`{PUBLIC_API_URL}/api/v1/calendar/{calendarToken}/feed.ics` lässt sich in iOS,
Android, Google Kalender und Outlook als Abo eintragen; er liefert ein Jahr
rückwärts und zwei Jahre voraus. Wer den Link verliert, ruft
`POST /auth/calendar-token/rotate` auf.

### Notizen und Listen am Termin

An einem Termin hängen Notizen. Eine Notiz ist entweder ein Text (`kind: "note"`)
oder eine Liste mit Punkten (`kind: "list"`) – wer was darf, steht je Notiz
einzeln drin.

| Methode | Pfad                                                        | Request                                                             | Antwort                        |
| ------- | ----------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------ |
| GET     | `/calendar/events/{id}/notes`                               | –                                                                   | `200` `{ items: EventNote[] }` |
| POST    | `/calendar/events/{id}/notes`                               | `{ title?, body, kind?, editScope?, addScope?, checkScope?, …Ids }` | `201` `EventNote`              |
| PATCH   | `/calendar/events/{id}/notes/{noteId}`                      | Teilmenge davon                                                     | `200` `EventNote`              |
| DELETE  | `/calendar/events/{id}/notes/{noteId}`                      | –                                                                   | `204`                          |
| POST    | `/calendar/events/{id}/notes/{noteId}/items`                | `{ text, requiredChecks?, requiredAll?, assigneeIds? }`             | `201` `EventNote`              |
| PATCH   | `/calendar/events/{id}/notes/{noteId}/items/{itemId}`       | dieselben Felder, alle optional, dazu `position?`                   | `200` `EventNote`              |
| DELETE  | `/calendar/events/{id}/notes/{noteId}/items/{itemId}`       | –                                                                   | `200` `EventNote`              |
| POST    | `/calendar/events/{id}/notes/{noteId}/items/{itemId}/check` | `{ checked? }` – ohne Angabe wird umgeschaltet                      | `200` `EventNote`              |

Drei Rechte, je einzeln vergeben: `editScope`, `addScope`, `checkScope` – jeweils
`author`, `members` oder `listed` (dann sagen `editorIds`, `adderIds`,
`checkerIds`, wer namentlich darf; `checkScope` kennt zusätzlich `nobody` für
eine Liste zum Nachlesen).

Die Soll-Zahl steht am **einzelnen Punkt**, nicht an der Liste: In derselben
Liste kann „Zahnbürste" stehen, das jeder für sich abhakt (`requiredAll: true`),
und „Kuchen backen", das einer übernimmt (`requiredChecks: 1`). Sind
`assigneeIds` gesetzt, schlagen sie beides – der Punkt ist erledigt, wenn genau
diese abgehakt haben. Ohne das hakt irgendwer ab und niemand weiß hinterher, ob
der Kuchen gebacken wird.

### Dateien am Termin

| Methode | Pfad                                           | Request                              | Antwort                              |
| ------- | ---------------------------------------------- | ------------------------------------ | ------------------------------------ |
| GET     | `/calendar/events/{id}/documents`              | –                                    | `200` `{ items: EventAttachment[] }` |
| POST    | `/calendar/events/{id}/documents`              | `{ attachmentId, title? }`           | `201` `EventAttachment`              |
| DELETE  | `/calendar/events/{id}/documents/{documentId}` | –                                    | `204`                                |
| PATCH   | `/calendar/events/{id}/collection`             | `{ collectionId }` – `null` löst sie | `200` `CalendarEvent`                |

`collection` verknüpft den Termin mit einer Sammlung – dann liegen die Dateien
des Termins dort, statt ein zweites Mal irgendwo.

## Umfragen und Terminfindung

| Methode | Pfad                      | Auth   | Request                                                     | Antwort                                |
| ------- | ------------------------- | ------ | ----------------------------------------------------------- | -------------------------------------- |
| POST    | `/polls`                  | Bearer | siehe unten                                                 | `201` `Poll`                           |
| GET     | `/polls/{id}`             | Bearer | –                                                           | `200` `Poll`                           |
| POST    | `/polls/{id}/vote`        | Bearer | `{ votes: [{ optionId, value? }] }`                         | `200` `Poll`                           |
| POST    | `/polls/{id}/options`     | Bearer | `{ label?, startsAt?, endsAt? }`                            | `201` `Poll`                           |
| POST    | `/polls/{id}/close`       | Bearer | –                                                           | `200` `Poll`                           |
| POST    | `/polls/{id}/reopen`      | Bearer | –                                                           | `200` `Poll`                           |
| GET     | `/polls/{id}/best-option` | Bearer | –                                                           | `200` `{ option: PollOption \| null }` |
| POST    | `/polls/{id}/event`       | Bearer | `{ optionId, title?, location?, description?, closePoll? }` | `201` `CalendarEvent`                  |

**Umfrage anlegen**

```json
{
  "conversationId": "018f…",
  "kind": "date",
  "question": "Wann passt es euch?",
  "description": null,
  "options": [
    { "startsAt": "2026-09-05T08:00:00Z", "endsAt": "2026-09-05T18:00:00Z" },
    { "startsAt": "2026-09-06T08:00:00Z", "endsAt": "2026-09-06T18:00:00Z" }
  ],
  "multiple": true,
  "anonymous": false,
  "allowAddOptions": true,
  "closesAt": null
}
```

- `kind: "choice"` – klassische Abstimmung, `options[].label` ist Pflicht,
  `value` ist immer `yes`.
- `kind: "date"` – Terminfindung, `options[].startsAt`/`endsAt` statt Label,
  `value` ist `yes`, `maybe` oder `no`.

`POST /polls/{id}/vote` **ersetzt** die Stimmen des Aufrufers vollständig – eine
leere Liste nimmt die Stimme zurück. Bei `multiple: false` zählt nur die erste.
`allowAddOptions` erlaubt allen Mitgliedern, Vorschläge zu ergänzen. Schließen
und wieder öffnen darf nur, wer die Umfrage erstellt hat. Höchstens 30 Optionen.

`POST /polls/{id}/event` macht aus dem Gewinner einen echten Termin, lädt alle
zu, die mit `yes` gestimmt haben, und schließt die Umfrage (`closePoll`, Standard
`true`). Der Termin merkt sich seine Herkunft in `sourcePollId`, die Umfrage das
Ergebnis in `createdEventId`.

**Poll** trägt neben Optionen und Stimmen eine fertige Auswertung:
`tally` (je Option `{ yes, maybe, no, score }`), `voterCount` und `myVotes`. Bei
`anonymous: true` liefert der Server nur Zahlen, keine Namen.

## Dateien und Sammlungen

Eine Sammlung ist ein Ordner; Ordner dürfen ineinander liegen. Darin liegen
**dieselben** Anhänge, die auch im Chat verschickt werden – eine Datei bekommt
dort einen zweiten Platz, sie wird nicht noch einmal hochgeladen.

| Methode | Pfad                                 | Request                                                                    | Antwort                              |
| ------- | ------------------------------------ | -------------------------------------------------------------------------- | ------------------------------------ |
| GET     | `/collections`                       | –                                                                          | `200` `{ items: Collection[] }`      |
| POST    | `/collections`                       | `{ name, parentId?, conversationId?, description?, color?, memberLevel? }` | `201` `Collection`                   |
| GET     | `/collections/{id}`                  | –                                                                          | `200` `Collection`                   |
| PATCH   | `/collections/{id}`                  | Teilmenge davon, `null` löscht                                             | `200` `Collection`                   |
| DELETE  | `/collections/{id}`                  | –                                                                          | `204`                                |
| GET     | `/collections/{id}/items`            | –                                                                          | `200` `{ items: CollectionItem[] }`  |
| POST    | `/collections/{id}/items`            | `{ attachmentId, title?, note?, messageId? }`                              | `201` `CollectionItem`               |
| PATCH   | `/collections/{id}/items/{itemId}`   | `{ title?, note?, sortKey?, collectionId? }`                               | `200` `CollectionItem`               |
| DELETE  | `/collections/{id}/items/{itemId}`   | –                                                                          | `204`                                |
| GET     | `/collections/{id}/grants`           | –                                                                          | `200` `{ items: CollectionGrant[] }` |
| POST    | `/collections/{id}/grants`           | `{ level, userId }` **oder** `{ level, conversationId }`                   | `201` `CollectionGrant`              |
| DELETE  | `/collections/{id}/grants/{grantId}` | –                                                                          | `204`                                |
| POST    | `/collections/items/{itemId}/grants` | wie oben, aber für eine einzelne Datei                                     | `201` `CollectionGrant`              |

**Berechtigungen.** Vier Stufen, aufsteigend: `none` · `view` · `edit` · `own`.
Vergeben lassen sich nur die oberen drei – „kein Zugriff" heißt schlicht: kein
Eintrag. Ein Grant gilt entweder für **eine Person** oder für **alle in einem
Chat**, nie für beides; der Server weist die Mischung ab. `memberLevel` an der
Sammlung sagt, was für alle im zugehörigen Chat gilt (`none`, `view`, `edit` –
`own` wäre hier sinnlos). `myLevel` in der Antwort sagt, was **du** hier darfst.

Ordner, deren Elternteil du nicht sehen darfst, kommen ohne ihn – das ist kein
Fehler, sondern der Normalfall. Die App hängt sie dann oben ein
(`buildCollectionTree` in `packages/shared`).

## Ausgaben

Wer hat ausgelegt, wer schuldet wem wie viel. **Alle Beträge in Cent** –
Fließkomma wäre bei Geld die falsche Zahlenart.

| Methode | Pfad                                 | Request                                                   | Antwort                        |
| ------- | ------------------------------------ | --------------------------------------------------------- | ------------------------------ |
| GET     | `/expenses`                          | Query `conversationId?`, `eventId?`, `includeSettled?`    | `200` `{ items: Expense[] }`   |
| POST    | `/expenses`                          | siehe unten                                               | `201` `Expense`                |
| GET     | `/expenses/{id}`                     | –                                                         | `200` `Expense`                |
| PATCH   | `/expenses/{id}`                     | Teilmenge der Anlegen-Felder                              | `200` `Expense`                |
| DELETE  | `/expenses/{id}`                     | –                                                         | `204`                          |
| POST    | `/expenses/{id}/settle`              | `{ userId?, settled? }` – ohne `userId` der eigene Anteil | `200` `Expense`                |
| POST    | `/expenses/settle-up`                | `{ userId, settled? }` – alles mit dieser Person          | `200` `{ count, amountCents }` |
| GET     | `/expenses/balances`                 | –                                                         | `200` `{ items: Balance[] }`   |
| GET     | `/expenses/payment-profile`          | –                                                         | `200` `PaymentProfile`         |
| PUT     | `/expenses/payment-profile`          | `{ paypalMe?, iban?, bic?, accountHolder?, note? }`       | `200` `PaymentProfile`         |
| GET     | `/expenses/payment-profile/{userId}` | –                                                         | `200` `PaymentProfile`         |
| POST    | `/expenses/{id}/hidden/{userId}`     | – (nur Personen aus dem Zusammenhang, sonst `400`)        | `200` `Expense`                |
| DELETE  | `/expenses/{id}/hidden/{userId}`     | –                                                         | `200` `Expense`                |

**Ausgabe anlegen**

```json
{
  "conversationId": "018f…",
  "eventId": null,
  "title": "Hüttenabend",
  "amountCents": 4500,
  "currency": "EUR",
  "paidBy": "018f…",
  "spentAt": "2026-09-05T20:00:00Z",
  "shares": [{ "userId": "018f…" }, { "userId": "018f…", "amountCents": 2000 }],
  "visibility": "participants"
}
```

Ein `share` ohne `amountCents` bekommt seinen Teil aus der gleichmäßigen
Aufteilung – und die geht **genau** auf: 10 € auf drei Personen sind
3,34 + 3,33 + 3,33, nicht dreimal 3,33. Dieselbe Rechnung steht in
`splitEvenly` (`packages/shared`), damit die Vorschau in der App zeigt, was
hinterher gespeichert wird.

**Wer sieht eine Ausgabe?** `visibility` ist `participants` (nur die
Beteiligten), `conversation` (alle im Chat) oder `listed` (die in `viewerIds`).
`hiddenFromIds` nimmt einzelne ausdrücklich heraus – das Geschenk vor dem
Beschenkten.

**Wen eine Ausgabe nennen darf** (`shares`, `paidBy`, `viewerIds`,
`hiddenFromIds`): mit `conversationId` die Mitglieder des Chats, mit `eventId`
die Eingeladenen des Termins (mit beidem: wer zu einem von beiden gehört), ohne
beides nur Personen, die mit dem Anleger einen Chat teilen – sonst `400`. Jede
Liste höchstens 100 Personen; doppelte Anteile ergeben `422`, doppelte
Zuschauer und Ausgenommene werden entdoppelt.

**Vier Stufen je Anteil**, und der Unterschied zwischen den mittleren beiden
ist der Punkt: `open` (nichts passiert) → `reported` (der Schuldner sagt, er
habe gezahlt) → `confirmed` (der Empfänger sagt, es sei angekommen) → `closed`
(beide sagen es). Erst dann muss sich niemand mehr erinnern. Wer abgehakt hat,
steht in `settledBy` – ist es der Schuldner, ist es eine Meldung, ist es der
Auslegende, eine Bestätigung.

**Balance** = `{ userId, netCents, currency }`. Positiv heißt: die Person
schuldet mir. Negativ: ich ihr.

**PaymentProfile** trägt nur den Namen aus dem persönlichen PayPal.Me-Link,
IBAN, BIC, Kontoinhaber und eine Notiz. Über die App läuft **kein Geld** – sie
zeigt nur, wohin.

## Verwaltung

Der Verwaltungsbereich ist aus, solange `ADMIN_PASSWORD` fehlt oder kürzer als
8 Zeichen ist. Aufgeschlossen wird er je Sitzung, und er sperrt sich wieder zu.

| Methode | Pfad                                                      | Request                           | Antwort                                                                                                                    |
| ------- | --------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| GET     | `/admin/status`                                           | –                                 | `200` `{ available, isAdmin }`                                                                                             |
| POST    | `/admin/unlock`                                           | `{ password }`                    | `200` `{ available, isAdmin }`                                                                                             |
| POST    | `/admin/lock`                                             | –                                 | `200` `{ available, isAdmin }`                                                                                             |
| GET     | `/admin/invites`                                          | –                                 | `200` `Invite[]`                                                                                                           |
| POST    | `/admin/invites`                                          | `{ note?, maxUses?, expiresAt? }` | `200` `Invite` (Code entsteht hier)                                                                                        |
| DELETE  | `/admin/invites/{code}`                                   | –                                 | `200` `{ revoked: true }`                                                                                                  |
| GET     | `/admin/members`                                          | –                                 | `200` `Member[]`                                                                                                           |
| DELETE  | `/admin/members/{id}`                                     | –                                 | `200` `{ removed: true }`                                                                                                  |
| GET     | `/admin/storage-check`                                    | –                                 | `200` `{ driver, …, steps[], verdict }`                                                                                    |
| GET     | `/admin/storage-check/kalt?mib=64`                        | –                                 | `200` wie oben – Grossdatei-Probe der Storage Box (Zeiten, MB/s, Verbindungen)                                             |
| GET     | `/admin/storage-check/konsistenz?stichprobe=3&maxMib=256` | –                                 | `200` wie oben, dazu `bericht{…}` – Datenbank gegen Box (fehlend, falsche Grösse, verwaist, Teilreste, SHA-256-Stichprobe) |

`available` sagt, ob überhaupt ein Passwort hinterlegt ist; `isAdmin`, ob
**dieses** Konto Verwaltungsrechte hat. Der Einladungscode wird serverseitig
erzeugt – aus einem Alphabet ohne leicht verwechselbare Zeichen, damit man ihn
vorlesen kann.

`/admin/storage-check` legt eine Testdatei an, liest sie zurück und löscht sie
wieder – der schnellste Weg herauszufinden, ob die Speicher-Konfiguration
wirklich trägt, bevor es jemand mit einem Foto herausfindet. Jeder Schritt
nennt `name`, `ok`, ein `detail` und – wenn er scheitert – einen `hint`, was zu
tun ist; darunter steht ein `verdict` über das Ganze.

Zwei Sperren, die absichtlich im Weg stehen: Das **eigene** Konto lässt sich
hier nicht entfernen, und der **letzte** Verwalter auch nicht – sonst käme
niemand mehr hinein außer über die Datenbank. `/admin/unlock` ist gedrosselt
(5 Versuche pro Stunde), ein Treffer setzt den Zähler zurück.

Auch diese Routen antworten mit nackten Arrays und `{ … : true }` statt mit
`{ items }` und `204` – gewachsen, nicht gewollt.

**Schach** (`gameKey: "schach"`): Ein Zug ist genau eines von `{"zug":"e2e4"}` (UCI, Umwandlung
`e7e8q`, Rochade als Königszug `e1g1`), `{"remis":true|false}` (anbieten/annehmen bzw.
ablehnen/zurückziehen), `{"wachsam":true|false}` (Hinweis vor heiklen Zügen, gilt nur, wenn beide
`true` sind) und `{"hinweise":true|false}` (Hinweis nach eigenen Fehlern, je Sitz). Alles ausser
`zug` geht auch, wenn der andere am Zug ist. Die Hinweise rechnet das Gerät.

## Mini-Spiele

| Methode | Pfad                           | Auth   | Request                                      | Antwort                                 |
| ------- | ------------------------------ | ------ | -------------------------------------------- | --------------------------------------- |
| GET     | `/games`                       | –      | –                                            | `200` `{ items: GameInfo[] }` (Katalog) |
| GET     | `/games/sessions`              | Bearer | Query `conversationId?`, `status?`           | `200` `{ items: GameSession[] }`        |
| POST    | `/games/sessions`              | Bearer | `{ conversationId?, gameKey, opponentIds? }` | `201` `GameSession`                     |
| GET     | `/games/sessions/{id}`         | Bearer | –                                            | `200` `GameSession`                     |
| POST    | `/games/sessions/{id}/join`    | Bearer | –                                            | `200` `GameSession`                     |
| POST    | `/games/sessions/{id}/moves`   | Bearer | `{ move, version? }`                         | `200` `GameSession`                     |
| POST    | `/games/sessions/{id}/abort`   | Bearer | –                                            | `200` `GameSession`                     |
| POST    | `/games/sessions/{id}/rematch` | Bearer | –                                            | `201` `GameSession` (neue Partie)       |

Der Server ist **autoritativ**: `move` ist ein beliebiges JSON-Objekt, das die
Spielregel in `apps/api/src/games/` prüft. Ein ungültiger Zug ergibt `400` mit
einer verständlichen Meldung („Du bist nicht am Zug.", „Feld ist bereits
belegt."). `version` ist optional und schützt vor Doppelklicks und veralteten
Ansichten: Passt sie nicht zum aktuellen Stand, kommt
`400 – Der Spielstand hat sich geändert – bitte neu laden.` zurück.

Beim Anlegen wird automatisch eine Chat-Nachricht vom Typ `game` erzeugt. Wer am
Zug ist, bekommt eine Push-Benachrichtigung.

**Übung ohne Chat:** Ohne `conversationId` und ohne Gegner entsteht für Spiele, die
mit einer Person laufen (Pressen „gegen den Spiegel“), eine Übung: `conversationId`
und `messageId` sind `null`, es gibt keine Chat-Nachricht und keine Mitteilung. Nur
ihr Besitzer sieht sie (Liste, `GET`, Züge, Aufgeben, Revanche); jeder andere
bekommt `404`. Eine neue Übung räumt die vorige desselben Spiels ab. Ein älterer
Client, der einen Chat mitschickt, aber keinen Gegner, bekommt ebenfalls eine
Übung. Ohne Chat und mit Gegner – oder ein Spiel für zwei – ergibt `400`.

**Pressen-Statistik:** Jeder gewertete Lauf bleibt als Zeile erhalten
(`pressen_laeufe`), auch wenn die Partie oder die Übung längst aufgeräumt ist. Der
Server schreibt sie beim Abschluss einer Runde, je gewerteter Person, in derselben
Transaktion wie den Spielstand; ein Wiederholen doppelt nichts (eindeutig je
Sitzung, Runde, Person). Gelesen wird nur das **eigene** Konto – fremde Läufe gibt
es nicht (`404`), und es zählt nur, was bei Rundenende bereits offen war.

| Methode | Pfad                         | Auth   | Query                                                                                                                   | Antwort                                      |
| ------- | ---------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| GET     | `/games/pressen/statistik`   | Bearer | `von?`, `bis?` (RFC 3339), `modus?`, `art?`, `ausgang?`                                                                 | `200` `PressenStatistik`                     |
| GET     | `/games/pressen/laeufe`      | Bearer | wie oben, dazu `sortierung?` (`neu`, `alt`, `zeit`, `wertung`, `verschuettet`), `cursor?`, `limit?` (1–100, Vorgabe 25) | `200` `{ items: PressenLauf[], nextCursor }` |
| GET     | `/games/pressen/laeufe/{id}` | Bearer | –                                                                                                                       | `200` `PressenLauf`, fremd/unbekannt `404`   |

`modus`: `spiegel`, `duell`, `ampel`, `staffette`; `art`: `echtzeit`, `asynchron`;
`ausgang`: `sieg`, `niederlage`, `atempo`, `nicht_gewertet`. Ein unbekannter Wert,
eine unbekannte Sortierung oder ein ungültiger Cursor ergibt `400`. Der Cursor ist
undurchsichtig und gilt nur für dieselbe Sortierung und denselben Filter;
`nextCursor` ist `null` auf der letzten Seite.

`PressenStatistik` (zod-Schema `pressenStatistikSchema` in `@initiative/shared`):
`kopf` (Läufe, Siege, Niederlagen, Atempo, nicht gewertet, `siegquote` 0–1 oder
`null`, getrümmert, vorzeitig, Ø Zeit/Wertung/Verschüttetes, Gesamtmenge getrunken und
verschüttet in Zehntelml, `trefferquote`, Gesamtdauer, längste und aktuelle
Siegesserie), `rekorde` (beste Zeit, beste Wertung, sauberster Lauf, schnellste
Reaktion, längste Siegesserie – je mit `wert`, `laufId`, `gespieltAm`), `nachModus`,
`nachGegner` (Bilanz über gemeinsame, abgeschlossene Runden; `name` ist `null`, wenn
das Konto nicht mehr besteht), `nachMalus` (Wertung je 50-ms-Stufe der Ermüdung, ohne
Spiegel), `verlauf` (die jüngsten 600 Läufe in zeitlicher Reihenfolge) und
`verlaufGekuerzt`. Zeiten und Wertungen sind Millisekunden, Mengen Zehntelmilliliter.
Zeit- und Wertungsrekorde und Durchschnitte zählen nur Läufe, die ins Ziel kamen
(nicht vorzeitig abgestellt); die Siegesserie zählt Siege in Folge, eine
Niederlage beendet sie, Atempo und nicht gewertete Läufe nicht.

`PressenLauf` (`pressenLaufSchema`): `id`, `sessionId` (`null`, wenn die Übung
aufgeräumt wurde), `runde`, `sitz`, `modus`, `startArt`, `gegner[]`, `team[]`
(`{ userId, name }`), `dauerMs`, `verschuettetDezi`, `wertungMs`, `reaktionMs`,
`vorzeitig`, `getruemmert`, `malusMs`, `versatzMs`, `ausgang`, `teamWertungMs`,
`gegnerWertungMs`, `gespieltAm`.

**GameSession**

```json
{
  "id": "018f…",
  "conversationId": "018f…",
  "messageId": "018f…",
  "gameKey": "tic-tac-toe",
  "status": "active",
  "players": [{ "userId": "018f…", "seat": 0, "joinedAt": "…" }],
  "state": {
    "board": [null, 0, null, "…"],
    "turn": 1,
    "winner": null,
    "draw": false,
    "line": null
  },
  "turnUserId": "018f…",
  "winnerUserIds": [],
  "createdBy": "018f…",
  "createdAt": "…",
  "updatedAt": "…",
  "version": 3
}
```

`status`: `open` (wartet auf Mitspieler) · `active` · `finished` · `aborted`.
`state` gehört dem jeweiligen Spiel – die Plattform schaut nicht hinein.

## Push

| Methode | Pfad                  | Auth   | Request                                            | Antwort                                               |
| ------- | --------------------- | ------ | -------------------------------------------------- | ----------------------------------------------------- |
| GET     | `/push/public-key`    | –      | –                                                  | `200` `{ publicKey: string\|null, enabled: boolean }` |
| POST    | `/push/subscriptions` | Bearer | `{ endpoint, keys: { p256dh, auth }, userAgent? }` | `201` `{ ok: true }`                                  |
| DELETE  | `/push/subscriptions` | Bearer | `{ endpoint }`                                     | `204`                                                 |
| POST    | `/push/test`          | Bearer | –                                                  | `200` `{ delivered: <Anzahl> }`                       |

Sind keine VAPID-Schlüssel gesetzt, meldet `/push/public-key` schlicht
`enabled: false` – die PWA blendet den Schalter dann aus, statt zu scheitern.
Ein `endpoint` ist eindeutig: Ein erneutes Abonnieren aktualisiert den
eigenen Eintrag. Gehört die Adresse einem **anderen** Konto, antwortet der
Server `409` und lässt sie unangetastet – die PWA legt dann im Browser ein
neues Abo mit neuer Adresse an.

**PushPayload** (was im Service Worker ankommt, unter 4 KB):

```json
{
  "title": "Anna · Wandergruppe",
  "body": "Bringst du die Karte mit?",
  "tag": "conversation:018f…",
  "url": "/chats/018f…",
  "conversationId": "018f…",
  "messageId": "018f…",
  "kind": "message"
}
```

## Dienst-Endpunkte

| Methode | Pfad           | Auth | Antwort                                                                    |
| ------- | -------------- | ---- | -------------------------------------------------------------------------- |
| GET     | `/healthz`     | –    | `200` `{ status, version }` – immer 200, `status` ist `ok` oder `degraded` |
| GET     | `/readyz`      | –    | derselbe Befund, `503` wenn der Dienst noch nicht bereit ist               |
| GET     | `/`            | –    | `200` `{ name, version, runtime, modules[], docs }`                        |
| GET     | `/datenschutz` | –    | `200` `text/html` – Datenschutzerklärung                                   |
| GET     | `/impressum`   | –    | `200` `text/html` – Impressum                                              |

Alle liegen **außerhalb** von `/api/v1`.

`/healthz` und `/readyz` erheben denselben Befund und ziehen nur eine andere
Schlussfolgerung daraus. Öffentlich nennen sie nur `status` und `version`; den
ganzen Befund (`error`, `database`, `startupProblem`, `storage`, `bus`,
`busConnected`, `push`, `connections`) bekommt ein angemeldeter Admin
(`Bearer`) – oder jeder, wenn `HEALTH_DETAILS=1` gesetzt ist. Der Datenbank-Ping darin läuft in ein
Fünf-Sekunden-Zeitlimit – ein Lebenszeichen, das selbst hängen bleibt, ist
keins.

`/datenschutz` und `/impressum` sind bewusst **ohne Anmeldung** erreichbar und
werden serverseitig gerendert: Sie nennen, was diese Instanz wirklich tut –
welcher Speicher eingestellt ist, ob Dateien verschlüsselt liegen, ob Push an
ist, wie lange Sitzungen halten, ob Registrierung offen ist. Eine
Datenschutzerklärung, die man mit der Konfiguration auseinanderlaufen lassen
kann, ist keine.

---

## Realtime-Protokoll

```
POST /api/v1/realtime/ticket      (Bearer)  → { "ticket": "…", "expiresIn": 30 }
wss://api.example.com/ws?ticket=<ticket>
```

Ein Upgrade kann keine Kopfzeilen setzen, also steht der Ausweis in der
Adresse – und damit in den Protokollen jedes Zwischenknotens. Deshalb ein
**Einmal-Ticket** statt des Zugriffstokens: 30 Sekunden gültig, genau ein
Aufbau, in der Datenbank nur als Hash (Tabelle `echtzeit_tickets`, damit es bei
mehreren Maschinen gleich wo eingelöst werden kann). Eine widerrufene Sitzung
bekommt keins (`401`).

`?token=` nimmt ebenfalls ein Ticket an (ein Ticket enthält nie einen Punkt,
ein JWT immer). **Übergangsweise** akzeptiert der Server dort und in
`?access_token=` noch das Zugriffstoken selbst; das entfällt, sobald keine
älteren Clients mehr im Umlauf sind.

Ist der Ausweis ungültig, verbraucht oder abgelaufen, schließt der Server mit
Code **4401**: Der Client soll das Token erneuern und sich neu verbinden.

### Envelope

Beide Richtungen benutzen denselben Umschlag:

```json
{
  "v": 1,
  "type": "message.new",
  "ts": "2026-08-24T10:00:00.000Z",
  "payload": {}
}
```

**Unbekannte `type`-Werte werden ignoriert** – auf beiden Seiten. Ein neuer
Server bricht keinen alten Client, und ein neues Modul bringt einfach eigene
Ereignisse mit, ohne dass am Transport etwas geändert werden muss.

Alle 25 Sekunden sendet der Server einen WebSocket-Ping. Bleibt er aus, ist die
Verbindung tot und der Client baut sie neu auf.

### Server → Client

| `type`                 | `payload`                                             | Bedeutung                                                                          |
| ---------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `hello`                | `{ userId, connectionId, serverTime }`                | Erstes Frame nach dem Verbinden                                                    |
| `pong`                 | `{ ts }`                                              | Antwort auf `ping`                                                                 |
| `message.new`          | `{ message }`                                         | Neue Nachricht in einem deiner Chats                                               |
| `message.updated`      | `{ message }`                                         | Nachricht bearbeitet                                                               |
| `message.deleted`      | `{ conversationId, messageId }`                       | Nachricht gelöscht                                                                 |
| `message.reactions`    | `{ conversationId, messageId, reactions }`            | Reaktionen geändert                                                                |
| `conversation.updated` | `{ conversation }`                                    | Titel, Bild, Mitglieder, Stummschaltung, Archiv                                    |
| `conversation.removed` | `{ conversationId }`                                  | Du bist kein Mitglied mehr                                                         |
| `read.updated`         | `{ conversationId, userId, lastReadMessageId }`       | Lesestand eines Mitglieds                                                          |
| `typing`               | `{ conversationId, userId, until }`                   | Jemand tippt, läuft nach `until` von selbst ab                                     |
| `presence`             | `{ userId, online, lastSeenAt }`                      | Kontakt online oder offline                                                        |
| `poll.updated`         | `{ poll }`                                            | Stimme, neue Option, geschlossen oder geöffnet                                     |
| `event.updated`        | `{ event }`                                           | Termin angelegt, geändert, Zu-/Absage – an die Teilnehmer, mit `stand`             |
| `event.deleted`        | `{ eventId, conversationId, grund? }`                 | Termin gelöscht (`grund: "geloescht"`) oder du wurdest ausgeladen (`"ausgeladen"`) |
| `game.updated`         | `{ session }`                                         | Zug, Beitritt, Ende einer Partie                                                   |
| `expense.updated`      | `{ expense }`                                         | Ausgabe angelegt oder geändert                                                     |
| `expense.deleted`      | `{ expenseId }`                                       | Ausgabe gelöscht                                                                   |
| `expense.settled`      | `{ byUserId, withUserId, amountCents, settled }`      | Sammelabrechnung mit einer Person                                                  |
| `user.updated`         | `{ user }`                                            | Ein Kontakt hat sein Profil geändert                                               |
| `sync.hint`            | `{ scope, conversationId?, eventId? }`                | Nutzlast war zu groß für den Bus – bitte per REST nachladen                        |
| `error`                | `{ code, message }`                                   | Fehler in einem Client-Ereignis                                                    |
| `anruf.angebot`        | `{ anrufId, conversationId, von, video, begonnenAt }` | Eingehender Anruf (SDP über `GET /anrufe/{id}`)                                    |
| `anruf.antwort`        | `{ anrufId }`                                         | Angenommen – die Antwort-SDP liegt bereit                                          |
| `anruf.angenommen`     | `{ anrufId, verbindung }`                             | An alle Geräte des Angerufenen: Klingeln beenden (ausser der Leitung `verbindung`) |
| `anruf.ice`            | `{ anrufId, candidate }`                              | ICE-Kandidat des Gegenübers                                                        |
| `anruf.ende`           | `{ anrufId, grund, status }`                          | Vorbei (`aufgelegt`, `abgebrochen`, `abgelehnt`, `zeitlimit`, `getrennt`)          |
| `anruf.abgelehnt`      | `{ anrufId }`                                         | An den Anrufer: abgelehnt                                                          |
| `anruf.besetzt`        | `{ anrufId }`                                         | An den Anrufer: das Gegenüber telefoniert                                          |
| `anruf.fehler`         | `{ anrufId, grund, text }`                            | Nur an die fragende Leitung: `gesperrt`, `nur_direkt`, `gedrosselt`, `vorbei` …    |

### Client → Server

| `type`            | `payload`                                 | Bedeutung                                                                          |
| ----------------- | ----------------------------------------- | ---------------------------------------------------------------------------------- |
| `ping`            | `{}`                                      | Lebenszeichen, beantwortet mit `pong`                                              |
| `typing`          | `{ conversationId, typing }`              | Tipp-Anzeige an oder aus (läuft nach 6 s ab)                                       |
| `read`            | `{ conversationId, messageId }`           | Lesestand setzen – wirkt wie `POST /conversations/{id}/read`, aber ohne HTTP-Runde |
| `subscribe`       | `{ conversationIds }`                     | Interesse an bestimmten Chats bekunden                                             |
| `anruf.angebot`   | `{ anrufId, conversationId, video, sdp }` | Anruf beginnen (`anrufId` vom Gerät, Wiederholung ändert nichts)                   |
| `anruf.antwort`   | `{ anrufId, sdp }`                        | Annehmen – wer zuerst annimmt, gewinnt                                             |
| `anruf.ice`       | `{ anrufId, candidate }`                  | ICE-Kandidat an das Gegenüber                                                      |
| `anruf.ende`      | `{ anrufId }`                             | Auflegen bzw. Anruf abbrechen                                                      |
| `anruf.abgelehnt` | `{ anrufId }`                             | Eingehenden Anruf ablehnen                                                         |

Der Server prüft bei jedem Ereignis die Mitgliedschaft; Ereignisse für fremde
Chats werden still verworfen. `read` setzt den Lesestand nur vorwärts – ein
älterer Wert wird ignoriert.

### Zustellung

Ereignisse gehen an alle Verbindungen der betroffenen Benutzer. Laufen mehrere
API-Instanzen, verteilt Postgres `LISTEN/NOTIFY` sie zwischen ihnen
(`REALTIME_BUS=postgres`, der Standard im Code). Bei genau **einem** Prozess ist
`memory` die robustere Wahl – so setzt es die mitgelieferte
`docker-compose.yml`: Der Datenbank-Bus schickt sonst jedes Ereignis über
Postgres, auch wenn Sender und Empfänger derselbe Prozess sind, und ein
ausgefallener LISTEN-Kanal legt die Echtzeit still. Die Nutzlast von `NOTIFY` ist begrenzt: Ist ein
Ereignis zu groß, kommt statt der Daten ein `sync.hint` – der Client lädt dann
per REST nach (bei Terminen trägt der Hinweis die `eventId`, bei Nachrichten
die `conversationId`). Die Empfängerliste wird in Stücken zu höchstens 100
Personen verschickt: Ein Termin mit vielen Eingeladenen sprengte sie sonst
allein.

Je Verbindung warten höchstens 512 Frames; läuft der Puffer voll (der Client
liest nicht mehr), schließt der Server die Leitung. Kommt zwei Herzschläge lang
nichts vom Client – nicht einmal ein Pong –, ebenso. Steht der LISTEN-Kanal nach
einem Abriss wieder, bekommt jede Verbindung ein `sync.hint` ohne
`conversationId` und `eventId`. In allen Fällen holt der Client Chatliste,
geladene Chats und Termine nach.

---

## Beispiel: Nachricht mit Foto senden

```bash
API=https://api.example.com/api/v1
TOKEN=$ACCESS_TOKEN
CHAT=018f…

# 1. Upload anmelden
UPLOAD=$(curl -s -X POST "$API/media/uploads" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"kind":"image","mime":"image/jpeg","size":184320,"fileName":"gipfel.jpg"}')

ID=$(echo "$UPLOAD" | jq -r .attachmentId)
URL=$(echo "$UPLOAD" | jq -r .uploadUrl)

# 2a. presigned (R2/S3)
curl -X PUT "$URL" -H 'content-type: image/jpeg' --data-binary @gipfel.jpg
# 2b. direct (STORAGE_DRIVER=local)
curl -X POST "$URL" -H "authorization: Bearer $TOKEN" -F "file=@gipfel.jpg"

# 3. Metadaten nachreichen
curl -s -X POST "$API/media/uploads/$ID/complete" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"width":1600,"height":1200}'

# 4. Senden
curl -s -X POST "$API/conversations/$CHAT/messages" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d "{\"type\":\"image\",\"body\":\"Aussicht\",\"attachmentIds\":[\"$ID\"],\"clientId\":\"c-$(date +%s)\"}"
```

---

## Weiterlesen

- [ARCHITECTURE.md](ARCHITECTURE.md) – warum die API so geschnitten ist
- [EXTENDING.md](EXTENDING.md) – eigene Endpunkte und Ereignisse ergänzen
- [DEPLOYMENT.md](DEPLOYMENT.md) – Umgebungsvariablen und Betrieb
