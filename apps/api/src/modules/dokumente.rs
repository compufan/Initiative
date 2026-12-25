//! Gemeinsam bearbeitete Dokumente: Anlegen, Liste, Suche, Versionen – und die
//! Leitung `/ws/dok/{id}`, über die die Clients Yjs-Änderungen austauschen.
//!
//! # Die Leitung
//!
//! Binärpakete, erstes Byte = Art:
//!
//! | Art  | Richtung | Inhalt |
//! |------|----------|--------|
//! | 0x00 | S→C | Laden: Stand + Änderungen, verpackt (`packen`) |
//! | 0x01 | C→S | Änderung (Yjs-Update) |
//! | 0x01 | S→C | Änderung eines anderen: `[seq u64][Update]` |
//! | 0x02 | beide | Anwesenheit (Yjs-Awareness), nur weitergereicht |
//! | 0x03 | C→S | Zusammengefasster Stand: `[bis u64][Textlänge u32][Text][Stand]` |
//! | 0x04 | S→C | Quittung der eigenen Änderung: `[seq u64]` |
//!
//! Textpakete (JSON): `start` (Rechte, Titel, letzte Nummer), `kompaktieren`
//! (Bitte um einen Stand), `titel`, `fehler`; vom Client `auszug` (Text für
//! die Suche).
//!
//! Alles, was schiefgeht, schliesst die Leitung. Der Client verbindet neu und
//! schickt beim Laden genau das, was dem Server fehlt (Zustandsvektor-Abgleich
//! auf dem Client) – verlorene Änderungen gibt es so nicht, auch offline nicht.
//!
//! Schlusscodes: 4000 neu verbinden (Rechte/Sperre geändert), 4401 Anmeldung,
//! 4403 kein Zugang/kein Schreibrecht, 4410 gelöscht, 4413 zu gross,
//! 4429 zu schnell.
//!
//! Weitergereicht wird innerhalb dieses Servers (`RAEUME`). Mehrere
//! API-Instanzen teilen sich die Ablage, aber nicht die Live-Weitergabe – für
//! den einen Server auf dem VPS genügt das.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::constants::HEARTBEAT_INTERVAL_SECS;
use crate::dto::ListResult;
use crate::error::{AppError, AppResult};
use crate::services::dokumente::{
    self as dok, DokumentRow, Zugang, AENDERUNG_MAX_BYTES, DOK_MAX_BYTES, TITEL_MAX,
    VERSION_NAME_MAX,
};
use crate::services::permissions::{require_collection, visible_collection_ids, Level};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/dokumente", get(liste).post(anlegen))
        .route("/dokumente/{id}", get(eins).patch(aendern).delete(loeschen))
        .route("/dokumente/{id}/stand", get(stand))
        .route(
            "/dokumente/{id}/versionen",
            get(versionen).post(version_speichern),
        )
        .route("/dokumente/{id}/versionen/{version}", get(version))
}

/// Die Leitung liegt ausserhalb von `/api/v1`, neben `/ws` – der Proxy reicht
/// `/ws*` schon als WebSocket weiter.
pub fn ws_router() -> Router<AppState> {
    Router::new().route("/ws/dok/{id}", get(leitung))
}

/* ---------- REST ---------- */

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DokumentDto {
    id: Uuid,
    titel: String,
    conversation_id: Option<Uuid>,
    collection_id: Option<Uuid>,
    message_id: Option<Uuid>,
    created_by: Option<Uuid>,
    gesperrt: bool,
    darf_schreiben: bool,
    darf_verwalten: bool,
    groesse: i64,
    created_at: chrono::DateTime<chrono::Utc>,
    updated_at: chrono::DateTime<chrono::Utc>,
}

