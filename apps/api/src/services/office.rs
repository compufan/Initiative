//! Office-Dateien (Word, Excel, PowerPoint, OpenDocument) in der App
//! bearbeiten: was der Server dazu prüft, speichert und aufhebt.
//!
//! Der Editor ist Collabora Online, ein eigener Dienst (`OFFICE_URL`,
//! deploy/vps/docker-compose.yml). Er holt und speichert die Datei über das
//! WOPI-Protokoll (`modules/office.rs`) mit einem Ausweis, den die App beim
//! Öffnen bekommt. Der Ausweis sagt nur, WER fragt; ob diese Person die Datei
//! sehen und ändern darf, wird bei jedem Zugriff neu geprüft.
//!
//! Gespeichert wird für die ganze Familie (`wurzel_id`) in EINER Transaktion:
//! Jede weitergeleitete Kopie ist dieselbe Datei und zeigt danach denselben
//! Stand. Verschlüsselte Dateien und der Tresor sind ausgenommen – Collabora
//! müsste sie im Klartext lesen.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use bytes::Bytes;
use chrono::{DateTime, Utc};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::db::AttachmentRow;
use crate::error::{AppError, AppResult};
use crate::services::attachments::{darf_anhang_sehen, load_attachment};
use crate::state::AppState;

/// Was sich hier bearbeiten lässt.
pub const ENDUNGEN: &[&str] = &[
    "docx", "doc", "odt", "rtf", "xlsx", "xls", "ods", "csv", "pptx", "ppt", "odp",
];
/// Grösser öffnet der Editor nicht (und der Speicher des Servers dankt es).
pub const HOECHSTENS_BYTES: usize = 100 * 1024 * 1024;
/// So viele frühere Stände bleiben.
const FASSUNGEN: i64 = 20;
/// Gespeichert wird beim Schreiben ständig. Ein früherer Stand entsteht nur,
/// wenn der bisherige schon so lange galt.
const STAND_MINUTEN: i64 = 10;

pub fn endung(name: Option<&str>) -> Option<String> {
    let (_, endung) = name?.rsplit_once('.')?;
    let endung = endung.to_ascii_lowercase();
    ENDUNGEN.contains(&endung.as_str()).then_some(endung)
}

/// Eine Datei und was die fragende Person damit darf.
pub struct Zugang {
    pub datei: AttachmentRow,
    pub wurzel: Uuid,
    pub schreiben: bool,
    pub besitzer: bool,
    pub mitbearbeiten: bool,
    /// Wann der Inhalt zuletzt geändert wurde.
    pub stand: DateTime<Utc>,
}

