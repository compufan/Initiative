//! Stufe 2: Fotos und Videos – was darauf zu sehen ist, und Text in Fotos.
//!
//! **Fotos** gehen (höchstens [`MAX_BYTES`]) gestreamt an den Dienst; zurück
//! kommen ein Vektor für das Ganze, je einer für neun überlappende
//! Ausschnitte (dort sind kleine Dinge gross genug) und der Text im Bild (nur
//! Volltext).
//!
//! **Videos** können viele Gigabytes gross sein. Sie werden nie verschickt:
//! Der Dienst holt sich mit ffmpeg per HTTP-Range genau die Stellen, die er
//! braucht, von einem eigenen kleinen Zugang ([`Zugang`]), den es nur für
//! diesen einen Abschnitt gibt – ein zufälliger Port im Compose-Netz (nie
//! veröffentlicht, Caddy kennt ihn nicht) und ein zufälliger Pfad. Von der
//! Storage Box wird dabei gesprungen und gedrosselt gelesen.
//!
//! Erfasst wird abschnittsweise ([`JE_ABSCHNITT`] Stellen): Bilder und
//! `stand_ms` kommen in einer Transaktion in die Datenbank, nach einem
//! Neustart geht es am nächsten Abschnitt weiter.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use serde::Deserialize;
use uuid::Uuid;

use super::{
    ampel, antwort, gedrosselt, ist_nacht, lease, noch_erlaubt, ort_merken, rumpf, vektoren, Datei,
    DienstFehler, Ergebnis, HTTP, MAX_BYTES, STUFE_BILD,
};
use crate::error::AppError;
use crate::state::AppState;
use crate::storage::{ByteRange, Storage};

/// Höchstens so viele Stellen je Video, frühestens alle 3 Sekunden eine.
const JE_VIDEO: i64 = 120;
const MIN_SCHRITT_MS: i64 = 3000;
/// Stellen je Abschnitt (wie `JE_ABSCHNITT` im Dienst).
const JE_ABSCHNITT: i64 = 20;
/// Ohne bekannte Länge (Aufnahmen aus dem Browser): so weit wird gesucht.
const OHNE_LAENGE_MS: i64 = 6 * 60 * 1000;

#[derive(Deserialize)]
struct Foto {
    modell: String,
    vektor: Vec<f32>,
    #[serde(default)]
    ausschnitte: Vec<Vec<f32>>,
    #[serde(default)]
    text: String,
    /// Konnte der Dienst dabei auch Handschrift lesen?
    #[serde(default)]
    handschrift: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    dauer_ms: i64,
    lat: Option<f64>,
    lon: Option<f64>,
}

#[derive(Deserialize)]
struct Abschnitt {
    modell: String,
    bilder: Vec<Stelle>,
}

#[derive(Deserialize)]
struct Stelle {
    ms: i64,
    vektor: Vec<f32>,
}

fn anders(fehler: impl Into<AppError>) -> DienstFehler {
    DienstFehler::Anders(fehler.into().to_string())
}

/// Der Abstand der Stellen für ein Video dieser Länge.
pub fn schritt_ms(dauer_ms: i64) -> i64 {
    ((dauer_ms + JE_VIDEO - 1) / JE_VIDEO).max(MIN_SCHRITT_MS)
}

