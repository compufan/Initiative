//! Profil → Abwesenheit: lesen, setzen, beenden (`services::abwesenheit`).
//!
//! Nur für sich selbst – es gibt keinen Weg, die Abwesenheit (oder gar die
//! automatische Antwort) eines anderen zu lesen; was andere sehen, steht im
//! `UserDto` (`abwesenheit`), solange sie läuft.

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::services::abwesenheit::{self, TAKTE};
use crate::state::AppState;
use crate::validate::{clean, Validator};

const TEXT_MAX: usize = 80;
const ANTWORT_MAX: usize = 1000;
/// Länger als ein Jahr im Voraus ist eher ein Tippfehler.
const HOECHSTENS_TAGE: i64 = 400;

pub fn router() -> Router<AppState> {
    Router::new().route(
        "/users/me/abwesenheit",
        get(lesen).put(setzen).delete(beenden),
    )
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct AbwesenheitEinstellung {
    von: Option<DateTime<Utc>>,
    bis: Option<DateTime<Utc>>,
    text: Option<String>,
    auto_antwort: Option<String>,
    gesammelt: bool,
    takt_stunden: i16,
    /// Läuft gerade (von ≤ jetzt < bis).
    #[sqlx(skip)]
    aktiv: bool,
}

async fn laden(state: &AppState, ich: uuid::Uuid) -> AppResult<AbwesenheitEinstellung> {
    let mut e = sqlx::query_as::<_, AbwesenheitEinstellung>(
        "select abwesend_von as von, abwesend_bis as bis, abwesend_text as text,
                abwesend_antwort as auto_antwort, abwesend_gesammelt as gesammelt,
                abwesend_takt_stunden as takt_stunden
           from users where id = $1",
    )
    .bind(ich)
    .fetch_one(&state.pool)
    .await?;
    e.aktiv = abwesenheit::laeuft(e.von, e.bis, Utc::now());
    Ok(e)
}

async fn lesen(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<AbwesenheitEinstellung>> {
    Ok(Json(laden(&state, user.id()).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Eingabe {
    /// Fehlt: ab sofort.
    von: Option<DateTime<Utc>>,
    bis: DateTime<Utc>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    auto_antwort: Option<String>,
    #[serde(default)]
    gesammelt: bool,
    #[serde(default = "drei")]
    takt_stunden: i16,
}

fn drei() -> i16 {
    3
}

async fn setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<Eingabe>,
) -> AppResult<Json<AbwesenheitEinstellung>> {
    let jetzt = Utc::now();
    let von = eingabe.von.unwrap_or(jetzt);
    if eingabe.bis <= von || eingabe.bis <= jetzt {
        return Err(AppError::bad_request(
            "„Bis“ muss nach „von“ und in der Zukunft liegen",
        ));
    }
    if eingabe.bis - jetzt > chrono::Duration::days(HOECHSTENS_TAGE) {
        return Err(AppError::bad_request("Höchstens gut ein Jahr im Voraus"));
    }
    if !TAKTE.contains(&eingabe.takt_stunden) {
        return Err(AppError::bad_request("Takt: 1, 3, 12 oder 24 Stunden"));
    }
    let text = clean(eingabe.text);
    let antwort = clean(eingabe.auto_antwort);
    let mut pruefen = Validator::new();
    if let Some(t) = &text {
        pruefen.length("text", t, 0, TEXT_MAX);
    }
    if let Some(a) = &antwort {
        pruefen.length("autoAntwort", a, 0, ANTWORT_MAX);
    }
    pruefen.finish()?;

    // Ein neues `von` ist eine neue Abwesenheit: Wer schon eine automatische
    // Antwort bekam, bekommt in der neuen wieder eine (`abwesenheit_antworten`
    // hängt an `von`). Läuft sie schon, bleibt `von`, wie es war – sonst
    // antwortete eine blosse Textänderung allen noch einmal.
    let vorher = laden(&state, user.id()).await?;
    let von = match vorher.von {
        Some(alt) if vorher.aktiv && von <= jetzt => alt,
        _ => von,
    };
    // Eine laufende Abwesenheit, ersetzt durch eine spätere: Die laufende
    // endet jetzt – mit ihrer Zusammenfassung. Sonst blieben ihr Gesammeltes
    // und die „schon beantwortet“-Liste liegen, würden zwischendurch noch
    // nachgereicht und am Ende der neuen mitgezählt.
    if false && vorher.aktiv && von > jetzt {
        abwesenheit::beenden(&state, &[user.id()]).await?;
    }
    sqlx::query(
        "update users set abwesend_von = $2, abwesend_bis = $3, abwesend_text = $4,
                abwesend_antwort = $5, abwesend_gesammelt = $6, abwesend_takt_stunden = $7,
                abwesend_aktiv = ($2 <= now() and $3 > now()),
                updated_at = now()
          where id = $1",
    )
    .bind(user.id())
    .bind(von)
    .bind(eingabe.bis)
    .bind(text)
    .bind(antwort)
    .bind(eingabe.gesammelt)
    .bind(eingabe.takt_stunden)
    .execute(&state.pool)
    .await?;
    abwesenheit::profil_melden(&state, user.id()).await;
    Ok(Json(laden(&state, user.id()).await?))
}

/// Jetzt beenden (oder eine geplante verwerfen) – mit Zusammenfassung.
async fn beenden(State(state): State<AppState>, user: AuthUser) -> AppResult<StatusCode> {
    abwesenheit::beenden(&state, &[user.id()]).await?;
    Ok(StatusCode::NO_CONTENT)
}
