//! Nachrichten übersetzen – zwei Wege.
//!
//! 1. **Auf dem Gerät** (Vorgabe): Der Browser übersetzt selbst mit Mozillas
//!    Bergamot. Dieser Server liefert dafür nur die Sprachmodelle aus
//!    ([`geraet`]); der Text verlässt das Gerät nicht.
//! 2. **Auf dem eigenen Server**, nur für Sprachen, die das Gerät nicht kann
//!    (etwa Irisch): `UEBERSETZEN_URL` zeigt auf den kleinen Dienst
//!    `uebersetzer` (`deploy/uebersetzer/`, Argos-Modelle über CTranslate2),
//!    der nur die gerade gebrauchten Sprachpaare im Speicher hält.
//!
//! Welcher Weg, entscheidet das Gerät: Es kennt seine installierten Pakete.
//! `GET /uebersetzen/sprachen` meldet ihm, ob es den Geräte-Weg gibt und
//! welche Sprachen der Server kann.
//!
//! # Warum nur selbst betrieben
//!
//! Ein Übersetzungsdienst sieht den ganzen Text. Bei einem fremden Anbieter
//! hiesse das: private Nachrichten verlassen den Server. Deshalb gibt es
//! keine Vorgabe auf einen öffentlichen Dienst – `UEBERSETZEN_URL` zeigt auf
//! den Übersetzer im eigenen Docker-Netz, oder sie ist leer und der
//! Server-Weg aus (siehe `deploy/vps/docker-compose.yml`).
//!
//! # Was geprüft wird
//!
//! Übersetzt wird nur, was die Person gerade sehen darf: Mitglied, nach der
//! eigenen Verlaufsgrenze, nicht selbst geleert, nicht für sich ausgeblendet,
//! nicht gelöscht, nicht abgelaufen (Selbstlöschen), kein Einmal-Ansehen.
//! Sonst wäre die Übersetzung ein Umweg an genau diesen Regeln vorbei.
//!
//! # Zwischenspeicher
//!
//! Nur im Arbeitsspeicher, höchstens [`GUELTIG`] lang und [`MAX_EINTRAEGE`]
//! Einträge. Der Schlüssel enthält den Hash des Textes: Eine bearbeitete
//! Nachricht wird neu übersetzt, statt die alte Fassung zu zeigen. Nach einem
//! Neustart ist alles weg – es gibt nichts, was gelöscht werden müsste.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::extract::{Path, Query, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::password::sha256_hex;
use crate::auth::AuthUser;
use crate::drossel::Regel;
use crate::error::{AppError, AppResult};
use crate::services::messages::formatierung::ohne_formatierung;
use crate::state::AppState;

pub mod geraet;
pub mod sprache_zu_text;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/uebersetzen/sprachen", get(sprachen))
        .route("/uebersetzen/geraet/katalog", get(geraet::katalog_abrufen))
        .route(
            "/uebersetzen/geraet/datei/{sha256}",
            get(geraet::datei_abrufen),
        )
        .route(
            "/sprache-zu-text/katalog",
            get(sprache_zu_text::katalog_abrufen),
        )
        .route(
            "/sprache-zu-text/datei/{sha256}",
            get(sprache_zu_text::datei_abrufen),
        )
        .route("/messages/{id}/uebersetzen", post(uebersetzen))
}

/// Wie lange eine Übersetzung im Zwischenspeicher bleibt.
pub const GUELTIG: Duration = Duration::from_secs(24 * 3600);
/// Wie viele Übersetzungen der Zwischenspeicher hält.
const MAX_EINTRAEGE: usize = 2000;
/// Wie lange die Sprachliste gilt, bevor sie neu geholt wird.
const SPRACHEN_GUELTIG: Duration = Duration::from_secs(3600);
/// Wie lange der Dienst höchstens rechnen darf. Lange Texte brauchen auf
/// einer kleinen CPU einige Sekunden; länger als das wartet niemand.
const WARTEZEIT: Duration = Duration::from_secs(20);
/// Längster Text, der übersetzt wird (Zeichen). Ein Roman legt den Dienst für
/// alle anderen lahm – die Grenze für Nachrichten liegt ohnehin bei 8000.
pub const MAX_ZEICHEN: usize = 5000;
/// Je Konto: 30 neue Übersetzungen, aufgefüllt in zehn Minuten. Treffer aus
/// dem Zwischenspeicher zählen nicht – sie kosten den Dienst nichts.
const BREMSE: Regel = Regel::neu(30, Duration::from_secs(600));

/// Welche Nachrichtenarten einen übersetzbaren Text tragen (bei Medien die
/// Bildunterschrift) – dieselben, die sich bearbeiten lassen.
const UEBERSETZBAR: &[&str] = &["text", "image", "video", "file", "audio"];

