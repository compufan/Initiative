//! Klingel-App für Android (`apps/klingel`): herunterladen und koppeln.
//!
//! Die App meldet sich nicht mit dem Konto an. Wer angemeldet ist, holt in
//! den Einstellungen einen Einmal-Code; die App tauscht ihn gegen ein
//! Push-Abo, über das nur Mitteilungen zu Anrufen gehen (`PushService::ziele`).
//! Danach weist sie sich mit dem `auth`-Geheimnis ihres Abos aus. Das Abo
//! gehört zur Sitzung, die den Code geholt hat, und endet mit ihr.

use axum::extract::State;
use axum::http::{header, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine as _;
use rand::Rng as _;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::auth::AktuelleSitzung;
use crate::dto::PushPayload;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// So lange gilt ein Code (Minuten) – die App muss dazu nur geöffnet werden.
const CODE_MINUTEN: i32 = 15;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/klingel/app.apk", get(herunterladen))
        .route("/klingel", get(stand).delete(alle_loesen))
        .route("/klingel/code", post(code))
        .route("/klingel/koppeln", post(koppeln))
        .route("/klingel/probe", post(probe))
        .route("/klingel/adresse", post(adresse))
        .route("/klingel/loesen", post(loesen))
}

async fn herunterladen(State(state): State<AppState>) -> AppResult<impl IntoResponse> {
    let app = crate::klingel_apk::unterschrieben(state.push.erste_instanz(&state.pool))
        .await
        .map_err(|fehler| {
            tracing::error!(%fehler, "Klingel-App nicht unterschrieben");
            AppError::internal("Die Klingel-App steht gerade nicht bereit")
        })?;
    Ok((
        [
            (
                header::CONTENT_TYPE,
                "application/vnd.android.package-archive",
            ),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"initiative-klingel.apk\"",
            ),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        app,
    ))
}

/// Ist die Klingel-App mit diesem Gerät (dieser Sitzung) gekoppelt?
async fn stand(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
) -> AppResult<Json<serde_json::Value>> {
    let gekoppelt: bool = sqlx::query_scalar(
        "select exists (select 1 from push_subscriptions
                         where user_id = $1 and klingel_app and sitzung_id = $2)",
    )
    .bind(ich.user)
    .bind(ich.sitzung)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(json!({ "gekoppelt": gekoppelt })))
}

async fn alle_loesen(State(state): State<AppState>, ich: AktuelleSitzung) -> AppResult<StatusCode> {
    sqlx::query(
        "delete from push_subscriptions where user_id = $1 and klingel_app and sitzung_id = $2",
    )
    .bind(ich.user)
    .bind(ich.sitzung)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn code(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
) -> AppResult<Json<serde_json::Value>> {
    if !state.push.bereit(&state.pool).await {
        return Err(AppError::bad_request(
            "Dieser Server verschickt gerade keine Benachrichtigungen",
        ));
    }
    let roh: [u8; 32] = rand::rng().random();
    let code = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(roh);
    let mut tx = state.pool.begin().await?;
    // Je Person gilt nur der neueste; Abgelaufenes geht mit.
    sqlx::query("delete from klingel_codes where user_id = $1 or ablauf < now()")
        .bind(ich.user)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "insert into klingel_codes (code_hash, user_id, sitzung_id, ablauf)
         values ($1, $2, $3, now() + make_interval(mins => $4))",
    )
    .bind(Sha256::digest(code.as_bytes()).as_slice())
    .bind(ich.user)
    .bind(ich.sitzung)
    .bind(CODE_MINUTEN)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "code": code, "publicKey": state.push.public_key() }),
    ))
}

#[derive(Debug, Deserialize)]
struct KoppelInput {
    code: String,
    endpoint: String,
    p256dh: String,
    auth: String,
    #[serde(default)]
    geraet: String,
}

