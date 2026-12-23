//! Inhaltssuche („Nach Inhalt suchen“) – Inhalte erschliessen, Stufe 1.
//!
//! # Was erfasst wird
//!
//!   * **Text** aus PDFs (Textschicht, gescannte Seiten per OCR), Office-
//!     Dokumenten (docx/xlsx/pptx, odt/ods/odp) und Textdateien – als
//!     deutscher Volltext (`inhalt_stuecke.tsv`) und als Bedeutung (ein
//!     Vektor je Stück, `vektor`).
//!   * **Orte** aus den GPS-Daten von Fotos (EXIF), offline zum nächsten Ort
//!     aufgelöst (GeoNames, CC BY 4.0) – „Fotos München“.
//!
//! Die Arbeit macht der Inhaltsdienst (`deploy/inhalt`, `INHALT_URL`). Fehlt
//! er, legt dieser Dienst trotzdem die Aufträge an (die Verwaltung zeigt, was
//! offen ist), erfasst aber nichts; die Suche fällt auf Namen/Datum und den
//! schon erfassten Volltext zurück.
//!
//! # Wann
//!
//! Neue Uploads sofort (`gleich`) bzw. in der nächsten Runde, ältere Dateien
//! nur nachts (`INHALT_NACHT`, Vorgabe 1–6 Uhr). Dateien auf der Storage Box
//! werden dafür EINMAL gestreamt gelesen (gedrosselt, mit Pause dazwischen,
//! ohne Rückholen auf die Platte – `storage.read` zählt keinen Zugriff), und
//! eine neue Datei wandert erst auf die Box, wenn ihr Inhalt erfasst ist
//! (`inhalt_wartet`, höchstens 7 Tage; siehe `auslagern::kandidaten`).
//!
//! # Was nie erfasst wird
//!
//! Ende-zu-Ende verschlüsselte Dateien (der Server sieht keinen Klartext –
//! ihr Auftrag wartet auf `geraet`, eine spätere Stufe), Tresordateien und
//! alles, was die Besitzerin von der Kontextsuche ausgenommen hat
//! (`inhalt_durchsuchbar`, Migration 0114). Wird eine Datei später
//! ausgenommen, verschwinden ihre Inhaltsdaten (`ausnehmen`, `abgleichen`);
//! wird es zurückgenommen, wird sie neu erfasst.
//!
//! Alles liegt im Schema der Instanz (`state.pool`); der Dienst läuft je
//! Instanz (`instanzen::dienste`).

pub mod anfrage;
pub mod gps;
pub mod suche;
pub mod vektoren;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use bytes::Bytes;
use chrono::Timelike;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::error::AppResult;
use crate::state::AppState;
use crate::storage::{ByteRange, Storage};

/// Die Stufe dieses Moduls; `bild`, `ton`, `gesicht` folgen.
pub const STUFE_TEXT: &str = "text";
/// Takt des Dienstes.
const TAKT: Duration = Duration::from_secs(20);
/// Grösser wird nichts erfasst (wie `INHALT_MAX_MB` im Dienst).
const MAX_BYTES: i64 = 50 * 1024 * 1024;
/// So viele Stücke einer Datei bekommen einen Vektor (der Volltext gilt für
/// alle) – lange Dokumente sind sonst teuer, ihr Anfang trägt die Bedeutung.
const MAX_VEKTOREN: usize = 24;
/// Höchstens so schnell wird von der Storage Box gelesen (Bytes je Sekunde).
const KALT_RATE: u64 = 4 * 1024 * 1024;
/// Nach so vielen Fehlversuchen gilt ein Auftrag als gescheitert.
const MAX_VERSUCHE: i32 = 3;

/// Ob irgendeine Instanz den Dienst eingerichtet hat – nur dann wartet das
/// Auslagern auf erfasste Inhalte.
static EINGERICHTET: AtomicBool = AtomicBool::new(false);

pub fn eingerichtet() -> bool {
    EINGERICHTET.load(Ordering::Relaxed)
}