/// Darf `person` diese Datei im Editor öffnen – und ändern?
///
/// Ändern darf die Besitzerin, und wer die Datei sieht, sofern sie das
/// Mitbearbeiten erlaubt hat. Wer sie nicht sieht, bekommt 404.
pub async fn zugang(state: &AppState, id: Uuid, person: Uuid) -> AppResult<Zugang> {
    let datei = load_attachment(&state.pool, id).await?;
    if datei.status != "ready" || !darf_anhang_sehen(&state.pool, id, person).await? {
        return Err(AppError::not_found("Datei nicht gefunden"));
    }
    let (wurzel, tresor, geheim, mitbearbeiten, bearbeitet): (
        Uuid,
        bool,
        bool,
        Option<bool>,
        Option<DateTime<Utc>>,
    ) = sqlx::query_as(
        "select coalesce(a.wurzel_id, a.id), a.im_tresor,
                exists (select 1 from e2e_dateien e where e.wurzel_id = coalesce(a.wurzel_id, a.id)),
                o.mitbearbeiten, o.bearbeitet_at
           from attachments a
           left join office_dateien o on o.wurzel_id = coalesce(a.wurzel_id, a.id)
          where a.id = $1",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;
    if tresor || geheim {
        return Err(AppError::forbidden(
            "Verschlüsselte Dateien lassen sich nicht auf dem Server bearbeiten",
        ));
    }
    if endung(datei.file_name.as_deref()).is_none() {
        return Err(AppError::bad_request(
            "Diese Art Datei lässt sich hier nicht bearbeiten",
        ));
    }
    if datei.size > HOECHSTENS_BYTES as i64 {
        return Err(AppError::too_large(
            "Diese Datei ist zu groß zum Bearbeiten in der App",
        ));
    }
    let besitzer = datei.besitzer_id == Some(person);
    let mitbearbeiten = mitbearbeiten.unwrap_or(false);
    Ok(Zugang {
        stand: bearbeitet.unwrap_or(datei.created_at),
        schreiben: besitzer || mitbearbeiten,
        datei,
        wurzel,
        besitzer,
        mitbearbeiten,
    })
}

/// So steht der Stand in den WOPI-Antworten; Collabora schickt ihn beim
/// Speichern wörtlich zurück.
pub fn stand_text(stand: DateTime<Utc>) -> String {
    stand.to_rfc3339_opts(chrono::SecondsFormat::Micros, true)
}

pub enum Ausgang {
    Gespeichert(DateTime<Utc>),
    /// Die Datei wurde ausserhalb dieser Sitzung geändert.
    Veraltet,
}

/**
 * Den Inhalt einer Datei ersetzen.
 *
 * Erst das neue Objekt, dann in einer Transaktion alle Zeilen der Familie.
 * Scheitert sie, geht das neue Objekt wieder. Das alte wird ein früherer Stand
 * oder kommt in den Müll. `erwartet`: der Stand, auf dem die Änderung beruht –
 * hat sich die Datei inzwischen anders geändert, bleibt sie, wie sie ist.
 * `stand_behalten`: den bisherigen Stand auf jeden Fall aufheben.
 */
pub async fn ersetzen(
    state: &AppState,
    zugang: &Zugang,
    person: Uuid,
    inhalt: Bytes,
    erwartet: Option<&str>,
    stand_behalten: bool,
) -> AppResult<Ausgang> {
    if inhalt.is_empty() {
        return Err(AppError::bad_request("Die Datei ist leer"));
    }
    crate::modules::stuecke::platz_pruefen(state, inhalt.len() as i64).await?;
    let eigner = zugang.datei.besitzer_id.unwrap_or(person);
    let ext = crate::storage::extension_for(zugang.datei.file_name.as_deref(), &zugang.datei.mime);
    let schluessel = crate::storage::storage_key_for("file", &eigner, &ext);
    let groesse = inhalt.len() as i64;
    let summe = hex::encode(Sha256::digest(&inhalt));
    state
        .storage
        .put(&schluessel, inhalt, &zugang.datei.mime)
        .await?;
    let ergebnis = eintragen(
        state,
        zugang.wurzel,
        person,
        erwartet,
        &schluessel,
        groesse,
        &summe,
        stand_behalten,
    )
    .await;
    if !matches!(ergebnis, Ok(Ausgang::Gespeichert(_))) {
        if let Err(fehler) = state.storage.delete(&schluessel).await {
            tracing::warn!(%fehler, "Nicht übernommenes Office-Objekt bleibt liegen");
        }
    }
    ergebnis
}

#[allow(clippy::too_many_arguments)]
async fn eintragen(
    state: &AppState,
    wurzel: Uuid,
    person: Uuid,
    erwartet: Option<&str>,
    schluessel: &str,
    groesse: i64,
    summe: &str,
    stand_behalten: bool,
) -> AppResult<Ausgang> {
    let mut tx = state.pool.begin().await?;
    type Alt = (String, String, i64, Option<String>, DateTime<Utc>);
    let familie: Vec<Alt> = sqlx::query_as(
        "select storage_key, ablage, size, sha256, created_at from attachments
          where wurzel_id = $1 order by created_at, id for update",
    )
    .bind(wurzel)
    .fetch_all(&mut *tx)
    .await?;
    let Some(alt) = familie.first() else {
        return Err(AppError::not_found("Datei nicht gefunden"));
    };
    // Mitten im Umzug auf die Storage Box: Der Editor versucht es gleich wieder.
    if familie.iter().any(|z| z.1 == "wandert") {
        return Err(AppError::nicht_verfuegbar(
            "Die Datei wird gerade ausgelagert – bitte gleich noch einmal",
        ));
    }
    if crate::services::verschluesselung::dateien::zustand(&mut *tx, wurzel)
        .await?
        .is_some()
    {
        return Err(AppError::forbidden(
            "Verschlüsselte Dateien lassen sich nicht auf dem Server bearbeiten",
        ));
    }
    sqlx::query("insert into office_dateien (wurzel_id) values ($1) on conflict do nothing")
        .bind(wurzel)
        .execute(&mut *tx)
        .await?;
    let (bearbeitet, von, reif): (Option<DateTime<Utc>>, Option<Uuid>, bool) = sqlx::query_as(
        "select bearbeitet_at, bearbeitet_von,
                coalesce(bearbeitet_at < now() - make_interval(mins => $2), true)
           from office_dateien where wurzel_id = $1 for update",
    )
    .bind(wurzel)
    .bind(STAND_MINUTEN as i32)
    .fetch_one(&mut *tx)
    .await?;
    let stand = bearbeitet.unwrap_or(alt.4);
    if erwartet.is_some_and(|e| e != stand_text(stand)) {
        return Ok(Ausgang::Veraltet);
    }

    let neu: DateTime<Utc> = sqlx::query_scalar(
        "update office_dateien set bearbeitet_at = clock_timestamp(), bearbeitet_von = $2
          where wurzel_id = $1 returning bearbeitet_at",
    )
    .bind(wurzel)
    .bind(person)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "update attachments
            set storage_key = $2, ablage = 'lokal', size = $3, sha256 = $4, fassung = fassung + 1,
                ausgelagert_at = null, zurueckgeholt_at = null, wandert_seit = null,
                empfang_seit = null
          where wurzel_id = $1",
    )
    .bind(wurzel)
    .bind(schluessel)
    .bind(groesse)
    .bind(summe)
    .execute(&mut *tx)
    .await?;

    let mut alte: Vec<&Alt> = Vec::new();
    for zeile in &familie {
        if !alte.iter().any(|a| a.0 == zeile.0) {
            alte.push(zeile);
        }
    }
    for (i, (key, ablage, size, sha, _)) in alte.into_iter().enumerate() {
        if i == 0 && (reif || stand_behalten) {
            sqlx::query(
                "insert into office_fassungen
                   (id, wurzel_id, storage_key, ablage, size, sha256, stand_at, person)
                 values ($1, $2, $3, $4, $5, $6, $7, $8)",
            )
            .bind(Uuid::now_v7())
            .bind(wurzel)
            .bind(key)
            .bind(ablage)
            .bind(size)
            .bind(sha)
            .bind(stand)
            .bind(von)
            .execute(&mut *tx)
            .await?;
        } else {
            // Dieselben Bytes kann auch eine andere Datei tragen (gleiche
            // Prüfsumme): Dann räumt der Aufräumdienst sie nicht weg.
            sqlx::query(
                "insert into storage_muell (storage_key, ablage) values ($1, $2)
                 on conflict (storage_key) do nothing",
            )
            .bind(key)
            .bind(ablage)
            .execute(&mut *tx)
            .await?;
        }
    }
    sqlx::query(
        "delete from office_fassungen where wurzel_id = $1 and id not in (
           select id from office_fassungen where wurzel_id = $1
            order by stand_at desc, id desc limit $2)",
    )
    .bind(wurzel)
    .bind(FASSUNGEN)
    .execute(&mut *tx)
    .await?;
    crate::services::inhalt::neu_erfassen(&mut tx, wurzel).await?;
    tx.commit().await?;
    Ok(Ausgang::Gespeichert(neu))
}

