//! Inhaltssuche („Nach Inhalt suchen“) – Inhalte erschliessen, Stufen 1 bis 4.
//!
//! # Was erfasst wird
//!
//!   * **Text** aus PDFs (Textschicht, gescannte Seiten per OCR), Office-
//!     Dokumenten (docx/xlsx/pptx, odt/ods/odp) und Textdateien – als
//!     deutscher Volltext (`inhalt_stuecke.tsv`) und als Bedeutung (ein
//!     Vektor je Stück, `vektor`).
//!   * **Orte** aus den GPS-Daten von Fotos (EXIF) und Videos, offline zum
//!     nächsten Ort aufgelöst (GeoNames, CC BY 4.0) – „Fotos München“.
//!   * **Bilder** (Stufe 2, [`bild`]): was auf Fotos und in Videos zu sehen
//!     ist („grüner Hut“), und Text in Fotos.
//!   * **Gesprochenes** (Stufe 3, [`ton`]): Mitschrift von Audiodateien,
//!     Sprachnachrichten und Videos, mit der Stelle.
//!   * **Personen** (Stufe 4, [`gesicht`]): nur Leute, die zugestimmt haben;
//!     dazu Markierungen von Hand ([`personen`]).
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
//! Ende-zu-Ende verschlüsselte Dateien erfasst nie der Server, sondern ein
//! Gerät ihrer Besitzerin (Zustand `geraet`, siehe [`geraet`]). Niemand
//! erfasst Tresordateien und
//! alles, was die Besitzerin von der Kontextsuche ausgenommen hat
//! (`inhalt_durchsuchbar`, Migration 0114). Wird eine Datei später
//! ausgenommen, verschwinden ihre Inhaltsdaten (`ausnehmen`, `abgleichen`);
//! wird es zurückgenommen, wird sie neu erfasst.
//!
//! Alles liegt im Schema der Instanz (`state.pool`); der Dienst läuft je
//! Instanz (`instanzen::dienste`).

pub mod anfrage;
mod bild;
pub mod geraet;
pub mod gesicht;
pub mod gps;
mod lesefehler;
pub mod mitschrift;
pub mod personen;
pub mod stelle;
pub mod suche;
pub mod ton;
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

/// Texte, Dokumente, Orte aus Fotos.
pub const STUFE_TEXT: &str = "text";
/// Fotos und Videobilder.
pub const STUFE_BILD: &str = "bild";
/// Gesprochenes.
pub const STUFE_TON: &str = "ton";
/// Personen – nur, solange es Vorlagen zum Vergleichen gibt.
pub const STUFE_GESICHT: &str = "gesicht";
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
    /// Diese Art kann der Dienst nicht lesen (keine Bildspur …).
    NichtLesbar,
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
    /// Konnte der Dienst dabei auch Handschrift lesen?
    #[serde(default)]
    handschrift: bool,
    /// Stammt Text aus einem Bild (Scan)? Dann verzeiht die Suche Lesefehler.
    #[serde(default)]
    ocr: bool,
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
        415 => DienstFehler::NichtLesbar,
        413 | 422 => DienstFehler::Datei(text),
        502..=504 => DienstFehler::Weg,
        // Der Dienst ist noch die Fassung ohne diese Stufe (mitten im
        // Ausrollen): warten statt scheitern.
        404 if text.contains("unbekannt") => DienstFehler::Weg,
        _ => DienstFehler::Anders(format!("{status}: {text}")),
    })
}

/// Texte einbetten (Anfrage oder Stücke). `None`-Fehler: Dienst fehlt.
/// `stufe` `bild`: als Suchtext für Bilder (anderes Modell, andere Länge).
pub async fn einbetten(
    url: &str,
    stufe: &str,
    texte: &[String],
) -> Result<Einbettung, DienstFehler> {
    if url.is_empty() {
        return Err(DienstFehler::Weg);
    }
    antwort(
        HTTP.post(format!("{url}/einbetten"))
            .json(&serde_json::json!({ "texte": texte, "stufe": stufe })),
    )
    .await
}

/// Eine zuletzt eingebettete Anfrage.
type Gemerkt = (String, String, Vec<f32>);

/// So lange wartet eine Suche auf die Bedeutung: Das Modell wird im Leerlauf
/// entladen und muss dann erst wieder in den Speicher (auf einem kleinen
/// Server mehrere Sekunden, neben anderer Arbeit länger).
const SUCHE_WARTET: Duration = Duration::from_secs(20);

/// Für eine Suchanfrage: kurz warten, sonst ohne Bedeutung weitersuchen. Das
/// Rechnen läuft dann zu Ende – die nächste gleiche Suche hat es gleich.
pub async fn anfrage_einbetten(url: &str, stufe: &str, text: &str) -> Option<Vec<f32>> {
    if let Some(v) = ZULETZT.lock().ok().and_then(|z| {
        z.iter()
            .find(|(s, t, _)| s == stufe && t == text)
            .map(|(_, _, v)| v.clone())
    }) {
        return Some(v);
    }
    let (url, stufe, text) = (url.to_string(), stufe.to_string(), text.to_string());
    let arbeit = tokio::spawn(async move { einbetten_und_merken(&url, &stufe, &text).await });
    tokio::time::timeout(SUCHE_WARTET, arbeit)
        .await
        .ok()?
        .ok()?
}

