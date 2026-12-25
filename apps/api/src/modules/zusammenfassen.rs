//! Ein Protokoll vom eigenen Server zusammenfassen lassen (Versuch).
//!
//! `ZUSAMMENFASSEN_URL` zeigt auf den Dienst `zusammenfasser`
//! (deploy/vps/docker-compose.yml): llama.cpp mit einem kleinen Sprachmodell,
//! das erst bei Bedarf in den Speicher kommt. Leer: Die Funktion gibt es nicht.
//!
//! Das dauert Minuten, länger als ein Handy eine Verbindung hält. Deshalb legt
//! `POST` nur den Auftrag an, und das Gerät fragt nach. Auftrag und Ergebnis
//! liegen ausschliesslich im Arbeitsspeicher, gehören der Person, die gefragt
//! hat, und verschwinden nach `GUELTIG` oder beim Neustart. Kein Text kommt in
//! die Datenbank oder ins Log.
//!
//! Verschlüsselte Chats sind ausgenommen: Ihr Text soll den Server nie im
//! Klartext erreichen.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::Semaphore;
use tokio::task::AbortHandle;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::drossel::Regel;
use crate::error::{AppError, AppResult};
use crate::services::ausleihe::ist_mitglied;
use crate::services::verschluesselung::chat_verschluesselt;
use crate::state::AppState;

/// Mehr passt nicht sicher in den Kontext des Modells (16 384 Token, Deutsch
/// rund 3,5 Zeichen je Token) – etwa eine Stunde Gespräch.
pub const HOECHSTENS_ZEICHEN: usize = 40_000;
/// So lange liegt ein Ergebnis zum Abholen bereit.
const GUELTIG: Duration = Duration::from_secs(30 * 60);
/// Ein langes Protokoll auf zwei Kernen; danach stimmt etwas nicht.
const FRIST: Duration = Duration::from_secs(25 * 60);
/// So viele Aufträge warten höchstens, über alle Instanzen.
const SCHLANGE: usize = 4;
const AUFTRAEGE: Regel = Regel::neu(10, Duration::from_secs(60 * 60));

/// Eine Datei, weil es kein Text der Oberfläche ist: Das Modell antwortet in
/// der Sprache des Protokolls.
const ANWEISUNG: &str = include_str!("zusammenfassen_anweisung.txt");

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/zusammenfassung", get(an).post(beginnen))
        .route("/zusammenfassung/{id}", get(nachfragen).delete(abbrechen))
}

enum Stand {
    Laeuft(AbortHandle),
    Fertig(String),
    Gescheitert,
}

struct Auftrag {
    instanz: i32,
    person: Uuid,
    at: Instant,
    stand: Stand,
}

static AUFTRAG: LazyLock<Mutex<HashMap<Uuid, Auftrag>>> = LazyLock::new(Mutex::default);
/// Das Modell rechnet eines nach dem anderen.
static PLATZ: Semaphore = Semaphore::const_new(1);

fn auftraege() -> MutexGuard<'static, HashMap<Uuid, Auftrag>> {
    let mut alle = AUFTRAG.lock().unwrap_or_else(|v| v.into_inner());
    alle.retain(|_, a| a.at.elapsed() < GUELTIG + FRIST * SCHLANGE as u32);
    alle.retain(|_, a| matches!(a.stand, Stand::Laeuft(_)) || a.at.elapsed() < GUELTIG);
    alle
}

