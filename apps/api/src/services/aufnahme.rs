//! Wann ein Foto oder Video entstand – für die Dateisuche („Dezember 2025“).
//!
//! # Woher das Datum kommt
//!
//!   * **Vom Gerät beim Hochladen** (`aufgenommenAt` in `complete`): Fotos für
//!     den Chat werden in der App über eine Leinwand neu gerechnet, dabei geht
//!     EXIF absichtlich verloren (Aufnahmeort). Das Gerät liest das Datum
//!     vorher aus dem Original und schickt nur das Datum mit.
//!   * **Aus den Bytes** (dieser Dienst): EXIF `DateTimeOriginal` in JPEG,
//!     PNG (`eXIf`), WebP (`EXIF`) und HEIC/AVIF ([`super::heif`]) – so kommen Dokumente, Originale und
//!     Bilder aus der Sammlung an –, bei MP4/MOV `creation_time` aus `mvhd`
//!     (die App nullt beim Hochladen nur die Metadaten-Kästen mit Ort, nicht
//!     `mvhd`).
//!
//! Fehlt beides, sucht die Dateisuche nach dem Hochladedatum.
//!
//! # Der Dienst
//!
//! Alle halbe Minute eine Runde über höchstens [`RUNDE`] Dateien, bei denen
//! noch niemand nachgesehen hat (`aufnahme_geprueft is null`), neueste
//! zuerst: Neue Uploads sind damit Sekunden bis eine halbe Minute später
//! datiert, ältere kommen nach und nach dran. Gelesen werden nur die ersten
//! [`KOPF`] Bytes (bei einem MP4 mit `moov` am Ende dazu ein paar Kopfzeilen
//! der Kästen davor) – und nur, was auf der warmen Ablage liegt: Eine Datei
//! vom kalten Speicher zu holen, nur um ihr Datum zu lesen, wäre teurer als
//! das Datum wert ist. Verschlüsselte Dateien (Ende-zu-Ende) kann der Server
//! nicht lesen; sie gelten als geprüft.

use std::time::Duration;

use chrono::{DateTime, Datelike, FixedOffset, NaiveDateTime, TimeZone, Utc};
use futures_util::StreamExt;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;
use crate::state::AppState;
use crate::storage::{ByteRange, Storage};

/// So viele Dateien je Runde.
pub const RUNDE: i64 = 100;
/// So viel vom Anfang einer Datei wird gelesen.
pub const KOPF: u64 = 256 * 1024;
/// Takt des Dienstes.
const TAKT: Duration = Duration::from_secs(30);

/// Welche Dateiarten überhaupt ein Datum tragen können (nach MIME).
pub fn lesbar(mime: &str) -> bool {
    let mime = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    matches!(
        mime.as_str(),
        "image/jpeg"
            | "image/jpg"
            | "image/pjpeg"
            | "image/png"
            | "image/webp"
            | "image/heic"
            | "image/heif"
            | "image/avif"
            | "video/mp4"
            | "video/quicktime"
            | "video/x-m4v"
            | "video/3gpp"
    )
}

/// Ein Datum ist nur glaubhaft zwischen 1990 und morgen – Kameras ohne
/// gestellte Uhr schreiben 0, 1904, 1970 oder 2000-01-01.
pub fn glaubhaft(zeit: DateTime<Utc>) -> bool {
    zeit.year() >= 1990 && zeit <= Utc::now() + chrono::Duration::days(1)
}

/* ---------- EXIF ---------- */

fn u16_aus(b: &[u8], i: usize, le: bool) -> Option<u16> {
    let z = b.get(i..i + 2)?;
    Some(if le {
        u16::from_le_bytes([z[0], z[1]])
    } else {
        u16::from_be_bytes([z[0], z[1]])
    })
}

fn u32_aus(b: &[u8], i: usize, le: bool) -> Option<u32> {
    let z = b.get(i..i + 4)?;
    let z = [z[0], z[1], z[2], z[3]];
    Some(if le {
        u32::from_le_bytes(z)
    } else {
        u32::from_be_bytes(z)
    })
}