static ZULETZT: LazyLock<std::sync::Mutex<Vec<Gemerkt>>> = LazyLock::new(Default::default);

async fn einbetten_und_merken(url: &str, stufe: &str, text: &str) -> Option<Vec<f32>> {
    let texte = [text.to_string()];
    let e = match einbetten(url, stufe, &texte).await {
        Ok(e) => e,
        Err(fehler) => {
            tracing::warn!(stufe, ?fehler, "Inhaltssuche: Suchtext nicht eingebettet");
            return None;
        }
    };
    let v = e.vektoren.into_iter().next()?;
    if let Ok(mut z) = ZULETZT.lock() {
        if z.len() >= 128 {
            z.remove(0);
        }
        z.push((stufe.to_string(), text.to_string(), v.clone()));
    }
    Some(v)
}

/* ---------- Aufträge ---------- */

/// Aufträge für Familien ohne Auftrag anlegen. `alle`: über alle Dateien,
/// sonst nur die der letzten Stunde (billig, jede Runde).
pub async fn anlegen(pool: &PgPool, alle: bool) -> AppResult<u64> {
    let mut n = geraet::anlegen(pool, alle, ANLEGEN_JE_RUNDE).await?;
    for (stufe, welche) in stufen(pool).await? {
        n += sqlx::query(&format!(
            "insert into inhalt_auftraege (wurzel_id, stufe, besitzer_id, angelegt_at)
             select distinct on (w) w, $2, a.besitzer_id, a.created_at
               from attachments a
               cross join lateral (select coalesce(a.wurzel_id, a.id) as w) f
              where a.status = 'ready' and {welche} and not {}
                and ($1 or a.created_at > now() - interval '1 hour')
                and not exists (select 1 from inhalt_auftraege j
                                 where j.wurzel_id = f.w and j.stufe = $2)
              order by w, a.created_at
              limit {ANLEGEN_JE_RUNDE}
             on conflict do nothing",
            geraet::OPAK
        ))
        .bind(alle)
        .bind(stufe)
        .execute(pool)
        .await?
        .rows_affected();
    }
    Ok(n)
}

/// Welche Stufe welche Dateien ansieht. Gesichter nur, wenn jemand zugestimmt
/// hat – sonst gibt es nichts zu vergleichen.
async fn stufen(pool: &PgPool) -> AppResult<Vec<(&'static str, &'static str)>> {
    let mut liste = vec![
        (STUFE_TEXT, "a.kind in ('image', 'file')"),
        (STUFE_BILD, BILD_ODER_VIDEO),
    ];
    if gesicht::noetig(pool).await? {
        liste.push((STUFE_GESICHT, BILD_ODER_VIDEO));
    }
    liste.push((STUFE_TON, TON_ODER_VIDEO));
    Ok(liste)
}

/// So viele Aufträge je Stufe und Runde.
const ANLEGEN_JE_RUNDE: u64 = 5000;

/// Was Stufe 2 ansieht: Fotos und Videos, auch als Datei hochgeladene.
const BILD_ODER_VIDEO: &str =
    "(a.kind in ('image', 'video') or (a.kind = 'file' and a.mime ~ '^(image|video)/'))";

/// Was Stufe 3 anhört: Ton und Videos, auch als Datei hochgeladene.
const TON_ODER_VIDEO: &str =
    "(a.kind in ('audio', 'video') or (a.kind = 'file' and a.mime ~ '^(audio|video)/'))";

