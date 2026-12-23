//! Nachrichten, Reaktionen und Suche (`suche.rs`).

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::constants::{MESSAGE_BODY_MAX, MESSAGE_PAGE_SIZE, MESSAGE_PAGE_SIZE_MAX, MESSAGE_TYPES};
use crate::db::{MessageRow, ReactionRow};
use crate::dto::{ListResult, MessageDto};
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::conversations::assert_membership;
use crate::services::messages::{
    ausliefern, hydrate_messages, load_message, nachricht_anlegen_im_strang,
    publish_message_update, regeln, require_message, strang, to_reaction_dtos, NewMessage,
};
use crate::state::AppState;
use crate::validate::Validator;

mod anheften;
mod einmal;
mod funktionen;
mod geplant;
mod linkvorschau;
mod rundmail;
mod selbstloeschen;
mod standort;
mod straenge;
pub(crate) mod suche;

pub use funktionen::entwurf_nach_senden;

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(funktionen::router())
        .merge(anheften::router())
        .merge(einmal::router())
        .merge(geplant::router())
        .merge(linkvorschau::router())
        .merge(selbstloeschen::router())
        .merge(standort::router())
        .merge(straenge::router())
        .merge(rundmail::router())
        .route("/messages/{id}/bearbeitungen", get(bearbeitungen))
        .route(
            "/conversations/{id}/erwaehnungen",
            get(ungelesene_erwaehnungen),
        )
        .route(
            "/conversations/{id}/messages",
            get(list_messages).post(send_message),
        )
        .route("/messages/{id}", get(by_id).patch(edit).delete(remove))
        .route(
            "/messages/{id}/reactions",
            put(add_reaction).delete(remove_reaction),
        )
        .route(
            "/search/messages",
            get(suche::search).post(suche::search_blind),
        )
}

#[derive(Debug, Deserialize)]
struct ListQuery {
    limit: Option<i64>,
    before: Option<Uuid>,
    after: Option<Uuid>,
    /// Springen zum Datum: die ersten Nachrichten ab diesem Zeitpunkt.
    ab: Option<chrono::DateTime<chrono::Utc>>,
    /// Mit `before`: alles von dieser Nachricht bis vor `before` auf einmal –
    /// für einen Sprung (Suche, Sternchen, Datum) weit zurück, statt Seite um
    /// Seite nachzuladen.
    bis: Option<Uuid>,
}

/// Höchstens so viele Nachrichten liefert ein Sprung (`bis`) auf einmal.
const SPRUNG_MAX: i64 = 2000;

async fn list_messages(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Query(query): Query<ListQuery>,
) -> AppResult<Json<ListResult<MessageDto>>> {
    let mitgliedschaft = assert_membership(&state.pool, id, user.id()).await?;
    let limit = query
        .limit
        .unwrap_or(MESSAGE_PAGE_SIZE)
        .clamp(1, MESSAGE_PAGE_SIZE_MAX);

    /*
     * Die Grenze des eigenen Beitritts – als SQL-Baustein, nicht als Filter in
     * Rust.
     *
     * In Rust nachträglich auszusieben wäre falsch: Das Blättern zählt Zeilen,
     * und eine Seite, aus der hinterher die Hälfte verschwindet, sieht für den
     * Client wie das Ende des Verlaufs aus. Die Bedingung gehört also in die
     * WHERE-Klausel, wo sie auch die Seitengrösse bestimmt.
     *
     * `sieht_ab is null` heisst „von Anfang an" – so stehen alle
     * Mitgliedschaften da, die es vor dieser Regel schon gab, und so sieht es
     * aus, wenn der Verlauf nachträglich freigegeben wurde.
     */
    // Antworten, die nur im Strang stehen, gehören nicht in den Verlauf
    // (`GET /messages/{id}/strang` liefert sie).
    const AB_BEITRITT: &str = "and m.im_verlauf
                and exists (
                  select 1 from conversation_members cm
                   where cm.conversation_id = m.conversation_id
                     and cm.user_id = $4
                     and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
                )";

    // Springen zum Datum: die ersten Nachrichten ab dem Zeitpunkt, über den
    // Zeitindex (Migration 0029). Ein Fenster für sich – kein Blätterzeiger.
    if let Some(ab) = query.ab {
        let rows = sqlx::query_as::<_, MessageRow>(&format!(
            "select * from messages m
              where m.conversation_id = $1 and m.created_at >= $2
                and not exists (
                  select 1 from message_hidden h
                   where h.message_id = m.id and h.user_id = $4
                )
                {AB_BEITRITT}
              order by m.created_at asc, m.id asc limit $3"
        ))
        .bind(id)
        .bind(ab)
        .bind(limit)
        .bind(user.id())
        .fetch_all(&state.pool)
        .await?;
        let items = hydrate_messages(&state, rows, user.id()).await?;
        return Ok(Json(ListResult::paged(items, None)));
    }

    // Ein Sprung weit zurück: alles von `bis` bis vor `before` in einem Zug.
    if let Some(bis) = query.bis {
        let mut rows = sqlx::query_as::<_, MessageRow>(&format!(
            "select * from messages m
              where m.conversation_id = $1 and m.id >= $2
                and ($3::uuid is null or m.id < $3)
                and not exists (
                  select 1 from message_hidden h
                   where h.message_id = m.id and h.user_id = $4
                )
                {AB_BEITRITT}
              order by m.id desc limit $5"
        ))
        .bind(id)
        .bind(bis)
        .bind(query.before)
        .bind(user.id())
        .bind(SPRUNG_MAX)
        .fetch_all(&state.pool)
        .await?;
        rows.reverse();
        // Davor kann noch mehr liegen; ob wirklich, sagt die nächste Seite.
        let next = rows.first().map(|row| row.id.to_string());
        let items = hydrate_messages(&state, rows, user.id()).await?;
        return Ok(Json(ListResult::paged(items, next)));
    }

    // `after` walks forward (catching up), everything else walks backwards.
    let rows = if let Some(after) = query.after {
        sqlx::query_as::<_, MessageRow>(
            // `not exists` statt `left join ... is null`: Es geht nur um die
            // Frage, OB eine Zeile da ist, und Postgres kann den Test an der
            // Sperre abbrechen, statt zu verknuepfen.
            &format!(
                "select * from messages m
                  where m.conversation_id = $1 and m.id > $2
                    and not exists (
                      select 1 from message_hidden h
                       where h.message_id = m.id and h.user_id = $4
                    )
                    {AB_BEITRITT}
                  order by m.id asc limit $3"
            ),
        )
        .bind(id)
        .bind(after)
        .bind(limit)
        .bind(user.id())
        .fetch_all(&state.pool)
        .await?
    } else if let Some(rows) = match mitgliedschaft.sieht_ab {
        Some(grenze) => duenne_seite(&state, id, grenze, query.before, limit, user.id()).await?,
        None => None,
    } {
        rows
    } else {
        let mut rows = sqlx::query_as::<_, MessageRow>(&format!(
            "select * from messages m
                  where m.conversation_id = $1 and ($2::uuid is null or m.id < $2)
                    and not exists (
                      select 1 from message_hidden h
                       where h.message_id = m.id and h.user_id = $4
                    )
                    {AB_BEITRITT}
                  order by m.id desc limit $3"
        ))
        .bind(id)
        .bind(query.before)
        .bind(limit)
        .bind(user.id())
        .fetch_all(&state.pool)
        .await?;
        rows.reverse();
        rows
    };

    let complete_page = rows.len() as i64 == limit;
    let next_cursor = if query.after.is_none() && complete_page {
        rows.first().map(|row| row.id.to_string())
    } else {
        None
    };

    let items = hydrate_messages(&state, rows, user.id()).await?;
    Ok(Json(ListResult::paged(items, next_cursor)))
}

