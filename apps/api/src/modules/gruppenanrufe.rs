//! Gruppenanrufe über LiveKit – die HTTP-Seite (siehe `services::gruppenanrufe`).

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::error::AppResult;
use crate::services::gruppenanrufe;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/conversations/{id}/gruppenanruf",
            get(status).post(beitreten),
        )
        .route("/gruppenanrufe/{id}/puls", post(puls))
        .route("/gruppenanrufe/{id}/verlassen", post(verlassen))
        .route("/gruppenanrufe/{id}/beenden", post(beenden))
        .route("/gruppenanrufe/{id}/stummschalten", post(stummschalten))
        .route("/gruppenanrufe/{id}/entfernen", post(entfernen))
}

/// `GET /conversations/{id}/gruppenanruf` – eingerichtet? läuft einer?
async fn status(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    Ok(Json(gruppenanrufe::status(&state, id, user.id()).await?))
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BeitretenBody {
    #[serde(default)]
    video: bool,
    e2e_epoche: Option<i32>,
}

/// `POST /conversations/{id}/gruppenanruf` – starten oder beitreten;
/// gibt den Zugangsschlüssel für LiveKit zurück.
async fn beitreten(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    body: Option<Json<BeitretenBody>>,
) -> AppResult<Json<Value>> {
    let body = body.map(|Json(b)| b).unwrap_or_default();
    let (anruf, zugang) =
        gruppenanrufe::beitreten(&state, id, user.id(), body.video, body.e2e_epoche).await?;
    Ok(Json(json!({ "anruf": anruf, "zugang": zugang })))
}

async fn puls(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let anruf = gruppenanrufe::puls(&state, id, user.id()).await?;
    Ok(Json(json!({ "anruf": anruf })))
}

async fn verlassen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    gruppenanrufe::verlassen(&state, id, user.id()).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn beenden(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    gruppenanrufe::beenden(&state, id, user.id()).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ZielBody {
    user_id: Uuid,
    #[serde(default)]
    track_sid: String,
}

async fn stummschalten(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(body): Json<ZielBody>,
) -> AppResult<Json<Value>> {
    gruppenanrufe::stummschalten(&state, id, user.id(), body.user_id, &body.track_sid).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn entfernen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(body): Json<ZielBody>,
) -> AppResult<Json<Value>> {
    gruppenanrufe::entfernen(&state, id, user.id(), body.user_id).await?;
    Ok(Json(json!({ "ok": true })))
}
