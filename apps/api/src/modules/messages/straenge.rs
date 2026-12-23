//! Antwortstränge: lesen, als gelesen melden, folgen.
//!
//! Geschrieben wird über den gewöhnlichen Weg (`POST
//! /conversations/{id}/messages` mit `strangId`) – damit gelten Verschlüsselung,
//! Unterschrift und Wiederholungsschlüssel unverändert. Das Modell beschreibt
//! `services::messages::strang`.

use axum::extract::{Path, Query, State};
use axum::routing::{get, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::db::MessageRow;
use crate::dto::{ListResult, MessageDto};
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::conversations::assert_membership;
use crate::services::messages::strang::{self, StrangStand};
use crate::services::messages::{hydrate_messages, require_message};
use crate::state::AppState;

/// So viele Antworten liefert eine Seite des Strangs höchstens.
const SEITE_MAX: i64 = 200;
const SEITE_VORGABE: i64 = 100;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/messages/{id}/strang", get(lesen))
        .route("/messages/{id}/strang/gelesen", put(gelesen))
        .route("/messages/{id}/strang/folgen", put(folgen))
        .route("/conversations/{id}/straenge", get(meine))
}

#[derive(Debug, Deserialize)]
struct SeitenAnfrage {
    limit: Option<i64>,
    /// Ältere Antworten vor dieser (rückwärts blättern).
    before: Option<Uuid>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StrangAntwort {
    /// Die Wurzel – `null`, wenn ich sie nicht sehen darf (vor meinem
    /// Beitritt) oder sie für mich gelöscht habe.
    wurzel: Option<MessageDto>,
    wurzel_id: Uuid,
    conversation_id: Uuid,
    /// Die Antworten, älteste zuerst.
    items: Vec<MessageDto>,
    next_cursor: Option<String>,
    folgt: bool,
    ungelesen: i64,
}

/// Die Wurzel zu einer Kennung (eine Antwort führt zu ihrer Wurzel) – mit der
/// Mitgliedschaft im Chat geprüft. Wer nicht Mitglied ist, erfährt nicht, ob
/// es die Nachricht gibt.
async fn wurzel_zu(state: &AppState, id: Uuid, person: Uuid) -> AppResult<MessageRow> {
    let zeile = require_message(&state.pool, id).await?;
    if assert_membership(&state.pool, zeile.conversation_id, person)
        .await
        .is_err()
    {
        return Err(AppError::not_found("Nachricht nicht gefunden"));
    }
    match zeile.strang_id {
        Some(wurzel) => require_message(&state.pool, wurzel).await,
        None => Ok(zeile),
    }
}

async fn stand(state: &AppState, wurzel: &MessageRow, person: Uuid) -> AppResult<StrangStand> {
    Ok(
        strang::meine(&state.pool, wurzel.conversation_id, person, Some(wurzel.id))
            .await?
            .into_iter()
            .next()
            .unwrap_or(StrangStand {
                wurzel_id: wurzel.id,
                folgt: false,
                ungelesen: 0,
                zuletzt_at: None,
            }),
    )
}

async fn lesen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Query(anfrage): Query<SeitenAnfrage>,
) -> AppResult<Json<StrangAntwort>> {
    let wurzel = wurzel_zu(&state, id, user.id()).await?;
    let limit = anfrage.limit.unwrap_or(SEITE_VORGABE).clamp(1, SEITE_MAX);
    /*
     * Dieselben Grenzen wie im Verlauf: die eigene Verlaufsgrenze und „nur
     * für mich gelöscht“ – für die Wurzel wie für jede Antwort. Rückwärts über
     * den Index (strang_id, id), dann umgedreht.
     */
    const SICHTBAR: &str = "exists (
           select 1 from conversation_members cm
            where cm.conversation_id = m.conversation_id and cm.user_id = $2
              and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab))
         and not exists (select 1 from message_hidden h
                          where h.message_id = m.id and h.user_id = $2)";
    let mut zeilen = sqlx::query_as::<_, MessageRow>(&format!(
        "select m.* from messages m
          where m.strang_id = $1 and ($3::uuid is null or m.id < $3) and {SICHTBAR}
          order by m.id desc limit $4"
    ))
    .bind(wurzel.id)
    .bind(user.id())
    .bind(anfrage.before)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    zeilen.reverse();
    let next_cursor = if zeilen.len() as i64 == limit {
        zeilen.first().map(|z| z.id.to_string())
    } else {
        None
    };
    let wurzel_sichtbar = sqlx::query_as::<_, MessageRow>(&format!(
        "select m.* from messages m where m.id = $1 and {SICHTBAR}"
    ))
    .bind(wurzel.id)
    .bind(user.id())
    .fetch_optional(&state.pool)
    .await?;
    let wurzel_dto = match wurzel_sichtbar {
        Some(zeile) => hydrate_messages(&state, vec![zeile], user.id())
            .await?
            .into_iter()
            .next(),
        None => None,
    };
    let items = hydrate_messages(&state, zeilen, user.id()).await?;
    let mein = stand(&state, &wurzel, user.id()).await?;
    Ok(Json(StrangAntwort {
        wurzel: wurzel_dto,
        wurzel_id: wurzel.id,
        conversation_id: wurzel.conversation_id,
        items,
        next_cursor,
        folgt: mein.folgt,
        ungelesen: mein.ungelesen,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GelesenEingabe {
    message_id: Uuid,
}

/// Meldet meinen neuen Stand an meine anderen Geräte.
async fn stand_melden(state: &AppState, person: Uuid, chat: Uuid, mein: &StrangStand) {
    state
        .hub
        .publish(
            vec![person],
            Event::new(
                "strang.stand",
                json!({ "conversationId": chat, "stand": mein }),
            ),
        )
        .await;
}

async fn gelesen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<GelesenEingabe>,
) -> AppResult<Json<StrangStand>> {
    let wurzel = wurzel_zu(&state, id, user.id()).await?;
    strang::gelesen(&state.pool, wurzel.id, user.id(), eingabe.message_id).await?;
    let mein = stand(&state, &wurzel, user.id()).await?;
    stand_melden(&state, user.id(), wurzel.conversation_id, &mein).await;
    Ok(Json(mein))
}

#[derive(Debug, Deserialize)]
struct FolgenEingabe {
    folgen: bool,
}

async fn folgen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<FolgenEingabe>,
) -> AppResult<Json<StrangStand>> {
    let wurzel = wurzel_zu(&state, id, user.id()).await?;
    // Folgen heisst: die Wurzel sehen dürfen.
    if !crate::services::verlauf::darf_nachricht_sehen(&state.pool, wurzel.id, user.id()).await? {
        return Err(AppError::not_found("Nachricht nicht gefunden"));
    }
    strang::folgen(&state.pool, wurzel.id, user.id(), eingabe.folgen).await?;
    let mein = stand(&state, &wurzel, user.id()).await?;
    stand_melden(&state, user.id(), wurzel.conversation_id, &mein).await;
    Ok(Json(mein))
}

async fn meine(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<ListResult<StrangStand>>> {
    assert_membership(&state.pool, id, user.id()).await?;
    Ok(Json(ListResult::new(
        strang::meine(&state.pool, id, user.id(), None).await?,
    )))
}