/// Höchstens `INHALT_PARALLEL` Aufträge gleichzeitig – Runden und frische
/// Uploads zusammen (ein Dienst für alle Instanzen).
static AMPEL: std::sync::OnceLock<Semaphore> = std::sync::OnceLock::new();

fn ampel(parallel: usize) -> &'static Semaphore {
    AMPEL.get_or_init(|| Semaphore::new(parallel.max(1)))
}

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(600))
        .build()
        .unwrap_or_default()
});

/* ---------- Der Inhaltsdienst ---------- */

#[derive(Debug)]
pub enum DienstFehler {
    /// Nicht erreichbar: Der Auftrag bleibt offen, kein Fehlversuch.
    Weg,
    /// Die Datei taugt nicht (kaputt, verschlüsselt, zu gross).
    Datei(String),
    /// Sonst etwas – zählt als Fehlversuch.
    Anders(String),
}

#[derive(Debug, Deserialize)]
pub struct Stueck {
    pub von: Option<i32>,
    pub bis: Option<i32>,
    pub text: String,
}

#[derive(Debug, Deserialize)]
struct Extrakt {
    stuecke: Vec<Stueck>,
}

#[derive(Debug, Deserialize)]
pub struct Einbettung {
    pub modell: String,
    pub vektoren: Vec<Vec<f32>>,
}

#[derive(Debug, Deserialize)]
struct Ort {
    name: Option<String>,
    land: Option<String>,
    #[serde(default)]
    woerter: Vec<String>,
}

fn fehler_aus(fehler: reqwest::Error) -> DienstFehler {
    if fehler.is_connect() || fehler.is_timeout() {
        DienstFehler::Weg
    } else {
        DienstFehler::Anders(fehler.to_string())
    }
}

async fn antwort<T: serde::de::DeserializeOwned>(
    anfrage: reqwest::RequestBuilder,
) -> Result<T, DienstFehler> {
    let antwort = anfrage.send().await.map_err(fehler_aus)?;
    let status = antwort.status();
    if status.is_success() {
        return antwort
            .json::<T>()
            .await
            .map_err(|f| DienstFehler::Anders(f.to_string()));
    }
    let text = antwort.text().await.unwrap_or_default();
    let text: String = text.chars().take(300).collect();
    Err(match status.as_u16() {
        413 | 415 | 422 => DienstFehler::Datei(text),
        502..=504 => DienstFehler::Weg,
        _ => DienstFehler::Anders(format!("{status}: {text}")),
    })
}

/// Texte einbetten (Anfrage oder Stücke). `None`-Fehler: Dienst fehlt.
pub async fn einbetten(url: &str, texte: &[String]) -> Result<Einbettung, DienstFehler> {
    if url.is_empty() {
        return Err(DienstFehler::Weg);
    }
    antwort(
        HTTP.post(format!("{url}/einbetten"))
            .json(&serde_json::json!({ "texte": texte })),
    )
    .await
}

/// Eine zuletzt eingebettete Anfrage.
type Gemerkt = (String, Vec<f32>);

/// Für eine Suchanfrage: kurz warten, sonst ohne Bedeutung weitersuchen.
pub async fn anfrage_einbetten(url: &str, text: &str) -> Option<Vec<f32>> {
    static ZULETZT: LazyLock<std::sync::Mutex<Vec<Gemerkt>>> =
        LazyLock::new(Default::default);
    if let Some(v) = ZULETZT
        .lock()
        .ok()
        .and_then(|z| z.iter().find(|(t, _)| t == text).map(|(_, v)| v.clone()))
    {
        return Some(v);
    }
    let texte = [text.to_string()];
    let e = tokio::time::timeout(Duration::from_secs(4), einbetten(url, &texte))
        .await
        .ok()?
        .ok()?;
    let v = e.vektoren.into_iter().next()?;
    if let Ok(mut z) = ZULETZT.lock() {
        if z.len() >= 64 {
            z.remove(0);
        }
        z.push((text.to_string(), v.clone()));
    }
    Some(v)
}

/* ---------- Aufträge ---------- */

