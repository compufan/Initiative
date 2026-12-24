//! Inhaltssuche in Ende-zu-Ende verschlüsselten Dateien – die Endpunkte für
//! die Geräte. Regeln, Aufträge und was der Server dabei sieht:
//! [`crate::services::inhalt::geraet`].
//!
//! GET  /inhalt/geraet/modelle             was es zu laden gibt (mit Grösse)
//! GET  /inhalt/geraet/stand?stufen=…      „12 von 40“
//! POST /inhalt/geraet/anspruch            der nächste Auftrag (oder `null`)
//! POST /inhalt/geraet/neu                eigene Dateien noch einmal erfassen
//! POST /inhalt/geraet/{w}/{stufe}/verlaengern
//! PUT  /inhalt/geraet/{w}/{stufe}/{n}     ein Stück: Blob und blinde Token
//! POST /inhalt/geraet/{w}/{stufe}/fertig  -> { fehlend: [n, …] }
//! POST /inhalt/geraet/{w}/{stufe}/freigeben
//! GET  /inhalt/geraet/nachtrag            Token für neue Orte …
//! POST /inhalt/geraet/nachtrag            … nachreichen
//!
//! Für das suchende Gerät – der Server erfährt dabei nicht, was gesucht wird:
//! GET  /inhalt/geheim?cursor=…            alle Dateien, die es öffnen darf,
//!                                         mit dem Stand ihrer Stücke
//! POST /inhalt/geheim/blobs               die undurchsichtigen Stücke dazu
//! POST /inhalt/anfrage-vektor             NUR der Suchtext → Vektoren (wenn
//!                                         das Gerät das Modell nicht hat)

use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::{AktuelleSitzung, AuthUser};
use crate::error::{AppError, AppResult};
use crate::modules::dateisuche::{geheime_dateien, DateiTreffer};
use crate::modules::uebersetzen::sprache_zu_text;
use crate::services::inhalt::{self, geraet as dienst, STUFE_BILD, STUFE_TEXT};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/inhalt/geraet/modelle", get(modelle))
        .route("/inhalt/geraet/stand", get(stand))
        .route("/inhalt/geraet/anspruch", post(anspruch))
        .route("/inhalt/geraet/neu", post(neu))
        .route(
            "/inhalt/geraet/nachtrag",
            get(nachtrag_holen).post(nachtrag_ablegen),
        )
        .route(
            "/inhalt/geraet/{wurzel}/{stufe}/verlaengern",
            post(verlaengern),
        )
        .route("/inhalt/geraet/{wurzel}/{stufe}/fertig", post(fertig))
        .route("/inhalt/geraet/{wurzel}/{stufe}/freigeben", post(freigeben))
        .route("/inhalt/geraet/{wurzel}/{stufe}/{stueck}", put(stueck))
        .route("/inhalt/geheim", get(geheim))
        .route("/inhalt/geheim/blobs", post(blobs))
        .route("/inhalt/anfrage-vektor", post(anfrage_vektor))
}

/// Das Gerät ist die Sitzung – Tokens von vor der Geräteliste kennen keine.
fn sitzung(ich: AktuelleSitzung) -> AppResult<Uuid> {
    ich.sitzung.ok_or_else(|| {
        AppError::conflict("Melde dich auf diesem Gerät einmal neu an, dann geht es weiter.")
    })
}

fn stufen_lesen(stufen: &[String]) -> AppResult<()> {
    for s in stufen {
        dienst::stufe_pruefen(s)?;
    }
    Ok(())
}