/// Die Inhaltsdaten dieser Familien löschen (Texte, Vektoren, Orte).
async fn daten_loeschen(conn: &mut sqlx::PgConnection, wurzeln: &[Uuid]) -> AppResult<()> {
    for tabelle in ["inhalt_stuecke", "inhalt_orte"] {
        sqlx::query(&format!("delete from {tabelle} where wurzel_id = any($1)"))
            .bind(wurzeln)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Nachträglich verschlüsselt: Was der Server vorher aus dem Klartext gelesen
/// hat, verschwindet; der Auftrag wartet auf ein Gerät.
pub async fn verschluesselt(conn: &mut sqlx::PgConnection, wurzeln: &[Uuid]) -> AppResult<()> {
    daten_loeschen(conn, wurzeln).await?;
    sqlx::query(
        "update inhalt_auftraege
            set zustand = 'geraet', modell = null, fehler = null, stand_ms = 0, lease_bis = null,
                erledigt_at = null, stuecke_gesamt = null
          where wurzel_id = any($1)",
    )
    .bind(wurzeln)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Der Inhalt einer Datei hat sich geändert (`services/office.rs`): Bisher
/// Erfasstes verschwindet, der Auftrag entsteht neu ([`gleich`]). Was von der
/// Suche ausgenommen ist, bleibt es.
pub async fn neu_erfassen(conn: &mut sqlx::PgConnection, wurzel: Uuid) -> AppResult<()> {
    daten_loeschen(conn, &[wurzel]).await?;
    sqlx::query(
        "delete from inhalt_auftraege
          where wurzel_id = $1 and zustand not in ('geraet', 'ausgenommen')",
    )
    .bind(wurzel)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Inhaltsdaten dieser Familien löschen und den Auftrag ruhen lassen –
/// beim Setzen von „Von der Kontextsuche ausnehmen“.
pub async fn ausnehmen(conn: &mut sqlx::PgConnection, wurzeln: &[Uuid]) -> AppResult<()> {
    daten_loeschen(conn, wurzeln).await?;
    sqlx::query(
        "update inhalt_auftraege set zustand = 'ausgenommen', erledigt_at = now(), fehler = null,
                stand_ms = 0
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
    let mut conn = pool.acquire().await?;
    gesicht::leere_auftraege(&mut conn).await?;
    drop(conn);
    // Verschlüsselt, seit sie erfasst wurden (Netz unter `verschluesselt`).
    let geheim: Vec<Uuid> = sqlx::query_scalar(
        "select distinct j.wurzel_id from inhalt_auftraege j
           join e2e_dateien e on e.wurzel_id = j.wurzel_id
          where j.zustand <> 'geraet' and e.zustand = 'verschluesselt'",
    )
    .fetch_all(pool)
    .await?;
    if !geheim.is_empty() {
        let mut tx = pool.begin().await?;
        verschluesselt(&mut tx, &geheim).await?;
        tx.commit().await?;
    }
    geraet::abgleichen(pool).await?;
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

/// HEIC-Fotos, die eine ältere Fassung des Dienstes nicht lesen konnte, noch
/// einmal – sobald der Dienst sagt, dass er es kann. Das hängt nicht an der
/// Migration: Beim Ausrollen startet die API womöglich vor dem neuen Dienst.
/// Kaputte HEIC-Dateien melden sich als `fehler` und kommen nicht wieder.
pub async fn heif_nachholen(state: &AppState) -> AppResult<u64> {
    if state.config.inhalt_url.is_empty() {
        return Ok(0);
    }
    let wartet: bool = sqlx::query_scalar(&format!("select exists ({HEIF_ALT})"))
        .bind(MAX_BYTES)
        .fetch_one(&state.pool)
        .await?;
    if !wartet {
        return Ok(0);
    }
    let status = tokio::time::timeout(
        Duration::from_secs(5),
        antwort::<serde_json::Value>(HTTP.get(format!("{}/status", state.config.inhalt_url))),
    )
    .await;
    if !matches!(status, Ok(Ok(s)) if s["heif"].as_bool() == Some(true)) {
        return Ok(0);
    }
    Ok(sqlx::query(&format!(
        "update inhalt_auftraege set zustand = 'offen', versuche = 0, fehler = null,
                naechster_at = null, erledigt_at = null
          where stufe = 'bild' and zustand = 'nicht_lesbar' and wurzel_id in ({HEIF_ALT})"
    ))
    .bind(MAX_BYTES)
    .execute(&state.pool)
    .await?
    .rows_affected())
}

/// Fotos, die vor den Ausschnitten erfasst wurden, noch einmal – sobald der
/// Dienst sie liefert. Bis dahin findet die Suche sie wie bisher; die alten
/// Stücke weichen erst mit den neuen, in einer Transaktion. Wie alles Ältere
/// kommen sie nachts dran.
pub async fn ausschnitte_nachholen(state: &AppState) -> AppResult<u64> {
    if state.config.inhalt_url.is_empty() {
        return Ok(0);
    }
    let wartet: bool = sqlx::query_scalar(&format!("select exists ({OHNE_AUSSCHNITTE})"))
        .fetch_one(&state.pool)
        .await?;
    if !wartet {
        return Ok(0);
    }
    let status = tokio::time::timeout(
        Duration::from_secs(5),
        antwort::<serde_json::Value>(HTTP.get(format!("{}/status", state.config.inhalt_url))),
    )
    .await;
    if !matches!(status, Ok(Ok(s)) if s["ausschnitte"].as_bool() == Some(true)) {
        return Ok(0);
    }
    Ok(sqlx::query(&format!(
        "update inhalt_auftraege set zustand = 'offen', versuche = 0, fehler = null,
                naechster_at = null, erledigt_at = null
          where stufe = 'bild' and zustand = 'fertig' and wurzel_id in ({OHNE_AUSSCHNITTE})"
    ))
    .execute(&state.pool)
    .await?
    .rows_affected())
}

/// Das ganze Foto hat einen Vektor (und keine Zeit: kein Video), Teile fehlen.
const OHNE_AUSSCHNITTE: &str = "select s.wurzel_id from inhalt_stuecke s
      join inhalt_auftraege j on j.wurzel_id = s.wurzel_id and j.stufe = 'bild'
     where s.stufe = 'bild' and s.stueck = 0 and s.von is null and s.vektor is not null
       and j.zustand = 'fertig'
       and not exists (select 1 from inhalt_stuecke t
                        where t.wurzel_id = s.wurzel_id and t.stufe = 'bild' and t.stueck >= 10)";

/// Fotos, PDF und Office-Dateien, die noch ohne das Handschrift-Modell gelesen wurden, noch
/// einmal – sobald der Dienst es hat. Welche, sagt er selbst je Antwort.
pub async fn handschrift_nachholen(state: &AppState) -> AppResult<u64> {
    if state.config.inhalt_url.is_empty() {
        return Ok(0);
    }
    let wartet: bool = sqlx::query_scalar(&format!("select exists ({OHNE_HANDSCHRIFT})"))
        .fetch_one(&state.pool)
        .await?;
    if !wartet {
        return Ok(0);
    }
    let status = tokio::time::timeout(
        Duration::from_secs(5),
        antwort::<serde_json::Value>(HTTP.get(format!("{}/status", state.config.inhalt_url))),
    )
    .await;
    // Und er muss quer Liegendes schon aufrichten (Lesart 2).
    let bereit = matches!(status, Ok(Ok(s)) if s["handschrift"].as_bool() == Some(true)
        && s["lesart"].as_i64() >= Some(2));
    if !bereit {
        return Ok(0);
    }
    Ok(sqlx::query(&format!(
        "update inhalt_auftraege u set zustand = 'offen', versuche = 0, fehler = null,
                naechster_at = null, erledigt_at = null
           from ({OHNE_HANDSCHRIFT}) alt
          where u.wurzel_id = alt.wurzel_id and u.stufe = alt.stufe and u.zustand = 'fertig'"
    ))
    .execute(&state.pool)
    .await?
    .rows_affected())
}

/// Stufe `bild` ohne Zeit an den Stücken: ein Foto, kein Video.
const OHNE_HANDSCHRIFT: &str = "select j.wurzel_id, j.stufe from inhalt_auftraege j
     where j.zustand = 'fertig' and not j.handschrift
       and case j.stufe
           when 'bild' then exists (select 1 from inhalt_stuecke s
                                     where s.wurzel_id = j.wurzel_id and s.stufe = 'bild'
                                       and s.stueck = 0 and s.von is null)
           when 'text' then exists (select 1 from attachments a
                                     where (a.id = j.wurzel_id or a.wurzel_id = j.wurzel_id)
                                       and (a.mime ilike 'application/pdf%'
                                            or a.mime ~* '(openxmlformats|opendocument)'))
           else false end";

/// Vermerken, dass der Dienst dabei auch Handschrift lesen konnte.
pub(super) async fn handschrift_merken(
    conn: &mut sqlx::PgConnection,
    wurzel: Uuid,
    stufe: &str,
    konnte: bool,
) -> Result<(), sqlx::Error> {
    sqlx::query("update inhalt_auftraege set handschrift = $3 where wurzel_id = $1 and stufe = $2")
        .bind(wurzel)
        .bind(stufe)
        .bind(konnte)
        .execute(conn)
        .await?;
    Ok(())
}

const HEIF_ALT: &str = "select j.wurzel_id from inhalt_auftraege j
      join attachments a on (a.id = j.wurzel_id or a.wurzel_id = j.wurzel_id)
     where j.stufe = 'bild' and j.zustand = 'nicht_lesbar' and a.status = 'ready'
       and a.size <= $1 and a.mime ~* '^image/(heic|heif|avif)'";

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
pub(super) struct Datei {
    kind: String,
    mime: String,
    storage_key: String,
    size: i64,
    ablage: String,
    duration_ms: Option<i32>,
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
    /// Ein Stück geschafft, der Rest kommt bald wieder dran.
    Weiter,
    /// Inzwischen ausgenommen, verschlüsselt oder gelöscht: nichts ändern.
    Ueberholt,
}

/// Die Datei einer Familie, am liebsten die auf der Platte.
async fn datei_holen(pool: &PgPool, wurzel: Uuid) -> AppResult<Option<Datei>> {
    Ok(sqlx::query_as(
        "select a.kind, a.mime, a.storage_key, a.size, a.ablage, a.duration_ms,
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
    .await?)
}

/// Eine Familie erfassen. `nacht`: auch Dateien von der Storage Box.
async fn erfassen(
    state: &AppState,
    wurzel: Uuid,
    stufe: &str,
    nacht: bool,
) -> Result<Ergebnis, DienstFehler> {
    let anders = |f: crate::error::AppError| DienstFehler::Anders(f.to_string());
    let pool = &state.pool;
    let datei = datei_holen(pool, wurzel).await.map_err(anders)?;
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
    if stufe != STUFE_TEXT {
        if kalt && !nacht {
            return Ok(Ergebnis::Spaeter);
        }
        if kalt {
            kalt_merken(pool, wurzel, stufe).await.map_err(anders)?;
        }
        return match stufe {
            STUFE_TON => ton::erfassen(state, wurzel, &datei, kalt).await,
            STUFE_GESICHT => gesicht::erfassen(state, wurzel, &datei, kalt).await,
            _ => bild::erfassen(state, wurzel, &datei, kalt).await,
        };
    }
    let _platz = ampel(state.config.inhalt_parallel).acquire().await;
    let bild = datei.kind == "image" && crate::services::aufnahme::lesbar(&datei.mime);
    let text = datei.kind == "file" && text_lesbar(&datei.mime);
    if !(bild || text) || datei.size > MAX_BYTES {
        return Ok(Ergebnis::Zustand("nicht_lesbar"));
    }
    if kalt && !nacht {
        return Ok(Ergebnis::Spaeter);
    }
    if kalt {
        kalt_merken(pool, wurzel, stufe).await.map_err(anders)?;
    }

    if bild {
        // Nur der Kopf (EXIF) – nie das ganze Foto.
        let laenge = crate::services::aufnahme::KOPF.min(datei.size.max(1) as u64);
        let kopf = kopf_lesen(state.storage.as_ref(), &datei.storage_key, laenge).await;
        let ort = match kopf.as_deref() {
            Some(kopf) if crate::services::heif::ist_heif(&datei.mime) => {
                crate::services::aufnahme::heif_exif(
                    state.storage.as_ref(),
                    &datei.storage_key,
                    kopf,
                )
                .await
                .and_then(|exif| gps::aus_tiff(&exif))
            }
            Some(kopf) => gps::aus_bild(kopf),
            None => None,
        };
        let Some((lat, lon)) = ort else {
            return Ok(Ergebnis::Fertig { modell: None });
        };
        ort_merken(state, wurzel, stufe, lat, lon).await?;
        return Ok(Ergebnis::Fertig {
            modell: Some("GeoNames".into()),
        });
    }

    let rumpf = rumpf(state, &datei, kalt).await?;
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
    let (handschrift, gelesen) = (extrakt.handschrift, extrakt.ocr);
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
        Some(einbetten(url, STUFE_TEXT, &texte).await?)
    };
    let modell = einbettung.as_ref().map(|e| e.modell.clone());
    let mut tx = pool.begin().await.map_err(|f| anders(f.into()))?;
    if !noch_erlaubt(&mut tx, wurzel, stufe).await.map_err(anders)? {
        return Ok(Ergebnis::Ueberholt);
    }
    handschrift_merken(&mut tx, wurzel, stufe, handschrift)
        .await
        .map_err(|f| anders(f.into()))?;
    sqlx::query("update inhalt_auftraege set gelesen = $2 where wurzel_id = $1 and stufe = 'text'")
        .bind(wurzel)
        .bind(gelesen)
        .execute(&mut *tx)
        .await
        .map_err(|f| anders(f.into()))?;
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

async fn kalt_merken(pool: &PgPool, wurzel: Uuid, stufe: &str) -> AppResult<()> {
    sqlx::query("update inhalt_auftraege set kalt = true where wurzel_id = $1 and stufe = $2")
        .bind(wurzel)
        .bind(stufe)
        .execute(pool)
        .await?;
    Ok(())
}

/// Vor dem Schreiben: Ist der Auftrag noch offen? Wer die Datei während des
/// Erfassens ausnimmt oder verschlüsselt, soll danach nichts davon im Index
/// finden. Die Zeile bleibt bis zum Ende der Transaktion gesperrt.
async fn noch_erlaubt(conn: &mut sqlx::PgConnection, wurzel: Uuid, stufe: &str) -> AppResult<bool> {
    let zustand: Option<String> = sqlx::query_scalar(
        "select zustand from inhalt_auftraege where wurzel_id = $1 and stufe = $2 for update",
    )
    .bind(wurzel)
    .bind(stufe)
    .fetch_optional(conn)
    .await?;
    Ok(zustand.as_deref() == Some("offen"))
}

/// GPS → nächster Ort (offline im Dienst) → `inhalt_orte`.
async fn ort_merken(
    state: &AppState,
    wurzel: Uuid,
    stufe: &str,
    lat: f64,
    lon: f64,
) -> Result<(), DienstFehler> {
    let anders = |f: crate::error::AppError| DienstFehler::Anders(f.to_string());
    let url = state.config.inhalt_url.as_str();
    let ort: Ort = antwort(HTTP.get(format!("{url}/ort?lat={lat}&lon={lon}"))).await?;
    let Some(name) = ort.name.filter(|n| !n.is_empty()) else {
        return Ok(());
    };
    let mut tx = state.pool.begin().await.map_err(|f| anders(f.into()))?;
    if !noch_erlaubt(&mut tx, wurzel, stufe).await.map_err(anders)? {
        return Ok(());
    }
    sqlx::query(
        "insert into inhalt_orte (wurzel_id, stufe, lat, lon, name, land, woerter)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (wurzel_id) do update
           set stufe = $2, lat = $3, lon = $4, name = $5, land = $6, woerter = $7",
    )
    .bind(wurzel)
    .bind(stufe)
    .bind(lat)
    .bind(lon)
    .bind(name)
    .bind(ort.land.unwrap_or_default())
    .bind(ort.woerter)
    .execute(&mut *tx)
    .await
    .map_err(|f| anders(f.into()))?;
    tx.commit().await.map_err(|f| anders(f.into()))
}

/// Gedrosselt: Die Box teilen sich Sicherung, Auslagern und Abruf.
pub(super) fn gedrosselt(strom: crate::storage::ByteStream) -> crate::storage::ByteStream {
    Box::pin(strom.then(|teil| async move {
        if let Ok(t) = &teil {
            let ms = (t.len() as u64).saturating_mul(1000) / KALT_RATE;
            tokio::time::sleep(Duration::from_millis(ms)).await;
        }
        teil
    }))
}

/// Die ganze Datei als Rumpf für den Dienst – gestreamt.
async fn rumpf(state: &AppState, datei: &Datei, kalt: bool) -> Result<reqwest::Body, DienstFehler> {
    let strom = state
        .storage
        .read(&datei.storage_key, None)
        .await
        .map_err(|f| DienstFehler::Anders(f.to_string()))?
        .ok_or_else(|| DienstFehler::Datei("Datei fehlt in der Ablage".into()))?
        .stream;
    Ok(reqwest::Body::wrap_stream(if kalt {
        gedrosselt(strom)
    } else {
        strom
    }))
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

/// Einen Auftrag bearbeiten und sein Ergebnis eintragen. `false`: Der Dienst
/// ist nicht erreichbar oder die Datei ist jetzt nicht dran.
async fn bearbeiten(state: &AppState, wurzel: Uuid, stufe: &str, nacht: bool) -> bool {
    lease(&state.pool, wurzel, stufe).await;
    let start = Instant::now();
    let ergebnis = erfassen(state, wurzel, stufe, nacht).await;
    let ms = start.elapsed().as_millis().min(i32::MAX as u128) as i32;
    let pool = &state.pool;
    let mut weiter = true;
    // (Zustand, Modell, Fehler); `None`: bleibt offen, kein Fehlversuch.
    let (zustand, modell, fehler) = match ergebnis {
        Ok(Ergebnis::Fertig { modell }) => ("fertig", modell, None),
        Ok(Ergebnis::Zustand(zustand)) => (zustand, None, None),
        Err(DienstFehler::NichtLesbar) => ("nicht_lesbar", None, None),
        Err(DienstFehler::Datei(text)) => ("fehler", None, Some(text)),
        Ok(Ergebnis::Ueberholt) => return true,
        Ok(Ergebnis::Weiter) => ("weiter", None, None),
        Ok(Ergebnis::Spaeter) | Err(DienstFehler::Weg) => {
            // Kurz zurückstellen, sonst griffe die nächste Runde sofort
            // wieder dieselben und käme an den übrigen nie vorbei.
            weiter = false;
            ("offen", None, None)
        }
        Err(DienstFehler::Anders(text)) => {
            tracing::warn!(%wurzel, stufe, fehler = %text, "Inhaltssuche: Erfassen gescheitert");
            ("versuch", None, Some(text))
        }
    };
    // Nur, solange der Auftrag offen ist: Ausnehmen und Verschlüsseln gelten.
    let gesetzt = sqlx::query(
        "update inhalt_auftraege
            set zustand = case when $3 = 'versuch'
                               then case when versuche + 1 >= $7 then 'fehler' else 'offen' end
                               when $3 = 'weiter' then 'offen'
                               else $3 end,
                modell = coalesce($4, modell),
                fehler = $5,
                versuche = case when $3 = 'weiter' then 0 else versuche end
                         + case when $5::text is null then 0 else 1 end,
                naechster_at = case $3 when 'versuch' then now() + make_interval(hours => power(2, versuche)::int)
                                       when 'offen' then now() + interval '2 minutes' end,
                erledigt_at = case when $3 in ('versuch', 'offen', 'weiter') then null else now() end,
                fortschritt_at = case when $3 = 'fertig' then now() else fortschritt_at end,
                -- Gesprochenes kommt in mehreren Runden zusammen.
                dauer_ms = case when $3 in ('fertig', 'weiter')
                                then $6 + case when stufe = 'ton' then coalesce(dauer_ms, 0) else 0 end
                                else dauer_ms end,
                lease_bis = null
          where wurzel_id = $1 and stufe = $2 and zustand = 'offen'",
    )
    .bind(wurzel)
    .bind(stufe)
    .bind(zustand)
    .bind(modell)
    .bind(fehler)
    .bind(ms)
    .bind(MAX_VERSUCHE)
    .execute(pool)
    .await;
    if let Err(fehler) = gesetzt {
        tracing::warn!(%fehler, "Inhaltssuche: Ergebnis nicht gespeichert");
    }
    if weiter && war_kalt(pool, wurzel, stufe).await {
        tokio::time::sleep(Duration::from_secs(state.config.inhalt_kalt_pause_s)).await;
    }
    weiter
}

/// Den Anspruch auf einen Auftrag verlängern (ein Video dauert länger).
async fn lease(pool: &PgPool, wurzel: Uuid, stufe: &str) {
    let _ = sqlx::query(
        "update inhalt_auftraege set lease_bis = now() + interval '10 minutes'
          where wurzel_id = $1 and stufe = $2",
    )
    .bind(wurzel)
    .bind(stufe)
    .execute(pool)
    .await;
}

async fn war_kalt(pool: &PgPool, wurzel: Uuid, stufe: &str) -> bool {
    sqlx::query_scalar::<_, bool>(
        "select kalt from inhalt_auftraege where wurzel_id = $1 and stufe = $2",
    )
    .bind(wurzel)
    .bind(stufe)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .unwrap_or(false)
}

/// Eine Runde: offene Aufträge beanspruchen (Lease 10 Minuten) und
/// bearbeiten, höchstens `INHALT_PARALLEL` gleichzeitig. Frische Uploads
/// zuerst, dann Texte vor Bildern vor Personen vor Gesprochenem. Gibt zurück, wie viele vorankamen.
pub async fn runde(state: &AppState, nacht: bool, anzahl: i64) -> AppResult<usize> {
    if state.config.inhalt_url.is_empty() {
        return Ok(0);
    }
    let auftraege: Vec<(Uuid, String)> = sqlx::query_as(
        "with w as (
           select j.wurzel_id, j.stufe from inhalt_auftraege j
            where (j.stufe in ('text', 'bild', 'ton') or (j.stufe = 'gesicht' and $3))
              and j.zustand = 'offen'
              and (j.naechster_at is null or j.naechster_at <= now())
              and (j.lease_bis is null or j.lease_bis < now())
              and ($2 or j.angelegt_at > now() - interval '2 days')
            order by j.angelegt_at > now() - interval '2 days' desc,
                     array_position(array['text', 'bild', 'gesicht', 'ton'], j.stufe),
                     j.angelegt_at desc
            limit $1
            for update skip locked)
         update inhalt_auftraege j set lease_bis = now() + interval '10 minutes'
           from w where j.wurzel_id = w.wurzel_id and j.stufe = w.stufe
         returning j.wurzel_id, j.stufe",
    )
    .bind(anzahl)
    .bind(nacht)
    .bind(gesicht::noetig(&state.pool).await?)
    .fetch_all(&state.pool)
    .await?;
    let ergebnisse: Vec<bool> = futures_util::stream::iter(auftraege)
        .map(|(w, stufe)| async move { bearbeiten(state, w, &stufe, nacht).await })
        .buffer_unordered(state.config.inhalt_parallel)
        .collect()
        .await;
    Ok(ergebnisse.into_iter().filter(|ok| *ok).count())
}

/// Gleich nach dem Hochladen: Aufträge anlegen und (mit Dienst) erfassen.
pub fn gleich(state: &AppState, id: Uuid) {
    let state = state.clone();
    tokio::spawn(async move {
        for (stufe, welche) in stufen(&state.pool).await.unwrap_or_default() {
            let mit_dienst = !state.config.inhalt_url.is_empty();
            // Neu und gleich beansprucht – die Runde nimmt ihn dann nicht auch.
            let wurzel: Option<Uuid> = sqlx::query_scalar(&format!(
                "insert into inhalt_auftraege (wurzel_id, stufe, besitzer_id, lease_bis)
                 select coalesce(a.wurzel_id, a.id), $2, a.besitzer_id,
                        case when $3 then now() + interval '10 minutes' end
                   from attachments a
                  where a.id = $1 and a.status = 'ready' and {welche}
                 on conflict do nothing
                 returning wurzel_id"
            ))
            .bind(id)
            .bind(stufe)
            .bind(mit_dienst)
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten();
            if let (Some(wurzel), true) = (wurzel, mit_dienst) {
                bearbeiten(&state, wurzel, stufe, false).await;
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
                match heif_nachholen(&state).await {
                    Ok(0) => {}
                    Ok(n) => tracing::info!(n, "Inhaltssuche: HEIC-Fotos noch einmal"),
                    Err(fehler) => {
                        tracing::warn!(%fehler, "Inhaltssuche: HEIC-Fotos nicht vorgemerkt");
                    }
                }
                match handschrift_nachholen(&state).await {
                    Ok(0) => {}
                    Ok(n) => tracing::info!(n, "Inhaltssuche: noch einmal, mit Handschrift"),
                    Err(fehler) => {
                        tracing::warn!(%fehler, "Inhaltssuche: Handschrift nicht vorgemerkt");
                    }
                }
                match ausschnitte_nachholen(&state).await {
                    Ok(0) => {}
                    Ok(n) => tracing::info!(n, "Inhaltssuche: Fotos noch einmal, mit Ausschnitten"),
                    Err(fehler) => {
                        tracing::warn!(%fehler, "Inhaltssuche: Fotos nicht vorgemerkt");
                    }
                }
            }
            if let Err(fehler) = gesicht::vorlagen_nachholen(&state).await {
                tracing::warn!(%fehler, "Gesichtsvorlagen nicht berechnet");
            }
            match anlegen(&state.pool, alle).await {
                // Viel Altes: gleich in der nächsten Runde weiter anlegen.
                Ok(n) if alle && n >= ANLEGEN_JE_RUNDE => zuletzt_alle = None,
                Ok(_) => {}
                Err(fehler) => {
                    tracing::warn!(%fehler, "Inhaltssuche: Aufträge anlegen gescheitert");
                }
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
    /// Verschlüsselt – Sache der Geräte …
    pub verschluesselt: i64,
    /// … und davon schon dort erfasst.
    pub auf_geraeten: i64,
    /// Geschätzte Rechenzeit für das Offene (Sekunden).
    pub eta_sekunden: Option<i64>,
    pub modell: Option<String>,
    /// Was diese Stufe nicht ganz erfasst (Grenze je Aufnahme).
    pub hinweis: Option<String>,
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
    pub gesichter: GesichterStand,
}

/// Was die Verwaltung an der Personensuche einstellt – nur Zahlen, keine Namen.
#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct GesichterStand {
    pub private_gruppen: bool,
    pub modell: String,
    pub zugestimmt: i64,
    pub privat: i64,
}

impl GesichterStand {
    async fn lesen(pool: &PgPool) -> AppResult<Self> {
        Ok(sqlx::query_as(
            "select e.private_gruppen, e.modell,
                    (select count(*) from gesicht_personen where art = 'konto') as zugestimmt,
                    (select count(*) from gesicht_personen where art = 'privat') as privat
               from gesicht_einstellungen e",
        )
        .fetch_one(pool)
        .await?)
    }
}

/// Eine Stufe aus den Aufträgen; `vorgabe_ms`: Dauer je Datei, solange noch
/// keine gemessen ist.
async fn stufen_stand(
    pool: &PgPool,
    parallel: usize,
    stufe: &'static str,
    name: &'static str,
    vorgabe_ms: f64,
) -> AppResult<StufenStand> {
    let zeilen: Vec<(String, i64)> = sqlx::query_as(
        "select zustand, count(*) from inhalt_auftraege where stufe = $1 group by zustand",
    )
    .bind(stufe)
    .fetch_all(pool)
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
          where stufe = $1 and zustand = 'fertig' and erledigt_at > now() - interval '7 days'",
    )
    .bind(stufe)
    .fetch_one(pool)
    .await?;
    let auf_geraeten: i64 = sqlx::query_scalar(
        "select count(*) from inhalt_auftraege
          where stufe = $1 and zustand = 'geraet' and erledigt_at is not null",
    )
    .bind(stufe)
    .fetch_one(pool)
    .await?;
    let offen = zahl("offen");
    Ok(StufenStand {
        stufe,
        name,
        aktiv: true,
        erfasst: zahl("fertig"),
        offen,
        fehler: zahl("fehler"),
        ausgenommen: zahl("ausgenommen"),
        nicht_lesbar: zahl("nicht_lesbar"),
        verschluesselt: zahl("geraet"),
        auf_geraeten,
        eta_sekunden: (offen > 0).then(|| {
            let ms = mittel_ms.unwrap_or(vorgabe_ms).max(200.0);
            (offen as f64 * ms / 1000.0 / parallel as f64).ceil() as i64
        }),
        modell,
        hinweis: None,
    })
}

pub async fn stand(state: &AppState) -> AppResult<Stand> {
    let parallel = state.config.inhalt_parallel;
    let text = stufen_stand(
        &state.pool,
        parallel,
        STUFE_TEXT,
        "Texte, Dokumente, Orte",
        3000.0,
    )
    .await?;
    let bilder = stufen_stand(
        &state.pool,
        parallel,
        STUFE_BILD,
        "Bilder und Videobilder",
        5000.0,
    )
    .await?;
    let mut ton = stufen_stand(
        &state.pool,
        parallel,
        STUFE_TON,
        "Gesprochenes in Audio und Video",
        60_000.0,
    )
    .await?;
    let gekuerzt: i64 = sqlx::query_scalar(
        "select count(*) from inhalt_auftraege
          where stufe = 'ton' and zustand = 'fertig' and gekuerzt",
    )
    .fetch_one(&state.pool)
    .await?;
    ton.hinweis = Some(format!(
        "je Aufnahme höchstens die ersten {} Stunden{}",
        ton::HOECHSTENS_MS / 3_600_000,
        match gekuerzt {
            0 => String::new(),
            1 => " (bei 1 Datei fehlt der Rest)".into(),
            n => format!(" (bei {n} Dateien fehlt der Rest)"),
        }
    ));
    let mut gesichter = stufen_stand(
        &state.pool,
        parallel,
        STUFE_GESICHT,
        "Personen auf Fotos und Videos",
        2000.0,
    )
    .await?;
    let g = GesichterStand::lesen(&state.pool).await?;
    gesichter.modell = Some(gesicht::modell_name(&g.modell).to_string());
    gesichter.hinweis = Some(match g.zugestimmt {
        0 if g.privat == 0 => "wartet, bis jemand zustimmt – vorher sucht niemand Gesichter".into(),
        0 => "niemand hat zugestimmt, nur private Gruppen".into(),
        1 => "1 Person hat zugestimmt".into(),
        n => format!("{n} Personen haben zugestimmt"),
    });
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
        stufen: vec![text, bilder, ton, gesichter],
        gesichter: g,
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
            for (stelle, feld) in [(0, "textModell"), (1, "bildModell"), (2, "tonModell")] {
                if aus.stufen[stelle].modell.is_none() {
                    aus.stufen[stelle].modell = s[feld].as_str().map(str::to_string);
                }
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
