//! 1:1-Anrufe – die HTTP-Seite. Die Signalisierung selbst läuft über die
//! Echtzeit-Leitung (`anruf.*`, siehe `services::anrufe`).

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::drossel::Regel;
use crate::error::{AppError, AppResult};
use crate::services::inhalt::mitschrift;
use crate::services::{anrufe, konferenz};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/anrufe/ice", get(ice))
        .route("/anrufe/{id}", get(einer))
        .route("/anrufe/{id}/konferenz", post(zur_konferenz))
        .route("/anrufe/{id}/umgezogen", post(umgezogen))
        .route(
            "/anrufe/{id}/mitschrift",
            get(mitschrift_moeglich)
                .post(mitschreiben)
                .layer(DefaultBodyLimit::max(mitschrift::HOECHSTENS_BYTES)),
        )
}

/// `GET /anrufe/ice` – STUN/TURN für `RTCPeerConnection`, mit kurzlebigen
/// TURN-Zugangsdaten (coturn `use-auth-secret`).
async fn ice(State(state): State<AppState>, user: AuthUser) -> Json<Value> {
    Json(anrufe::ice_server(&state.config, user.id()))
}

/// `GET /anrufe/{id}` – Zustand und Sitzungsbeschreibungen eines Anrufs, nur
/// für die beiden Beteiligten.
async fn einer(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let zeile = anrufe::fuer(&state, id, user.id()).await?;
    Ok(Json(json!(zeile)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KonferenzBody {
    /// Vom Gerät gewählt (UUIDv7): Die Unterschriften unter den Schlüsseln
    /// nennen sie schon.
    konferenz_id: Uuid,
    #[serde(flatten)]
    einladung: konferenz::Einladung,
}

/// `POST /anrufe/{id}/konferenz` – eine dritte Person in den Anruf holen.
async fn zur_konferenz(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(body): Json<KonferenzBody>,
) -> AppResult<Json<Value>> {
    Ok(Json(
        konferenz::aus_anruf(&state, id, user.id(), body.konferenz_id, &body.einladung).await?,
    ))
}

/// `POST /anrufe/{id}/umgezogen` – beide sind in der Konferenz.
async fn umgezogen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    konferenz::umgezogen(&state, id, user.id()).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Wer am Stück redet, kommt auf gut zehn Sätze je Minute.
const SAETZE: Regel = Regel::neu(40, std::time::Duration::from_secs(60));

/// `GET /anrufe/{id}/mitschrift` – kann der Server beim Protokoll helfen? Gilt
/// für Anrufe zu zweit und Gruppenanrufe.
async fn mitschrift_moeglich(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    Ok(Json(json!({
        "moeglich": mitschrift::moeglich(&state, id, user.id()).await?,
        "sprachen": mitschrift::SPRACHEN,
    })))
}

/// `POST /anrufe/{id}/mitschrift` – ein eigener Satz als PCM (16 kHz, 16 Bit,
/// mono); zurück kommt der Text. Gespeichert wird nichts.
async fn mitschreiben(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    ton: Bytes,
) -> AppResult<Json<Value>> {
    if !state
        .drossel
        .erlaubt(&format!("mitschrift:{}", user.id()), SAETZE)
    {
        return Err(AppError::too_many("Zu viele Sätze in kurzer Zeit"));
    }
    let text = mitschrift::satz(&state, id, user.id(), ton).await?;
    Ok(Json(json!({ "text": text })))
}