/// Aufträge für Familien ohne Auftrag anlegen. `alle`: über alle Dateien,
/// sonst nur die der letzten Stunde (billig, jede Runde).
pub async fn anlegen(pool: &PgPool, alle: bool) -> AppResult<u64> {
    let n = sqlx::query(
        "insert into inhalt_auftraege (wurzel_id, stufe, besitzer_id, angelegt_at)
         select distinct on (w) w, 'text', a.besitzer_id, a.created_at
           from attachments a
           cross join lateral (select coalesce(a.wurzel_id, a.id) as w) f
          where a.status = 'ready' and a.kind in ('image', 'file')
            and ($1 or a.created_at > now() - interval '1 hour')
            and not exists (select 1 from inhalt_auftraege j
                             where j.wurzel_id = f.w and j.stufe = 'text')
          order by w, a.created_at
          limit 5000
         on conflict do nothing",
    )
    .bind(alle)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(n)
}

/// Inhaltsdaten dieser Familien löschen und den Auftrag ruhen lassen –
/// beim Setzen von „Von der Kontextsuche ausnehmen“.
pub async fn ausnehmen(conn: &mut sqlx::PgConnection, wurzeln: &[Uuid]) -> AppResult<()> {
    sqlx::query("delete from inhalt_stuecke where wurzel_id = any($1)")
        .bind(wurzeln)
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from inhalt_orte where wurzel_id = any($1)")
        .bind(wurzeln)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "update inhalt_auftraege set zustand = 'ausgenommen', erledigt_at = now(), fehler = null
          where wurzel_id = any($1) and zustand <> 'geraet'",
    )
    .bind(wurzeln)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Abgleich mit den Schaltern (auch „meine Dateien in dieser Sammlung“) und
