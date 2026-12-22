//! Übersetzen auf dem Gerät: Der Server liefert nur die Sprachmodelle aus.
//!
//! # Was hier passiert – und was nicht
//!
//! Übersetzt wird im Browser (Mozillas Bergamot als WebAssembly in einem Web
//! Worker, siehe `apps/web/src/lib/uebersetzen/`). Der Text verlässt das
//! Gerät auf diesem Weg nicht; der Server sieht nur, WELCHES Sprachpaket ein
//! Konto herunterlädt, nie eine Nachricht.
//!
//! # Warum die Modelle über unseren Server laufen
//!
//! Würde der Browser direkt bei Mozillas CDN laden, sähe ein Dritter die
//! Adresse jedes Mitglieds samt Sprachwahl. So fragt nur der Server einmal je
//! Datei bei Mozilla an und hält sie danach auf der eigenen Platte
//! (`UEBERSETZEN_GERAET_DIR`). Geladen wird erst, wenn jemand ein Paket
//! haben will: Die vollständige Sammlung wären rund 3,4 GB.
//!
//! # Warum ein fester Katalog
//!
//! `geraet_katalog.json` (erzeugt von `apps/web/scripts/bergamot-katalog.mjs`)
//! nennt jede Datei mit Grösse und sha256. Der Server liefert nur, was dort
//! steht, und nur, wenn die Prüfsumme stimmt – ein Austausch auf Mozillas
//! Seite kommt so nie unbemerkt bei den Geräten an.
//!
//! # Einstellungen ohne `Config`
//!
//! Die drei Schalter (`UEBERSETZEN_GERAET`, `UEBERSETZEN_GERAET_DIR`,
//! `UEBERSETZEN_GERAET_QUELLE`) werden hier aus der Umgebung gelesen. WARUM:
//! Sie betreffen nur dieses Modul, haben brauchbare Vorgaben und sollen sich
//! im Test je Lauf umstellen lassen, ohne die gemeinsame `Config` zu ändern.

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::header;
use axum::response::Response;
use axum::Json;
use dashmap::DashMap;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::auth::AuthUser;
use crate::drossel::Regel;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Ein Sprachpaket sind 3–4 Dateien je Richtung, also bis zu 8 je Sprache.
/// 120 Dateien je Stunde reichen für ein Dutzend Sprachen auf einmal und
/// halten trotzdem jemanden auf, der den Server als freies CDN benutzt.
const BREMSE: Regel = Regel::neu(120, Duration::from_secs(3600));
/// Eine Datei bei Mozilla holen darf höchstens so lange dauern.
const LADEZEIT: Duration = Duration::from_secs(300);

static KATALOG_JSON: &str = include_str!("geraet_katalog.json");

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Datei {
    /// `model`, `lex`, `vocab`, `srcvocab` oder `trgvocab`.
    pub typ: String,
    pub name: String,
    pub groesse: u64,
    pub sha256: String,
    /// Pfad unter der Basis-Adresse – geht nicht an die Geräte.
    #[serde(skip_serializing)]
    pub pfad: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Paar {
    pub von: String,
    pub nach: String,
    pub fassung: String,
    pub dateien: Vec<Datei>,
}

#[derive(Debug, Deserialize)]
pub struct Katalog {
    pub stand: String,
    pub basis: String,
    pub paare: Vec<Paar>,
}

/// Der eingebaute Katalog. Ein kaputter Katalog ist ein Baufehler – der
/// Unit-Test `katalog_ist_lesbar` fängt ihn, bevor er ausgeliefert wird.
pub fn katalog() -> &'static Katalog {
    static KATALOG: OnceLock<Katalog> = OnceLock::new();
    KATALOG.get_or_init(|| serde_json::from_str(KATALOG_JSON).expect("geraet_katalog.json"))
}

/// Ob Geräte Modelle über diesen Server bekommen (Vorgabe: ja).
pub fn an() -> bool {
    !matches!(
        std::env::var("UEBERSETZEN_GERAET")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "aus" | "false" | "0" | "nein" | "off"
    )
}

/// Wohin geladene Modelle kommen. Vorgabe neben den Uploads, aber in einem
/// eigenen Ordner mit Punkt – wie die Upload-Teile (`.teile`), damit keine
/// Aufräumroutine der Medien ihn für verwaist hält.
pub(super) fn ablage() -> PathBuf {
    if let Ok(ordner) = std::env::var("UEBERSETZEN_GERAET_DIR") {
        if !ordner.trim().is_empty() {
            return PathBuf::from(ordner.trim());
        }
    }
    let basis = std::env::var("LOCAL_STORAGE_DIR").unwrap_or_else(|_| "./.data/uploads".into());
    PathBuf::from(basis).join(".uebersetzen-geraet")
}