pub(super) async fn erfassen(
    state: &AppState,
    wurzel: Uuid,
    datei: &Datei,
    kalt: bool,
) -> Result<Ergebnis, DienstFehler> {
    let mime = datei.mime.split(';').next().unwrap_or("").trim();
    if datei.kind == "video" || (datei.kind == "file" && mime.starts_with("video/")) {
        return video(state, wurzel, datei, mime, kalt).await;
    }
    if datei.size > MAX_BYTES || mime == "image/svg+xml" {
        return Ok(Ergebnis::Zustand("nicht_lesbar"));
    }
    let _platz = ampel(state.config.inhalt_parallel).acquire().await;
    let mut anfrage = HTTP
        .post(format!("{}/bild", state.config.inhalt_url))
        .body(rumpf(state, datei, kalt).await?);
    if datei.size > 0 {
        anfrage = anfrage.header(reqwest::header::CONTENT_LENGTH, datei.size);
    }
    let foto: Foto = antwort(anfrage).await?;

    let mut tx = state.pool.begin().await.map_err(anders)?;
    if !noch_erlaubt(&mut tx, wurzel, STUFE_BILD)
        .await
        .map_err(anders)?
    {
        return Ok(Ergebnis::Ueberholt);
    }
    super::handschrift_merken(&mut tx, wurzel, STUFE_BILD, foto.handschrift)
        .await
        .map_err(anders)?;
    sqlx::query("delete from inhalt_stuecke where wurzel_id = $1 and stufe = 'bild'")
        .bind(wurzel)
        .execute(&mut *tx)
        .await
        .map_err(anders)?;
    let (stuecke, werte): (Vec<i32>, Vec<Vec<u8>>) = std::iter::once((0, &foto.vektor))
        .chain((vektoren::AUSSCHNITTE_AB..).zip(&foto.ausschnitte))
        .map(|(stueck, v)| (stueck, vektoren::als_i8_bytes(v)))
        .unzip();
    sqlx::query(
        "insert into inhalt_stuecke (wurzel_id, stufe, stueck, vektor, modell)
         select $1, 'bild', s, v, $4 from unnest($2::int[], $3::bytea[]) as t (s, v)",
    )
    .bind(wurzel)
    .bind(&stuecke)
    .bind(&werte)
    .bind(&foto.modell)
    .execute(&mut *tx)
    .await
    .map_err(anders)?;
    if !foto.text.trim().is_empty() {
        sqlx::query(
            "insert into inhalt_stuecke (wurzel_id, stufe, stueck, text) values ($1, 'bild', 1, $2)",
        )
        .bind(wurzel)
        .bind(foto.text.trim())
        .execute(&mut *tx)
        .await
        .map_err(anders)?;
    }
    tx.commit().await.map_err(anders)?;
    Ok(Ergebnis::Fertig {
        modell: Some(foto.modell),
    })
}

