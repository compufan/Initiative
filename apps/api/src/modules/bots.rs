//! Bots verwalten: anlegen, ändern, pausieren, löschen, Protokoll, Probelauf,
//! Webhook.
//!
//! # Wer darf was
//!
//! * **Sehen**, welche Bots es im Chat gibt: alle Mitglieder – ein Bot liest
//!   und schreibt mit, das soll niemandem verborgen bleiben.
//! * **Verwalten**: in einer Gruppe Besitzer und Admins, im Einzelchat beide.
//!   Nur sie sehen Regeln, Protokoll und die geheime Webhook-Adresse.
//! * **Webhook**: ohne Anmeldung, aber nur mit dem Geheimnis aus der Adresse
//!   (verglichen in konstanter Zeit) und gebremst.

use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::drossel::regeln::WEBHOOK_FALSCH;
use crate::drossel::{Absender, Regel};
use crate::error::{AppError, AppResult};
use crate::services::bots::regeln::{self, BotRegeln};
use crate::services::bots::{self, BotRow, Ereignis, Ergebnis, Modus, Vorab};
use crate::services::conversations::{assert_membership, require_conversation};
use crate::state::AppState;

/// Höchstens so viele Webhook-Aufrufe je Bot in der Minute.
const WEBHOOK_RATE: Regel = Regel::neu(30, Duration::from_secs(60));
/// Höchstens so viele Probeläufe je Person in der Minute.
const TEST_RATE: Regel = Regel::neu(30, Duration::from_secs(60));
/// Grösse eines Webhook-Aufrufs.
const WEBHOOK_MAX: usize = 16 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/conversations/{id}/bots", get(liste).post(anlegen))
        .route("/conversations/{id}/bots/testen", post(testen))
        .route("/bots/{id}", patch(aendern).delete(loeschen))
        .route("/bots/{id}/webhook", post(webhook_neu))
        .route("/bots/{id}/kopieren", post(kopieren))
        .route("/bots/{id}/laeufe", get(laeufe))
        .route("/bot-webhook/{id}/{geheimnis}", post(webhook))
        .route("/messages/{id}/bot-knopf", post(knopf))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotDto {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub name: String,
    pub vorlage: Option<String>,
    pub aktiv: bool,
    pub pausiert_grund: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub darf_verwalten: bool,
    /// Nur für die, die verwalten dürfen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub regeln: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub webhook_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fehler_in_folge: Option<i32>,
}

fn webhook_url(state: &AppState, bot: &BotRow) -> String {
    state.config.mit_instanz(format!(
        "{}/api/v1/bot-webhook/{}/{}",
        state.config.public_api_url.trim_end_matches('/'),
        bot.id,
        bot.webhook_geheimnis
    ))
}

fn dto(state: &AppState, bot: BotRow, verwalten: bool) -> BotDto {
    BotDto {
        webhook_url: verwalten.then(|| webhook_url(state, &bot)),
        regeln: verwalten.then(|| bot.regeln.clone()),
        fehler_in_folge: verwalten.then_some(bot.fehler_in_folge),
        id: bot.id,
        conversation_id: bot.conversation_id,
        name: bot.name,
        vorlage: bot.vorlage,
        aktiv: bot.aktiv,
        pausiert_grund: bot.pausiert_grund,
        created_by: bot.created_by,
        created_at: bot.created_at,
        updated_at: bot.updated_at,
        darf_verwalten: verwalten,
    }
}