/// Die ASCII-Werte einer IFD (Kennung → Text) und der Zeiger auf die
/// Exif-IFD, falls es einen gibt.
fn ifd_lesen(tiff: &[u8], start: usize, le: bool) -> (Vec<(u16, String)>, Option<usize>) {
    let mut texte = Vec::new();
    let mut exif = None;
    let Some(anzahl) = u16_aus(tiff, start, le) else {
        return (texte, exif);
    };
    for n in 0..usize::from(anzahl).min(512) {
        let e = start + 2 + n * 12;
        let (Some(tag), Some(typ), Some(zahl)) = (
            u16_aus(tiff, e, le),
            u16_aus(tiff, e + 2, le),
            u32_aus(tiff, e + 4, le),
        ) else {
            break;
        };
        match (tag, typ) {
            (0x8769, 4) => exif = u32_aus(tiff, e + 8, le).map(|o| o as usize),
            (0x9003 | 0x9004 | 0x9011 | 0x9012, 2) => {
                let laenge = zahl as usize;
                let wert = if laenge <= 4 {
                    tiff.get(e + 8..e + 8 + laenge)
                } else {
                    u32_aus(tiff, e + 8, le)
                        .and_then(|o| tiff.get(o as usize..(o as usize).checked_add(laenge)?))
                };
                if let Some(wert) = wert {
                    let text: String = wert
                        .iter()
                        .take_while(|b| **b != 0)
                        .map(|b| *b as char)
                        .collect();
                    texte.push((tag, text));
                }
            }
            _ => {}
        }
    }
    (texte, exif)
}

/// `2025:12:24 18:30:00` (+ optional `+01:00`) → Zeitpunkt. Ohne Versatz gilt
/// die Uhr der Kamera als deutsche Zeit – wie überall sonst in dieser App.
pub fn exif_zeit(text: &str, versatz: Option<&str>) -> Option<DateTime<Utc>> {
    let text = text.trim();
    let naiv = NaiveDateTime::parse_from_str(text.get(..19)?, "%Y:%m:%d %H:%M:%S").ok()?;
    let zeit = match versatz.and_then(versatz_lesen) {
        Some(v) => v.from_local_datetime(&naiv).single()?.with_timezone(&Utc),
        None => chrono_tz::Europe::Berlin
            .from_local_datetime(&naiv)
            .earliest()?
            .with_timezone(&Utc),
    };
    glaubhaft(zeit).then_some(zeit)
}

fn versatz_lesen(text: &str) -> Option<FixedOffset> {
    let text = text.trim();
    let (vorzeichen, rest) = match text.chars().next()? {
        '+' => (1, &text[1..]),
        '-' => (-1, &text[1..]),
        _ => return None,
    };
    let (h, m) = rest.split_once(':')?;
    let sekunden = h.parse::<i32>().ok()? * 3600 + m.parse::<i32>().ok()? * 60;
    FixedOffset::east_opt(vorzeichen * sekunden)
}

/// Das Aufnahmedatum aus einem TIFF-Block (dem Inhalt eines EXIF-Segments).
pub fn aus_tiff(tiff: &[u8]) -> Option<DateTime<Utc>> {
    let le = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    if u16_aus(tiff, 2, le)? != 42 {
        return None;
    }
    let ifd0 = u32_aus(tiff, 4, le)? as usize;
    let (_, exif) = ifd_lesen(tiff, ifd0, le);
    let (texte, _) = ifd_lesen(tiff, exif?, le);
    let wert = |tag: u16| {
        texte
            .iter()
            .find(|(t, _)| *t == tag)
            .map(|(_, w)| w.as_str())
    };
    // Original vor Digitalisiert, je mit dem passenden Versatz.
    exif_zeit(wert(0x9003)?, wert(0x9011)).or_else(|| exif_zeit(wert(0x9004)?, wert(0x9012)))
}

/// EXIF-Block aus „Exif\0\0“ + TIFF oder blossem TIFF.
fn tiff_block(daten: &[u8]) -> &[u8] {
    daten.strip_prefix(b"Exif\0\0").unwrap_or(daten)
}