/**
 * Wie viele Nachrichten liegen hinter der Grenze? Höchstens `$3` gezählt.
 *
 * Läuft als Indexbereich über `(conversation_id, created_at)` (Migration
 * 0029) und hört nach `$3` Zeilen auf – egal, wie lang der Verlauf davor ist.
 * Öffentlich, damit der Test den Plan dieser Abfrage prüfen kann.
 */
pub const HINTER_DER_GRENZE_SQL: &str = "select count(*) from (
       select 1 from messages
        where conversation_id = $1 and created_at >= $2
        order by created_at asc
        limit $3
     ) hinter";

/// Die Seite, wenn hinter der Grenze höchstens eine Seite liegt: alle diese
/// Nachrichten über denselben Indexbereich, gefiltert und sortiert wie sonst.
pub const DUENNE_SEITE_SQL: &str = "select * from (
       select * from messages m
        where m.conversation_id = $1 and m.created_at >= $2
        order by m.created_at asc
        limit $3
     ) m
     where ($4::uuid is null or m.id < $4)
       and m.im_verlauf
       and not exists (
         select 1 from message_hidden h
          where h.message_id = m.id and h.user_id = $5
       )
     order by m.id desc
     limit $6";

/**
 * Die Seite rückwärts für jemanden mit Verlaufsgrenze – wenn sie dünn ist.
 *
 * # Warum das nötig ist
 *
 * Die allgemeine Abfrage läuft rückwärts über `(conversation_id, id)` und
 * filtert dabei `created_at >= sieht_ab`, bis die Seite voll ist. Liegt hinter
 * der Grenze weniger als eine Seite – genau der Fall eines Neuzugangs in
 * einer alten Gruppe –, wird sie nie voll: Postgres las den GANZEN Verlauf
 * vor der Grenze, Zeile für Zeile, um festzustellen, dass da nichts mehr
 * kommt. Bei jedem Öffnen des Chats.
 *
 * # Wie
 *
 * Erst zählen, wie viel hinter der Grenze liegt, über den Zeitindex und
 * gedeckelt bei einer Seite plus eins ([`HINTER_DER_GRENZE_SQL`]). Passt es
 * in eine Seite, ist die Antwort genau diese Menge, gefiltert und nach
 * Kennung sortiert ([`DUENNE_SEITE_SQL`]) – beide Abfragen lesen höchstens
 * `limit + 1` Zeilen. Sonst `None`, und die allgemeine Abfrage übernimmt:
 * Dort füllt sich die Seite, bevor die Grenze erreicht ist.
 *
 * Das Ergebnis ist dasselbe wie das der allgemeinen Abfrage, nicht nur
 * ähnlich: Was sie liefern könnte, liegt hinter der Grenze, und das ist hier
 * vollständig in der Hand.
 *
 * Offen bleibt die letzte Seite eines LANGEN Verlaufs hinter der Grenze
 * (beim Zurückblättern bis an den Anfang): Dort sucht die allgemeine Abfrage
 * nach der letzten Teilseite weiter. Das geschieht einmal am Ende des
 * Blätterns, nicht bei jedem Öffnen.
 */