async fn modelle(_user: AuthUser) -> Json<Value> {
    let pakete: Vec<Value> = if sprache_zu_text::an() {
        sprache_zu_text::suchmodelle()
            .iter()
            .map(|p| {
                json!({
                    "id": p.id, "name": p.name, "lizenz": p.lizenz, "dateien": p.dateien,
                    "groesse": p.dateien.iter().map(|d| d.groesse).sum::<u64>(),
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    Json(json!({ "pakete": pakete }))
}

#[derive(Debug, Deserialize)]
struct StandFrage {
    stufen: String,
}

async fn stand(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
    Query(frage): Query<StandFrage>,
) -> AppResult<Json<dienst::GeraeteStand>> {
    let stufen: Vec<String> = frage.stufen.split(',').map(str::to_string).collect();
    stufen_lesen(&stufen)?;
    Ok(Json(
        dienst::stand(&state, ich.user, sitzung(ich)?, &stufen).await?,
    ))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AnspruchFrage {
    /// Was dieses Gerät kann (`ton` nur mit einem Sprachmodell).
    stufen: Vec<String>,
    #[serde(default)]
    ausser: Vec<Uuid>,
}

async fn anspruch(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
    Json(frage): Json<AnspruchFrage>,
) -> AppResult<Json<Option<dienst::Auftrag>>> {
    stufen_lesen(&frage.stufen)?;
    if frage.ausser.len() > 1000 {
        return Err(AppError::bad_request("Zu viele Ausnahmen"));
    }
    Ok(Json(
        dienst::beanspruchen(
            &state,
            ich.user,
            sitzung(ich)?,
            &frage.stufen,
            &frage.ausser,
        )
        .await?,
    ))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Neu {
    stufen: Vec<String>,
}

/// Alles Eigene noch einmal erfassen – etwa nachdem ein Suchmodell dazukam.
async fn neu(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<Neu>,
) -> AppResult<StatusCode> {
    stufen_lesen(&eingabe.stufen)?;
    dienst::neu(&state.pool, user.id(), &eingabe.stufen).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn verlaengern(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
    Path((wurzel, stufe)): Path<(Uuid, String)>,
) -> AppResult<StatusCode> {
    let stufe = dienst::stufe_pruefen(&stufe)?;
    dienst::verlaengern(&state.pool, wurzel, stufe, ich.user, sitzung(ich)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn stueck(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
    Path((wurzel, stufe, nr)): Path<(Uuid, String, i32)>,
    Json(eingabe): Json<dienst::StueckEingabe>,
) -> AppResult<StatusCode> {
    let stufe = dienst::stufe_pruefen(&stufe)?;
    dienst::stueck_ablegen(
        &state.pool,
        wurzel,
        stufe,
        nr,
        ich.user,
        sitzung(ich)?,
        &eingabe,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Fertig {
    gesamt: i32,
    #[serde(default)]
    ohne: Vec<String>,
    /// Das Gerät kann die Datei nicht lesen (unbekanntes Format, zu gross).
    #[serde(default)]
    nicht_lesbar: bool,
}

async fn fertig(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
    Path((wurzel, stufe)): Path<(Uuid, String)>,
    Json(eingabe): Json<Fertig>,
) -> AppResult<Json<Value>> {
    let stufe = dienst::stufe_pruefen(&stufe)?;
    stufen_lesen(&eingabe.ohne)?;
    let fehlend = dienst::fertig(
        &state.pool,
        wurzel,
        stufe,
        ich.user,
        sitzung(ich)?,
        eingabe.gesamt,
        &eingabe.ohne,
        eingabe.nicht_lesbar.then_some("nicht_lesbar"),
    )
    .await?;
    Ok(Json(json!({ "fehlend": fehlend })))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Freigeben {
    #[serde(default)]
    spaeter: bool,
}

async fn freigeben(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
    Path((wurzel, stufe)): Path<(Uuid, String)>,
    Json(eingabe): Json<Freigeben>,
) -> AppResult<StatusCode> {
    let stufe = dienst::stufe_pruefen(&stufe)?;
    dienst::freigeben(
        &state.pool,
        wurzel,
        stufe,
        ich.user,
        sitzung(ich)?,
        eingabe.spaeter,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn nachtrag_holen(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Vec<dienst::Nachtrag>>> {
    Ok(Json(dienst::nachtraege(&state.pool, user.id()).await?))
}

async fn nachtrag_ablegen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<Vec<dienst::NachtragEingabe>>,
) -> AppResult<StatusCode> {
    if eingabe.len() > 50 {
        return Err(AppError::bad_request("Zu viele auf einmal"));
    }
    for e in &eingabe {
        dienst::stufe_pruefen(&e.stufe)?;
        dienst::nachtragen(&state.pool, user.id(), e).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Für das suchende Gerät ---------- */

#[derive(Debug, Deserialize)]
struct GeheimFrage {
    cursor: Option<String>,
}

#[derive(Debug, Serialize)]
struct GeheimeDatei {
    #[serde(flatten)]
    treffer: DateiTreffer,
    /// Ändert sich, sobald sich ein Stück ändert – dann holt das Gerät neu.
    stand: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct GeheimSeite {
    items: Vec<GeheimeDatei>,
    next_cursor: Option<String>,
}

async fn geheim(
    State(state): State<AppState>,
    user: AuthUser,
    Query(frage): Query<GeheimFrage>,
) -> AppResult<Json<GeheimSeite>> {
    let seite = geheime_dateien(&state, user.id(), None, frage.cursor).await?;
    let wurzeln: Vec<Uuid> = seite.items.iter().map(|t| t.wurzel_id).collect();
    let mut fassungen = dienst::fassungen(&state.pool, &wurzeln).await?;
    Ok(Json(GeheimSeite {
        items: seite
            .items
            .into_iter()
            .filter_map(|treffer| {
                let stand = fassungen.remove(&treffer.wurzel_id)?;
                Some(GeheimeDatei { treffer, stand })
            })
            .collect(),
        next_cursor: seite.next_cursor,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct BlobsFrage {
    wurzeln: Vec<Uuid>,
}

/// Nur für Dateien, die die Person jetzt öffnen darf – jedes Mal neu geprüft.
async fn blobs(
    State(state): State<AppState>,
    user: AuthUser,
    Json(frage): Json<BlobsFrage>,
) -> AppResult<Json<Vec<dienst::Blob>>> {
    if frage.wurzeln.len() > dienst::BLOBS_JE_ABRUF {
        return Err(AppError::bad_request("Zu viele Dateien auf einmal"));
    }
    let seite = geheime_dateien(&state, user.id(), Some(frage.wurzeln), None).await?;
    let erlaubt: Vec<Uuid> = seite.items.iter().map(|t| t.wurzel_id).collect();
    Ok(Json(dienst::blobs(&state.pool, &erlaubt).await?))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct VektorFrage {
    /// Nur der Suchbegriff – nie etwas aus einer Datei.
    text: String,
    /// `text` und/oder `bild`.
    stufen: Vec<String>,
}

#[derive(Debug, Serialize)]
struct Vektor {
    modell: String,
    werte: Vec<f32>,
}

/// Den Suchtext in Vektoren verwandeln, für Geräte ohne das Modell. `null`,
/// wenn der Inhaltsdienst fehlt oder gerade nicht antwortet.
async fn anfrage_vektor(
    State(state): State<AppState>,
    _user: AuthUser,
    Json(frage): Json<VektorFrage>,
) -> AppResult<Json<Value>> {
    let text = frage.text.trim().to_string();
    if text.is_empty() || text.chars().count() > 300 {
        return Err(AppError::bad_request("Suchbegriff fehlt oder ist zu lang"));
    }
    let url = state.config.inhalt_url.as_str();
    let holen = |stufe: &'static str| {
        let texte = [text.clone()];
        let gewollt = frage.stufen.iter().any(|s| s == stufe) && !url.is_empty();
        async move {
            if !gewollt {
                return None;
            }
            let e = tokio::time::timeout(
                Duration::from_secs(8),
                inhalt::einbetten(url, stufe, &texte),
            )
            .await
            .ok()?
            .ok()?;
            Some(Vektor {
                werte: e.vektoren.into_iter().next()?,
                modell: e.modell,
            })
        }
    };
    let (text, bild) = tokio::join!(holen(STUFE_TEXT), holen(STUFE_BILD));
    Ok(Json(json!({ "text": text, "bild": bild })))
}