fn aus_jpeg(b: &[u8]) -> Option<DateTime<Utc>> {
    let mut i = 2;
    while i + 4 <= b.len() {
        if b[i] != 0xFF {
            return None;
        }
        let marke = b[i + 1];
        // Füllbytes und Marken ohne Länge.
        if marke == 0xFF {
            i += 1;
            continue;
        }
        if marke == 0xD8 || (0xD0..=0xD7).contains(&marke) {
            i += 2;
            continue;
        }
        // Bilddaten: Danach kommt kein EXIF mehr.
        if marke == 0xDA || marke == 0xD9 {
            return None;
        }
        let laenge = usize::from(u16::from_be_bytes([b[i + 2], b[i + 3]]));
        if laenge < 2 {
            return None;
        }
        let inhalt = b.get(i + 4..(i + 2 + laenge).min(b.len()))?;
        if marke == 0xE1 && inhalt.starts_with(b"Exif\0\0") {
            if let Some(zeit) = aus_tiff(tiff_block(inhalt)) {
                return Some(zeit);
            }
        }
        i += 2 + laenge;
    }
    None
}

fn aus_png(b: &[u8]) -> Option<DateTime<Utc>> {
    let mut i = 8;
    while i + 8 <= b.len() {
        let laenge = u32::from_be_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]) as usize;
        let typ = &b[i + 4..i + 8];
        if typ == b"IEND" {
            return None;
        }
        if typ == b"eXIf" {
            return aus_tiff(tiff_block(b.get(i + 8..(i + 8).checked_add(laenge)?)?));
        }
        i = i.checked_add(12)?.checked_add(laenge)?;
    }
    None
}

fn aus_webp(b: &[u8]) -> Option<DateTime<Utc>> {
    let mut i = 12;
    while i + 8 <= b.len() {
        let laenge = u32::from_le_bytes([b[i + 4], b[i + 5], b[i + 6], b[i + 7]]) as usize;
        if &b[i..i + 4] == b"EXIF" {
            return aus_tiff(tiff_block(b.get(i + 8..(i + 8).checked_add(laenge)?)?));
        }
        i = i.checked_add(8)?.checked_add(laenge + (laenge & 1))?;
    }
    None
}

/* ---------- MP4 / MOV ---------- */

/// Sekunden zwischen 1904-01-01 (Zeitrechnung von MP4) und 1970-01-01.
const MP4_EPOCHE: i64 = 2_082_844_800;

/// Kopf eines Kastens bei `i`: (Länge samt Kopf, Typ, Kopflänge). Länge 0
/// heisst „bis zum Ende“ (dann `None` als Länge).
fn kasten(b: &[u8], i: usize) -> Option<(Option<u64>, [u8; 4], usize)> {
    let laenge = u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?);
    let typ: [u8; 4] = b.get(i + 4..i + 8)?.try_into().ok()?;
    match laenge {
        0 => Some((None, typ, 8)),
        1 => {
            let gross = u64::from_be_bytes(b.get(i + 8..i + 16)?.try_into().ok()?);
            Some((Some(gross), typ, 16))
        }
        n => Some((Some(u64::from(n)), typ, 8)),
    }
}

/// `creation_time` aus dem Inhalt eines `moov`-Kastens.
fn aus_moov(inhalt: &[u8]) -> Option<DateTime<Utc>> {
    let mut i = 0;
    while i + 8 <= inhalt.len() {
        let (laenge, typ, kopf) = kasten(inhalt, i)?;
        if &typ == b"mvhd" {
            let d = inhalt.get(i + kopf..)?;
            let sekunden = match *d.first()? {
                1 => u64::from_be_bytes(d.get(4..12)?.try_into().ok()?) as i64,
                _ => i64::from(u32::from_be_bytes(d.get(4..8)?.try_into().ok()?)),
            };
            if sekunden <= 0 {
                return None;
            }
            let zeit = Utc.timestamp_opt(sekunden - MP4_EPOCHE, 0).single()?;
            return glaubhaft(zeit).then_some(zeit);
        }
        i = i.checked_add(usize::try_from(laenge?).ok()?.max(8))?;
    }
    None
}