/// `GET /zusammenfassung` – gibt es das hier?
async fn an(State(state): State<AppState>, _user: AuthUser) -> Json<Value> {
    Json(json!({
        "an": !state.config.zusammenfassen_url.is_empty(),
        "hoechstens": HOECHSTENS_ZEICHEN,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bitte {
    conversation_id: Uuid,
    text: String,
}

/// `POST /zusammenfassung` – Auftrag anlegen; der Fortschritt kommt über `GET`.
async fn beginnen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(bitte): Json<Bitte>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let url = state.config.zusammenfassen_url.clone();
    if url.is_empty() {
        return Err(AppError::nicht_verfuegbar(
            "Zusammenfassen ist auf diesem Server nicht eingerichtet",
        ));
    }
    let text = bitte.text.trim().to_string();
    if text.is_empty() {
        return Err(AppError::bad_request("Da ist nichts zusammenzufassen"));
    }
    if text.chars().count() > HOECHSTENS_ZEICHEN {
        return Err(AppError::bad_request(
            "Dieses Protokoll ist zu lang zum Zusammenfassen",
        ));
    }
    if !ist_mitglied(&state.pool, bitte.conversation_id, user.id()).await? {
        return Err(AppError::not_found("Chat nicht gefunden"));
    }
    if chat_verschluesselt(&state.pool, bitte.conversation_id).await? {
        return Err(AppError::forbidden(
            "Dieser Chat ist verschlüsselt – der Server fasst hier nichts zusammen",
        ));
    }
    if !state
        .drossel
        .erlaubt(&format!("zusammenfassen:{}", user.id()), AUFTRAEGE)
    {
        return Err(AppError::too_many(
            "Zu viele Zusammenfassungen in kurzer Zeit",
        ));
    }

    let id = Uuid::new_v4();
    let mut alle = auftraege();
    let (instanz, person) = (state.instanz.id, user.id());
    // Eine Person, ein Auftrag: Der neue ersetzt den alten.
    alle.retain(|_, a| {
        let weg = a.instanz == instanz && a.person == person;
        if let (true, Stand::Laeuft(griff)) = (weg, &a.stand) {
            griff.abort();
        }
        !weg
    });
    let wartend = alle
        .values()
        .filter(|a| matches!(a.stand, Stand::Laeuft(_)))
        .count();
    if wartend >= SCHLANGE {
        return Err(AppError::too_many(
            "Gerade werden schon mehrere Protokolle zusammengefasst",
        ));
    }
    // Der Eintrag steht, bevor die Aufgabe ihn suchen kann: Das Schloss ist
    // noch zu.
    let griff = tokio::spawn(async move {
        let stand = match fragen(&url, &text).await {
            Ok(fertig) => Stand::Fertig(fertig),
            Err(fehler) => {
                // `fehler` nennt nur, was schiefging, nie den Text.
                tracing::warn!(%fehler, "Zusammenfassen gescheitert");
                Stand::Gescheitert
            }
        };
        if let Some(a) = auftraege().get_mut(&id) {
            a.at = Instant::now();
            a.stand = stand;
        }
    })
    .abort_handle();
    alle.insert(
        id,
        Auftrag {
            instanz,
            person,
            at: Instant::now(),
            stand: Stand::Laeuft(griff),
        },
    );
    Ok((StatusCode::ACCEPTED, Json(json!({ "id": id }))))
}

/// `GET /zusammenfassung/{id}` – nur für die Person, die gefragt hat.
async fn nachfragen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let alle = auftraege();
    let auftrag = alle
        .get(&id)
        .filter(|a| a.instanz == state.instanz.id && a.person == user.id())
        .ok_or_else(|| AppError::not_found("Zusammenfassung nicht gefunden"))?;
    Ok(Json(match &auftrag.stand {
        Stand::Laeuft(_) => json!({ "stand": "laeuft" }),
        Stand::Fertig(text) => json!({ "stand": "fertig", "text": text }),
        Stand::Gescheitert => json!({ "stand": "gescheitert" }),
    }))
}

/// `DELETE /zusammenfassung/{id}` – abbrechen oder nach dem Abholen vergessen.
async fn abbrechen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> StatusCode {
    let mut alle = auftraege();
    if alle
        .get(&id)
        .is_some_and(|a| a.instanz == state.instanz.id && a.person == user.id())
    {
        if let Some(Auftrag {
            stand: Stand::Laeuft(griff),
            ..
        }) = alle.remove(&id)
        {
            // Trennt die Verbindung; llama.cpp hört dann auf zu rechnen.
            griff.abort();
        }
    }
    StatusCode::NO_CONTENT
}

#[derive(Deserialize)]
struct Antwort {
    choices: Vec<Wahl>,
}
#[derive(Deserialize)]
struct Wahl {
    message: Nachricht,
}
#[derive(Deserialize)]
struct Nachricht {
    content: Option<String>,
}

async fn fragen(url: &str, text: &str) -> Result<String, String> {
    static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .timeout(FRIST)
            .build()
            .unwrap_or_default()
    });
    let _platz = PLATZ.acquire().await.map_err(|f| f.to_string())?;
    let antwort = HTTP
        .post(format!("{url}/v1/chat/completions"))
        .json(&json!({
            "messages": [
                { "role": "system", "content": ANWEISUNG },
                { "role": "user", "content": text },
            ],
            "temperature": 0.2,
            "top_p": 0.9,
            "max_tokens": 1200,
        }))
        .send()
        .await
        .map_err(|f| f.without_url().to_string())?;
    if !antwort.status().is_success() {
        return Err(format!("Dienst antwortet {}", antwort.status()));
    }
    let gelesen: Antwort = antwort
        .json()
        .await
        .map_err(|f| f.without_url().to_string())?;
    gelesen
        .choices
        .into_iter()
        .next()
        .and_then(|w| w.message.content)
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .ok_or_else(|| "leere Antwort".to_string())
}