async fn video(
    state: &AppState,
    wurzel: Uuid,
    datei: &Datei,
    mime: &str,
    kalt: bool,
) -> Result<Ergebnis, DienstFehler> {
    let pool = &state.pool;
    let url = state.config.inhalt_url.as_str();
    let zugang = Zugang::oeffnen(state, datei, kalt).await?;
    let quelle = format!(
        "port={}&pfad={}&mime={}",
        zugang.port,
        zugang.pfad,
        urlencoding::encode(mime)
    );
    let (mut stand, laenge): (i32, Option<i32>) = sqlx::query_as(
        "select stand_ms, medium_ms from inhalt_auftraege where wurzel_id = $1 and stufe = 'bild'",
    )
    .bind(wurzel)
    .fetch_one(pool)
    .await
    .map_err(anders)?;
    let dauer = match laenge {
        Some(dauer) if stand > 0 => i64::from(dauer),
        _ => {
            // Von vorn: erst die Eckdaten, alte Reste weg.
            let info: Info = {
                let _platz = ampel(state.config.inhalt_parallel).acquire().await;
                antwort(HTTP.post(format!("{url}/video/info?{quelle}"))).await?
            };
            let dauer = [info.dauer_ms, i64::from(datei.duration_ms.unwrap_or(0))]
                .into_iter()
                .find(|d| *d > 0)
                .unwrap_or(OHNE_LAENGE_MS)
                // `stueck` ist ein int: gut 24 Tage.
                .min(i64::from(i32::MAX));
            let mut tx = pool.begin().await.map_err(anders)?;
            if !noch_erlaubt(&mut tx, wurzel, STUFE_BILD)
                .await
                .map_err(anders)?
            {
                return Ok(Ergebnis::Ueberholt);
            }
            sqlx::query("delete from inhalt_stuecke where wurzel_id = $1 and stufe = 'bild'")
                .bind(wurzel)
                .execute(&mut *tx)
                .await
                .map_err(anders)?;
            sqlx::query(
                "update inhalt_auftraege set stand_ms = 0, medium_ms = $2
                  where wurzel_id = $1 and stufe = 'bild'",
            )
            .bind(wurzel)
            .bind(dauer as i32)
            .execute(&mut *tx)
            .await
            .map_err(anders)?;
            tx.commit().await.map_err(anders)?;
            stand = 0;
            if let (Some(lat), Some(lon)) = (info.lat, info.lon) {
                // Ein fehlender Ortsname hält das Video nicht auf.
                if let Err(fehler) = ort_merken(state, wurzel, STUFE_BILD, lat, lon).await {
                    tracing::warn!(%wurzel, ?fehler, "Inhaltssuche: Ort nicht bestimmt");
                }
            }
            dauer
        }
    };

    let schritt = schritt_ms(dauer);
    let nachts = || ist_nacht(state.config.inhalt_nacht, chrono::Utc::now());
    let begann_nachts = nachts();
    let mut von = i64::from(stand);
    let mut modell = None;
    while von < dauer {
        // In der Nacht begonnen und nicht fertig geworden: morgen weiter.
        if kalt && begann_nachts && !nachts() {
            return Ok(Ergebnis::Spaeter);
        }
        let bis = (von + schritt * JE_ABSCHNITT).min(dauer);
        lease(pool, wurzel, STUFE_BILD).await;
        // Den Platz je Abschnitt: Ein langes Video hält sonst neue PDFs auf.
        let teil: Abschnitt = {
            let _platz = ampel(state.config.inhalt_parallel).acquire().await;
            antwort(HTTP.post(format!(
                "{url}/video/bilder?{quelle}&von={von}&bis={bis}&schritt={schritt}&sparsam={}",
                u8::from(kalt)
            )))
            .await?
        };
        let mut tx = pool.begin().await.map_err(anders)?;
        if !noch_erlaubt(&mut tx, wurzel, STUFE_BILD)
            .await
            .map_err(anders)?
        {
            return Ok(Ergebnis::Ueberholt);
        }
        for s in &teil.bilder {
            sqlx::query(
                "insert into inhalt_stuecke (wurzel_id, stufe, stueck, von, bis, vektor, modell)
                 values ($1, 'bild', $2, $2, $2, $3, $4)
                 on conflict (wurzel_id, stufe, stueck) do nothing",
            )
            .bind(wurzel)
            .bind(s.ms.clamp(0, i64::from(i32::MAX)) as i32)
            .bind(vektoren::als_i8_bytes(&s.vektor))
            .bind(&teil.modell)
            .execute(&mut *tx)
            .await
            .map_err(anders)?;
        }
        sqlx::query(
            "update inhalt_auftraege set stand_ms = $2, modell = $3, fortschritt_at = now()
              where wurzel_id = $1 and stufe = 'bild'",
        )
        .bind(wurzel)
        .bind(bis as i32)
        .bind(&teil.modell)
        .execute(&mut *tx)
        .await
        .map_err(anders)?;
        tx.commit().await.map_err(anders)?;
        modell = Some(teil.modell);
        von = bis;
    }
    Ok(Ergebnis::Fertig { modell })
}

/* ---------- Der Zugang für ffmpeg ---------- */

struct Offen {
    storage: Arc<dyn Storage>,
    key: String,
    groesse: u64,
    kalt: bool,
}

/// Ein Zugang zu genau einer Datei; mit dem Wert verschwindet er.
pub(super) struct Zugang {
    pub(super) port: u16,
    pub(super) pfad: String,
    dienst: tokio::task::JoinHandle<()>,
}

impl Drop for Zugang {
    fn drop(&mut self) {
        self.dienst.abort();
    }
}