/// Aufräumen gelöschter Familien.
pub async fn abgleichen(pool: &PgPool) -> AppResult<()> {
    let aus: Vec<Uuid> = sqlx::query_scalar(
        "select j.wurzel_id from inhalt_auftraege j
          where j.zustand in ('offen', 'fertig', 'fehler', 'nicht_lesbar')
            and not datei_inhalt_durchsuchbar(j.wurzel_id, j.besitzer_id)",
    )
    .fetch_all(pool)
    .await?;
    if !aus.is_empty() {
        let mut conn = pool.acquire().await?;
        ausnehmen(&mut conn, &aus).await?;
    }
    // Zurückgenommen: neu erfassen.
    sqlx::query(
        "update inhalt_auftraege j
            set zustand = 'offen', versuche = 0, naechster_at = null, erledigt_at = null
          where j.zustand = 'ausgenommen'
            and datei_inhalt_durchsuchbar(j.wurzel_id, j.besitzer_id)",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "delete from inhalt_auftraege j
          where not exists (select 1 from attachments a
                             where a.id = j.wurzel_id or a.wurzel_id = j.wurzel_id)",
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Liegt gerade die Nacht (Europe/Berlin), in der nachgeholt wird?
pub fn ist_nacht(nacht: (u32, u32), jetzt: chrono::DateTime<chrono::Utc>) -> bool {
    let stunde = jetzt.with_timezone(&chrono_tz::Europe::Berlin).hour();
    let (von, bis) = nacht;
    if von <= bis {
        stunde >= von && stunde < bis
    } else {
        stunde >= von || stunde < bis
    }
}

#[derive(sqlx::FromRow)]
struct Datei {
    kind: String,
    mime: String,
    storage_key: String,
    size: i64,
    ablage: String,
    geheim: bool,
    darf: bool,
}

/// Lesbar für Stufe 1? (`pdf`, Office, Text) – wie `art_aus_mime` im Dienst.
pub fn text_lesbar(mime: &str) -> bool {
    let mime = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    mime == "application/pdf"
        || mime.starts_with("text/")
        || matches!(
            mime.as_str(),
            "application/json"
                | "application/xml"
                | "application/rtf"
                | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                | "application/vnd.openxmlformats-officedocument.presentationml.presentation"
                | "application/vnd.oasis.opendocument.text"
                | "application/vnd.oasis.opendocument.spreadsheet"
                | "application/vnd.oasis.opendocument.presentation"
        )
}

enum Ergebnis {
    Fertig {
        modell: Option<String>,
    },
    Zustand(&'static str),
    /// Jetzt nicht (Storage Box am Tag) – Auftrag bleibt offen.
    Spaeter,
}

/// Eine Familie erfassen. `nacht`: auch Dateien von der Storage Box.
async fn erfassen(state: &AppState, wurzel: Uuid, nacht: bool) -> Result<Ergebnis, DienstFehler> {
    let anders = |f: crate::error::AppError| DienstFehler::Anders(f.to_string());
    let pool = &state.pool;
    let datei: Option<Datei> = sqlx::query_as(
        "select a.kind, a.mime, a.storage_key, a.size, a.ablage,
                (exists (select 1 from e2e_dateien e where e.wurzel_id = $1)
                 or (a.mime = 'application/octet-stream' and a.file_name = 'verschluesselt.bin')) as geheim,
                (not a.im_tresor and inhalt_durchsuchbar(a.id)) as darf
           from attachments a
          where (a.id = $1 or a.wurzel_id = $1) and a.status = 'ready'
          order by (a.ablage = 'lokal') desc, a.created_at asc
          limit 1",
    )
    .bind(wurzel)
    .fetch_optional(pool)
    .await
    .map_err(|f| anders(f.into()))?;
    let Some(datei) = datei else {
        return Ok(Ergebnis::Zustand("nicht_lesbar"));
    };
    if datei.geheim {
        // Der Server sieht keinen Klartext – das macht später ein Gerät.
        return Ok(Ergebnis::Zustand("geraet"));
    }
    if !datei.darf {
        return Ok(Ergebnis::Zustand("ausgenommen"));
    }
    let kalt = datei.ablage != "lokal";
    let url = state.config.inhalt_url.as_str();
    let bild = datei.kind == "image" && crate::services::aufnahme::lesbar(&datei.mime);
    let text = datei.kind == "file" && text_lesbar(&datei.mime);
    if !(bild || text) || datei.size > MAX_BYTES {
        return Ok(Ergebnis::Zustand("nicht_lesbar"));
    }
    if kalt && !nacht {
        return Ok(Ergebnis::Spaeter);
    }
    if kalt {
        sqlx::query(
            "update inhalt_auftraege set kalt = true where wurzel_id = $1 and stufe = 'text'",
        )
        .bind(wurzel)
        .execute(pool)
        .await
        .map_err(|f| anders(f.into()))?;
    }

    if bild {
        // Nur der Kopf (EXIF) – nie das ganze Foto.
        let laenge = crate::services::aufnahme::KOPF.min(datei.size.max(1) as u64);
        let kopf = kopf_lesen(state.storage.as_ref(), &datei.storage_key, laenge).await;
        let Some((lat, lon)) = kopf.as_deref().and_then(gps::aus_bild) else {
            return Ok(Ergebnis::Fertig { modell: None });
        };
        let ort: Ort = antwort(HTTP.get(format!("{url}/ort?lat={lat}&lon={lon}"))).await?;
        if let Some(name) = ort.name.filter(|n| !n.is_empty()) {
            sqlx::query(
                "insert into inhalt_orte (wurzel_id, lat, lon, name, land, woerter)
                 values ($1, $2, $3, $4, $5, $6)
                 on conflict (wurzel_id) do update
                   set lat = $2, lon = $3, name = $4, land = $5, woerter = $6",
            )
            .bind(wurzel)
            .bind(lat)
            .bind(lon)
            .bind(name)
            .bind(ort.land.unwrap_or_default())
            .bind(ort.woerter)
            .execute(pool)
            .await
            .map_err(|f| anders(f.into()))?;
        }
        return Ok(Ergebnis::Fertig {
            modell: Some("GeoNames".into()),
        });
    }

    let strom = state
        .storage
        .read(&datei.storage_key, None)
        .await
        .map_err(anders)?
        .ok_or_else(|| DienstFehler::Datei("Datei fehlt in der Ablage".into()))?;
    let rumpf = if kalt {
        // Gedrosselt: Die Box teilen sich Sicherung, Auslagern und Abruf.
        reqwest::Body::wrap_stream(strom.stream.then(|teil| async move {
            if let Ok(t) = &teil {
                let ms = (t.len() as u64).saturating_mul(1000) / KALT_RATE;
                tokio::time::sleep(Duration::from_millis(ms)).await;
            }
            teil
        }))
    } else {
        reqwest::Body::wrap_stream(strom.stream)
    };
    let mut anfrage = HTTP
        .post(format!(
            "{url}/extrahieren?mime={}",
            urlencoding::encode(&datei.mime)
        ))
        .body(rumpf);
    if datei.size > 0 {
        anfrage = anfrage.header(reqwest::header::CONTENT_LENGTH, datei.size);
    }
    let extrakt: Extrakt = antwort(anfrage).await?;
    let stuecke: Vec<Stueck> = extrakt
        .stuecke
        .into_iter()
        .filter(|s| !s.text.trim().is_empty())
        .collect();
    let texte: Vec<String> = stuecke
        .iter()
        .take(MAX_VEKTOREN)
        .map(|s| s.text.clone())
        .collect();
    let einbettung = if texte.is_empty() {
        None
    } else {
        Some(einbetten(url, &texte).await?)
    };
    let modell = einbettung.as_ref().map(|e| e.modell.clone());
    let mut tx = pool.begin().await.map_err(|f| anders(f.into()))?;
    sqlx::query("delete from inhalt_stuecke where wurzel_id = $1 and stufe = 'text'")
        .bind(wurzel)
        .execute(&mut *tx)
        .await
        .map_err(|f| anders(f.into()))?;
    for (nr, s) in stuecke.iter().enumerate() {
        let vektor = einbettung
            .as_ref()
            .and_then(|e| e.vektoren.get(nr))
            .map(|v| vektoren::als_bytes(v));
        sqlx::query(
            "insert into inhalt_stuecke (wurzel_id, stufe, stueck, von, bis, text, vektor, modell)
             values ($1, 'text', $2, $3, $4, $5, $6, $7)
             on conflict (wurzel_id, stufe, stueck) do update
               set von = $3, bis = $4, text = $5, vektor = $6, modell = $7",
        )
        .bind(wurzel)
        .bind(nr as i32)
        .bind(s.von)
        .bind(s.bis)
        .bind(&s.text)
        .bind(vektor)
        .bind(modell.as_deref())
        .execute(&mut *tx)
        .await
        .map_err(|f| anders(f.into()))?;
    }
    tx.commit().await.map_err(|f| anders(f.into()))?;
    Ok(Ergebnis::Fertig { modell })
}

async fn kopf_lesen(storage: &dyn Storage, key: &str, laenge: u64) -> Option<Vec<u8>> {
    let strom = storage
        .read(
            key,
            Some(ByteRange {
                start: 0,
                end: Some(laenge.max(1) - 1),
            }),
        )
        .await
        .ok()??;
    let mut stueck = strom.stream;
    let mut aus: Vec<u8> = Vec::new();
    while let Some(teil) = stueck.next().await {
        let teil: Bytes = teil.ok()?;
        aus.extend_from_slice(&teil);
        if aus.len() as u64 >= laenge {
            aus.truncate(laenge as usize);
            break;
        }
    }
    Some(aus)
}

/// Einen Auftrag bearbeiten und sein Ergebnis eintragen. `false`: Der
/// Dienst ist nicht erreichbar (die Runde hört auf).
async fn bearbeiten(state: &AppState, wurzel: Uuid, nacht: bool) -> bool {
    let _platz = ampel(state.config.inhalt_parallel).acquire().await;
    let start = Instant::now();
    let ergebnis = erfassen(state, wurzel, nacht).await;
    let weg = matches!(ergebnis, Err(DienstFehler::Weg));
    let ms = start.elapsed().as_millis().min(i32::MAX as u128) as i32;
    let pool = &state.pool;
    let gesetzt = match ergebnis {
        Ok(Ergebnis::Fertig { modell }) => sqlx::query(
            "update inhalt_auftraege
                set zustand = 'fertig', modell = $2, fehler = null, erledigt_at = now(),
                    fortschritt_at = now(), lease_bis = null, dauer_ms = $3
              where wurzel_id = $1 and stufe = 'text'",
        )
        .bind(wurzel)
        .bind(modell)
        .bind(ms)
        .execute(pool)
        .await
        .map(|_| ()),
        Ok(Ergebnis::Zustand(zustand)) => sqlx::query(
            "update inhalt_auftraege
                set zustand = $2, erledigt_at = now(), lease_bis = null
              where wurzel_id = $1 and stufe = 'text'",
        )
        .bind(wurzel)
        .bind(zustand)
        .execute(pool)
        .await
        .map(|_| ()),
        Ok(Ergebnis::Spaeter) | Err(DienstFehler::Weg) => {
            let _ = sqlx::query(
                "update inhalt_auftraege set lease_bis = null where wurzel_id = $1 and stufe = 'text'",
            )
            .bind(wurzel)
            .execute(pool)
            .await;
            return !weg;
        }
        Err(DienstFehler::Datei(text)) => sqlx::query(
            "update inhalt_auftraege
                set zustand = 'fehler', fehler = $2, versuche = versuche + 1,
                    erledigt_at = now(), lease_bis = null
              where wurzel_id = $1 and stufe = 'text'",
        )
        .bind(wurzel)
        .bind(text)
        .execute(pool)
        .await
        .map(|_| ()),
        Err(DienstFehler::Anders(text)) => {
            tracing::warn!(%wurzel, fehler = %text, "Inhaltssuche: Erfassen gescheitert");
            sqlx::query(
                "update inhalt_auftraege
                    set versuche = versuche + 1, fehler = $2, lease_bis = null,
                        zustand = case when versuche + 1 >= $3 then 'fehler' else 'offen' end,
                        naechster_at = now() + make_interval(hours => power(2, versuche)::int)
                  where wurzel_id = $1 and stufe = 'text'",
            )
            .bind(wurzel)
            .bind(text)
            .bind(MAX_VERSUCHE)
            .execute(pool)
            .await
            .map(|_| ())
        }
    };
    if let Err(fehler) = gesetzt {
        tracing::warn!(%fehler, "Inhaltssuche: Ergebnis nicht gespeichert");
    }
    if ergebnis_war_kalt(pool, wurzel).await {
        tokio::time::sleep(Duration::from_secs(state.config.inhalt_kalt_pause_s)).await;
    }
    true
}

async fn ergebnis_war_kalt(pool: &PgPool, wurzel: Uuid) -> bool {
    sqlx::query_scalar::<_, bool>(
        "select kalt from inhalt_auftraege where wurzel_id = $1 and stufe = 'text'",
    )
    .bind(wurzel)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .unwrap_or(false)
}

/// Eine Runde: offene Aufträge beanspruchen (Lease 10 Minuten) und
/// bearbeiten, höchstens `INHALT_PARALLEL` gleichzeitig. Gibt zurück, wie
/// viele bearbeitet wurden.
pub async fn runde(state: &AppState, nacht: bool, anzahl: i64) -> AppResult<usize> {
    if state.config.inhalt_url.is_empty() {
        return Ok(0);
    }
    let wurzeln: Vec<Uuid> = sqlx::query_scalar(
        "with w as (
           select j.wurzel_id from inhalt_auftraege j
            where j.stufe = 'text' and j.zustand = 'offen'
              and (j.naechster_at is null or j.naechster_at <= now())
              and (j.lease_bis is null or j.lease_bis < now())
              and ($2 or j.angelegt_at > now() - interval '2 days')
            order by j.angelegt_at desc
            limit $1
            for update skip locked)
         update inhalt_auftraege j set lease_bis = now() + interval '10 minutes'
           from w where j.wurzel_id = w.wurzel_id and j.stufe = 'text'
         returning j.wurzel_id",
    )
    .bind(anzahl)
    .bind(nacht)
    .fetch_all(&state.pool)
    .await?;
    let n = wurzeln.len();
    let parallel = state.config.inhalt_parallel;
    let ergebnisse: Vec<bool> = futures_util::stream::iter(wurzeln)
        .map(|w| bearbeiten(state, w, nacht))
        .buffer_unordered(parallel)
        .collect()
        .await;
    if ergebnisse.iter().any(|ok| !ok) {
        tracing::debug!("Inhaltssuche: Dienst nicht erreichbar");
    }
    Ok(n)
}

/// Gleich nach dem Hochladen: Auftrag anlegen und (mit Dienst) erfassen.
pub fn gleich(state: &AppState, id: Uuid) {
    let state = state.clone();
    tokio::spawn(async move {
        let wurzel: Option<Uuid> = sqlx::query_scalar(
            "insert into inhalt_auftraege (wurzel_id, stufe, besitzer_id)
             select coalesce(a.wurzel_id, a.id), 'text', a.besitzer_id from attachments a
              where a.id = $1 and a.status = 'ready' and a.kind in ('image', 'file')
             on conflict do nothing
             returning wurzel_id",
        )
        .bind(id)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
        if let (Some(wurzel), false) = (wurzel, state.config.inhalt_url.is_empty()) {
            let beansprucht: Option<Uuid> = sqlx::query_scalar(
                "update inhalt_auftraege set lease_bis = now() + interval '10 minutes'
                  where wurzel_id = $1 and stufe = 'text' and zustand = 'offen'
                    and (lease_bis is null or lease_bis < now())
                 returning wurzel_id",
            )
            .bind(wurzel)
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten();
            if beansprucht.is_some() {
                bearbeiten(&state, wurzel, false).await;
            }
        }
    });
}

/// Der Dienst – je Instanz einer (`instanzen::dienste`).
pub fn starten(state: AppState) -> tokio::task::JoinHandle<()> {
    if !state.config.inhalt_url.is_empty() {
        EINGERICHTET.store(true, Ordering::Relaxed);
    }
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(25)).await;
        let mut zuletzt_alle: Option<Instant> = None;
        loop {
            if state.pool.is_closed() {
                break;
            }
            let alle = zuletzt_alle.is_none_or(|z| z.elapsed() > Duration::from_secs(1800));
            if alle {
                zuletzt_alle = Some(Instant::now());
                if let Err(fehler) = abgleichen(&state.pool).await {
                    tracing::warn!(%fehler, "Inhaltssuche: Abgleich gescheitert");
                }
            }
            if let Err(fehler) = anlegen(&state.pool, alle).await {
                tracing::warn!(%fehler, "Inhaltssuche: Aufträge anlegen gescheitert");
            }
            let nacht = ist_nacht(state.config.inhalt_nacht, chrono::Utc::now());
            let menge = 4 * state.config.inhalt_parallel as i64;
            match runde(&state, nacht, menge).await {
                Ok(0) => tokio::time::sleep(TAKT).await,
                Ok(n) => tracing::debug!(n, "Inhaltssuche: Runde"),
                Err(fehler) => {
                    tracing::warn!(%fehler, "Inhaltssuche: Runde gescheitert");
                    tokio::time::sleep(TAKT).await;
                }
            }
        }
    })
}