/// Beim Schreiben wird alle paar Sekunden gespeichert. Die Chats erfahren es
/// erst, wenn eine Weile Ruhe ist oder der Editor zugeht.
const RUHE: std::time::Duration = std::time::Duration::from_secs(30);

pub fn spaeter_nachziehen(state: &AppState, wurzel: Uuid, sofort: bool) {
    static STAND: LazyLock<Mutex<HashMap<Uuid, u64>>> = LazyLock::new(Mutex::default);
    let meiner = {
        let mut stand = STAND.lock().unwrap_or_else(|v| v.into_inner());
        let zahl = stand.entry(wurzel).or_default();
        *zahl += 1;
        *zahl
    };
    let state = state.clone();
    tokio::spawn(async move {
        if !sofort {
            tokio::time::sleep(RUHE).await;
        }
        {
            let mut stand = STAND.lock().unwrap_or_else(|v| v.into_inner());
            if stand.get(&wurzel) != Some(&meiner) {
                return;
            }
            stand.remove(&wurzel);
        }
        if let Err(fehler) = nachziehen(&state, wurzel).await {
            tracing::warn!(%fehler, "Office-Datei gespeichert, aber nicht nachgezogen");
        }
    });
}

/// Nach dem Bearbeiten: Die Suche liest den neuen Inhalt (der alte ist seit
/// dem Speichern fort, [`eintragen`]), offene Chats bekommen die neue Adresse.
pub async fn nachziehen(state: &AppState, wurzel: Uuid) -> AppResult<()> {
    let eine: Option<Uuid> =
        sqlx::query_scalar("select id from attachments where wurzel_id = $1 limit 1")
            .bind(wurzel)
            .fetch_optional(&state.pool)
            .await?;
    if let Some(id) = eine {
        crate::services::inhalt::gleich(state, id);
    }
    crate::modules::dateischutz::neu_ausspielen(state, wurzel).await
}

/// Eine frühere Fassung ganz lesen.
pub async fn lesen(state: &AppState, schluessel: &str) -> AppResult<Bytes> {
    use futures_util::StreamExt;
    let objekt = state
        .storage
        .read(schluessel, None)
        .await?
        .ok_or_else(|| AppError::not_found("Datei nicht gefunden"))?;
    let mut strom = objekt.stream;
    let mut alles = Vec::new();
    while let Some(stueck) = strom.next().await {
        let stueck = stueck.map_err(|f| AppError::internal(f.to_string()))?;
        if alles.len() + stueck.len() > HOECHSTENS_BYTES {
            return Err(AppError::too_large("Datei zu groß"));
        }
        alles.extend_from_slice(&stueck);
    }
    Ok(alles.into())
}