const NICHT_EINGERICHTET: &str = "Übersetzen ist auf diesem Server nicht eingerichtet.";
const NICHT_ERREICHBAR: &str =
    "Der Übersetzungsdienst ist gerade nicht erreichbar. Versuch es später noch einmal.";

/* ---------- Sprachliste ---------- */

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sprache {
    pub code: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
struct SprachenAntwort {
    /// Ob der Server überhaupt einen Dienst eingetragen hat.
    an: bool,
    /// Ob Geräte Sprachmodelle über diesen Server bekommen (Geräte-Weg).
    geraet: bool,
    /// Leer, solange der Dienst (noch) nicht antwortet – etwa beim ersten
    /// Start, während er seine Modelle lädt.
    sprachen: Vec<Sprache>,
}

async fn sprachen(
    State(state): State<AppState>,
    _user: AuthUser,
) -> AppResult<Json<SprachenAntwort>> {
    let url = &state.config.uebersetzen_url;
    if url.is_empty() {
        return Ok(Json(SprachenAntwort {
            an: false,
            geraet: geraet::an(),
            sprachen: Vec::new(),
        }));
    }
    if let Some(liste) = sprachen_aus_speicher(url) {
        return Ok(Json(SprachenAntwort {
            an: true,
            geraet: geraet::an(),
            sprachen: liste,
        }));
    }
    // Ein Fehler wird nicht gespeichert: Der Dienst startet langsam, und die
    // nächste Anfrage soll es gleich wieder versuchen dürfen.
    let liste = match sprachen_holen(&state).await {
        Ok(liste) => {
            sprachen_merken(url, liste.clone());
            liste
        }
        Err(fehler) => {
            tracing::warn!(%fehler, "Übersetzen: Sprachliste nicht abrufbar");
            Vec::new()
        }
    };
    Ok(Json(SprachenAntwort {
        an: true,
        geraet: geraet::an(),
        sprachen: liste,
    }))
}

/// Die Sprachliste des Dienstes, aus dem Speicher oder frisch. `None`, wenn
/// er nicht antwortet – dann entscheidet der Dienst selbst (400 oder 503).
async fn server_sprachen(state: &AppState) -> Option<Vec<Sprache>> {
    let url = &state.config.uebersetzen_url;
    if let Some(liste) = sprachen_aus_speicher(url) {
        return Some(liste);
    }
    let liste = sprachen_holen(state).await.ok()?;
    sprachen_merken(url, liste.clone());
    Some(liste)
}

async fn sprachen_holen(state: &AppState) -> Result<Vec<Sprache>, reqwest::Error> {
    let antwort = client(state)?
        .get(format!("{}/languages", state.config.uebersetzen_url))
        .timeout(Duration::from_secs(5))
        .send()
        .await?
        .error_for_status()?;
    let mut liste: Vec<Sprache> = antwort.json().await?;
    liste.sort_by(|a, b| a.code.cmp(&b.code));
    Ok(liste)
}

type SprachSpeicher = Mutex<Option<(String, Instant, Vec<Sprache>)>>;

fn sprach_speicher() -> &'static SprachSpeicher {
    static SPEICHER: OnceLock<SprachSpeicher> = OnceLock::new();
    SPEICHER.get_or_init(|| Mutex::new(None))
}

fn sprachen_aus_speicher(url: &str) -> Option<Vec<Sprache>> {
    let fach = sprach_speicher().lock().ok()?;
    let (fuer, zeit, liste) = fach.as_ref()?;
    (fuer == url && zeit.elapsed() < SPRACHEN_GUELTIG).then(|| liste.clone())
}

fn sprachen_merken(url: &str, liste: Vec<Sprache>) {
    if let Ok(mut fach) = sprach_speicher().lock() {
        *fach = Some((url.to_string(), Instant::now(), liste));
    }
}

/* ---------- Übersetzen ---------- */

#[derive(Debug, Deserialize)]
struct ZielAnfrage {
    ziel: String,
    /// Die Ausgangssprache, wenn das Gerät sie erkannt hat. Der Dienst
    /// erkennt selbst nicht jede Sprache (Irisch etwa nicht) – das Gerät
    /// kennt sie aus seiner eigenen Erkennung.
    #[serde(default)]
    quelle: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Uebersetzung {
    pub text: String,
    /// Die erkannte Ausgangssprache, soweit der Dienst sie nennt.
    pub quelle: Option<String>,
    pub ziel: String,
}

/// Sprachcodes wie `de`, `pt-BR` oder `zh-Hans` – alles andere ist kein Code
/// und wird nicht erst an den Dienst geschickt.
pub fn ziel_gueltig(ziel: &str) -> bool {
    let mut teile = ziel.split('-');
    let haupt = teile.next().unwrap_or("");
    let haupt_ok = (2..=3).contains(&haupt.len()) && haupt.bytes().all(|b| b.is_ascii_lowercase());
    let rest: Vec<&str> = teile.collect();
    haupt_ok
        && rest.len() <= 1
        && rest
            .iter()
            .all(|t| (2..=4).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_alphanumeric()))
}