async fn duenne_seite(
    state: &AppState,
    conversation_id: Uuid,
    grenze: chrono::DateTime<chrono::Utc>,
    before: Option<Uuid>,
    limit: i64,
    viewer: Uuid,
) -> AppResult<Option<Vec<MessageRow>>> {
    let hinter: i64 = sqlx::query_scalar(HINTER_DER_GRENZE_SQL)
        .bind(conversation_id)
        .bind(grenze)
        .bind(limit + 1)
        .fetch_one(&state.pool)
        .await?;
    if hinter > limit {
        return Ok(None);
    }
    let mut rows = sqlx::query_as::<_, MessageRow>(DUENNE_SEITE_SQL)
        .bind(conversation_id)
        .bind(grenze)
        .bind(limit + 1)
        .bind(before)
        .bind(viewer)
        .bind(limit)
        .fetch_all(&state.pool)
        .await?;
    rows.reverse();
    Ok(Some(rows))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendInput {
    #[serde(default = "default_message_type")]
    r#type: String,
    body: Option<String>,
    #[serde(default)]
    attachment_ids: Vec<Uuid>,
    reply_to_id: Option<Uuid>,
    client_id: Option<String>,
    metadata: Option<Value>,
    /// „Ohne Ton senden“: Mitteilung leise, Chat trotzdem ungelesen.
    #[serde(default)]
    silent: bool,
    /// Verschlüsselter Chat: der blinde Suchindex (HMAC der Such-Token).
    #[serde(default)]
    suchindex: Option<Vec<String>>,
    /// Antwort im Strang dieser Nachricht (Gruppen).
    #[serde(default)]
    strang_id: Option<Uuid>,
    /// Mit `strang_id`: zusätzlich im Hauptverlauf („Auch im Chat senden“).
    #[serde(default)]
    auch_im_chat: bool,
}

fn default_message_type() -> String {
    "text".to_string()
}

async fn send_message(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<SendInput>,
) -> AppResult<(StatusCode, Json<MessageDto>)> {
    // Mitgliedschaft samt Gruppenrechten, langsamem Modus und Sperren – siehe
    // `services::conversations::senden_erlaubt`.
    crate::services::conversations::senden_erlaubt(
        &state.pool,
        id,
        user.id(),
        input.client_id.as_deref(),
    )
    .await?;

    let mut metadata = match input.metadata {
        None | Some(Value::Null) => json!({}),
        Some(metadata) => metadata,
    };
    // Den Geheimtext einer verschlüsselten Nachricht vorher heraus – die
    // Prüfung der Zusatzangaben gilt dem Klartext daneben.
    let e2e = crate::services::verschluesselung::e2e_herausnehmen(&mut metadata)?;
    if let Some(index) = input.suchindex.as_deref() {
        crate::services::verschluesselung::suchindex_pruefen(index)?;
    }
    client_metadaten_pruefen(&input.r#type, &metadata, e2e.is_some())?;
    let mut attachment_ids = input.attachment_ids;
    if let Some(client_id) = input.client_id.as_deref() {
        // Der Doppelpunkt gehört den Schlüsseln, die der Server selbst
        // vergibt (`karte:…`, `erinnerung:…`, `vorab:…`). Ein Client, der so
        // einen vorwegnähme, bekäme beim Zustellen der echten Karte seine
        // eigene Nachricht als „schon gesendet“ zurück.
        Validator::new()
            .length(
                "clientId",
                client_id,
                1,
                crate::constants::MESSAGE_CLIENT_ID_MAX,
            )
            .require(
                "clientId",
                !client_id.contains(':'),
                "ungültiger Wiederholungsschlüssel",
            )
            .finish()?;
    }
    if let Some(sticker_id) = metadata.get("stickerId").and_then(Value::as_str) {
        let sticker_id = Uuid::parse_str(sticker_id)
            .map_err(|_| AppError::bad_request("Sticker nicht verfügbar"))?;
        sticker_pruefen(&state, sticker_id, id, user.id()).await?;
    }
    crate::services::verschluesselung::senden_pruefen(
        &state.pool,
        id,
        user.id(),
        input
            .body
            .as_deref()
            .map(str::trim)
            .filter(|b| !b.is_empty()),
        &attachment_ids,
        &mut metadata,
        e2e,
    )
    .await?;
    let has_entity = [
        "e2e",
        "stickerId",
        "pollId",
        "eventId",
        "gameSessionId",
        "standort",
        "kontakt",
        "gif",
    ]
    .iter()
    .any(|key| metadata.get(*key).is_some());
    let body = input
        .body
        .as_ref()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    metadaten_im_chat(
        &state,
        id,
        user.id(),
        &input.r#type,
        body.as_deref(),
        &mut metadata,
        &mut attachment_ids,
    )
    .await?;

    Validator::new()
        .one_of("type", &input.r#type, MESSAGE_TYPES)
        .require(
            "type",
            input.r#type != "system",
            "Systemnachrichten können nicht gesendet werden",
        )
        .require(
            "body",
            body.is_some() || !attachment_ids.is_empty() || has_entity,
            "Nachricht braucht Text, Anhang oder Bezug",
        )
        .require(
            "body",
            body.as_ref()
                .map(|value| value.chars().count())
                .unwrap_or(0)
                <= MESSAGE_BODY_MAX,
            "Nachricht ist zu lang",
        )
        .require(
            "attachmentIds",
            attachment_ids.len() <= crate::constants::ATTACHMENTS_PER_MESSAGE,
            "zu viele Anhänge",
        )
        .finish()?;

    // Antwort im Strang: dieselbe Nachricht, nur mit Wurzel – samt allem, was
    // oben geprüft wurde (Verschlüsselung, Anhänge, Erwähnungen).
    let strang = match input.strang_id {
        Some(gewuenscht) => Some(strang::StrangZiel {
            wurzel: strang::wurzel_pruefen(&state.pool, id, user.id(), gewuenscht).await?,
            auch_im_chat: input.auch_im_chat,
        }),
        None => None,
    };

    let mut tx = state.pool.begin().await?;
    let angelegt = nachricht_anlegen_im_strang(
        &mut tx,
        NewMessage {
            conversation_id: id,
            sender_id: Some(user.id()),
            r#type: input.r#type,
            body,
            attachment_ids,
            reply_to_id: input.reply_to_id,
            client_id: input.client_id,
            metadata,
            silent: false,
        },
        strang,
    )
    .await?;
    tx.commit().await?;
    let neu = angelegt.ist_neu();
    let message = ausliefern(&state, angelegt.ohne_ton(input.silent)).await?;
    if let Some(index) = input.suchindex.as_deref() {
        crate::services::verschluesselung::suchindex_nach_senden(&state.pool, &message, index)
            .await?;
    }
    // Der Entwurf dieses Chats ist mit dem Senden erledigt – auch auf den
    // anderen Geräten. Nicht bei einer Wiederholung: Da ist inzwischen
    // womöglich schon ein neuer Entwurf getippt.
    // Eine Antwort im Strang erledigt den Entwurf des Chats nicht.
    if neu && strang.is_none() {
        entwurf_nach_senden(&state, id, user.id()).await;
    }

    Ok((StatusCode::CREATED, Json(message)))
}

/// Welche Zusatzangaben ein Client einer Nachricht mitgeben darf.
///
/// Eine Positivliste statt einzelner Verbote. Vorher war jeder Schlüssel
/// erlaubt, außer den ausdrücklich gesperrten – und damit auch die, die der
/// Server selbst setzt: `system` (eine gefälschte „X wurde entfernt“-Zeile im
/// Namen eines anderen), `erinnerung` und was künftig dazukommt. Die
/// Oberfläche schickt `stickerId` (Sticker-Auswahl); `forwardedFrom` und
/// `module` stehen im gemeinsamen Schema als Angaben des Clients.
///
/// Dazu kamen (zweite Welle): `mentions` (Kennungen der Erwähnten),
/// `mentionsAlle` („@alle“, nur Admins in Gruppen), `einmalAnsehen`,
/// `linkVorschau`, `kontakt` (Kontaktkarte) und `standort`. Was davon im Chat
/// geprüft werden muss (Mitglieder, Rechte, Anhänge), prüft
/// [`metadaten_im_chat`].
const CLIENT_METADATEN: &[&str] = &[
    "stickerId",
    "forwardedFrom",
    "module",
    "mentions",
    "mentionsAlle",
    "einmalAnsehen",
    "linkVorschau",
    "kontakt",
    "standort",
    // Ein GIF von GIPHY: nur Kennung, Masse und Adressen auf GIPHYs Hosts –
    // geprüft in `modules::gifs::gif_pruefen`.
    "gif",
];

/// Prüft die Zusatzangaben, die ein Client einer Nachricht mitgibt.
///
/// `verschluesselt`: Die Nachricht trägt einen Geheimtext (`e2e`). Dann
/// stehen Kontaktkarte, GIF und Standort-Punkt darin – `kontakt` und `gif`
/// fehlen, vom `standort` bleibt höchstens `live` (siehe
/// `services::verschluesselung::klartext_angaben`).
pub(crate) fn client_metadaten_pruefen(
    typ: &str,
    metadata: &Value,
    verschluesselt: bool,
) -> AppResult<()> {
    let Some(felder) = metadata.as_object() else {
        return Err(AppError::bad_request(
            "Zusatzangaben müssen ein Objekt sein",
        ));
    };
    if metadata.to_string().len() > crate::constants::MESSAGE_METADATA_MAX {
        return Err(AppError::bad_request("Zusatzangaben sind zu groß"));
    }
    // Termin-Karten legt nur die Termin-Funktion an. Über diesen Weg ließe
    // sich die Kennung eines fremden Termins in einen Chat legen, und die
    // Karte lieferte dann Titel, Ort und Teilnehmerliste – sie gehört ohnehin
    // zu einer Einladung (`event_placements`), und eine Karte ohne sie wäre
    // eine, die niemand nachführt.
    if typ == "event" || felder.contains_key("eventId") || felder.contains_key("erinnerung") {
        return Err(AppError::bad_request(
            "Termin-Karten legt nur die Termin-Funktion an.",
        ));
    }
    // Dasselbe für Umfragen und Partien. Ihre Expander laden, was die Kennung
    // nennt, ohne zu fragen, in welchem Chat es zu Hause ist – eine Karte mit
    // fremder `pollId` zeigte Frage, Stimmen und (offen) Namen jedem in diesem
    // Chat, an `assert_poll_access` vorbei; eine fremde `gameSessionId` zeigte
    // Partie und Mitspieler, auch eine Übung ohne Chat. Beide Karten legt der
    // Server selbst an (`create_poll`, `place_poll`, `create_session`).
    if typ == "dokument" || felder.contains_key("dokumentId") {
        return Err(AppError::bad_request(
            "Dokument-Karten legt nur die Dokument-Funktion an.",
        ));
    }
    if felder.contains_key("pollId") || felder.contains_key("gameSessionId") {
        return Err(AppError::bad_request(
            "Umfrage- und Spielkarten legt nur die jeweilige Funktion an.",
        ));
    }
    if let Some(fremd) = felder
        .keys()
        .find(|schluessel| !CLIENT_METADATEN.contains(&schluessel.as_str()))
    {
        return Err(AppError::bad_request(format!(
            "Unbekannte Zusatzangabe „{fremd}“"
        )));
    }
    let ist_kennung = |wert: Option<&Value>| {
        wert.and_then(Value::as_str)
            .is_some_and(|text| Uuid::parse_str(text).is_ok())
    };
    if felder.contains_key("stickerId") && !ist_kennung(felder.get("stickerId")) {
        return Err(AppError::bad_request("Sticker nicht verfügbar"));
    }
    if let Some(bezug) = felder.get("forwardedFrom") {
        let passt = bezug.as_object().is_some_and(|bezug| {
            bezug.len() == 2
                && ist_kennung(bezug.get("conversationId"))
                && ist_kennung(bezug.get("messageId"))
        });
        if !passt {
            return Err(AppError::bad_request("Ungültiger Weiterleitungsbezug"));
        }
    }
    if felder.get("module").is_some_and(|modul| !modul.is_object()) {
        return Err(AppError::bad_request("`module` muss ein Objekt sein"));
    }
    regeln::erwaehnungen_lesen(metadata).map_err(AppError::bad_request)?;
    if felder
        .get("mentionsAlle")
        .is_some_and(|wert| wert != &Value::Bool(true))
    {
        return Err(AppError::bad_request("`mentionsAlle` ist nur `true`"));
    }
    if let Some(einmal) = felder.get("einmalAnsehen") {
        if einmal != &Value::Bool(true) || !matches!(typ, "image" | "video") {
            return Err(AppError::bad_request(
                "Einmal ansehen gibt es nur für Fotos und Videos",
            ));
        }
        if felder.contains_key("forwardedFrom") {
            return Err(AppError::bad_request(
                "Einmal ansehbare Medien lassen sich nicht weiterleiten",
            ));
        }
    }
    // Kontaktkarte und Standort sind eigene Nachrichtenarten – ihr Feld nur
    // dort, und dort immer.
    let im_geheimtext = verschluesselt && matches!(typ, "contact" | "location");
    if (typ == "contact") != felder.contains_key("kontakt") && !(im_geheimtext && typ == "contact")
    {
        return Err(AppError::bad_request(
            "Eine Kontaktkarte ist eine Nachricht der Art „contact“ mit `kontakt`",
        ));
    }
    if let Some(kontakt) = felder.get("kontakt") {
        regeln::kontakt_lesen(kontakt).map_err(AppError::bad_request)?;
    }
    if (typ == "location") != felder.contains_key("standort")
        && !(im_geheimtext && typ == "location")
    {
        return Err(AppError::bad_request(
            "Ein Standort ist eine Nachricht der Art „location“ mit `standort`",
        ));
    }
    if (typ == "gif") != felder.contains_key("gif") && !(verschluesselt && typ == "gif") {
        return Err(AppError::bad_request(
            "Ein GIF ist eine Nachricht der Art „gif“ mit `gif`",
        ));
    }
    if let Some(gif) = felder.get("gif") {
        crate::modules::gifs::gif_pruefen(gif).map_err(AppError::bad_request)?;
    }
    Ok(())
}

/// Wie oft eine Person in einem Chat „@alle“ rufen darf: dreimal, dann etwa
/// einmal in zwanzig Minuten. „@alle“ durchbricht die Stufe „Nur
/// @Erwähnungen“ bei jedem Mitglied – ohne Bremse wäre es der Weg, eine
/// stillgestellte Gruppe doch wieder laut zu machen.
const ALLE_ERWAEHNEN: crate::drossel::Regel =
    crate::drossel::Regel::neu(3, std::time::Duration::from_secs(3600));

/**
 * Was an den Zusatzangaben nur im Chat zu prüfen ist – nach
 * [`client_metadaten_pruefen`], vor dem Schreiben.
 *
 * * **Erwähnungen**: nur Mitglieder dieses Chats (sonst ließe sich über die
 *   Kennung eines Fremden dessen Mitteilung auslösen, sobald er beitritt, und
 *   die Liste verriete, wen der Absender kennt). Doppelte fallen weg.
 * * **@alle**: nur Admins einer Gruppe, gebremst.
 * * **Einmal ansehen**: nur Fotos/Videos, ohne Text (eine Bildunterschrift
 *   bliebe stehen und gäbe preis, was nur einmal zu sehen sein sollte).
 * * **Kontaktkarte**: nur eigene Kontakte (wer mit mir einen Chat teilt) und
 *   niemand, der mich gesperrt hat oder den ich gesperrt habe.
 * * **Standort**: geprüft und in die gespeicherte Form gebracht (Live-Ende
 *   setzt der Server).
 * * **Link-Vorschau**: gehört zu einem Link im Text; das Vorschaubild ist ein
 *   eigener, noch freier Anhang und wird mit der Nachricht verbunden.
 */
pub(crate) async fn metadaten_im_chat(
    state: &AppState,
    chat: Uuid,
    absender: Uuid,
    typ: &str,
    body: Option<&str>,
    metadata: &mut Value,
    attachment_ids: &mut Vec<Uuid>,
) -> AppResult<()> {
    let erwaehnt = regeln::erwaehnungen_lesen(metadata).map_err(AppError::bad_request)?;
    if !erwaehnt.is_empty() {
        let mitglieder: i64 = sqlx::query_scalar(
            "select count(*) from conversation_members
              where conversation_id = $1 and user_id = any($2)",
        )
        .bind(chat)
        .bind(&erwaehnt)
        .fetch_one(&state.pool)
        .await?;
        if mitglieder != erwaehnt.len() as i64 {
            return Err(AppError::bad_request(
                "Erwähnen lassen sich nur Mitglieder dieses Chats",
            ));
        }
        metadata["mentions"] = json!(erwaehnt);
    } else if let Some(felder) = metadata.as_object_mut() {
        felder.remove("mentions");
    }

    if metadata.get("mentionsAlle").is_some() {
        let chat_zeile =
            crate::services::conversations::require_conversation(&state.pool, chat).await?;
        let mitglied = assert_membership(&state.pool, chat, absender).await?;
        if chat_zeile.r#type != "group" || mitglied.role == "member" {
            return Err(AppError::forbidden(
                "„@alle“ dürfen nur Admins in Gruppen verwenden",
            ));
        }
        if !state
            .drossel
            .erlaubt(&format!("alle:{chat}:{absender}"), ALLE_ERWAEHNEN)
        {
            return Err(AppError::too_many(
                "„@alle“ war gerade erst. Warte ein wenig.",
            ));
        }
    }

    if crate::services::messages::ist_einmal(metadata) {
        if body.is_some() {
            return Err(AppError::bad_request(
                "Einmal ansehbare Medien haben keine Bildunterschrift",
            ));
        }
        let passend: i64 = sqlx::query_scalar(
            "select count(*) from attachments where id = any($1) and kind in ('image', 'video')",
        )
        .bind(&*attachment_ids)
        .fetch_one(&state.pool)
        .await?;
        if attachment_ids.is_empty() || passend != attachment_ids.len() as i64 {
            return Err(AppError::bad_request(
                "Einmal ansehen gibt es nur für Fotos und Videos",
            ));
        }
    }

    if let Some(kontakt) = metadata.get("kontakt") {
        let person = regeln::kontakt_lesen(kontakt).map_err(AppError::bad_request)?;
        let erlaubt: bool = sqlx::query_scalar(
            "select exists (select 1 from users u where u.id = $2)
                and ($1 = $2 or exists (
                  select 1 from conversation_members a
                    join conversation_members b on b.conversation_id = a.conversation_id
                   where a.user_id = $1 and b.user_id = $2))
                and not exists (
                  select 1 from user_blocks
                   where (blocker_id = $1 and blocked_id = $2)
                      or (blocker_id = $2 and blocked_id = $1))",
        )
        .bind(absender)
        .bind(person)
        .fetch_one(&state.pool)
        .await?;
        if !erlaubt {
            return Err(AppError::bad_request(
                "Teilen lassen sich nur eigene Kontakte",
            ));
        }
    }

    if let Some(standort) = metadata.get("standort") {
        // Verschlüsselt: Der Punkt steht im Geheimtext, hier nur „live“.
        let angenommen = if metadata.get("e2e").is_some() {
            regeln::standort_verschluesselt_annehmen(standort, chrono::Utc::now())
        } else {
            regeln::standort_annehmen(standort, chrono::Utc::now())
        }
        .map_err(AppError::bad_request)?;
        metadata["standort"] = angenommen;
    }

    if let Some(vorschau) = metadata.get("linkVorschau") {
        if typ != "text" {
            return Err(AppError::bad_request(
                "Link-Vorschauen gibt es nur bei Textnachrichten",
            ));
        }
        if let Some(bild) =
            regeln::link_vorschau_pruefen(vorschau, body).map_err(AppError::bad_request)?
        {
            let frei: bool = sqlx::query_scalar(
                "select exists (select 1 from attachments
                                 where id = $1 and uploader_id = $2 and kind = 'image'
                                   and status = 'ready' and message_id is null)",
            )
            .bind(bild)
            .bind(absender)
            .fetch_one(&state.pool)
            .await?;
            if !frei {
                return Err(AppError::bad_request("Vorschaubild nicht verfügbar"));
            }
            if !attachment_ids.contains(&bild) {
                attachment_ids.push(bild);
            }
        }
    }
    Ok(())
}

/// Darf diese Person diesen Sticker in diesen Chat legen?
///
/// Der Expander bettet jeden Sticker ein, dessen Kennung in der Nachricht
/// steht, und die Medien-Prüfung gibt seine Datei dann jedem im Chat frei
/// (`sticker_gespraech` in `services::zugriff`). Eine Kennung aus einem
/// PRIVATEN Paket – etwa aus einem Chat, den man verlassen hat – machte so
/// fremde Bilder sichtbar. Erlaubt ist, was man ohnehin sehen darf:
/// öffentliche Pakete, eigene, installierte, und was in diesem Chat schon
/// einmal gesendet wurde und für mich sichtbar ist (Antwort mit demselben
/// Sticker).
pub(crate) async fn sticker_pruefen(
    state: &AppState,
    sticker_id: Uuid,
    conversation_id: Uuid,
    user_id: Uuid,
) -> AppResult<()> {
    let erlaubt: bool = sqlx::query_scalar(
        "select exists (
           select 1 from stickers s
             join sticker_packs p on p.id = s.pack_id
            where s.id = $1
              and (
                p.is_public
                or p.owner_id = $2
                or exists (select 1 from sticker_pack_installs i
                            where i.pack_id = p.id and i.user_id = $2)
                or exists (
                  select 1 from messages m
                    join conversation_members cm
                      on cm.conversation_id = m.conversation_id and cm.user_id = $2
                   where m.conversation_id = $3
                     and m.deleted_at is null
                     and m.metadata ->> 'stickerId' = s.id::text
                     and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
                )
              )
         )",
    )
    .bind(sticker_id)
    .bind(user_id)
    .bind(conversation_id)
    .fetch_one(&state.pool)
    .await?;
    if !erlaubt {
        return Err(AppError::bad_request("Sticker nicht verfügbar"));
    }
    Ok(())
}

