//! Sprachnachrichten als Text: Der Server liefert nur das Whisper-Modell aus.
//!
//! # Was hier passiert – und was nicht
//!
//! Umgewandelt wird im Browser (Whisper als ONNX in einem Web Worker, siehe
//! `apps/web/src/lib/spracheZuText/`). Die Sprachnachricht verlässt das Gerät
//! dafür nicht, und auch der Text geht nirgends hin. Der Server sieht nur,
//! dass ein Konto ein Modell herunterlädt.
//!
//! # Warum genau wie die Sprachpakete
//!
//! Dasselbe Verfahren wie [`super::geraet`]: ein fester Katalog mit Grösse
//! und sha256 je Datei (`sprache_zu_text_katalog.json`, Fassung auf einen
//! Commit festgenagelt), geholt erst beim ersten Wunsch, danach von der
//! eigenen Platte. Das Gerät fragt nie bei Hugging Face an – ein Dritter sieht
//! so keine Adressen der Mitglieder. Für die Verwaltung heisst das: nichts
//! einzurichten, solange der Server `huggingface.co` erreicht. Sonst legt man
//! die Dateien unter ihrer sha256 in die Ablage (siehe Bericht) oder zeigt mit
//! `SPRACHE_ZU_TEXT_QUELLE` auf einen eigenen Spiegel.
//!
//! # Schalter
//!
//! `SPRACHE_ZU_TEXT=aus` schaltet die Auslieferung ab; die App blendet die
//! Funktion dann aus. Gelesen aus der Umgebung, wie bei `geraet`.

use std::sync::OnceLock;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::header;
use axum::response::Response;
use axum::Json;
use serde::{Deserialize, Serialize};

use super::geraet::{ablage, holen, passt, schloss, Datei};
use crate::auth::AuthUser;
use crate::drossel::Regel;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Ein Paket sind drei Dateien; 30 je Stunde reichen für jedes Gerät einer
/// Person mehrfach und machen den Server nicht zum freien Spiegel.
const BREMSE: Regel = Regel::neu(30, Duration::from_secs(3600));

static KATALOG_JSON: &str = include_str!("sprache_zu_text_katalog.json");

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Paket {
    pub id: String,
    pub name: String,
    pub hinweis: String,
    /// Für die leeren Zwischenspeicher im ersten Schritt des Decoders.
    pub schichten: u32,
    pub koepfe: u32,
    pub kopfgroesse: u32,
    pub dateien: Vec<Datei>,
}

#[derive(Debug, Deserialize)]
pub struct Katalog {
    pub stand: String,
    pub lizenz: String,
    pub basis: String,
    pub pakete: Vec<Paket>,
}

pub fn katalog() -> &'static Katalog {
    static KATALOG: OnceLock<Katalog> = OnceLock::new();
    KATALOG
        .get_or_init(|| serde_json::from_str(KATALOG_JSON).expect("sprache_zu_text_katalog.json"))
}

/// Ob Geräte das Modell über diesen Server bekommen (Vorgabe: ja).
pub fn an() -> bool {
    !matches!(
        std::env::var("SPRACHE_ZU_TEXT")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "aus" | "false" | "0" | "nein" | "off"
    )
}

fn quelle() -> String {
    std::env::var("SPRACHE_ZU_TEXT_QUELLE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| katalog().basis.clone())
}

fn datei_suchen(sha256: &str) -> Option<&'static Datei> {
    katalog()
        .pakete
        .iter()
        .flat_map(|p| p.dateien.iter())
        .find(|d| d.sha256 == sha256)
}

#[derive(Debug, Serialize)]
pub struct PaketAntwort {
    #[serde(flatten)]
    paket: Paket,
    groesse: u64,
}

#[derive(Debug, Serialize)]
pub struct KatalogAntwort {
    an: bool,
    stand: String,
    lizenz: String,
    pakete: Vec<PaketAntwort>,
}

pub async fn katalog_abrufen(_user: AuthUser) -> Json<KatalogAntwort> {
    if !an() {
        return Json(KatalogAntwort {
            an: false,
            stand: String::new(),
            lizenz: String::new(),
            pakete: Vec::new(),
        });
    }
    let k = katalog();
    Json(KatalogAntwort {
        an: true,
        stand: k.stand.clone(),
        lizenz: k.lizenz.clone(),
        pakete: k
            .pakete
            .iter()
            .map(|p| PaketAntwort {
                groesse: p.dateien.iter().map(|d| d.groesse).sum(),
                paket: p.clone(),
            })
            .collect(),
    })
}

pub async fn datei_abrufen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(sha256): Path<String>,
) -> AppResult<Response> {
    if !an() {
        return Err(AppError::nicht_verfuegbar(
            "Sprachnachrichten als Text sind auf diesem Server aus.",
        ));
    }
    let Some(datei) = datei_suchen(&sha256) else {
        return Err(AppError::not_found("Unbekannte Modelldatei"));
    };
    if !state
        .drossel
        .erlaubt(&format!("sprache-zu-text:{}", user.id()), BREMSE)
    {
        return Err(AppError::too_many(
            "Zu viele Modelle in kurzer Zeit. Versuch es in einer Stunde noch einmal.",
        ));
    }

    let pfad = ablage().join(&datei.sha256);
    if !passt(&pfad, datei).await {
        let schloss = schloss(&datei.sha256);
        let _gesperrt = schloss.lock().await;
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
        .header(
            header::CACHE_CONTROL,
            "private, max-age=31536000, immutable",
        )
        .body(Body::from_stream(tokio_util::io::ReaderStream::new(leser)))
        .map_err(|_| AppError::internal("Antwort nicht baubar"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn katalog_ist_lesbar() {
        let k = katalog();
        assert!(!k.pakete.is_empty());
        for p in &k.pakete {
            for typ in ["encoder", "decoder", "vocab"] {
                assert!(
                    p.dateien.iter().any(|d| d.typ == typ),
                    "{} ohne {typ}",
                    p.id
                );
            }
            for d in &p.dateien {
                assert_eq!(d.sha256.len(), 64);
                assert!(d.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
                // Auf einen Commit festgenagelt, nie auf einen Zweig.
                assert!(!d.pfad.contains("/main/"), "{}", d.pfad);
                assert!(!d.pfad.contains(".."), "{}", d.pfad);
            }
        }
        assert!(datei_suchen(&k.pakete[0].dateien[0].sha256).is_some());
        assert!(datei_suchen(&"0".repeat(64)).is_none());
    }
}
