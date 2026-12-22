//! Verschlüsselte Nachrichten bearbeiten und weiterleiten.
//!
//! Bearbeiten: wie beim Klartext (eigene Nachricht, Zeitfenster, Verlauf),
//! nur dass der neue Geheimtext statt eines Textes kommt. Der Verlauf
//! (`message_edits`) bekommt den alten Geheimtext mit dem Vorsatz
//! [`VERLAUF_VORSATZ`] – die Geräte öffnen ihn selbst.

use axum::extract::{Path, State};
use axum::routing::put;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::db::MessageRow;
use crate::dto::MessageDto;
use crate::error::{AppError, AppResult};
use crate::services::messages::{
    hydrate_messages, publish_message_update, regeln, require_message,
};
use crate::services::verschluesselung as dienst;
use crate::state::AppState;

/// So beginnt ein verschlüsselter Eintrag im Bearbeitungsverlauf.
pub const VERLAUF_VORSATZ: &str = "\u{1}e2e:";

pub fn router() -> Router<AppState> {
    Router::new().route("/messages/{id}/e2e", put(bearbeiten))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bearbeiten {
    e2e: Value,
    mentions: Option<Vec<Uuid>>,
    /// Blinder Suchindex des neuen Textes (Stufe 4).
    #[serde(default)]
    suchindex: Option<Vec<String>>,
}

async fn bearbeiten(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<Bearbeiten>,
) -> AppResult<Json<MessageDto>> {
    dienst::e2e_pruefen(&eingabe.e2e)?;
    let row = require_message(&state.pool, id).await?;
    if row.sender_id != Some(user.id()) {
        return Err(AppError::forbidden(
            "Nur eigene Nachrichten können bearbeitet werden",
        ));
    }
    if row.deleted_at.is_some() || row.metadata.get("e2e").is_none() {
        return Err(AppError::bad_request(
            "Diese Nachricht lässt sich so nicht bearbeiten",
        ));
    }
    if !regeln::bearbeiten_erlaubt(row.created_at, chrono::Utc::now()) {
        return Err(AppError::forbidden(format!(
            "Bearbeiten geht nur {} Minuten nach dem Senden",
            crate::constants::BEARBEITEN_FENSTER_MIN
        )));
    }
    // Neu verschlüsselt wird immer mit der aktuellen Epoche.
    let stand = dienst::chat_stand(&state.pool, row.conversation_id)
        .await?
        .filter(|s| s.an)
        .ok_or_else(|| AppError::conflict("Der Chat ist nicht mehr verschlüsselt"))?;
    if eingabe.e2e["e"].as_i64() != Some(i64::from(stand.epoche)) || stand.neu_noetig {
        return Err(AppError::Api {
            status: axum::http::StatusCode::CONFLICT,
            code: "e2e_epoche",
            message: "Der Chat braucht einen neuen Schlüssel".into(),
            details: None,
        });
    }
    let mut metadata = row.metadata.clone();
    if let Some(erwaehnt) = eingabe.mentions {
        let mitglieder: i64 = sqlx::query_scalar(
            "select count(*) from conversation_members
              where conversation_id = $1 and user_id = any($2)",
        )
        .bind(row.conversation_id)
        .bind(&erwaehnt)
        .fetch_one(&state.pool)
        .await?;
        if mitglieder != erwaehnt.len() as i64 {
            return Err(AppError::bad_request(
                "Erwähnen lassen sich nur Mitglieder dieses Chats",
            ));
        }
        metadata["mentions"] = json!(erwaehnt);
    }
    // Die Kennung `i` gehört zur Nachricht: Eine Bearbeitung darf sie nicht
    // austauschen (sonst ließe sich die Unterschrift einer anderen Nachricht
    // unterschieben). Ältere Nachrichten ohne Kennung bekommen eine.
    if let (Some(alt), Some(neu)) = (
        row.metadata["e2e"].get("i").and_then(Value::as_str),
        eingabe.e2e.get("i").and_then(Value::as_str),
    ) {
        if alt != neu {
            return Err(AppError::bad_request(
                "Die Kennung einer Nachricht lässt sich nicht ändern",
            ));
        }
    }
    dienst::signiert_vermerken(&state.pool, user.id(), &eingabe.e2e).await?;
    let vorher = metadata["e2e"].clone();
    if vorher == eingabe.e2e {
        return Ok(Json(
            hydrate_messages(&state, vec![row], user.id())
                .await?
                .into_iter()
                .next()
                .ok_or_else(|| AppError::internal("Nachricht konnte nicht geladen werden"))?,
        ));
    }
    metadata["e2e"] = eingabe.e2e;
    let mut tx = state.pool.begin().await?;
    // Auch die Bearbeitung läuft durch die Wortfilter-Bots (mit deren Schlüssel).
    let gefiltert = if row.r#type == "text" {
        dienst::bots::wortfilter_verschluesselt(
            &mut tx,
            row.conversation_id,
            Some(user.id()),
            &mut metadata,
        )
        .await?
    } else {
        None
    };
    sqlx::query("insert into message_edits (id, message_id, body_vorher) values ($1, $2, $3)")
        .bind(Uuid::now_v7())
        .bind(id)
        .bind(format!("{VERLAUF_VORSATZ}{vorher}"))
        .execute(&mut *tx)
        .await?;
    let updated = sqlx::query_as::<_, MessageRow>(
        "update messages set metadata = $2, edited_at = now()
          where id = $1 and deleted_at is null
          returning *",
    )
    .bind(id)
    .bind(&metadata)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::bad_request("Gelöschte Nachrichten können nicht bearbeitet werden"))?;
    if let Some(index) = gefiltert.as_deref().or(eingabe.suchindex.as_deref()) {
        dienst::suchindex_setzen(&mut tx, id, index).await?;
    }
    tx.commit().await?;
    let message = hydrate_messages(&state, vec![updated], user.id())
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| AppError::internal("Nachricht konnte nicht geladen werden"))?;
    publish_message_update(&state, &message).await?;
    Ok(Json(message))
}
