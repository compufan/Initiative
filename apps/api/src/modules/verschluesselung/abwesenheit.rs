//! Automatische Antworten (Abwesenheit) in verschlüsselten Chats.
//!
//! Der Server merkt sich nur, wem geantwortet werden soll
//! (`abwesenheit_e2e_offen`, siehe `services::abwesenheit::antworten`). Das
//! Gerät der abwesenden Person holt die Liste, sobald es online ist,
//! verschlüsselt ihren Antworttext mit dem Chat-Schlüssel und schickt ihn
//! hierher. Die Nachricht trägt `metadata.abwesenheit` wie die gewöhnliche
//! automatische Antwort (löst also keine weitere aus).
//!
//! Ist die Abwesenheit vorbei, bevor ein Gerät online war, verfallen die
//! offenen Antworten – „Ich bin bis gestern weg“ hilft niemandem.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::dto::MessageDto;
use crate::error::{AppError, AppResult};
use crate::services::messages::{create_message, NewMessage};
use crate::services::verschluesselung as dienst;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/e2e/abwesenheit/offen", get(offen))
        .route(
            "/e2e/abwesenheit/offen/{id}",
            post(senden).delete(verwerfen),
        )
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Offen {
    id: Uuid,
    conversation_id: Uuid,
    message_id: Uuid,
    absender_id: Option<Uuid>,
    /// Der eigene Antworttext (nur für einen selbst).
    antwort: String,
}

async fn offen(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Vec<Offen>>> {
    let laeuft: bool = sqlx::query_scalar(
        "select coalesce(abwesend_von <= now() and abwesend_bis > now(), false)
           from users where id = $1",
    )
    .bind(user.id())
    .fetch_one(&state.pool)
    .await?;
    if !laeuft {
        sqlx::query("delete from abwesenheit_e2e_offen where user_id = $1")
            .bind(user.id())
            .execute(&state.pool)
            .await?;
        return Ok(Json(Vec::new()));
    }
    Ok(Json(
        sqlx::query_as::<_, Offen>(
            "select o.id, o.conversation_id, o.message_id, o.absender_id,
                    coalesce(btrim(u.abwesend_antwort), '') as antwort
               from abwesenheit_e2e_offen o
               join users u on u.id = o.user_id
               join conversation_members cm
                 on cm.conversation_id = o.conversation_id and cm.user_id = o.user_id
              where o.user_id = $1
              order by o.erstellt_at
              limit 50",
        )
        .bind(user.id())
        .fetch_all(&state.pool)
        .await?,
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Senden {
    e2e: Value,
    #[serde(default)]
    suchindex: Option<Vec<String>>,
}

async fn senden(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<Senden>,
) -> AppResult<Json<MessageDto>> {
    dienst::e2e_pruefen(&eingabe.e2e)?;
    if let Some(index) = eingabe.suchindex.as_deref() {
        dienst::suchindex_pruefen(index)?;
    }
    let zeile: Option<(Uuid, Uuid)> = sqlx::query_as(
        "select conversation_id, message_id from abwesenheit_e2e_offen
          where id = $1 and user_id = $2",
    )
    .bind(id)
    .bind(user.id())
    .fetch_optional(&state.pool)
    .await?;
    let Some((chat, nachricht)) = zeile else {
        return Err(AppError::not_found("Diese Antwort ist schon erledigt"));
    };
    // Dieselben Regeln wie beim Schreiben von Hand (Mitglied, Sperren,
    // „Nur Admins senden“) und die aktuelle Epoche – erst prüfen, dann
    // austragen: Ein 409 (neue Epoche nötig) lässt die Antwort offen.
    crate::services::conversations::senden_erlaubt(&state.pool, chat, user.id(), None).await?;
    let mut metadata = json!({ "abwesenheit": true });
    dienst::senden_pruefen(
        &state.pool,
        chat,
        user.id(),
        None,
        &[],
        &mut metadata,
        Some(eingabe.e2e),
    )
    .await?;
    // Zwei Geräte gleichzeitig: nur eines schickt.
    let weg = sqlx::query("delete from abwesenheit_e2e_offen where id = $1 and user_id = $2")
        .bind(id)
        .bind(user.id())
        .execute(&state.pool)
        .await?
        .rows_affected();
    if weg == 0 {
        return Err(AppError::not_found("Diese Antwort ist schon erledigt"));
    }
    let message = create_message(
        &state,
        NewMessage {
            conversation_id: chat,
            sender_id: Some(user.id()),
            r#type: "text".to_string(),
            body: None,
            attachment_ids: Vec::new(),
            reply_to_id: Some(nachricht),
            client_id: None,
            metadata,
            silent: false,
        },
    )
    .await?;
    if let Some(index) = eingabe.suchindex.as_deref() {
        dienst::suchindex_nach_senden(&state.pool, &message, index).await?;
    }
    Ok(Json(message))
}

async fn verwerfen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    sqlx::query("delete from abwesenheit_e2e_offen where id = $1 and user_id = $2")
        .bind(id)
        .bind(user.id())
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