/// Woher fehlende Dateien kommen – im Test ein nachgeahmter Server.
fn quelle() -> String {
    std::env::var("UEBERSETZEN_GERAET_QUELLE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| katalog().basis.clone())
}

fn datei_suchen(sha256: &str) -> Option<&'static Datei> {
    katalog()
        .paare
        .iter()
        .flat_map(|paar| paar.dateien.iter())
        .find(|datei| datei.sha256 == sha256)
}

/* ---------- Katalog für die Geräte ---------- */

#[derive(Debug, Serialize)]
pub struct Paket {
    von: String,
    nach: String,
    fassung: String,
    groesse: u64,
    dateien: Vec<Datei>,
}

#[derive(Debug, Serialize)]
pub struct KatalogAntwort {
    an: bool,
    stand: String,
    pakete: Vec<Paket>,
}

pub async fn katalog_abrufen(_user: AuthUser) -> Json<KatalogAntwort> {
    if !an() {
        return Json(KatalogAntwort {
            an: false,
            stand: String::new(),
            pakete: Vec::new(),
        });
    }
    let k = katalog();
    Json(KatalogAntwort {
        an: true,
        stand: k.stand.clone(),
        pakete: k
            .paare
            .iter()
            .map(|paar| Paket {
                von: paar.von.clone(),
                nach: paar.nach.clone(),
                fassung: paar.fassung.clone(),
                groesse: paar.dateien.iter().map(|d| d.groesse).sum(),
                dateien: paar.dateien.clone(),
            })
            .collect(),
    })
}

/* ---------- Eine Modelldatei ausliefern ---------- */

/// Je Datei ein Schloss: Fragen zwei Geräte gleichzeitig nach demselben
/// Modell, lädt der Server es trotzdem nur einmal bei Mozilla.
pub(super) fn schloss(sha256: &str) -> Arc<tokio::sync::Mutex<()>> {
    static SCHLOESSER: OnceLock<DashMap<String, Arc<tokio::sync::Mutex<()>>>> = OnceLock::new();
    SCHLOESSER
        .get_or_init(DashMap::new)
        .entry(sha256.to_string())
        .or_default()
        .clone()
}

pub async fn datei_abrufen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(sha256): Path<String>,
) -> AppResult<Response> {
    if !an() {
        return Err(AppError::nicht_verfuegbar(
            "Übersetzen auf dem Gerät ist auf diesem Server aus.",
        ));
    }
    let Some(datei) = datei_suchen(&sha256) else {
        return Err(AppError::not_found("Unbekannte Modelldatei"));
    };
    if !state
        .drossel
        .erlaubt(&format!("uebersetzen-geraet:{}", user.id()), BREMSE)
    {
        return Err(AppError::too_many(
            "Zu viele Sprachpakete in kurzer Zeit. Versuch es in einer Stunde noch einmal.",
        ));
    }

    let pfad = ablage().join(&datei.sha256);
    if !passt(&pfad, datei).await {
        let schloss = schloss(&datei.sha256);
        let _gesperrt = schloss.lock().await;
        // Nach dem Warten noch einmal schauen: Meist hat das andere Gerät
        // die Datei inzwischen geholt.
        if !passt(&pfad, datei).await {
            let adresse = format!("{}/{}", quelle().trim_end_matches('/'), datei.pfad);
            holen(&state, datei, &adresse, &pfad).await?;
        }
    }

    let leser = tokio::fs::File::open(&pfad)
        .await
        .map_err(|_| AppError::internal("Modelldatei nicht lesbar"))?;
    Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, datei.groesse)
        // Der Name ist die Prüfsumme: Unter dieser Adresse ändert sich nie
        // etwas, das Gerät darf die Antwort für immer behalten.
        .header(
            header::CACHE_CONTROL,
            "private, max-age=31536000, immutable",
        )
        .body(Body::from_stream(tokio_util::io::ReaderStream::new(leser)))
        .map_err(|_| AppError::internal("Antwort nicht baubar"))
}

/// Liegt die Datei schon vollständig da? Die Grösse genügt hier: Unter dem
/// endgültigen Namen landet nur, was beim Holen die Prüfsumme bestanden hat.
pub(super) async fn passt(pfad: &std::path::Path, datei: &Datei) -> bool {
    tokio::fs::metadata(pfad)
        .await
        .map(|m| m.len() == datei.groesse)
        .unwrap_or(false)
}