#[derive(sqlx::FromRow)]
struct Sichtbar {
    r#type: String,
    body: Option<String>,
    metadata: Value,
}

async fn uebersetzen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Query(anfrage): Query<ZielAnfrage>,
) -> AppResult<Json<Uebersetzung>> {
    if state.config.uebersetzen_url.is_empty() {
        return Err(AppError::nicht_verfuegbar(NICHT_EINGERICHTET));
    }
    let ziel = anfrage.ziel.trim().to_string();
    if !ziel_gueltig(&ziel) {
        return Err(AppError::bad_request("Unbekannte Zielsprache."));
    }
    let quelle = match anfrage.quelle.as_deref().map(str::trim) {
        None | Some("") | Some("auto") => None,
        Some(code) if ziel_gueltig(code) => Some(code.to_string()),
        Some(_) => return Err(AppError::bad_request("Unbekannte Ausgangssprache.")),
    };

    /*
     * Alle Sichtregeln in EINER Abfrage – dieselben Bedingungen wie die
     * Nachrichtenliste. Eine Nachricht, die hier nicht herauskommt, gibt es
     * für diese Person nicht (404, nicht 403: auch ihre Existenz verrät
     * nichts).
     */
    let zeile: Option<Sichtbar> = sqlx::query_as(
        "select m.type, m.body, m.metadata
           from messages m
           join conversation_members cm
             on cm.conversation_id = m.conversation_id and cm.user_id = $2
          where m.id = $1
            and m.deleted_at is null
            and (m.expires_at is null or m.expires_at > now())
            and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
            and (cm.cleared_until is null or m.created_at > cm.cleared_until)
            and not exists (
              select 1 from message_hidden h where h.message_id = m.id and h.user_id = $2
            )",
    )
    .bind(id)
    .bind(user.id())
    .fetch_optional(&state.pool)
    .await?;
    let Some(zeile) = zeile else {
        return Err(AppError::not_found("Nachricht nicht gefunden"));
    };
    if crate::services::messages::ist_einmal(&zeile.metadata)
        || !UEBERSETZBAR.contains(&zeile.r#type.as_str())
    {
        return Err(AppError::bad_request(
            "Diese Nachricht lässt sich nicht übersetzen.",
        ));
    }
    // Ohne Formatierungsmarken: Der Dienst verschiebt Sternchen und
    // Unterstriche beliebig, und ein Spoiler bleibt so auch in der
    // Übersetzung verdeckt.
    let text = ohne_formatierung(zeile.body.as_deref().unwrap_or("").trim());
    if text.trim().is_empty() {
        return Err(AppError::bad_request(
            "Hier gibt es keinen Text zu übersetzen.",
        ));
    }
    if text.chars().count() > MAX_ZEICHEN {
        return Err(AppError::bad_request(format!(
            "Zu lang zum Übersetzen (höchstens {MAX_ZEICHEN} Zeichen)."
        )));
    }

    // Der Server-Weg ist nur für Sprachen da, die der Dienst anbietet. Was er
    // nicht kann, wird gar nicht erst geschickt – und eine Ausgangssprache
    // ausserhalb seiner Liste bekäme er ohnehin nicht übersetzt.
    if let Some(liste) = server_sprachen(&state).await {
        let kann = |code: &str| liste.iter().any(|s| s.code == code);
        if !kann(&ziel) || quelle.as_deref().is_some_and(|q| !kann(q)) {
            return Err(AppError::bad_request(
                "Diese Sprache übersetzt der Server nicht.",
            ));
        }
    }

    let schluessel = format!(
        "{id}:{}>{ziel}:{}",
        quelle.as_deref().unwrap_or("auto"),
        sha256_hex(&text)
    );
    if let Some(fertig) = aus_speicher(&schluessel) {
        return Ok(Json(fertig));
    }
    if !state
        .drossel
        .erlaubt(&format!("uebersetzen:{}", user.id()), BREMSE)
    {
        return Err(AppError::too_many(
            "Zu viele Übersetzungen in kurzer Zeit. Warte einen Moment.",
        ));
    }
    let fertig = beim_dienst_uebersetzen(&state, &text, quelle.as_deref(), &ziel).await?;
    merken(schluessel, fertig.clone());
    Ok(Json(fertig))
}

fn client(state: &AppState) -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .timeout(WARTEZEIT)
        .user_agent(format!("Initiative/{} (Übersetzen)", state.config.git_sha))
        .build()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DienstAntwort {
    translated_text: String,
    #[serde(default)]
    detected_language: Option<Erkannt>,
}

#[derive(Debug, Deserialize)]
struct Erkannt {
    language: String,
}

/// Eine Anfrage an den Übersetzer (Schnittstelle wie LibreTranslate):
/// Ohne bekannte Ausgangssprache `source: auto` – dann erkennt der Dienst
/// sie und nennt sie in der Antwort.
async fn beim_dienst_uebersetzen(
    state: &AppState,
    text: &str,
    quelle: Option<&str>,
    ziel: &str,
) -> AppResult<Uebersetzung> {
    let client = client(state).map_err(|_| AppError::internal("Übersetzen nicht bereit"))?;
    let antwort = client
        .post(format!("{}/translate", state.config.uebersetzen_url))
        .json(&json!({
            "q": text,
            "source": quelle.unwrap_or("auto"),
            "target": ziel,
            "format": "text",
        }))
        .send()
        .await
        .map_err(|fehler| {
            tracing::warn!(%fehler, "Übersetzen: Dienst nicht erreichbar");
            AppError::nicht_verfuegbar(NICHT_ERREICHBAR)
        })?;
    let status = antwort.status();
    if status == reqwest::StatusCode::BAD_REQUEST {
        // Der Übersetzer sagt 400, wenn er ein Sprachpaar nicht anbietet
        // oder die Ausgangssprache nicht erkennt.
        return Err(AppError::bad_request(
            "In diese Sprache kann der Server nicht übersetzen.",
        ));
    }
    if !status.is_success() {
        tracing::warn!(%status, "Übersetzen: Dienst lehnt ab");
        return Err(AppError::nicht_verfuegbar(NICHT_ERREICHBAR));
    }
    let gelesen: DienstAntwort = antwort.json().await.map_err(|fehler| {
        tracing::warn!(%fehler, "Übersetzen: unverständliche Antwort");
        AppError::upstream("Der Übersetzungsdienst antwortet unverständlich.")
    })?;
    Ok(Uebersetzung {
        text: gelesen.translated_text,
        quelle: gelesen
            .detected_language
            .map(|e| e.language)
            .or_else(|| quelle.map(str::to_string)),
        ziel: ziel.to_string(),
    })
}

/* ---------- Zwischenspeicher ---------- */

type Speicher = Mutex<HashMap<String, (Instant, Uebersetzung)>>;

fn speicher() -> &'static Speicher {
    static SPEICHER: OnceLock<Speicher> = OnceLock::new();
    SPEICHER.get_or_init(|| Mutex::new(HashMap::new()))
}