async fn by_id(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<MessageDto>> {
    let row = require_message(&state.pool, id).await?;
    assert_membership(&state.pool, row.conversation_id, user.id()).await?;
    // Auch hier die Grenze: Diese Route ist der kürzeste Weg an der Liste
    // vorbei – eine Kennung aus einem Zitat oder einem Ereignis genügt, und
    // der Verlauf vor dem eigenen Beitritt stünde offen.
    if !crate::services::verlauf::darf_nachricht_sehen(&state.pool, id, user.id()).await? {
        return Err(AppError::not_found("Nachricht nicht gefunden"));
    }
    load_message(&state, id, user.id())
        .await?
        .map(Json)
        .ok_or_else(|| AppError::not_found("Nachricht nicht gefunden"))
}

#[derive(Debug, Deserialize)]
struct EditInput {
    body: String,
    /// Die Erwähnungen im neuen Text. Fehlt das Feld, bleiben die alten
    /// stehen (ältere Clients schicken nur den Text).
    #[serde(default)]
    mentions: Option<Vec<Uuid>>,
}

/// Welche Arten sich bearbeiten lassen: Text, und bei Fotos, Videos, Dateien
/// und Sprachnachrichten die Bildunterschrift.
const BEARBEITBAR: &[&str] = &["text", "image", "video", "file", "audio"];

/**
 * Bearbeiten – innerhalb des Zeitfensters, mit Verlauf.
 *
 * * **Zeitfenster** ([`crate::constants::BEARBEITEN_FENSTER_MIN`]): Der Server
 *   prüft es in der Anweisung selbst, nicht nur davor – ein Client mit
 *   falscher Uhr oder eine Aktion aus der Warteschlange, die nach Stunden
 *   offline ankommt, ändert nichts mehr.
 * * **Verlauf**: Der Text davor kommt in `message_edits`, in derselben
 *   Transaktion wie die Änderung. Alle, die die Nachricht sehen, können ihn
 *   sehen (`/messages/{id}/bearbeitungen`).
 * * **Bildunterschriften**: Bei Medien darf der Text auch leer werden.
 *   Einmal ansehbare Medien haben keine, Standort und Kontakt sind keine
 *   Texte.
 * * Eine **Link-Vorschau**, deren Link nicht mehr im Text steht, fällt weg –
 *   sie gehörte zu einem Link, den es nicht mehr gibt.
 */
async fn edit(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<EditInput>,
) -> AppResult<Json<MessageDto>> {
    let row = require_message(&state.pool, id).await?;
    if row.sender_id != Some(user.id()) {
        return Err(AppError::forbidden(
            "Nur eigene Nachrichten können bearbeitet werden",
        ));
    }
    if row.deleted_at.is_some() {
        return Err(AppError::bad_request(
            "Gelöschte Nachrichten können nicht bearbeitet werden",
        ));
    }
    // Eine verschlüsselte Nachricht bekommt hier keinen Klartext: Der stünde
    // neben dem Geheimtext beim Server, in Suche, Mitteilung und Verlauf.
    // Sie wird verschlüsselt bearbeitet (`PUT /messages/{id}/e2e`).
    if row.metadata.get("e2e").is_some() {
        return Err(crate::services::verschluesselung::konflikt(
            "e2e_an",
            "Verschlüsselte Nachrichten lassen sich nur verschlüsselt bearbeiten",
        ));
    }
    let ist_text = row.r#type == "text";
    if !BEARBEITBAR.contains(&row.r#type.as_str())
        || crate::services::messages::ist_einmal(&row.metadata)
    {
        return Err(AppError::bad_request(
            "Nur Text und Bildunterschriften können bearbeitet werden",
        ));
    }
    if !regeln::bearbeiten_erlaubt(row.created_at, chrono::Utc::now()) {
        return Err(AppError::forbidden(format!(
            "Bearbeiten geht nur {} Minuten nach dem Senden",
            crate::constants::BEARBEITEN_FENSTER_MIN
        )));
    }
    let body = input.body.trim().to_string();
    Validator::new()
        .length("body", &body, usize::from(ist_text), MESSAGE_BODY_MAX)
        .finish()?;
    let neuer_text = (!body.is_empty()).then_some(body.clone());

    // Die neuen Zusatzangaben: Erwähnungen nach dem neuen Text, eine
    // Link-Vorschau nur, solange ihr Link noch dasteht.
    let mut metadata = row.metadata.clone();
    if let Some(erwaehnt) = input.mentions {
        let mut probe = json!({ "mentions": erwaehnt });
        let mut keine_anhaenge = Vec::new();
        metadaten_im_chat(
            &state,
            row.conversation_id,
            user.id(),
            &row.r#type,
            neuer_text.as_deref(),
            &mut probe,
            &mut keine_anhaenge,
        )
        .await?;
        match probe.get("mentions") {
            Some(liste) => metadata["mentions"] = liste.clone(),
            None => {
                if let Some(felder) = metadata.as_object_mut() {
                    felder.remove("mentions");
                }
            }
        }
    }
    let vorschau_weg = metadata
        .get("linkVorschau")
        .and_then(|v| v.get("url"))
        .and_then(Value::as_str)
        .is_some_and(|url| !body.contains(url));
    if vorschau_weg {
        if let Some(felder) = metadata.as_object_mut() {
            felder.remove("linkVorschau");
        }
    }

    /*
     * Die Prüfungen oben noch einmal in der Anweisung selbst.
     *
     * Zwischen dem Lesen oben und diesem Schreiben konnte die Nachricht für
     * alle gelöscht werden – das Bearbeiten schrieb dann den Text in eine
     * gelöschte Nachricht zurück (die `body = null` gerade geleert hatte),
     * und das Ereignis spielte ihn allen wieder aus. Ebenso das Zeitfenster.
     *
     * Und derselbe Text noch einmal (ein wiederholter Versuch) ändert nichts
     * und meldet nichts – ein Neuversuch ist damit folgenlos.
     *
     * Der Text davor kommt in derselben Transaktion in den Verlauf, gelesen
     * unter der Zeilensperre (`for update`): Zwei gleichzeitige Bearbeitungen
     * schreiben so beide ihren wirklichen Vorgänger auf.
     */
    let mut tx = state.pool.begin().await?;
    let vorher: Option<(Option<String>,)> = sqlx::query_as(
        "select body from messages
          where id = $1 and sender_id = $2 and deleted_at is null
            and created_at >= now() - make_interval(mins => $3)
          for update",
    )
    .bind(id)
    .bind(user.id())
    .bind(crate::constants::BEARBEITEN_FENSTER_MIN as i32)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((vorher,)) = vorher else {
        tx.rollback().await?;
        let jetzt = require_message(&state.pool, id).await?;
        if jetzt.deleted_at.is_some() {
            return Err(AppError::bad_request(
                "Gelöschte Nachrichten können nicht bearbeitet werden",
            ));
        }
        return Err(AppError::forbidden(format!(
            "Bearbeiten geht nur {} Minuten nach dem Senden",
            crate::constants::BEARBEITEN_FENSTER_MIN
        )));
    };
    // Auch eine Bearbeitung läuft durch die Wortfilter der Bots – sonst wäre
    // „senden, dann bearbeiten“ der Weg um jeden Filter herum.
    let neuer_text = if row.r#type == "text" {
        crate::services::bots::wortfilter_anwenden(
            &mut tx,
            row.conversation_id,
            neuer_text,
            &mut metadata,
        )
        .await?
    } else {
        neuer_text
    };
    if vorher == neuer_text && metadata == row.metadata {
        tx.rollback().await?;
        // Unverändert: der Stand, wie er ist, ohne neues Ereignis.
        return load_message(&state, id, user.id())
            .await?
            .map(Json)
            .ok_or_else(|| AppError::not_found("Nachricht nicht gefunden"));
    }
    if vorher != neuer_text {
        sqlx::query("insert into message_edits (id, message_id, body_vorher) values ($1, $2, $3)")
            .bind(Uuid::now_v7())
            .bind(id)
            .bind(&vorher)
            .execute(&mut *tx)
            .await?;
    }
    let updated = sqlx::query_as::<_, MessageRow>(
        "update messages set body = $2, metadata = $3,
                edited_at = case when body is distinct from $2 then now() else edited_at end
          where id = $1
          returning *",
    )
    .bind(id)
    .bind(&neuer_text)
    .bind(&metadata)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;

    let message = hydrate_messages(&state, vec![updated], user.id())
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| AppError::internal("Nachricht konnte nicht geladen werden"))?;
    publish_message_update(&state, &message).await?;
    Ok(Json(message))
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Fassung {
    body: Option<String>,
    /// Bis wann diese Fassung galt (bei der aktuellen: seit wann sie gilt).
    am: chrono::DateTime<chrono::Utc>,
}

/**
 * Der Bearbeitungsverlauf: alle früheren Fassungen, älteste zuerst, dazu die
 * aktuelle.
 *
 * Für jeden, der die Nachricht sehen darf – nicht nur den Absender. Gerade
 * die anderen müssen nachsehen können, was vorher dastand. Eine gelöschte
 * Nachricht hat keinen Verlauf mehr (er wurde mit ihr entfernt).
 */
async fn bearbeitungen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let row = require_message(&state.pool, id).await?;
    assert_membership(&state.pool, row.conversation_id, user.id()).await?;
    if !crate::services::verlauf::darf_nachricht_sehen(&state.pool, id, user.id()).await?
        || row.deleted_at.is_some()
    {
        return Err(AppError::not_found("Nachricht nicht gefunden"));
    }
    let zeilen: Vec<(Option<String>, chrono::DateTime<chrono::Utc>)> = sqlx::query_as(
        "select body_vorher, bearbeitet_at from message_edits
          where message_id = $1 order by bearbeitet_at asc, id asc",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    let frueher: Vec<Fassung> = zeilen
        .into_iter()
        .map(|(body, am)| Fassung { body, am })
        .collect();
    Ok(Json(json!({
        "items": frueher,
        "aktuell": Fassung { body: row.body, am: row.edited_at.unwrap_or(row.created_at) },
        "gesendetAm": row.created_at,
    })))
}

/**
 * Die ungelesenen Nachrichten, die mich erwähnen – für „Zur nächsten
 * Erwähnung“ im Chat. Höchstens fünfzig, älteste zuerst; dieselbe Bedingung
 * wie der Zähler in der Chatliste.
 */
async fn ungelesene_erwaehnungen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<ListResult<Uuid>>> {
    assert_membership(&state.pool, id, user.id()).await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select m.id
           from conversation_members cm
           join messages m
             on m.conversation_id = cm.conversation_id
            and m.deleted_at is null
            and (m.sender_id is null or m.sender_id <> cm.user_id)
            and m.id > coalesce(cm.last_read_message_id,
                                '00000000-0000-0000-0000-000000000000'::uuid)
            and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
            -- Erwähnungen im Strang zeigt der Strang selbst.
            and m.im_verlauf
          where cm.conversation_id = $1 and cm.user_id = $2
            and ((m.metadata -> 'mentions') ? cm.user_id::text
                 or m.metadata ->> 'mentionsAlle' = 'true')
            and not exists (select 1 from message_hidden h
                             where h.message_id = m.id and h.user_id = $2)
          order by m.id asc
          limit 50",
    )
    .bind(id)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult::new(ids)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteQuery {
    /// `me` nimmt sie nur aus meinem Verlauf, `all` bei allen.
    ///
    /// Vorgabe ist `all`, weil das die bisherige Bedeutung war – ein alter
    /// Client, der den Parameter nicht kennt, verhaelt sich damit weiter so
    /// wie zuvor und loescht nicht versehentlich nur bei sich.
    #[serde(default)]
    scope: Option<String>,
}

async fn remove(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Query(query): Query<DeleteQuery>,
) -> AppResult<StatusCode> {
    let row = require_message(&state.pool, id).await?;
    let membership = assert_membership(&state.pool, row.conversation_id, user.id()).await?;

    // „Nur für mich“: eine Zeile für mich, sonst aendert sich nichts. Das darf
    // jeder mit jeder Nachricht tun, die er sehen kann – es betrifft ja nur
    // seinen eigenen Verlauf.
    if query.scope.as_deref() == Some("me") {
        sqlx::query(
            "insert into message_hidden (message_id, user_id) values ($1, $2)
             on conflict do nothing",
        )
        .bind(id)
        .bind(user.id())
        .execute(&state.pool)
        .await?;
        // Nur an mich – und nur an meine anderen Geraete. Fuer die uebrigen
        // Mitglieder ist nichts geschehen.
        state
            .hub
            .publish(
                vec![user.id()],
                Event::message_deleted(row.conversation_id, id),
            )
            .await;
        return Ok(StatusCode::NO_CONTENT);
    }

    // Fremde Nachrichten bei allen zu loeschen ist Moderation, und Moderation
    // gibt es nur in einer Gruppe.
    //
    // Vorher hing das allein an der Rolle - und wer einen Zweierchat anlegt,
    // bekommt darin die Rolle "owner". Damit konnte man im Direktchat die
    // Nachrichten des Gegenuebers ueberall loeschen. In einem Gespraech unter
    // zwei Leuten gibt es aber keinen Aufseher; wer zufaellig auf "Neuer Chat"
    // getippt hat, ist keiner. Der Test hat genau das gefunden.
    let ist_gruppe =
        sqlx::query_scalar::<_, String>("select type from conversations where id = $1")
            .bind(row.conversation_id)
            .fetch_optional(&state.pool)
            .await?
            .is_some_and(|art| art == "group");

    let darf_moderieren = ist_gruppe && membership.role != "member";
    // Fremde nur echt darunter: Ein Admin löscht keine Nachricht eines Admins
    // oder des Besitzers (dieselbe Ordnung wie beim Entfernen von Mitgliedern).
    let fremd = row.sender_id != Some(user.id());
    if fremd
        && !(darf_moderieren
            && crate::services::loeschen::darf_fremd_loeschen(
                &state.pool,
                row.conversation_id,
                row.sender_id,
                &membership.role,
            )
            .await?)
    {
        return Err(AppError::forbidden(if darf_moderieren {
            "Nachrichten von gleich- oder höherrangigen Admins kann man nicht für alle löschen"
        } else {
            "Für alle löschen kann man nur eigene Nachrichten"
        }));
    }
    // Eigene Nachrichten nur innerhalb der Frist – Admins einer Gruppe ohne
    // (Moderation, wie bisher).
    if !regeln::fuer_alle_loeschen_erlaubt(row.created_at, chrono::Utc::now(), darf_moderieren) {
        return Err(AppError::forbidden(format!(
            "Für alle löschen geht nur {} Stunden nach dem Senden – „Nur für mich löschen“ geht immer",
            crate::constants::LOESCHEN_FENSTER_STD
        )));
    }

    // Der Empfängerkreis wird VOR dem Löschen bestimmt: Er hängt am
    // Erstellungszeitpunkt der Nachricht, und die Meldung geht nur an die, für
    // die es überhaupt etwas zu löschen gab. Wer sie nie sehen durfte, erfährt
    // sonst über die Kennung, dass es sie gab.
    let members = crate::services::verlauf::empfaenger_fuer_nachricht(&state.pool, id).await?;

    // Eine Transaktion: Scheiterte vorher der zweite oder dritte Schritt,
    // stand eine gelöschte Nachricht mit ihren Anhängen da (die weiter
    // auslieferbar waren) oder eine Termin-Platzierung, deren Karte fort ist.
    let mut tx = state.pool.begin().await?;
    // Nur eine noch nicht gelöschte Nachricht: Ein Neuversuch (Antwort ging
    // verloren) ist dann folgenlos – kein neuer Zeitstempel, kein zweites
    // Ereignis.
    // Fremd gelöscht: Der Platzhalter nennt, wer es war (`services::loeschen`).
    let angabe = if fremd {
        crate::services::loeschen::geloescht_metadaten(user.id(), &membership.role)
    } else {
        json!({})
    };
    let geloescht = sqlx::query(
        "update messages set deleted_at = now(), body = null, metadata = $2
          where id = $1 and deleted_at is null",
    )
    .bind(id)
    .bind(&angabe)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if geloescht == 0 {
        return Ok(StatusCode::NO_CONTENT);
    }
    // Nur der Chat-Weg: Was anderswo noch liegt, wird gelöst statt gelöscht.
    crate::services::loeschen::anhaenge_der_nachrichten_entfernen(&mut tx, &[id]).await?;
    // War es die Karte eines Termins, steht sie dort nicht mehr: Die Zeile in
    // `event_placements` mitzunehmen hält Editor, „Erneut zustellen“ und die
    // Erinnerungen ehrlich – sonst gälte die Karte weiter als vorhanden und
    // ließe sich nicht wieder zustellen.
    sqlx::query("delete from event_placements where message_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    // Was gelöscht ist, hat keinen Verlauf mehr und ist nicht mehr angeheftet.
    sqlx::query("delete from message_edits where message_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let war_angeheftet = sqlx::query("delete from conversation_pins where message_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        > 0;
    tx.commit().await?;

    let ereignis = if fremd {
        Event::message_deleted_durch(row.conversation_id, id, user.id(), &membership.role)
    } else {
        Event::message_deleted(row.conversation_id, id)
    };
    state.hub.publish(members, ereignis).await;
    if war_angeheftet {
        anheften::angeheftet_melden(&state, row.conversation_id).await;
    }
    // Eine Antwort weniger im Strang: die Zahl an der Wurzel neu.
    if let Some(wurzel) = row.strang_id {
        strang::wurzel_melden(&state, wurzel).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct ReactionInput {
    emoji: String,
}

async fn publish_reactions(
    state: &AppState,
    message_id: Uuid,
    conversation_id: Uuid,
) -> AppResult<Json<Value>> {
    let rows = sqlx::query_as::<_, ReactionRow>("select * from reactions where message_id = $1")
        .bind(message_id)
        .fetch_all(&state.pool)
        .await?;
    let reactions = to_reaction_dtos(&rows);
    // Nur an die, die diese Nachricht auch sehen dürfen. Sonst meldet das
    // Ereignis einem Neuzugang die Kennung einer Nachricht von vor seinem
    // Beitritt – samt der Liste derer, die darauf reagiert haben.
    let members =
        crate::services::verlauf::empfaenger_fuer_nachricht(&state.pool, message_id).await?;
    state
        .hub
        .publish(
            members,
            Event::message_reactions(conversation_id, message_id, &reactions),
        )
        .await;
    Ok(Json(json!({ "reactions": reactions })))
}

async fn add_reaction(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<ReactionInput>,
) -> AppResult<Json<Value>> {
    let row = require_message(&state.pool, id).await?;
    assert_membership(&state.pool, row.conversation_id, user.id()).await?;
    // Die Grenze des eigenen Beitritts gilt auch hier: Die Antwort trägt alle
    // Reaktionen samt Personen, und eine Reaktion wäre sonst der Beweis, dass
    // es eine Nachricht von vor dem Beitritt mit dieser Kennung gibt.
    if !crate::services::verlauf::darf_nachricht_sehen(&state.pool, id, user.id()).await? {
        return Err(AppError::not_found("Nachricht nicht gefunden"));
    }
    let emoji = input.emoji.trim().to_string();
    Validator::new()
        .length("emoji", &emoji, 1, 16)
        .require("emoji", emoji_gueltig(&emoji), "Reaktionen sind Emoji")
        .finish()?;

    sqlx::query(
        "insert into reactions (message_id, user_id, emoji) values ($1, $2, $3)
         on conflict (message_id, user_id, emoji) do nothing",
    )
    .bind(id)
    .bind(user.id())
    .bind(&emoji)
    .execute(&state.pool)
    .await?;

    publish_reactions(&state, id, row.conversation_id).await
}

async fn remove_reaction(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Query(input): Query<ReactionInput>,
) -> AppResult<Json<Value>> {
    let row = require_message(&state.pool, id).await?;
    assert_membership(&state.pool, row.conversation_id, user.id()).await?;
    if !crate::services::verlauf::darf_nachricht_sehen(&state.pool, id, user.id()).await? {
        return Err(AppError::not_found("Nachricht nicht gefunden"));
    }

    sqlx::query("delete from reactions where message_id = $1 and user_id = $2 and emoji = $3")
        .bind(id)
        .bind(user.id())
        .bind(input.emoji.trim())
        .execute(&state.pool)
        .await?;

    publish_reactions(&state, id, row.conversation_id).await
}

/**
 * Ist das eine Reaktion – also ein einzelnes Emoji?
 *
 * Vorher galt nur „1 bis 16 Zeichen“, und damit auch „hallo“. Ohne eine
 * Bibliothek für Graphem-Grenzen (keine neuen Abhängigkeiten) prüft die
 * Regel, was ein Emoji NICHT enthält: Buchstaben, Leerraum, Steuerzeichen,
 * Satzzeichen. Ziffern, `#` und `*` nur als Tastenkappe (mit U+20E3).
 *
 * Die längsten Folgen nach Unicode (Kuss-Paare mit zwei Hautfarben, Familien)
 * haben zehn Codepunkte; 16 lassen Luft, ohne Romane zu erlauben. Flaggen
 * aus Tag-Zeichen (England, Schottland) haben sieben.
 */
pub fn emoji_gueltig(emoji: &str) -> bool {
    let anzahl = emoji.chars().count();
    if anzahl == 0 || anzahl > 16 || emoji.len() > 64 {
        return false;
    }
    let tastenkappe = emoji.contains('\u{20E3}');
    emoji.chars().all(|c| {
        if c.is_whitespace() || c.is_control() || c.is_alphabetic() {
            return false;
        }
        if c.is_ascii_digit() || c == '#' || c == '*' {
            return tastenkappe;
        }
        !c.is_ascii()
    })
}

#[cfg(test)]
mod tests {
    use super::emoji_gueltig;

    #[test]
    fn emoji_und_zwj_folgen_sind_reaktionen() {
        for emoji in [
            "👍",
            "❤️",
            "👍🏽",
            "👨‍👩‍👧‍👦",
            "👩🏻‍❤️‍💋‍👩🏼",
            "🏳️‍🌈",
            "🇩🇪",
            "🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}",
            "1️⃣",
            "#️⃣",
            "🧑‍🚀",
        ] {
            assert!(emoji_gueltig(emoji), "{emoji} sollte gehen");
        }
    }

    #[test]
    fn text_ist_keine_reaktion() {
        for text in ["hallo", "a", "1", "👍 👍", "", ":)", "<b>", "#", "\u{0007}"] {
            assert!(!emoji_gueltig(text), "{text:?} darf nicht gehen");
        }
        assert!(!emoji_gueltig(&"😀".repeat(17)));
    }
}