/// Lädt eine Datei in eine Zwischendatei, prüft Grösse und sha256 und
/// benennt erst dann um – unter dem echten Namen liegt nie Ungeprüftes.
/// Auch für die Whisper-Modelle (`sprache_zu_text`), daher die Adresse von aussen.
pub(super) async fn holen(
    state: &AppState,
    datei: &Datei,
    adresse: &str,
    pfad: &std::path::Path,
) -> AppResult<()> {
    let nicht_erreichbar = || {
        AppError::nicht_verfuegbar(
            "Das Sprachpaket ist gerade nicht abrufbar. Versuch es später noch einmal.",
        )
    };
    if let Some(ordner) = pfad.parent() {
        tokio::fs::create_dir_all(ordner)
            .await
            .map_err(|_| AppError::internal("Ablage für Sprachmodelle nicht anlegbar"))?;
    }
    let client = reqwest::Client::builder()
        .timeout(LADEZEIT)
        .user_agent(format!(
            "Initiative/{} (Sprachmodelle)",
            state.config.git_sha
        ))
        .build()
        .map_err(|_| AppError::internal("Laden nicht bereit"))?;
    let antwort = client
        .get(adresse)
        .send()
        .await
        .and_then(|a| a.error_for_status())
        .map_err(|fehler| {
            tracing::warn!(%fehler, name = %datei.name, "Sprachmodell nicht abrufbar");
            nicht_erreichbar()
        })?;

    let teil = pfad.with_extension("teil");
    let ergebnis = async {
        let mut ziel = tokio::fs::File::create(&teil).await.ok()?;
        let mut hash = Sha256::new();
        let mut gelesen: u64 = 0;
        let mut strom = antwort.bytes_stream();
        while let Some(stueck) = strom.next().await {
            let stueck = stueck.ok()?;
            gelesen += stueck.len() as u64;
            // Mehr als angekündigt ist nie die richtige Datei – sofort
            // abbrechen, statt die Platte zu füllen.
            if gelesen > datei.groesse {
                return None;
            }
            hash.update(&stueck);
            ziel.write_all(&stueck).await.ok()?;
        }
        ziel.flush().await.ok()?;
        ziel.sync_all().await.ok()?;
        Some((gelesen, hex::encode(hash.finalize())))
    }
    .await;

    match ergebnis {
        Some((groesse, summe)) if groesse == datei.groesse && summe == datei.sha256 => {
            tokio::fs::rename(&teil, pfad)
                .await
                .map_err(|_| AppError::internal("Sprachmodell nicht ablegbar"))?;
            tracing::info!(name = %datei.name, groesse, "Sprachmodell geladen");
            Ok(())
        }
        anders => {
            let _ = tokio::fs::remove_file(&teil).await;
            tracing::warn!(name = %datei.name, ?anders, "Sprachmodell: Prüfsumme oder Grösse falsch");
            Err(AppError::upstream(
                "Das Sprachpaket kam beschädigt an und wurde verworfen.",
            ))
        }
    }
}

/// Die Sprachen, die auf dem Gerät gehen (mindestens eine Richtung).
pub fn sprachen() -> Vec<String> {
    let mut alle: Vec<String> = katalog()
        .paare
        .iter()
        .flat_map(|p| [p.von.clone(), p.nach.clone()])
        .collect();
    alle.sort();
    alle.dedup();
    alle
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn katalog_ist_lesbar() {
        let k = katalog();
        assert!(k.paare.len() > 50, "zu wenige Paare: {}", k.paare.len());
        for paar in &k.paare {
            assert!(
                paar.von == "en" || paar.nach == "en",
                "Pivot über Englisch erwartet: {}>{}",
                paar.von,
                paar.nach
            );
            assert!(paar.dateien.iter().any(|d| d.typ == "model"));
            for d in &paar.dateien {
                assert_eq!(d.sha256.len(), 64);
                assert!(d.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
                assert!(d.groesse > 0);
                assert!(!d.pfad.contains(".."), "{}", d.pfad);
            }
        }
        assert!(sprachen().contains(&"de".to_string()));
    }

    #[test]
    fn unbekannte_datei_wird_nicht_gesucht() {
        assert!(datei_suchen("0".repeat(64).as_str()).is_none());
        let erste = &katalog().paare[0].dateien[0];
        assert_eq!(datei_suchen(&erste.sha256).unwrap().name, erste.name);
    }
}