/// Mitglied? Und darf die Person die Bots des Chats verwalten?
async fn rechte(state: &AppState, chat: Uuid, person: Uuid) -> AppResult<bool> {
    let mitglied = assert_membership(&state.pool, chat, person).await?;
    let gespraech = require_conversation(&state.pool, chat).await?;
    Ok(gespraech.r#type == "direct" || mitglied.role != "member")
}

async fn verwalten_pruefen(state: &AppState, chat: Uuid, person: Uuid) -> AppResult<()> {
    if rechte(state, chat, person).await? {
        Ok(())
    } else {
        Err(AppError::forbidden("Bots verwalten nur Admins der Gruppe."))
    }
}

/// Form, Grenzen, Zeitzonen (gegen Postgres) und Freigabe der Webhook-Ziele.
async fn regeln_pruefen(state: &AppState, roh: Value) -> AppResult<(BotRegeln, Value)> {
    let werk: BotRegeln = serde_json::from_value(roh)
        .map_err(|fehler| AppError::bad_request(format!("Regeln unverständlich: {fehler}")))?;
    regeln::pruefen(&werk).map_err(AppError::bad_request)?;
    for zone in regeln::zeitzonen(&werk) {
        let bekannt: bool =
            sqlx::query_scalar("select exists (select 1 from pg_timezone_names where name = $1)")
                .bind(&zone)
                .fetch_one(&state.pool)
                .await?;
        if !bekannt {
            return Err(AppError::bad_request(format!(
                "Zeitzone „{zone}“ unbekannt"
            )));
        }
    }
    let freigabe = bots::http_freigabe();
    for ziel in regeln::http_ziele(&werk) {
        let erlaubt = url::Url::parse(&ziel)
            .ok()
            .is_some_and(|u| bots::http_erlaubt(&u, &freigabe));
        if !erlaubt {
            return Err(AppError::bad_request(
                "Dieses Ziel ist nicht freigegeben. Aufrufe nach aussen gehen nur an Adressen, \
                 die der Betreiber in BOT_HTTP_FREIGABE einträgt.",
            ));
        }
    }
    // Wieder ausgeschrieben, damit Voreinstellungen sichtbar gespeichert sind.
    let normal = serde_json::to_value(&werk).map_err(|_| AppError::internal("Regeln"))?;
    Ok((werk, normal))
}

fn name_pruefen(name: &str) -> AppResult<String> {
    let name = name.trim().to_string();
    let n = name.chars().count();
    if n == 0 || n > regeln::NAME_MAX {
        return Err(AppError::bad_request(format!(
            "Name: 1 bis {} Zeichen",
            regeln::NAME_MAX
        )));
    }
    Ok(name)
}

async fn liste(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
) -> AppResult<Json<Vec<BotDto>>> {
    let verwalten = rechte(&state, chat, user.id()).await?;
    let zeilen = sqlx::query_as::<_, BotRow>(
        "select * from bots where conversation_id = $1 order by created_at",
    )
    .bind(chat)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(
        zeilen
            .into_iter()
            .map(|b| dto(&state, b, verwalten))
            .collect(),
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnlegenEingabe {
    name: String,
    #[serde(default)]
    vorlage: Option<String>,
    regeln: Value,
}

async fn anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Json(eingabe): Json<AnlegenEingabe>,
) -> AppResult<(StatusCode, Json<BotDto>)> {
    verwalten_pruefen(&state, chat, user.id()).await?;
    let name = name_pruefen(&eingabe.name)?;
    let vorlage = eingabe
        .vorlage
        .map(|v| v.chars().take(40).collect::<String>());
    let (werk, normal) = regeln_pruefen(&state, eingabe.regeln).await?;
    let bot = einfuegen(&state, chat, user.id(), &name, vorlage, &werk, &normal).await?;
    Ok((StatusCode::CREATED, Json(dto(&state, bot, true))))
}

/// Legt einen Bot an – mit der Obergrenze je Chat und neuem Webhook-Geheimnis.
async fn einfuegen(
    state: &AppState,
    chat: Uuid,
    person: Uuid,
    name: &str,
    vorlage: Option<String>,
    werk: &BotRegeln,
    normal: &Value,
) -> AppResult<BotRow> {
    let mut tx = state.pool.begin().await?;
    // Die Obergrenze unter der Sperre des Chats, damit zwei gleichzeitige
    // Anlagen sie nicht gemeinsam überschreiten.
    sqlx::query("select id from conversations where id = $1 for update")
        .bind(chat)
        .execute(&mut *tx)
        .await?;
    let anzahl: i64 = sqlx::query_scalar("select count(*) from bots where conversation_id = $1")
        .bind(chat)
        .fetch_one(&mut *tx)
        .await?;
    if anzahl >= regeln::BOTS_JE_CHAT_MAX {
        return Err(AppError::bad_request(format!(
            "Höchstens {} Bots je Chat",
            regeln::BOTS_JE_CHAT_MAX
        )));
    }
    let bot = sqlx::query_as::<_, BotRow>(
        "insert into bots (id, conversation_id, created_by, name, vorlage, regeln, arten,
                           webhook_geheimnis)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         returning *",
    )
    .bind(Uuid::now_v7())
    .bind(chat)
    .bind(person)
    .bind(name)
    .bind(&vorlage)
    .bind(normal)
    .bind(regeln::arten(werk))
    .bind(bots::geheimnis_neu())
    .fetch_one(&mut *tx)
    .await?;
    bots::zeitplan_setzen(&mut tx, &bot).await?;
    tx.commit().await?;
    bots::melden(state, chat).await;
    Ok(bot)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KopierenEingabe {
    ziel_conversation_id: Uuid,
}

/// Kopiert einen Bot in einen anderen Chat: Name, Regeln, Wortfilter – ohne
/// Zustand (Variablen, Listen, Protokoll) und mit neuem Webhook-Geheimnis.
/// Wer kopiert, muss die Bots in BEIDEN Chats verwalten dürfen.
async fn kopieren(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<KopierenEingabe>,
) -> AppResult<(StatusCode, Json<BotDto>)> {
    let quelle = bots::bot_laden(&state.pool, id).await?;
    verwalten_pruefen(&state, quelle.conversation_id, user.id()).await?;
    let ziel = eingabe.ziel_conversation_id;
    verwalten_pruefen(&state, ziel, user.id()).await?;
    let (werk, normal) = regeln_pruefen(&state, quelle.regeln.clone()).await?;
    let bot = einfuegen(
        &state,
        ziel,
        user.id(),
        &quelle.name,
        quelle.vorlage.clone(),
        &werk,
        &normal,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(dto(&state, bot, true))))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AendernEingabe {
    name: Option<String>,
    regeln: Option<Value>,
    aktiv: Option<bool>,
}

async fn aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<AendernEingabe>,
) -> AppResult<Json<BotDto>> {
    let bot = bots::bot_laden(&state.pool, id).await?;
    verwalten_pruefen(&state, bot.conversation_id, user.id()).await?;
    let name = eingabe.name.as_deref().map(name_pruefen).transpose()?;
    let regeln_neu = match eingabe.regeln {
        Some(roh) => Some(regeln_pruefen(&state, roh).await?),
        None => None,
    };
    let mut tx = state.pool.begin().await?;
    // Wieder einschalten setzt den Fehlerzähler zurück.
    let bot = sqlx::query_as::<_, BotRow>(
        "update bots set
           name = coalesce($2, name),
           regeln = coalesce($3, regeln),
           arten = coalesce($4, arten),
           aktiv = coalesce($5, aktiv),
           fehler_in_folge = case when $5 then 0 else fehler_in_folge end,
           pausiert_grund = case when $5 is not null then null else pausiert_grund end,
           updated_at = now()
         where id = $1
         returning *",
    )
    .bind(id)
    .bind(&name)
    .bind(regeln_neu.as_ref().map(|(_, n)| n))
    .bind(regeln_neu.as_ref().map(|(w, _)| regeln::arten(w)))
    .bind(eingabe.aktiv)
    .fetch_one(&mut *tx)
    .await?;
    bots::zeitplan_setzen(&mut tx, &bot).await?;
    tx.commit().await?;
    bots::melden(&state, bot.conversation_id).await;
    Ok(Json(dto(&state, bot, true)))
}

async fn loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let bot = bots::bot_laden(&state.pool, id).await?;
    verwalten_pruefen(&state, bot.conversation_id, user.id()).await?;
    sqlx::query("delete from bots where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    bots::melden(&state, bot.conversation_id).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn webhook_neu(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<BotDto>> {
    let bot = bots::bot_laden(&state.pool, id).await?;
    verwalten_pruefen(&state, bot.conversation_id, user.id()).await?;
    let bot = sqlx::query_as::<_, BotRow>(
        "update bots set webhook_geheimnis = $2, updated_at = now() where id = $1 returning *",
    )
    .bind(id)
    .bind(bots::geheimnis_neu())
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(dto(&state, bot, true)))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct LaufDto {
    id: Uuid,
    regel_id: Option<String>,
    ausloeser: String,
    ergebnis: String,
    meldung: Option<String>,
    created_at: DateTime<Utc>,
}

async fn laeufe(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Vec<LaufDto>>> {
    let bot = bots::bot_laden(&state.pool, id).await?;
    verwalten_pruefen(&state, bot.conversation_id, user.id()).await?;
    Ok(Json(
        sqlx::query_as::<_, LaufDto>(
            "select id, regel_id, ausloeser, ergebnis, meldung, created_at from bot_laeufe
              where bot_id = $1 order by created_at desc, id desc limit $2",
        )
        .bind(id)
        .bind(bots::PROTOKOLL_MAX)
        .fetch_all(&state.pool)
        .await?,
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestEingabe {
    #[serde(default)]
    name: Option<String>,
    regeln: Value,
    regel_id: String,
    /// Für Nachrichten-Auslöser und Befehle: der Text, der „gesendet“ wird.
    #[serde(default)]
    text: Option<String>,
    /// Für Webhooks: die Daten.
    #[serde(default)]
    webhook: Option<Value>,
}

/// Probelauf – auch für noch nicht gespeicherte Regeln (der Assistent zeigt
/// die Vorschau, bevor es den Bot gibt). Nichts wird gesendet, alles wird
/// zurückgerollt; Termine und Aufrufe nach aussen werden nur beschrieben.
async fn testen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Json(eingabe): Json<TestEingabe>,
) -> AppResult<Json<Ergebnis>> {
    verwalten_pruefen(&state, chat, user.id()).await?;
    if !state
        .drossel
        .erlaubt(&format!("bot-test:{}", user.id()), TEST_RATE)
    {
        return Err(AppError::too_many(
            "Zu viele Probeläufe – bitte kurz warten.",
        ));
    }
    let (werk, normal) = regeln_pruefen(&state, eingabe.regeln).await?;
    let regel = werk
        .regeln
        .iter()
        .find(|r| r.id == eingabe.regel_id)
        .cloned()
        .ok_or_else(|| AppError::bad_request("Regel nicht gefunden"))?;
    let bot = BotRow {
        id: Uuid::now_v7(),
        conversation_id: chat,
        created_by: Some(user.id()),
        name: eingabe
            .name
            .as_deref()
            .map(name_pruefen)
            .transpose()?
            .unwrap_or_else(|| "Bot".into()),
        vorlage: None,
        regeln: normal,
        arten: regeln::arten(&werk),
        aktiv: true,
        pausiert_grund: None,
        fehler_in_folge: 0,
        webhook_geheimnis: String::new(),
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    let text = eingabe.text.unwrap_or_default();
    let args = text
        .trim()
        .strip_prefix('/')
        .map(|rest| rest.split_whitespace().skip(1).map(String::from).collect())
        .unwrap_or_default();
    let ereignis = Ereignis {
        art: regel.ausloeser.art().into(),
        chat,
        person: Some(user.id()),
        text: (!text.is_empty()).then_some(text),
        args,
        webhook: eingabe.webhook,
        ..Default::default()
    };
    Ok(Json(
        bots::starten(
            &state,
            &bot,
            &regel,
            &ereignis,
            Modus::Test,
            None,
            Vorab::Nichts,
        )
        .await,
    ))
}

/// Der Webhook: `POST /api/v1/bot-webhook/{id}/{geheimnis}` mit einem
/// JSON-Objekt. Felder stehen in Platzhaltern als `{webhook.feld}` bereit.
async fn webhook(
    State(state): State<AppState>,
    Absender(absender): Absender,
    Path((id, geheimnis)): Path<(Uuid, String)>,
    body: axum::body::Bytes,
) -> AppResult<(StatusCode, Json<Value>)> {
    if body.len() > WEBHOOK_MAX {
        return Err(AppError::bad_request("Zu gross (höchstens 16 KB)"));
    }
    let zu_viele = || AppError::too_many("Zu viele Aufrufe – bitte kurz warten.");
    // Raten zählt beim Absender, nicht beim Bot: Sonst legte jeder, der nur
    // die Kennung kennt, den Webhook mit falschen Geheimnissen still.
    let raten = format!("bot-webhook-falsch:{absender}");
    if !state.drossel.erlaubt(&raten, WEBHOOK_FALSCH) {
        return Err(zu_viele());
    }
    let bot = sqlx::query_as::<_, BotRow>("select * from bots where id = $1")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?;
    // Unbekannt und falsches Geheimnis sehen gleich aus.
    let Some(bot) = bot.filter(|b| bots::geheimnis_gleich(&b.webhook_geheimnis, &geheimnis)) else {
        return Err(AppError::not_found("Unbekannter Webhook"));
    };
    state.drossel.zurueckgeben(&raten, WEBHOOK_FALSCH);
    if !state
        .drossel
        .erlaubt(&format!("bot-webhook:{id}"), WEBHOOK_RATE)
    {
        return Err(zu_viele());
    }
    if !bot.aktiv {
        return Err(AppError::conflict("Der Bot ist pausiert."));
    }
    let daten: Value = if body.is_empty() {
        Value::Object(Default::default())
    } else {
        serde_json::from_slice(&body)
            .map_err(|_| AppError::bad_request("Erwartet wird ein JSON-Objekt"))?
    };
    if !daten.is_object() {
        return Err(AppError::bad_request("Erwartet wird ein JSON-Objekt"));
    }
    let zahl = bots::webhook_ausloesen(&state, &bot, daten).await;
    Ok((
        StatusCode::ACCEPTED,
        Json(serde_json::json!({ "ausgefuehrt": zahl })),
    ))
}

/// Knöpfe je Person: 30 pro Minute (über alle Nachrichten).
const KNOPF_RATE: Regel = Regel::neu(30, std::time::Duration::from_secs(60));

#[derive(Debug, Deserialize)]
struct KnopfEingabe {
    knopf: usize,
}

/// `POST /messages/{id}/bot-knopf` – ein Knopf unter einer Bot-Nachricht.
/// Nur Mitglieder des Chats; bei „nur einmal je Person“ zählt der erste
/// Druck (danach 409).
async fn knopf(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<KnopfEingabe>,
) -> AppResult<Json<Value>> {
    let zeile: Option<(Uuid, Option<Uuid>, Value)> = sqlx::query_as(
        "select conversation_id, bot_id, metadata from messages where id = $1 and deleted_at is null",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((chat, bot_id, metadata)) = zeile else {
        return Err(AppError::not_found("Nachricht nicht gefunden"));
    };
    // Wer nicht im Chat ist, erfährt nicht einmal, dass es die Nachricht gibt.
    assert_membership(&state.pool, chat, user.id())
        .await
        .map_err(|_| AppError::not_found("Nachricht nicht gefunden"))?;
    // Auch die Verlaufsgrenze: Eine Bot-Nachricht von vor dem eigenen
    // Beitritt ist für mich nicht da.
    if !crate::services::verlauf::darf_nachricht_sehen(&state.pool, id, user.id()).await? {
        return Err(AppError::not_found("Nachricht nicht gefunden"));
    }
    if !state
        .drossel
        .erlaubt(&format!("bot-knopf:{}", user.id()), KNOPF_RATE)
    {
        return Err(AppError::too_many(
            "Zu viele Knopfdrücke – bitte kurz warten.",
        ));
    }
    let knoepfe = &metadata["botKnoepfe"];
    let (Some(bot_id), Some(beschriftung)) = (
        bot_id,
        knoepfe["knoepfe"]
            .get(eingabe.knopf)
            .and_then(Value::as_str)
            .map(String::from),
    ) else {
        return Err(AppError::bad_request("Diesen Knopf gibt es nicht"));
    };
    // Erst den Bot: Ein pausierter Bot soll den einen Druck nicht verbrauchen.
    let bot = bots::bot_laden(&state.pool, bot_id).await?;
    if !bot.aktiv {
        return Err(AppError::conflict("Der Bot ist pausiert."));
    }
    if knoepfe["einmal"].as_bool() == Some(true) {
        let neu = sqlx::query(
            "insert into bot_knopf_klicks (message_id, user_id, knopf) values ($1, $2, $3)
             on conflict do nothing",
        )
        .bind(id)
        .bind(user.id())
        .bind(eingabe.knopf as i32)
        .execute(&state.pool)
        .await?
        .rows_affected();
        if neu == 0 {
            return Err(AppError::conflict("Du hast hier schon gewählt."));
        }
    }
    let laeufe = bots::knopf_gedrueckt(&state, &bot, id, user.id(), &beschriftung).await?;
    Ok(Json(
        serde_json::json!({ "knopf": beschriftung, "laeufe": laeufe }),
    ))
}