/// Liest `laenge` Bytes ab `start` aus der Ablage (höchstens bis zum Ende).
async fn lesen(storage: &dyn Storage, key: &str, start: u64, laenge: u64) -> Option<Vec<u8>> {
    let strom = storage
        .read(
            key,
            Some(ByteRange {
                start,
                end: Some(start + laenge.max(1) - 1),
            }),
        )
        .await
        .ok()??;
    let mut stueck = strom.stream;
    let mut aus = Vec::with_capacity(laenge.min(KOPF) as usize);
    while let Some(teil) = stueck.next().await {
        let teil = teil.ok()?;
        aus.extend_from_slice(&teil);
        if aus.len() as u64 >= laenge {
            aus.truncate(laenge as usize);
            break;
        }
    }
    Some(aus)
}

/**
 * Das Datum eines MP4/MOV: über die Kästen der obersten Ebene bis `moov`.
 *
 * Liegt `moov` im gelesenen Anfang (übliches „faststart“), reicht der Kopf.
 * Sonst springt die Schleife von Kasten zu Kasten (je 16 Bytes Kopf) – auch
 * über ein `mdat` von Gigabytes, ohne es zu lesen – und holt dann den Anfang
 * von `moov`; `mvhd` steht dort vorn.
 */
async fn aus_mp4(
    storage: &dyn Storage,
    key: &str,
    kopf: &[u8],
    groesse: u64,
) -> Option<DateTime<Utc>> {
    let mut offset: u64 = 0;
    for _ in 0..32 {
        let kopfzeile = if offset + 16 <= kopf.len() as u64 {
            kopf[offset as usize..offset as usize + 16].to_vec()
        } else {
            if offset + 8 > groesse {
                return None;
            }
            lesen(storage, key, offset, 16).await?
        };
        let (laenge, typ, kopflaenge) = kasten(&kopfzeile, 0)?;
        if &typ == b"moov" {
            let inhalt_start = offset + kopflaenge as u64;
            let rest = laenge.map_or(groesse.saturating_sub(inhalt_start), |l| {
                l.saturating_sub(kopflaenge as u64)
            });
            let wieviel = rest.min(64 * 1024);
            let inhalt = if inhalt_start + wieviel <= kopf.len() as u64 {
                kopf[inhalt_start as usize..(inhalt_start + wieviel) as usize].to_vec()
            } else {
                lesen(storage, key, inhalt_start, wieviel).await?
            };
            return aus_moov(&inhalt);
        }
        offset = offset.checked_add(laenge?.max(8))?;
        if offset >= groesse {
            return None;
        }
    }
    None
}

/// Das Datum aus dem Anfang einer Bilddatei (ohne weiteres Lesen).
pub fn aus_bild(kopf: &[u8]) -> Option<DateTime<Utc>> {
    if kopf.starts_with(&[0xFF, 0xD8]) {
        aus_jpeg(kopf)
    } else if kopf.starts_with(b"\x89PNG\r\n\x1a\n") {
        aus_png(kopf)
    } else if kopf.len() >= 12 && &kopf[..4] == b"RIFF" && &kopf[8..12] == b"WEBP" {
        aus_webp(kopf)
    } else {
        None
    }
}

/// HEIC/HEIF/AVIF statt MP4 – nach der Hauptmarke in `ftyp`.
fn heif_marke(kopf: &[u8]) -> bool {
    matches!(
        kopf.get(8..12),
        Some(
            b"heic"
                | b"heix"
                | b"heim"
                | b"heis"
                | b"hevc"
                | b"hevx"
                | b"mif1"
                | b"msf1"
                | b"avif"
                | b"avis"
        )
    )
}

/// `laenge` Bytes ab `start` – aus dem schon gelesenen Kopf oder der Ablage.
async fn stueck(
    storage: &dyn Storage,
    key: &str,
    kopf: &[u8],
    start: u64,
    laenge: u64,
) -> Option<Vec<u8>> {
    let ende = usize::try_from(start.checked_add(laenge)?).ok()?;
    match kopf.get(usize::try_from(start).ok()?..ende) {
        Some(teil) => Some(teil.to_vec()),
        None => lesen(storage, key, start, laenge).await,
    }
}

