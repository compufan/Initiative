//! `POST /api/v1/betrieb/meldung` – Sicherungsskripte auf dem Host melden
//! einen Fehlschlag, die Admins bekommen eine Mail.
//!
//! `backup.sh` und `kalt-sicherung.sh` laufen ausserhalb des Containers und
//! haben keinen anderen Weg zur App. Geschützt mit `BETRIEB_GEHEIMNIS` aus der
//! `.env` (als `Authorization: Bearer …`): ohne Geheimnis ist der Endpunkt aus
//! (404). Verglichen werden die SHA-256-Werte, damit die Laufzeit nichts über
//! übereinstimmende Anfangszeichen verrät. Je Art gedrosselt (alle sechs
//! Stunden): Ein stündlicher Timer, der immer wieder scheitert, soll nicht
//! stündlich Mails schicken.
//!
//! Mit `"erfolg": true` meldet ein Skript einen gelungenen Lauf: keine Mail,
//! nur ein Eintrag in `betrieb_ereignisse` – für die Übersicht der Verwaltung
//! und die Warnung „seit 26 Stunden keine Sicherung“
//! (`services::uebersicht`). Ältere Skripte ohne das Feld melden weiter nur
//! Fehlschläge; daran ändert sich nichts.

use std::time::Duration;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::password::sha256_hex;
use crate::drossel::{Absender, Regel};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

const VERSUCHE: Regel = Regel::neu(10, Duration::from_secs(900));
/// Höchstens eine Mail je Art in so vielen Stunden.
pub const SICHERUNG_DROSSEL_STUNDEN: i32 = 6;

pub fn router() -> Router<AppState> {
    Router::new().route("/betrieb/meldung", post(meldung))
}

#[derive(Deserialize)]
struct Meldung {
    /// `backup`, `auswaerts` oder `kalt-sicherung`.
    art: String,
    /// Kurzer Hinweis (z. B. Exit-Code), höchstens 300 Zeichen.
    hinweis: Option<String>,
    /// `true`: Lauf gelungen (nur vermerken). Fehlt es, ist es ein Fehlschlag.
    #[serde(default)]
    erfolg: bool,
}

fn art_text(art: &str) -> Option<&'static str> {
    Some(match art {
        "backup" => "Datenbank und Dateien (backup.sh)",
        "auswaerts" => "Sicherung ausser Haus (backup.sh --auswaerts)",
        "kalt-sicherung" => "Zweite Kopie der Storage Box (kalt-sicherung.sh)",
        _ => return None,
    })
}

async fn meldung(
    State(state): State<AppState>,
    absender: Absender,
    kopf: HeaderMap,
    Json(eingabe): Json<Meldung>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let Some(geheimnis) = state.config.betrieb_geheimnis.as_deref() else {
        return Err(AppError::not_found("Nicht gefunden"));
    };
    if !state
        .drossel
        .erlaubt(&format!("betrieb:{absender}"), VERSUCHE)
    {
        return Err(AppError::too_many("Zu viele Versuche."));
    }
    let vorgelegt = kopf
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|wert| wert.to_str().ok())
        .and_then(|wert| wert.strip_prefix("Bearer "))
        .unwrap_or("");
    if sha256_hex(vorgelegt.trim()) != sha256_hex(geheimnis) {
        return Err(AppError::unauthorized("Falsches Geheimnis"));
    }
    let Some(text) = art_text(eingabe.art.trim()) else {
        return Err(AppError::bad_request(
            "art: backup, auswaerts oder kalt-sicherung",
        ));
    };
    let kurz = eingabe.hinweis.as_deref().map(|h| {
        h.chars()
            .filter(|z| !z.is_control())
            .take(300)
            .collect::<String>()
    });
    sqlx::query("insert into betrieb_ereignisse (art, erfolg, hinweis) values ($1, $2, $3)")
        .bind(eingabe.art.trim())
        .bind(eingabe.erfolg)
        .bind(kurz.filter(|h| !h.trim().is_empty()))
        .execute(&state.pool)
        .await?;
    if eingabe.erfolg {
        return Ok((StatusCode::ACCEPTED, Json(json!({ "gemeldet": 0 }))));
    }
    let hinweis = eingabe
        .hinweis
        .map(|h| {
            h.chars()
                .filter(|z| !z.is_control())
                .take(300)
                .collect::<String>()
        })
        .filter(|h| !h.trim().is_empty())
        .map(|h| format!(" Hinweis des Skripts: {h}"))
        .unwrap_or_default();
    tracing::warn!(art = %eingabe.art, "Sicherung gescheitert (vom Host gemeldet)");
    let anzahl = super::arten::betrieb_melden(
        &state.pool,
        &state.config.mail,
        &format!("sicherung:{}", eingabe.art.trim()),
        SICHERUNG_DROSSEL_STUNDEN,
        "betrieb_sicherung",
        json!({ "art": text, "hinweis": hinweis }),
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "gemeldet": anzahl }))))
}