async fn koppeln(
    State(state): State<AppState>,
    Json(e): Json<KoppelInput>,
) -> AppResult<Json<serde_json::Value>> {
    crate::push::endpunkt_pruefen(&e.endpoint).map_err(AppError::bad_request)?;
    if e.p256dh.len() > 200 || e.auth.len() > 100 {
        return Err(AppError::bad_request("Push-Schlüssel ist zu lang"));
    }
    crate::push::ece::abo_schluessel_pruefen(&e.p256dh, &e.auth).map_err(AppError::bad_request)?;
    let mut tx = state.pool.begin().await?;
    // Löschen und Lesen in einem: Ein Code gilt einmal.
    let wer: Option<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "delete from klingel_codes where code_hash = $1 and ablauf > now()
         returning user_id, sitzung_id",
    )
    .bind(Sha256::digest(e.code.as_bytes()).as_slice())
    .fetch_optional(&mut *tx)
    .await?;
    let Some((person, sitzung)) = wer else {
        return Err(AppError::forbidden(
            "Der Code ist abgelaufen – bitte neu koppeln",
        ));
    };
    // Neu gekoppelt ersetzt die alte Kopplung desselben Geräts.
    sqlx::query(
        "delete from push_subscriptions where user_id = $1 and klingel_app
            and sitzung_id is not distinct from $2",
    )
    .bind(person)
    .bind(sitzung)
    .execute(&mut *tx)
    .await?;
    let id = Uuid::now_v7();
    let geraet: String = e.geraet.chars().take(100).collect();
    let neu = sqlx::query(
        "insert into push_subscriptions
           (id, user_id, endpoint, p256dh, auth, user_agent, sitzung_id, klingel_app)
         values ($1, $2, $3, $4, $5, $6, $7, true) on conflict (endpoint) do nothing",
    )
    .bind(id)
    .bind(person)
    .bind(&e.endpoint)
    .bind(&e.p256dh)
    .bind(&e.auth)
    .bind(format!("Klingel-App {geraet}").trim().to_string())
    .bind(sitzung)
    .execute(&mut *tx)
    .await?;
    if neu.rows_affected() == 0 {
        return Err(AppError::conflict(
            "Dieses Push-Abo gehört zu einem anderen Konto",
        ));
    }
    let name: String =
        sqlx::query_scalar("select coalesce(display_name, username) from users where id = $1")
            .bind(person)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(Json(json!({ "geraet": id, "name": name })))
}

/// Womit sich die App nach dem Koppeln ausweist.
#[derive(Debug, Deserialize)]
struct Geraet {
    geraet: Uuid,
    auth: String,
}

/// Einmal klingeln, ohne Anruf.
async fn probe(
    State(state): State<AppState>,
    Json(e): Json<Geraet>,
) -> AppResult<Json<serde_json::Value>> {
    let person: Option<Uuid> = sqlx::query_scalar(
        "select user_id from push_subscriptions where id = $1 and auth = $2 and klingel_app",
    )
    .bind(e.geraet)
    .bind(&e.auth)
    .fetch_optional(&state.pool)
    .await?;
    let Some(person) = person else {
        return Err(AppError::not_found("Nicht mehr gekoppelt"));
    };
    let versand = state
        .push
        .senden_an(
            &state.pool,
            &[person],
            &PushPayload {
                title: crate::push::APP_TITEL.to_string(),
                body: "Probeanruf".to_string(),
                tag: None,
                url: "/".to_string(),
                conversation_id: None,
                message_id: None,
                kind: "klingel-probe".to_string(),
            },
            Some(&[e.geraet]),
        )
        .await;
    Ok(Json(json!({ "zugestellt": versand.angenommen > 0 })))
}

#[derive(Debug, Deserialize)]
struct AdresseInput {
    #[serde(flatten)]
    wer: Geraet,
    endpoint: String,
}

/// Der Push-Dienst hat der App eine neue Adresse gegeben.
async fn adresse(
    State(state): State<AppState>,
    Json(e): Json<AdresseInput>,
) -> AppResult<StatusCode> {
    crate::push::endpunkt_pruefen(&e.endpoint).map_err(AppError::bad_request)?;
    let geaendert = sqlx::query(
        "update push_subscriptions set endpoint = $3, failure_count = 0
          where id = $1 and auth = $2 and klingel_app
            and not exists (select 1 from push_subscriptions a
                             where a.endpoint = $3 and a.id <> $1)",
    )
    .bind(e.wer.geraet)
    .bind(&e.wer.auth)
    .bind(&e.endpoint)
    .execute(&state.pool)
    .await?;
    if geaendert.rows_affected() == 0 {
        return Err(AppError::not_found("Nicht mehr gekoppelt"));
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn loesen(State(state): State<AppState>, Json(e): Json<Geraet>) -> AppResult<StatusCode> {
    sqlx::query("delete from push_subscriptions where id = $1 and auth = $2 and klingel_app")
        .bind(e.geraet)
        .bind(&e.auth)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