/// Der EXIF-Block (TIFF) einer HEIC-/AVIF-Datei. Von Kasten zu Kasten bis
/// `meta` (wie [`aus_mp4`]), dann nur das kleine Stück, auf das er zeigt.
pub async fn heif_exif(storage: &dyn Storage, key: &str, kopf: &[u8]) -> Option<Vec<u8>> {
    if kopf.get(4..8)? != b"ftyp" {
        return None;
    }
    let mut offset: u64 = 0;
    for _ in 0..16 {
        let kopfzeile = stueck(storage, key, kopf, offset, 16).await?;
        let (laenge, typ, kopflaenge) = kasten(&kopfzeile, 0)?;
        let laenge = laenge?.max(8);
        if &typ == b"meta" {
            let kopflaenge = kopflaenge as u64;
            let rest = laenge.saturating_sub(kopflaenge).min(KOPF);
            let meta = stueck(storage, key, kopf, offset + kopflaenge, rest).await?;
            let (anfang, laenge) = super::heif::exif_stelle(&meta)?;
            let eintrag = stueck(storage, key, kopf, anfang, laenge).await?;
            return super::heif::tiff(&eintrag).map(<[u8]>::to_vec);
        }
        // Filme (`moov`) haben kein `meta` auf dieser Ebene vor sich.
        if &typ == b"moov" {
            return None;
        }
        offset = offset.checked_add(laenge)?;
    }
    None
}

/// Das Datum einer gespeicherten Datei – `None`, wenn sie keines verrät.
pub async fn aus_ablage(storage: &dyn Storage, key: &str, groesse: u64) -> Option<DateTime<Utc>> {
    let kopf = lesen(storage, key, 0, KOPF.min(groesse.max(1))).await?;
    if let Some(zeit) = aus_bild(&kopf) {
        return Some(zeit);
    }
    // MP4/MOV: `ftyp` (oder bei alten MOV gleich `moov`/`mdat`/`wide`) vorn.
    match kopf.get(4..8) {
        Some(b"ftyp") if heif_marke(&kopf) => aus_tiff(&heif_exif(storage, key, &kopf).await?),
        Some(b"ftyp" | b"moov" | b"mdat" | b"wide" | b"free" | b"skip") => {
            aus_mp4(storage, key, &kopf, groesse).await
        }
        _ => None,
    }
}

#[derive(sqlx::FromRow)]
struct Offen {
    id: Uuid,
    mime: String,
    storage_key: String,
    size: i64,
    verschluesselt: bool,
}

/// Eine Runde: höchstens `anzahl` ungeprüfte Dateien der warmen Ablage
/// datieren. Gibt zurück, wie viele geprüft wurden.
pub async fn runde(pool: &PgPool, storage: &dyn Storage, anzahl: i64) -> AppResult<usize> {
    let offen: Vec<Offen> = sqlx::query_as(
        "select a.id, a.mime, a.storage_key, a.size,
                exists (select 1 from e2e_dateien e where e.wurzel_id = a.wurzel_id) as verschluesselt
           from attachments a
          where a.aufnahme_geprueft is null and a.status = 'ready' and a.ablage = 'lokal'
            and a.kind in ('image', 'video', 'file')
          order by a.id desc
          limit $1",
    )
    .bind(anzahl)
    .fetch_all(pool)
    .await?;
    let geprueft = offen.len();
    for datei in offen {
        let zeit = if datei.verschluesselt || !lesbar(&datei.mime) {
            None
        } else {
            aus_ablage(storage, &datei.storage_key, datei.size.max(0) as u64).await
        };
        // Ein Datum vom Gerät (schon gesetzt) bleibt stehen.
        sqlx::query(
            "update attachments
                set aufgenommen_at = coalesce(aufgenommen_at, $2), aufnahme_geprueft = true
              where id = $1",
        )
        .bind(datei.id)
        .bind(zeit)
        .execute(pool)
        .await?;
    }
    Ok(geprueft)
}