/* ---------- Stand für die Verwaltung ---------- */

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StufenStand {
    pub stufe: &'static str,
    pub name: &'static str,
    /// Diese Stufe gibt es schon (sonst: geplant).
    pub aktiv: bool,
    pub erfasst: i64,
    pub offen: i64,
    pub fehler: i64,
    pub ausgenommen: i64,
    pub nicht_lesbar: i64,
    /// Verschlüsselt – wartet auf ein Gerät (spätere Stufe).
    pub verschluesselt: i64,
    /// Geschätzte Rechenzeit für das Offene (Sekunden).
    pub eta_sekunden: Option<i64>,
    pub modell: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stand {
    pub eingerichtet: bool,
    pub erreichbar: bool,
    pub ram_mb: Option<i64>,
    pub geladen: Vec<String>,
    pub ocr: Option<bool>,
    pub parallel: usize,
    pub nacht: String,
    pub stufen: Vec<StufenStand>,
}

pub async fn stand(state: &AppState) -> AppResult<Stand> {
    let zeilen: Vec<(String, i64)> = sqlx::query_as(
        "select zustand, count(*) from inhalt_auftraege where stufe = 'text' group by zustand",
    )
    .fetch_all(&state.pool)
    .await?;
    let zahl = |z: &str| {
        zeilen
            .iter()
            .find(|(n, _)| n == z)
            .map(|(_, c)| *c)
            .unwrap_or(0)
    };
    let (mittel_ms, modell): (Option<f64>, Option<String>) = sqlx::query_as(
        "select avg(dauer_ms)::float8,
                (array_agg(modell order by erledigt_at desc) filter (where modell is not null
                                                                       and modell <> 'GeoNames'))[1]
           from inhalt_auftraege
          where stufe = 'text' and zustand = 'fertig' and erledigt_at > now() - interval '7 days'",
    )
    .fetch_one(&state.pool)
    .await?;
    let offen = zahl("offen");
    let parallel = state.config.inhalt_parallel;
    let text = StufenStand {
        stufe: STUFE_TEXT,
        name: "Texte, Dokumente, Orte",
        aktiv: true,
        erfasst: zahl("fertig"),
        offen,
        fehler: zahl("fehler"),
        ausgenommen: zahl("ausgenommen"),
        nicht_lesbar: zahl("nicht_lesbar"),
        verschluesselt: zahl("geraet"),
        eta_sekunden: (offen > 0).then(|| {
            let ms = mittel_ms.unwrap_or(3000.0).max(200.0);
            (offen as f64 * ms / 1000.0 / parallel as f64).ceil() as i64
        }),
        modell,
    };
    let geplant = |stufe, name| StufenStand {
        stufe,
        name,
        ..Default::default()
    };
    let mut aus = Stand {
        eingerichtet: !state.config.inhalt_url.is_empty(),
        erreichbar: false,
        ram_mb: None,
        geladen: Vec::new(),
        ocr: None,
        parallel,
        nacht: format!(
            "{}–{} Uhr",
            state.config.inhalt_nacht.0, state.config.inhalt_nacht.1
        ),
        stufen: vec![
            text,
            geplant("bild", "Bilder und Videobilder"),
            geplant("ton", "Sprache in Videos"),
            geplant("gesicht", "Gesichter"),
        ],
    };
    if aus.eingerichtet {
        let status = tokio::time::timeout(
            Duration::from_secs(3),
            antwort::<serde_json::Value>(HTTP.get(format!("{}/status", state.config.inhalt_url))),
        )
        .await;
        if let Ok(Ok(s)) = status {
            aus.erreichbar = true;
            aus.ram_mb = s["ramMb"].as_i64();
            aus.ocr = s["ocr"].as_bool();
            aus.geladen = s["modelle"]
                .as_array()
                .map(|m| {
                    m.iter()
                        .filter(|x| x["geladen"].as_bool() == Some(true))
                        .filter_map(|x| x["name"].as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            if aus.stufen[0].modell.is_none() {
                aus.stufen[0].modell = s["textModell"].as_str().map(str::to_string);
            }
        }
    }
    Ok(aus)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn die_nacht_gilt_in_berliner_zeit_und_auch_ueber_mitternacht() {
        // 02:30 UTC im Winter = 03:30 in Berlin.
        let t = chrono::Utc
            .with_ymd_and_hms(2026, 12, 23, 2, 30, 0)
            .unwrap();
        assert!(ist_nacht((1, 6), t));
        assert!(!ist_nacht((4, 6), t));
        assert!(ist_nacht((22, 4), t));
        let mittag = chrono::Utc
            .with_ymd_and_hms(2026, 12, 23, 11, 0, 0)
            .unwrap();
        assert!(!ist_nacht((22, 4), mittag));
    }

    #[test]
    fn lesbar_sind_pdf_office_und_text() {
        assert!(text_lesbar("application/pdf"));
        assert!(text_lesbar("text/plain; charset=utf-8"));
        assert!(text_lesbar(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        ));
        assert!(!text_lesbar("application/zip"));
        assert!(!text_lesbar("application/octet-stream"));
    }
}
