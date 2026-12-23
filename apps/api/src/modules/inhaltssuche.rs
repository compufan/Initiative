//! Verwaltung → „Inhaltssuche“: Stand der Erfassung je Stufe (erfasst,
//! offen, fehlgeschlagen, Restzeit, Modell, Arbeitsspeicher des Dienstes).
//! Die Arbeit selbst steht in `services::inhalt`.

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};

use crate::auth::AdminUser;
use crate::error::AppResult;
use crate::services::inhalt::{self, Stand};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/admin/inhaltssuche", get(stand))
}

async fn stand(State(state): State<AppState>, _admin: AdminUser) -> AppResult<Json<Stand>> {
    Ok(Json(inhalt::stand(&state).await?))
}