fn dto(row: DokumentRow, zugang: Zugang) -> DokumentDto {
    DokumentDto {
        id: row.id,
        titel: row.titel,
        conversation_id: row.conversation_id,
        collection_id: row.collection_id,
        message_id: row.message_id,
        created_by: row.created_by,
        gesperrt: row.gesperrt,
        darf_schreiben: zugang.schreiben,
        darf_verwalten: zugang.verwalten,
        groesse: row.groesse,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

fn titel_pruefen(titel: &str) -> AppResult<String> {
    let titel = titel.trim();
    if titel.is_empty() {
        return Err(AppError::bad_request("Das Dokument braucht einen Titel"));
    }
    if titel.chars().count() > TITEL_MAX {
        return Err(AppError::bad_request(format!(
            "Der Titel darf höchstens {TITEL_MAX} Zeichen lang sein"
        )));
    }
    Ok(titel.to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnlegenEingabe {
    titel: String,
    conversation_id: Option<Uuid>,
    collection_id: Option<Uuid>,
}

async fn anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<AnlegenEingabe>,
) -> AppResult<(StatusCode, Json<DokumentDto>)> {
    let titel = titel_pruefen(&eingabe.titel)?;
    let mut chat = eingabe.conversation_id;
    let mut sammlung = eingabe.collection_id;
    if chat.is_some() == sammlung.is_some() {
        return Err(AppError::bad_request(
            "Ein Dokument liegt entweder in einem Chat oder in einer Sammlung",
        ));
    }
    if let Some(sammlung_id) = sammlung {
        require_collection(&state.pool, sammlung_id, user.id(), Level::View).await?;
        // Die Sammlung eines Chats IST der Chat: Dort angelegt, liegt das
        // Dokument im Chat und bekommt seine Karte.
        let art: (String, Option<Uuid>) =
            sqlx::query_as("select art, conversation_id from collections where id = $1")
                .bind(sammlung_id)
                .fetch_one(&state.pool)
                .await?;
        if art.0 == "chat" {
            chat = art.1;
            sammlung = None;
        } else {
            require_collection(&state.pool, sammlung_id, user.id(), Level::Edit).await?;
        }
    }
    // Dokumente liegen im Klartext beim Server (Yjs) – in verschlüsselten
    // Chats und Sammlungen gibt es sie deshalb nicht.
    if let Some(chat) = chat {
        if crate::services::verschluesselung::chat_verschluesselt(&state.pool, chat).await? {
            return Err(crate::services::verschluesselung::konflikt(
                "e2e_dokument",
                "In Ende-zu-Ende-verschlüsselten Chats gibt es keine Dokumente – der Server könnte sie lesen",
            ));
        }
    }
    if let Some(sammlung_id) = sammlung {
        if crate::services::verschluesselung::dateien::sammlung_verschluesselt(
            &state.pool,
            sammlung_id,
        )
        .await?
        {
            return Err(crate::services::verschluesselung::konflikt(
                "e2e_dokument",
                "In Ende-zu-Ende-verschlüsselten Sammlungen gibt es keine Dokumente – der Server könnte sie lesen",
            ));
        }
    }
    let id = Uuid::now_v7();
    if let Some(chat) = chat {
        // Eine Karte ist eine Nachricht: dieselben Gruppenrechte, Sperren und
        // derselbe langsame Modus.
        crate::services::conversations::senden_erlaubt(&state.pool, chat, user.id(), None).await?;
        let mut tx = state.pool.begin().await?;
        sqlx::query(
            "insert into dokumente (id, conversation_id, titel, created_by) values ($1, $2, $3, $4)",
        )
        .bind(id)
        .bind(chat)
        .bind(&titel)
        .bind(user.id())
        .execute(&mut *tx)
        .await?;
        let karte = crate::services::messages::nachricht_anlegen(
            &mut tx,
            crate::services::messages::NewMessage::entity(
                chat,
                user.id(),
                "dokument",
                "dokumentId",
                id,
            ),
        )
        .await?;
        let karte_id = karte.id();
        sqlx::query("update dokumente set message_id = $1 where id = $2")
            .bind(karte_id)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        crate::services::messages::ausliefern(&state, karte).await?;
        // Erst NACH dem Ausliefern beschriften: Bots und Erwähnungen sollen
        // auf einen Titel nicht reagieren wie auf eine Nachricht.
        dok::karte_beschriften(&mut *state.pool.acquire().await?, karte_id, &titel, None).await?;
    } else if let Some(sammlung) = sammlung {
        sqlx::query(
            "insert into dokumente (id, collection_id, titel, created_by) values ($1, $2, $3, $4)",
        )
        .bind(id)
        .bind(sammlung)
        .bind(&titel)
        .bind(user.id())
        .execute(&state.pool)
        .await?;
    }
    let (row, zugang) = dok::erfordern(&state.pool, id, user.id()).await?;
    Ok((StatusCode::CREATED, Json(dto(row, zugang))))
}

async fn eins(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<DokumentDto>> {
    let (row, zugang) = dok::erfordern(&state.pool, id, user.id()).await?;
    Ok(Json(dto(row, zugang)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListeQuery {
    conversation_id: Option<Uuid>,
    collection_id: Option<Uuid>,
    q: Option<String>,
    /// `relevanz` (Vorgabe mit Suchbegriff), `neu` (zuletzt geändert), `alt`, `titel`.
    sortierung: Option<String>,
}

/// Dokumente eines Chats, einer Sammlung – oder alle sichtbaren, die zu `q`
/// passen (Titel und Text, Wortteile wie in der Nachrichtensuche).
async fn liste(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<ListeQuery>,
) -> AppResult<Json<ListResult<DokumentDto>>> {
    let mut chats: Vec<Uuid> = Vec::new();
    let mut sammlungen: Vec<Uuid> = Vec::new();
    match (query.conversation_id, query.collection_id) {
        (Some(chat), _) => {
            crate::services::conversations::assert_membership(&state.pool, chat, user.id()).await?;
            chats.push(chat);
        }
        (None, Some(sammlung)) => {
            require_collection(&state.pool, sammlung, user.id(), Level::View).await?;
            let art: (String, Option<Uuid>) =
                sqlx::query_as("select art, conversation_id from collections where id = $1")
                    .bind(sammlung)
                    .fetch_one(&state.pool)
                    .await?;
            match (art.0.as_str(), art.1) {
                ("chat", Some(chat)) => chats.push(chat),
                _ => sammlungen.push(sammlung),
            }
        }
        (None, None) => {
            chats = sqlx::query_scalar(
                "select conversation_id from conversation_members where user_id = $1",
            )
            .bind(user.id())
            .fetch_all(&state.pool)
            .await?;
            sammlungen = visible_collection_ids(&state.pool, user.id()).await?;
        }
    }
    let begriffe = crate::suche_token::anfrage(query.q.as_deref().unwrap_or_default());
    if query.q.as_deref().is_some_and(|q| !q.trim().is_empty()) && begriffe.is_empty() {
        return Ok(Json(ListResult::new(Vec::new())));
    }
    // Vorfilter mit dem längsten Begriff über die Suchform; die genaue
    // Bewertung danach (wie `messages::suche`).
    let muster = begriffe
        .iter()
        .max_by_key(|b| b.wort.chars().count())
        .map(|b| {
            if b.nur_anfang {
                format!("% {}%", b.wort)
            } else {
                format!("%{}%", b.wort)
            }
        });
    let zeilen: Vec<(DokumentRow, Option<String>)> = {
        #[derive(sqlx::FromRow)]
        struct Z {
            #[sqlx(flatten)]
            row: DokumentRow,
            text_auszug: Option<String>,
        }
        sqlx::query_as::<_, Z>(&format!(
            "select {}, text_auszug from dokumente
              where deleted_at is null
                and (conversation_id = any($1) or collection_id = any($2))
                and ($3::text is null
                     or suchform(titel || ' ' || coalesce(text_auszug, '')) like $3)
              order by updated_at desc
              limit 500",
            dok::SPALTEN
        ))
        .bind(&chats)
        .bind(&sammlungen)
        .bind(&muster)
        .fetch_all(&state.pool)
        .await?
        .into_iter()
        .map(|z| (z.row, z.text_auszug))
        .collect()
    };
    let mut treffer: Vec<(u32, DokumentDto)> = Vec::new();
    let mut je_ort = dok::ZugangJeOrt::default();
    for (row, auszug) in zeilen {
        let punkte = if begriffe.is_empty() {
            0
        } else {
            // Ein Treffer im Titel zählt doppelt.
            let im_titel = crate::suche_token::bewerten(&row.titel, &begriffe).unwrap_or(0) * 2;
            let gesamt = crate::suche_token::bewerten(
                &format!("{} {}", row.titel, auszug.unwrap_or_default()),
                &begriffe,
            );
            match gesamt {
                Some(p) => p + im_titel,
                None => continue,
            }
        };
        let zugang = je_ort.zugang(&state.pool, &row, user.id()).await?;
        if zugang.sehen {
            treffer.push((punkte, dto(row, zugang)));
        }
    }
    match query.sortierung.as_deref() {
        Some("alt") => treffer.sort_by_key(|(_, d)| d.updated_at),
        Some("titel") => treffer.sort_by_key(|(_, d)| d.titel.to_lowercase()),
        Some("neu") => {}
        _ if !begriffe.is_empty() => treffer.sort_by_key(|t| std::cmp::Reverse(t.0)),
        _ => {}
    }
    Ok(Json(ListResult::new(
        treffer.into_iter().map(|(_, d)| d).collect(),
    )))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AendernEingabe {
    titel: Option<String>,
    gesperrt: Option<bool>,
}

async fn aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<AendernEingabe>,
) -> AppResult<Json<DokumentDto>> {
    let (row, zugang) = dok::erfordern(&state.pool, id, user.id()).await?;
    if let Some(gesperrt) = eingabe.gesperrt {
        if !zugang.verwalten {
            return Err(AppError::forbidden(
                "Sperren darf, wer das Dokument angelegt hat, und Admins",
            ));
        }
        if gesperrt != row.gesperrt {
            sqlx::query("update dokumente set gesperrt = $2, updated_at = now() where id = $1")
                .bind(id)
                .bind(gesperrt)
                .execute(&state.pool)
                .await?;
            // Alle neu verbinden: Sie bekommen ihre neuen Rechte beim Aufbau.
            raum_schliessen(id, 4000, "gesperrt");
        }
    }
    if let Some(titel) = eingabe.titel.as_deref() {
        // Umbenennen ist Schreiben – gesperrt geht es nicht.
        let (_, zugang) = dok::erfordern(&state.pool, id, user.id()).await?;
        if !zugang.schreiben {
            return Err(AppError::forbidden("Du darfst dieses Dokument nur lesen"));
        }
        let titel = titel_pruefen(titel)?;
        let mut tx = state.pool.begin().await?;
        let (auszug, karte): (Option<String>, Option<Uuid>) = sqlx::query_as(
            "update dokumente set titel = $2, updated_at = now() where id = $1
              returning text_auszug, message_id",
        )
        .bind(id)
        .bind(&titel)
        .fetch_one(&mut *tx)
        .await?;
        if let Some(karte) = karte {
            dok::karte_beschriften(&mut tx, karte, &titel, auszug.as_deref()).await?;
        }
        tx.commit().await?;
        raum_senden_text(id, None, json!({ "typ": "titel", "titel": titel }));
    }
    let (row, zugang) = dok::erfordern(&state.pool, id, user.id()).await?;
    Ok(Json(dto(row, zugang)))
}

async fn loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let (row, zugang) = dok::erfordern(&state.pool, id, user.id()).await?;
    if !zugang.verwalten {
        return Err(AppError::forbidden(
            "Löschen darf, wer das Dokument angelegt hat, und Admins",
        ));
    }
    let mut tx = state.pool.begin().await?;
    sqlx::query("update dokumente set deleted_at = now() where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    // Inhalt sofort weg – Versionen und Änderungen braucht niemand mehr.
    sqlx::query("delete from dokument_aenderungen where dokument_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("delete from dokument_versionen where dokument_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("update dokumente set stand = null, text_auszug = null where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if let Some(karte) = row.message_id {
        sqlx::query("update messages set body = null where id = $1")
            .bind(karte)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    raum_schliessen(id, 4410, "geloescht");
    Ok(StatusCode::NO_CONTENT)
}

fn binaer(daten: Vec<u8>, name: &str) -> Response {
    (
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (header::CACHE_CONTROL, "no-store".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{name}\""),
            ),
        ],
        Bytes::from(daten),
    )
        .into_response()
}

/// Der ganze Stand, verpackt – zum Lesen ohne Leitung (etwa für den Export).
async fn stand(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Response> {
    dok::erfordern(&state.pool, id, user.id()).await?;
    let (teile, _) = dok::stand_laden(&state.pool, id).await?;
    Ok(binaer(dok::packen(&teile), "stand.bin"))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct VersionDto {
    id: Uuid,
    name: String,
    automatisch: bool,
    groesse: i64,
    created_by: Option<Uuid>,
    created_at: chrono::DateTime<chrono::Utc>,
}

async fn versionen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<ListResult<VersionDto>>> {
    dok::erfordern(&state.pool, id, user.id()).await?;
    let liste = sqlx::query_as::<_, VersionDto>(
        "select id, name, automatisch, groesse, created_by, created_at
           from dokument_versionen where dokument_id = $1 order by created_at desc",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult::new(liste)))
}

#[derive(Debug, Deserialize)]
struct VersionEingabe {
    name: Option<String>,
}

async fn version_speichern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<VersionEingabe>,
) -> AppResult<(StatusCode, Json<VersionDto>)> {
    let (_, zugang) = dok::erfordern(&state.pool, id, user.id()).await?;
    if !zugang.schreiben {
        return Err(AppError::forbidden("Du darfst dieses Dokument nur lesen"));
    }
    let name = eingabe
        .name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(|n| crate::constants::truncate(n, VERSION_NAME_MAX))
        .unwrap_or_else(|| {
            format!(
                "Version vom {}",
                chrono::Utc::now().format("%d.%m.%Y %H:%M")
            )
        });
    let version = dok::version_anlegen(&state.pool, id, user.id(), &name).await?;
    let dto = sqlx::query_as::<_, VersionDto>(
        "select id, name, automatisch, groesse, created_by, created_at
           from dokument_versionen where id = $1",
    )
    .bind(version)
    .fetch_one(&state.pool)
    .await?;
    Ok((StatusCode::CREATED, Json(dto)))
}

async fn version(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, version)): Path<(Uuid, Uuid)>,
) -> AppResult<Response> {
    dok::erfordern(&state.pool, id, user.id()).await?;
    let daten: Vec<u8> = sqlx::query_scalar(
        "select daten from dokument_versionen where id = $1 and dokument_id = $2",
    )
    .bind(version)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("Version nicht gefunden"))?;
    Ok(binaer(daten, "version.bin"))
}

/* ---------- Räume: wer gerade an welchem Dokument hängt ---------- */

struct Teilnehmer {
    id: u64,
    aus: mpsc::Sender<Message>,
}

#[derive(Default)]
struct Raum {
    teilnehmer: Vec<Teilnehmer>,
    /// Wann zuletzt um einen Stand gebeten wurde – nicht bei jeder Änderung.
    letzte_bitte: Option<Instant>,
}

type RaumRef = Arc<tokio::sync::Mutex<Raum>>;

static RAEUME: LazyLock<std::sync::Mutex<HashMap<Uuid, RaumRef>>> = LazyLock::new(Default::default);
static NAECHSTE: AtomicU64 = AtomicU64::new(1);

/// Ausgangspuffer je Leitung. Läuft er über, wird die Leitung geschlossen; der
/// Client holt beim Neuverbinden nach.
const PUFFER: usize = 512;

fn raum(id: Uuid) -> RaumRef {
    RAEUME
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(id)
        .or_default()
        .clone()
}

fn raum_falls(id: Uuid) -> Option<RaumRef> {
    RAEUME
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .cloned()
}

fn schluss(code: u16, grund: &'static str) -> Message {
    Message::Close(Some(CloseFrame {
        code,
        reason: Utf8Bytes::from_static(grund),
    }))
}

/// Schliesst alle Leitungen eines Dokuments (Sperre, Löschen).
pub fn raum_schliessen(id: Uuid, code: u16, grund: &'static str) {
    let Some(raum) = raum_falls(id) else { return };
    tokio::spawn(async move {
        let raum = raum.lock().await;
        for t in &raum.teilnehmer {
            let _ = t.aus.try_send(schluss(code, grund));
        }
    });
}

fn raum_senden_text(id: Uuid, ausser: Option<u64>, wert: serde_json::Value) {
    let Some(raum) = raum_falls(id) else { return };
    tokio::spawn(async move {
        let raum = raum.lock().await;
        let text = Message::Text(wert.to_string().into());
        for t in raum.teilnehmer.iter().filter(|t| Some(t.id) != ausser) {
            let _ = t.aus.try_send(text.clone());
        }
    });
}

/// An alle ausser `von`; wessen Puffer voll ist, fliegt raus (und holt nach).
fn verteilen(raum: &mut Raum, von: u64, paket: &Message) {
    raum.teilnehmer.retain(|t| {
        if t.id == von {
            return true;
        }
        match t.aus.try_send(paket.clone()) {
            Ok(()) => true,
            Err(mpsc::error::TrySendError::Full(_)) => false,
            Err(mpsc::error::TrySendError::Closed(_)) => false,
        }
    });
}

async fn verlassen(id: Uuid, raum: &RaumRef, teilnehmer: u64) {
    let leer = {
        let mut r = raum.lock().await;
        r.teilnehmer.retain(|t| t.id != teilnehmer);
        r.teilnehmer.is_empty()
    };
    if leer {
        let mut alle = RAEUME.lock().unwrap_or_else(|e| e.into_inner());
        // Nur entfernen, wenn niemand sonst den Raum gerade in der Hand hat
        // (Karte + unsere Kopie): Unter dieser Sperre kommt keine neue hinzu.
        if alle.get(&id).is_some_and(|r| Arc::ptr_eq(r, raum)) && Arc::strong_count(raum) == 2 {
            alle.remove(&id);
        }
    }
}

/// Ein einfacher Eimer: `kap` auf einmal, danach `rate` je Sekunde.
struct Eimer {
    vorrat: f64,
    kap: f64,
    rate: f64,
    zuletzt: Instant,
}

impl Eimer {
    fn neu(kap: f64, rate: f64) -> Self {
        Self {
            vorrat: kap,
            kap,
            rate,
            zuletzt: Instant::now(),
        }
    }

    fn nehmen(&mut self) -> bool {
        let jetzt = Instant::now();
        self.vorrat = (self.vorrat + jetzt.duration_since(self.zuletzt).as_secs_f64() * self.rate)
            .min(self.kap);
        self.zuletzt = jetzt;
        if self.vorrat >= 1.0 {
            self.vorrat -= 1.0;
            true
        } else {
            false
        }
    }
}

/// Änderungen: 300 auf einmal, danach 30 je Sekunde – Tippen erzeugt eine je
/// Tastendruck, das reicht auch für sehr schnelle Finger.
pub const AENDERUNGEN_KAP: f64 = 300.0;
pub const AENDERUNGEN_RATE: f64 = 30.0;
/// Anwesenheit (Cursor) darf häufiger, wird aber bei Überlauf nur verworfen.
const ANWESENHEIT_KAP: f64 = 100.0;
const ANWESENHEIT_RATE: f64 = 20.0;
const ANWESENHEIT_MAX_BYTES: usize = 16 * 1024;
const AUSZUG_ABSTAND: Duration = Duration::from_secs(5);
const ZUGANG_PRUEFEN: Duration = Duration::from_secs(60);
const BITTE_ABSTAND: Duration = Duration::from_secs(30);

/* ---------- Die Leitung ---------- */

async fn leitung(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<crate::realtime::ws::TokenQuery>,
) -> Response {
    let wer = crate::realtime::ws::wer_verbindet(&state, query).await;
    let wer = match wer {
        Some((user, sitzung))
            if crate::realtime::ws::sitzung_lebt_fuer(
                &crate::realtime::ws::sitzungs_vorrat(&state, user).await,
                user,
                sitzung,
            )
            .await =>
        {
            Some((user, sitzung))
        }
        _ => None,
    };
    let Some((user, sitzung)) = wer else {
        return ws.on_upgrade(|mut s| async move {
            let _ = s.send(schluss(4401, "unauthorized")).await;
        });
    };
    let zugang = match dok::erfordern(&state.pool, id, user).await {
        Ok((_, zugang)) => zugang,
        Err(_) => {
            return ws.on_upgrade(|mut s| async move {
                let _ = s.send(schluss(4403, "kein Zugang")).await;
            })
        }
    };
    ws.max_message_size(DOK_MAX_BYTES as usize + 64 * 1024)
        .on_upgrade(move |socket| verbunden(socket, state, id, user, sitzung, zugang))
}

fn mit_seq(art: u8, seq: i64, rest: &[u8]) -> Message {
    let mut paket = Vec::with_capacity(9 + rest.len());
    paket.push(art);
    paket.extend_from_slice(&(seq as u64).to_be_bytes());
    paket.extend_from_slice(rest);
    Message::Binary(paket.into())
}

async fn verbunden(
    socket: WebSocket,
    state: AppState,
    id: Uuid,
    user: Uuid,
    sitzung: Option<Uuid>,
    zugang: Zugang,
) {
    let (mut sender, mut empfang) = socket.split();
    // „Gerät abmelden“ schliesst auch die Dokument-Leitungen dieses Geräts –
    // sofort, wie die Echtzeit-Leitung (`realtime::ws`). Sonst las und schrieb
    // ein abgemeldetes (etwa verlorenes) Telefon einfach weiter.
    let leitung_id = Uuid::new_v4();
    let abgemeldet =
        sitzung.map(|sitzung| crate::auth::sitzungen::leitung_anmelden(sitzung, leitung_id));
    let (aus, mut ausgang) = mpsc::channel::<Message>(PUFFER);
    let ich = NAECHSTE.fetch_add(1, Ordering::Relaxed);
    let raum = raum(id);

    // Laden und Eintreten unter der Sperre des Raums: Keine Änderung kann
    // zwischen „gelesen“ und „bekomme ab jetzt alles“ verloren gehen.
    {
        let mut r = raum.lock().await;
        let geladen = match dok::stand_laden(&state.pool, id).await {
            Ok(geladen) => geladen,
            Err(_) => {
                drop(r);
                let _ = sender.send(schluss(1011, "laden")).await;
                verlassen(id, &raum, ich).await;
                return;
            }
        };
        let titel = dok::laden(&state.pool, id)
            .await
            .ok()
            .flatten()
            .map(|d| (d.titel, d.gesperrt));
        let (titel, gesperrt) = titel.unwrap_or_default();
        let start = json!({
            "typ": "start",
            "darfSchreiben": zugang.schreiben,
            "darfVerwalten": zugang.verwalten,
            "gesperrt": gesperrt,
            "titel": titel,
            "seq": geladen.1,
        });
        let _ = aus.try_send(Message::Text(start.to_string().into()));
        let mut paket = vec![0x00];
        paket.extend_from_slice(&dok::packen(&geladen.0));
        let _ = aus.try_send(Message::Binary(paket.into()));
        r.teilnehmer.push(Teilnehmer {
            id: ich,
            aus: aus.clone(),
        });
    }

    let mut schreiber = tokio::spawn(async move {
        let mut herz = tokio::time::interval(Duration::from_secs(HEARTBEAT_INTERVAL_SECS));
        herz.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                paket = ausgang.recv() => match paket {
                    Some(paket) => {
                        let ende = matches!(paket, Message::Close(_));
                        if sender.send(paket).await.is_err() || ende {
                            break;
                        }
                    }
                    None => break,
                },
                _ = herz.tick() => {
                    if sender.send(Message::Ping(Vec::new().into())).await.is_err() {
                        break;
                    }
                }
            }
        }
        let _ = sender.close().await;
    });

    let mut aenderungen = Eimer::neu(AENDERUNGEN_KAP, AENDERUNGEN_RATE);
    let mut anwesenheit = Eimer::neu(ANWESENHEIT_KAP, ANWESENHEIT_RATE);
    let mut letzter_auszug: Option<Instant> = None;
    let mut pruefung =
        tokio::time::interval_at(tokio::time::Instant::now() + ZUGANG_PRUEFEN, ZUGANG_PRUEFEN);
    let frist = Duration::from_secs(2 * HEARTBEAT_INTERVAL_SECS);
    let sitzungs_vorrat = crate::realtime::ws::sitzungs_vorrat(&state, user).await;

    let leser = async {
        loop {
            let paket = tokio::select! {
                paket = tokio::time::timeout(frist, empfang.next()) => match paket {
                    Ok(Some(Ok(paket))) => paket,
                    _ => return,
                },
                _ = async {
                    match &abgemeldet {
                        Some(zeichen) => zeichen.notified().await,
                        None => std::future::pending().await,
                    }
                } => {
                    let _ = aus.send(schluss(4401, "abgemeldet")).await;
                    return;
                }
                _ = pruefung.tick() => {
                    // Sitzung beendet (auch auf einem anderen Server)?
                    if !crate::realtime::ws::sitzung_lebt_fuer(&sitzungs_vorrat, user, sitzung).await {
                        let _ = aus.send(schluss(4401, "abgemeldet")).await;
                        return;
                    }
                    // Rechte geändert (ausgetreten, Rolle, Sperre)? Dann neu
                    // verbinden – oder ganz Schluss.
                    let jetzt = match dok::erfordern(&state.pool, id, user).await {
                        Ok((_, z)) => z,
                        Err(_) => Zugang::default(),
                    };
                    if !jetzt.sehen {
                        let _ = aus.send(schluss(4403, "kein Zugang")).await;
                        return;
                    }
                    if jetzt != zugang {
                        let _ = aus.send(schluss(4000, "neu")).await;
                        return;
                    }
                    continue;
                }
            };
            match paket {
                Message::Binary(daten) => {
                    let Some((&art, rest)) = daten.split_first() else {
                        continue;
                    };
                    match art {
                        0x01 => {
                            if !zugang.schreiben {
                                let _ = aus.send(schluss(4403, "nur lesen")).await;
                                return;
                            }
                            if !aenderungen.nehmen() {
                                let _ = aus.send(schluss(4429, "zu schnell")).await;
                                return;
                            }
                            if rest.len() > AENDERUNG_MAX_BYTES {
                                let _ = aus.send(schluss(4413, "zu gross")).await;
                                return;
                            }
                            let mut r = raum.lock().await;
                            match dok::anhaengen(&state.pool, id, user, rest).await {
                                Ok(angehaengt) => {
                                    verteilen(&mut r, ich, &mit_seq(0x01, angehaengt.seq, rest));
                                    let _ = aus.try_send(mit_seq(0x04, angehaengt.seq, &[]));
                                    let faellig =
                                        r.letzte_bitte.is_none_or(|t| t.elapsed() > BITTE_ABSTAND);
                                    if angehaengt.kompaktieren && faellig {
                                        r.letzte_bitte = Some(Instant::now());
                                        let _ = aus.try_send(Message::Text(
                                            json!({ "typ": "kompaktieren" }).to_string().into(),
                                        ));
                                    }
                                }
                                Err(fehler) => {
                                    drop(r);
                                    let (code, grund) = schlussgrund(&fehler);
                                    let _ = aus.send(schluss(code, grund)).await;
                                    return;
                                }
                            }
                        }
                        0x02 => {
                            if rest.len() > ANWESENHEIT_MAX_BYTES || !anwesenheit.nehmen() {
                                continue;
                            }
                            let mut r = raum.lock().await;
                            verteilen(&mut r, ich, &Message::Binary(daten.clone()));
                        }
                        0x03 => {
                            if !zugang.schreiben {
                                let _ = aus.send(schluss(4403, "nur lesen")).await;
                                return;
                            }
                            let Some((bis, text, stand)) = stand_lesen(rest) else {
                                continue;
                            };
                            let _r = raum.lock().await;
                            if let Err(fehler) =
                                dok::kompaktieren(&state.pool, id, bis, stand).await
                            {
                                let (code, grund) = schlussgrund(&fehler);
                                let _ = aus.send(schluss(code, grund)).await;
                                return;
                            }
                            drop(_r);
                            if !text.trim().is_empty() {
                                let _ = dok::auszug_setzen(&state.pool, id, text).await;
                                letzter_auszug = Some(Instant::now());
                            }
                        }
                        _ => {}
                    }
                }
                Message::Text(text) => {
                    let Ok(wert) = serde_json::from_str::<serde_json::Value>(&text) else {
                        continue;
                    };
                    if wert.get("typ").and_then(|t| t.as_str()) == Some("auszug")
                        && zugang.schreiben
                        && letzter_auszug.is_none_or(|t| t.elapsed() > AUSZUG_ABSTAND)
                    {
                        if let Some(text) = wert.get("text").and_then(|t| t.as_str()) {
                            letzter_auszug = Some(Instant::now());
                            let _ = dok::auszug_setzen(&state.pool, id, text).await;
                        }
                    }
                }
                Message::Close(_) => return,
                _ => {}
            }
        }
    };

    tokio::select! {
        _ = leser => {}
        _ = &mut schreiber => {}
    }
    verlassen(id, &raum, ich).await;
    if let Some(sitzung) = sitzung {
        crate::auth::sitzungen::leitung_abmelden(sitzung, leitung_id);
    }
    drop(aus);
    // Der Schreiber leert noch, was drin ist (etwa den Schluss), dann ist er fertig.
    if tokio::time::timeout(Duration::from_secs(5), &mut schreiber)
        .await
        .is_err()
    {
        schreiber.abort();
    }
    // Schliessender Handschlag: Hat der Server zugemacht (etwa „zu schnell“),
    // liegen beim Gegenüber oft noch ungelesene Pakete. Ein sofortiges
    // Fallenlassen der Leitung schickt dann ein RST, und das Gerät verliert
    // den Schluss mitsamt Code. Kurz weiterlesen, bis es selbst zumacht.
    let _ = tokio::time::timeout(Duration::from_secs(2), async {
        while let Some(Ok(paket)) = empfang.next().await {
            if matches!(paket, Message::Close(_)) {
                break;
            }
        }
    })
    .await;
}

/// Schlusscode für einen Fehler beim Ablegen. Ein Datenbankfehler ist kein
/// „zu gross“ (das gab der Client endgültig auf), sondern ein Neuversuch.
fn schlussgrund(fehler: &AppError) -> (u16, &'static str) {
    match fehler {
        AppError::Api { status, .. } if *status == StatusCode::PAYLOAD_TOO_LARGE => {
            (4413, "zu gross")
        }
        AppError::Api { status, .. } if *status == StatusCode::GONE => (4410, "geloescht"),
        _ => (1011, "fehler"),
    }
}

/// `[bis u64][Textlänge u32][Text][Stand]`.
fn stand_lesen(rest: &[u8]) -> Option<(i64, &str, &[u8])> {
    if rest.len() < 12 {
        return None;
    }
    let bis = u64::from_be_bytes(rest[0..8].try_into().ok()?) as i64;
    let laenge = u32::from_be_bytes(rest[8..12].try_into().ok()?) as usize;
    let rest = &rest[12..];
    if rest.len() < laenge {
        return None;
    }
    let text = std::str::from_utf8(&rest[..laenge]).ok()?;
    Some((bis, text, &rest[laenge..]))
}