/// Gleich nach dem Hochladen: diese eine Datei datieren (sonst holt sie die
/// nächste Runde).
pub fn gleich(state: &AppState, id: Uuid) {
    let pool = state.pool.clone();
    let storage = state.storage.clone();
    tokio::spawn(async move {
        let zeile: Option<(String, String, i64)> = sqlx::query_as(
            "select mime, storage_key, size from attachments
              where id = $1 and aufnahme_geprueft is null and status = 'ready'
                and ablage = 'lokal' and kind in ('image', 'video', 'file')
                and not exists (select 1 from e2e_dateien e
                                 where e.wurzel_id = attachments.wurzel_id)",
        )
        .bind(id)
        .fetch_optional(&pool)
        .await
        .ok()
        .flatten();
        let Some((mime, key, groesse)) = zeile else {
            return;
        };
        if !lesbar(&mime) {
            return;
        }
        let zeit = aus_ablage(storage.as_ref(), &key, groesse.max(0) as u64).await;
        let _ = sqlx::query(
            "update attachments
                set aufgenommen_at = coalesce(aufgenommen_at, $2), aufnahme_geprueft = true
              where id = $1",
        )
        .bind(id)
        .bind(zeit)
        .execute(&pool)
        .await;
    });
}

/// Der Dienst – je Instanz einer (`instanzen::dienste`).
pub fn starten(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            if state.pool.is_closed() {
                break;
            }
            match runde(&state.pool, state.storage.as_ref(), RUNDE).await {
                Ok(0) => {}
                Ok(n) => tracing::debug!(n, "Aufnahmedatum: Runde"),
                Err(fehler) => tracing::warn!(%fehler, "Aufnahmedatum: Runde gescheitert"),
            }
            tokio::time::sleep(TAKT).await;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Ein TIFF-Block mit Exif-IFD und `DateTimeOriginal` (+ Versatz).
    pub(crate) fn tiff(datum: &str, versatz: Option<&str>, le: bool) -> Vec<u8> {
        let u16b = |v: u16| if le { v.to_le_bytes() } else { v.to_be_bytes() };
        let u32b = |v: u32| if le { v.to_le_bytes() } else { v.to_be_bytes() };
        let mut b = Vec::new();
        b.extend_from_slice(if le { b"II" } else { b"MM" });
        b.extend_from_slice(&u16b(42));
        b.extend_from_slice(&u32b(8));
        // IFD0 bei 8: ein Eintrag (Exif-Zeiger), dann nächste IFD = 0.
        b.extend_from_slice(&u16b(1));
        b.extend_from_slice(&u16b(0x8769));
        b.extend_from_slice(&u16b(4));
        b.extend_from_slice(&u32b(1));
        let exif_ifd = 8 + 2 + 12 + 4;
        b.extend_from_slice(&u32b(exif_ifd));
        b.extend_from_slice(&u32b(0));
        // Exif-IFD.
        let eintraege: u16 = if versatz.is_some() { 2 } else { 1 };
        let daten = exif_ifd as usize + 2 + 12 * usize::from(eintraege) + 4;
        b.extend_from_slice(&u16b(eintraege));
        let mut wert = datum.as_bytes().to_vec();
        wert.push(0);
        b.extend_from_slice(&u16b(0x9003));
        b.extend_from_slice(&u16b(2));
        b.extend_from_slice(&u32b(wert.len() as u32));
        b.extend_from_slice(&u32b(daten as u32));
        let mut v = Vec::new();
        if let Some(versatz) = versatz {
            v = versatz.as_bytes().to_vec();
            v.push(0);
            b.extend_from_slice(&u16b(0x9011));
            b.extend_from_slice(&u16b(2));
            b.extend_from_slice(&u32b(v.len() as u32));
            b.extend_from_slice(&u32b((daten + wert.len()) as u32));
        }
        b.extend_from_slice(&u32b(0));
        b.extend_from_slice(&wert);
        b.extend_from_slice(&v);
        b
    }

    pub(crate) fn jpeg(datum: &str) -> Vec<u8> {
        let mut inhalt = b"Exif\0\0".to_vec();
        inhalt.extend_from_slice(&tiff(datum, None, false));
        let mut b = vec![0xFF, 0xD8];
        // Ein APP0 davor, wie es echte Dateien haben.
        b.extend_from_slice(&[0xFF, 0xE0, 0x00, 0x05, b'J', b'F', b'I']);
        b.extend_from_slice(&[0xFF, 0xE1]);
        b.extend_from_slice(&((inhalt.len() + 2) as u16).to_be_bytes());
        b.extend_from_slice(&inhalt);
        b.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x02, 0xFF, 0xD9]);
        b
    }

    #[test]
    fn jpeg_mit_aufnahmedatum() {
        let zeit = aus_bild(&jpeg("2025:12:24 18:30:00")).expect("Datum");
        // Ohne Versatz: deutsche Winterzeit (UTC+1).
        assert_eq!(zeit.to_rfc3339(), "2025-12-24T17:30:00+00:00");
    }

    #[test]
    fn versatz_und_byte_reihenfolge() {
        let t = tiff("2024:07:01 10:00:00", Some("+03:00"), true);
        assert_eq!(
            aus_tiff(&t).unwrap().to_rfc3339(),
            "2024-07-01T07:00:00+00:00"
        );
        let t = tiff("2024:07:01 10:00:00", None, true);
        // Sommerzeit: UTC+2.
        assert_eq!(
            aus_tiff(&t).unwrap().to_rfc3339(),
            "2024-07-01T08:00:00+00:00"
        );
    }

    #[test]
    fn unglaubhaftes_und_kaputtes_bleibt_ohne_datum() {
        assert!(aus_bild(&jpeg("1970:01:01 00:00:00")).is_none());
        assert!(aus_bild(&jpeg("0000:00:00 00:00:00")).is_none());
        assert!(aus_bild(&[0xFF, 0xD8, 0xFF]).is_none());
        assert!(aus_bild(b"kein bild").is_none());
        // Abgeschnitten mitten im Segment: kein Absturz.
        let mut halb = jpeg("2025:12:24 18:30:00");
        halb.truncate(30);
        assert!(aus_bild(&halb).is_none());
    }

    #[test]
    fn png_und_webp() {
        let t = tiff("2023:03:05 12:00:00", Some("+00:00"), false);
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend_from_slice(&13u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&[0; 13 + 4]);
        png.extend_from_slice(&(t.len() as u32).to_be_bytes());
        png.extend_from_slice(b"eXIf");
        png.extend_from_slice(&t);
        png.extend_from_slice(&[0; 4]);
        assert_eq!(
            aus_bild(&png).unwrap().to_rfc3339(),
            "2023-03-05T12:00:00+00:00"
        );

        let mut webp = b"RIFF\0\0\0\0WEBP".to_vec();
        webp.extend_from_slice(b"VP8X");
        webp.extend_from_slice(&10u32.to_le_bytes());
        webp.extend_from_slice(&[0; 10]);
        webp.extend_from_slice(b"EXIF");
        webp.extend_from_slice(&(t.len() as u32).to_le_bytes());
        webp.extend_from_slice(&t);
        assert_eq!(
            aus_bild(&webp).unwrap().to_rfc3339(),
            "2023-03-05T12:00:00+00:00"
        );
    }

    #[test]
    fn mvhd_in_moov() {
        let sekunden = (Utc
            .with_ymd_and_hms(2025, 12, 1, 9, 0, 0)
            .unwrap()
            .timestamp()
            + MP4_EPOCHE) as u32;
        let mut mvhd = Vec::new();
        mvhd.extend_from_slice(&(8 + 4 + 8u32).to_be_bytes());
        mvhd.extend_from_slice(b"mvhd");
        mvhd.extend_from_slice(&[0, 0, 0, 0]);
        mvhd.extend_from_slice(&sekunden.to_be_bytes());
        mvhd.extend_from_slice(&sekunden.to_be_bytes());
        assert_eq!(
            aus_moov(&mvhd).unwrap().to_rfc3339(),
            "2025-12-01T09:00:00+00:00"
        );
        // Null heisst: keine Uhr.
        let mut leer = mvhd.clone();
        leer[12..16].copy_from_slice(&[0; 4]);
        assert!(aus_moov(&leer).is_none());
    }
}