impl Zugang {
    pub(super) async fn oeffnen(
        state: &AppState,
        datei: &Datei,
        kalt: bool,
    ) -> Result<Self, DienstFehler> {
        let io = |f: std::io::Error| DienstFehler::Anders(f.to_string());
        let lauscher = tokio::net::TcpListener::bind(("0.0.0.0", 0))
            .await
            .map_err(io)?;
        let port = lauscher.local_addr().map_err(io)?.port();
        let pfad = format!("/{}", Uuid::new_v4().simple());
        let router = Router::new()
            .route(&pfad, get(stueck_senden))
            .with_state(Arc::new(Offen {
                storage: state.storage.clone(),
                key: datei.storage_key.clone(),
                groesse: datei.size.max(0) as u64,
                kalt,
            }));
        let dienst = tokio::spawn(async move {
            let _ = axum::serve(lauscher, router).await;
        });
        Ok(Self { port, pfad, dienst })
    }
}

/// `bytes=a-` oder `bytes=a-b` – mehr fragt ffmpeg nicht.
fn bereich(kopf: Option<&str>, groesse: u64) -> Option<(u64, u64)> {
    let ende = groesse.checked_sub(1)?;
    let Some(kopf) = kopf else {
        return Some((0, ende));
    };
    let (a, b) = kopf.strip_prefix("bytes=")?.split_once('-')?;
    let a: u64 = a.parse().ok()?;
    let b = if b.is_empty() {
        ende
    } else {
        b.parse::<u64>().ok()?.min(ende)
    };
    (a <= b).then_some((a, b))
}

async fn stueck_senden(State(offen): State<Arc<Offen>>, kopf: HeaderMap) -> Response {
    let range = kopf.get(header::RANGE).and_then(|r| r.to_str().ok());
    let Some((a, b)) = bereich(range, offen.groesse) else {
        return (
            StatusCode::RANGE_NOT_SATISFIABLE,
            [(header::CONTENT_RANGE, format!("bytes */{}", offen.groesse))],
        )
            .into_response();
    };
    let gelesen = offen
        .storage
        .read(
            &offen.key,
            Some(ByteRange {
                start: a,
                end: Some(b),
            }),
        )
        .await;
    let strom = match gelesen {
        Ok(Some(strom)) => strom.stream,
        Ok(None) => return StatusCode::NOT_FOUND.into_response(),
        Err(fehler) => {
            tracing::warn!(%fehler, "Inhaltssuche: Aufnahme nicht lesbar");
            return StatusCode::BAD_GATEWAY.into_response();
        }
    };
    let strom = if offen.kalt { gedrosselt(strom) } else { strom };
    let status = if range.is_some() {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };
    (
        status,
        [
            (header::ACCEPT_RANGES, "bytes".to_string()),
            (header::CONTENT_LENGTH, (b - a + 1).to_string()),
            (
                header::CONTENT_RANGE,
                format!("bytes {a}-{b}/{}", offen.groesse),
            ),
        ],
        Body::from_stream(strom),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stellen_alle_drei_sekunden_und_hoechstens_120() {
        assert_eq!(schritt_ms(30_000), 3000);
        assert_eq!(schritt_ms(360_000), 3000);
        let zwei_stunden = 7_200_000;
        assert_eq!(schritt_ms(zwei_stunden), 60_000);
        assert!(zwei_stunden / schritt_ms(zwei_stunden) <= JE_VIDEO);
    }

    #[test]
    fn bereiche_wie_ffmpeg_sie_fragt() {
        assert_eq!(bereich(None, 10), Some((0, 9)));
        assert_eq!(bereich(Some("bytes=4-"), 10), Some((4, 9)));
        assert_eq!(bereich(Some("bytes=4-99"), 10), Some((4, 9)));
        assert_eq!(bereich(Some("bytes=10-"), 10), None);
        assert_eq!(bereich(None, 0), None);
    }
}