fn aus_speicher(schluessel: &str) -> Option<Uebersetzung> {
    let karte = speicher().lock().ok()?;
    let (zeit, fertig) = karte.get(schluessel)?;
    (zeit.elapsed() < GUELTIG).then(|| fertig.clone())
}

fn merken(schluessel: String, fertig: Uebersetzung) {
    let Ok(mut karte) = speicher().lock() else {
        return;
    };
    if karte.len() >= MAX_EINTRAEGE {
        // Erst das Abgelaufene, dann die älteste Hälfte: Der Speicher darf
        // nie über die Grenze wachsen, soll aber nicht bei jedem Einfügen
        // komplett leer laufen.
        karte.retain(|_, (zeit, _)| zeit.elapsed() < GUELTIG);
        if karte.len() >= MAX_EINTRAEGE {
            let mut zeiten: Vec<Instant> = karte.values().map(|(zeit, _)| *zeit).collect();
            zeiten.sort_unstable();
            let grenze = zeiten[zeiten.len() / 2];
            karte.retain(|_, (zeit, _)| *zeit > grenze);
        }
    }
    karte.insert(schluessel, (Instant::now(), fertig));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zielcodes() {
        for gut in ["de", "en", "pt-BR", "zh-Hans", "zt", "kab"] {
            assert!(ziel_gueltig(gut), "{gut}");
        }
        for schlecht in ["", "D", "DE", "deutsch", "de-", "de-BR-x", "../x", "de?x=1"] {
            assert!(!ziel_gueltig(schlecht), "{schlecht}");
        }
    }

    #[test]
    fn speicher_bleibt_unter_der_grenze() {
        for i in 0..(MAX_EINTRAEGE + 50) {
            merken(
                format!("grenze-test:{i}"),
                Uebersetzung {
                    text: String::new(),
                    quelle: None,
                    ziel: "de".into(),
                },
            );
        }
        assert!(speicher().lock().unwrap().len() <= MAX_EINTRAEGE);
    }
}
