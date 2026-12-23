//! Löschen, das über die eigene Nachricht hinausgeht (`services::loeschen`):
//!
//! * `POST   /conversations/{id}/gruppe-loeschen` – die Gruppe für alle
//!   löschen. Nur der Besitzer, und nur mit ihrem Namen als Bestätigung
//!   (`{ "titel": "…" }`): ein versehentlicher Aufruf soll nicht genügen.
//! * `DELETE /conversations/{id}/dateien/{attachment_id}` – eine Datei ohne
//!   Besitzerin (das Konto ist gelöscht) aus DIESEM Chat entfernen, überall
//!   dort, wo sie darin steht. Für Admins und Besitzer der Gruppe. Andere
//!   Wege (Sammlungen Dritter) bleiben – die verwaltet dort, wem sie gehören.

use std::collections::{HashMap, HashSet};

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, post};
use axum::{Json, Router};
use serde::Deserialize;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::conversations::{assert_membership, require_conversation};
use crate::services::loeschen;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/conversations/{id}/gruppe-loeschen", post(gruppe_loeschen))
        .route(
            "/conversations/{id}/dateien/{attachment_id}",
            delete(datei_entfernen),
        )
}

#[derive(Debug, Deserialize)]
struct GruppeLoeschenInput {
    /// Der Name der Gruppe, so wie die Person ihn abgetippt hat.
    titel: String,
}

/// Gleich, wenn sich nur Gross-/Kleinschreibung und Leerraum am Rand
/// unterscheiden – das Abtippen soll bestätigen, nicht prüfen.
fn titel_passt(eingabe: &str, titel: &str) -> bool {
    let fassung = |text: &str| text.trim().to_lowercase();
    !fassung(titel).is_empty() && fassung(eingabe) == fassung(titel)
}

async fn gruppe_loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<GruppeLoeschenInput>,
) -> AppResult<StatusCode> {
    let ich = assert_membership(&state.pool, id, user.id()).await?;
    let chat = require_conversation(&state.pool, id).await?;
    if chat.r#type != "group" {
        return Err(AppError::forbidden(
            "Einen Direktchat löscht man nur für sich („Chat löschen“)",
        ));
    }
    if ich.role != "owner" {
        return Err(AppError::forbidden(
            "Eine Gruppe für alle löschen kann nur ihr Besitzer",
        ));
    }
    let titel = chat.title.clone().unwrap_or_default();
    // Eine Gruppe ohne Namen bestätigt man mit „Gruppe“ – so heisst sie dann
    // auch überall in der App.
    let erwartet = if titel.trim().is_empty() {
        "Gruppe"
    } else {
        titel.as_str()
    };
    if !titel_passt(&input.titel, erwartet) {
        return Err(AppError::bad_request(
            "Der eingegebene Name stimmt nicht mit dem Namen der Gruppe überein",
        ));
    }
    if let Some(geloescht) = loeschen::gespraech_loeschen(&state, id, false).await? {
        loeschen::gruppe_geloescht_melden(&state, id, &geloescht, user.id()).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn datei_entfernen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, attachment_id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let ich = assert_membership(&state.pool, id, user.id()).await?;
    let chat = require_conversation(&state.pool, id).await?;
    if chat.r#type != "group" || ich.role == "member" {
        return Err(AppError::forbidden(
            "Dateien gelöschter Konten entfernen können Admins einer Gruppe",
        ));
    }
    let familie: Option<(Uuid, Option<Uuid>)> =
        sqlx::query_as("select wurzel_id, besitzer_id from attachments where id = $1")
            .bind(attachment_id)
            .fetch_optional(&state.pool)
            .await?;
    let Some((wurzel, besitzer)) = familie else {
        return Err(AppError::not_found("Datei nicht gefunden"));
    };
    if besitzer.is_some() {
        return Err(AppError::forbidden(
            "Diese Datei gehört jemandem – überall löschen kann sie nur ihre Besitzerin",
        ));
    }
    // Alle Fassungen der Familie in diesem Chat – und nur hier.
    let zeilen: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "select a.id, m.id from attachments a join messages m on m.id = a.message_id
          where a.wurzel_id = $1 and m.conversation_id = $2 and a.besitzer_id is null",
    )
    .bind(wurzel)
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    if zeilen.is_empty() {
        return Err(AppError::not_found(
            "Diese Datei liegt nicht (mehr) in diesem Chat",
        ));
    }
    let anhaenge: Vec<Uuid> = zeilen.iter().map(|(a, _)| *a).collect();
    let nachrichten: Vec<Uuid> = zeilen
        .iter()
        .map(|(_, m)| *m)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let mut empfaenger: HashMap<Uuid, Vec<Uuid>> =
        crate::services::verlauf::empfaenger_fuer_nachrichten(&state.pool, &nachrichten)
            .await?
            .into_iter()
            .map(|(nachricht, _, an)| (nachricht, an))
            .collect();

    let mut tx = state.pool.begin().await?;
    loeschen::anhaenge_entfernen(&mut tx, &anhaenge, None).await?;
    // Eine Nachricht, die nur aus dieser Datei bestand, ist jetzt leer: Sie
    // gilt als gelöscht – mit dem Hinweis, wer es war.
    let leer: Vec<Uuid> = sqlx::query_scalar(
        "update messages m set deleted_at = now(), body = null, metadata = $2
          where m.id = any($1) and m.deleted_at is null
            and coalesce(btrim(m.body), '') = ''
            and not (m.metadata ? 'e2e')
            and not exists (select 1 from attachments a where a.message_id = m.id)
          returning m.id",
    )
    .bind(&nachrichten)
    .bind(loeschen::geloescht_metadaten(user.id(), &ich.role))
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    for nachricht in &nachrichten {
        if leer.contains(nachricht) {
            if let Some(an) = empfaenger.remove(nachricht) {
                state
                    .hub
                    .publish(
                        an,
                        Event::message_deleted_durch(id, *nachricht, user.id(), &ich.role),
                    )
                    .await;
            }
        } else {
            crate::services::messages::republish_message(&state, Some(*nachricht), user.id())
                .await?;
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::titel_passt;

    #[test]
    fn name_bestaetigt_ohne_gross_klein() {
        assert!(titel_passt("  wandergruppe ", "Wandergruppe"));
        assert!(!titel_passt("Wander", "Wandergruppe"));
        assert!(!titel_passt("", " "));
    }
}
