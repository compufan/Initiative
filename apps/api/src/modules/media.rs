//! Uploads, Auslieferung und Streaming von Medien.

use axum::body::Body;
use axum::body::Bytes;
use axum::extract::DefaultBodyLimit;
use axum::extract::{Multipart, Path, Query, RawQuery, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;
use tokio::time::timeout;
use uuid::Uuid;

use crate::auth::{fernsehticket, medienkeks, AuthUser};
use crate::constants::{allowed_mime, max_upload_bytes, ATTACHMENT_KINDS, PREVIEW_DATA_URL_MAX};
use crate::db::AttachmentRow;
use crate::dto::AttachmentDto;
use crate::error::{AppError, AppResult};
use crate::services::attachments::{
    darf_anhang_sehen, darf_anhang_verwalten, load_attachment, to_attachment_dto,
};
use crate::services::miniatur;
use crate::state::AppState;
use crate::storage::{
    extension_for, sanitise_file_name, storage_key_for, ByteRange, DownloadOptions,
};
use crate::validate::Validator;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/media/uploads", post(create_upload))
        .route(
            "/media/uploads/{id}/data",
            post(upload_data).layer(DefaultBodyLimit::max(UPLOAD_BODY_LIMIT)),
        )
        .route("/media/uploads/{id}/complete", post(complete_upload))
        .route("/media/{id}", get(deliver).delete(remove))
        .route("/media/{id}/download", get(download))
        .route("/media/{id}/bytes", get(bytes_through_api))
        .route("/media/{id}/miniatur", get(miniatur))
        .route("/media/{id}/zugriff", get(zugriff))
        .route("/media/entzogen", post(entzogen_pruefen))
        .route("/media/{id}/fernsehticket", post(fernsehticket_ausstellen))
        .route("/media/prioritaet", axum::routing::patch(prioritaet_setzen))
        .route("/media/teilen", post(in_chat_teilen))
}

/**
 * Wie gross ein Upload über die API höchstens sein darf.
 *
 * Axum lässt ohne diese Angabe 2 MiB durch – und keinen Bildpunkt mehr. Mit
 * einem Objektspeicher fiel das nie auf: Dort lädt der Browser mit einer
 * signierten Adresse direkt in den Bucket, und diese Route wird gar nicht
 * benutzt. Auf einem eigenen Server ist sie der einzige Weg, und jedes Foto
 * über 2 MB scheiterte mit einer Meldung, die nichts erklärt.
 *
 * Der Wert ist die grösste Obergrenze aus `max_upload_bytes` (Video, 200 MB)
 * plus etwas Luft für den Rahmen der mehrteiligen Übertragung. Die eigentliche
 * Grenze je Art prüft `upload_data` weiterhin selbst – und sagt dann auch,
 * welche es war.
 */
const UPLOAD_BODY_LIMIT: usize = 210 * 1024 * 1024;

/**
 * Wie viele Uploads gleichzeitig durch die API dürfen.
 *
 * `field.bytes()` liest die ganze Datei in den Arbeitsspeicher, bevor sie
 * abgelegt wird. Solange der Deckel bei 2 MiB lag, war das harmlos; mit 210 MB
 * kann eine einzige Anfrage so viel belegen, und ein paar gleichzeitige Videos
 * reichen auf einer 8-GB-Maschine mit laufendem Postgres für den
 * Speicherfresser des Systems.
 *
 * Zwei Plätze heisst: höchstens gut 400 MB Spitze. Wer als Dritter kommt,
 * wartet – und das ist deutlich besser, als wenn der Dienst stirbt und
 * ausgerechnet die Datenbank mitreisst.
 *
 * Grosse Dateien gehen seit Migration 0033 einen anderen Weg: in Stücken, im
 * Strom auf die Platte und fortsetzbar (`modules/stuecke.rs`). Dieser hier
 * bleibt für kleine Dateien und ältere Clients – deshalb bleiben auch seine
 * Grenzen (`max_upload_bytes`) klein.
 */
static UPLOAD_PLAETZE: std::sync::LazyLock<tokio::sync::Semaphore> =
    std::sync::LazyLock::new(|| tokio::sync::Semaphore::new(2));

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateUploadInput {
    kind: String,
    mime: String,
    size: i64,
    file_name: Option<String>,
    /// Eine bearbeitete Fassung: aus welcher Datei (Migration 0113).
    bearbeitet_aus: Option<Uuid>,
    /// … und in welchem Chat der Editor aufging.
    bearbeitet_im: Option<Uuid>,
}

async fn create_upload(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<CreateUploadInput>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    Validator::new()
        .one_of("kind", &input.kind, ATTACHMENT_KINDS)
        .require("size", input.size > 0, "Dateigröße fehlt")
        .finish()?;

    let allowed = allowed_mime(&input.kind);
    let normalised = input
        .mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if !allowed.is_empty() && !allowed.contains(&normalised.as_str()) {
        return Err(AppError::unsupported_media(format!(
            "{} ist für {} nicht erlaubt",
            input.mime, input.kind
        )));
    }
    let limit = max_upload_bytes(&input.kind);
    if input.size > limit {
        return Err(AppError::too_large(format!(
            "Maximal {} MB für {}",
            limit / 1024 / 1024,
            input.kind
        )));
    }

    let file_name = input
        .file_name
        .as_deref()
        .map(sanitise_file_name)
        .filter(|value| !value.is_empty());
    let extension = extension_for(file_name.as_deref(), &input.mime);
    let storage_key = storage_key_for(&input.kind, &user.id(), &extension);
    let attachment_id = Uuid::now_v7();
    // Vor dem ersten Byte: Darf diese Person daraus eine Fassung machen?
    let herkunft = crate::services::bearbeitung::vorab(
        &state.pool,
        input.bearbeitet_aus,
        input.bearbeitet_im,
        user.id(),
    )
    .await?;

    sqlx::query(
        "insert into attachments (id, uploader_id, kind, mime, size, file_name, storage_key, status)
         values ($1, $2, $3, $4, $5, $6, $7, 'pending')",
    )
    .bind(attachment_id)
    .bind(user.id())
    .bind(&input.kind)
    .bind(&input.mime)
    .bind(input.size)
    .bind(&file_name)
    .bind(&storage_key)
    .execute(&state.pool)
    .await?;
    if let Some((herkunft, chat)) = &herkunft {
        crate::services::bearbeitung::eintragen(
            &state.pool,
            attachment_id,
            user.id(),
            herkunft,
            *chat,
        )
        .await?;
    }

    // Opportunistic housekeeping keeps abandoned uploads from piling up.
    let pool = state.pool.clone();
    tokio::spawn(async move {
        // Ohne die mit einer laufenden Sitzung in Stücken: Ein Video von
        // Gigabytes darf länger als einen Tag brauchen, solange es sich
        // bewegt. Die verwaisten räumt `stuecke::aufraeumen` ab.
        let _ = sqlx::query(
            "delete from attachments
             where status = 'pending' and message_id is null
               and created_at < now() - interval '24 hours'
               and not exists (
                 select 1 from upload_sitzungen s where s.attachment_id = attachments.id
               )",
        )
        .execute(&pool)
        .await;
    });

    let body = if state.storage.supports_presigned_upload() {
        let target = state.storage.presign_upload(&storage_key, &input.mime)?;
        json!({
            "attachmentId": attachment_id,
            "strategy": "presigned",
            "uploadUrl": target.url,
            "headers": target.headers.into_iter().collect::<std::collections::HashMap<_, _>>(),
            "expiresAt": target.expires_at,
        })
    } else {
        json!({
            "attachmentId": attachment_id,
            "strategy": "direct",
            "uploadUrl": state.config.mit_instanz(format!(
                "{}/api/v1/media/uploads/{}/data",
                state.config.public_api_url, attachment_id
            )),
            "headers": {},
            "expiresAt": chrono::Utc::now() + chrono::Duration::hours(1),
        })
    };

    Ok((StatusCode::CREATED, Json(body)))
}

async fn require_own(state: &AppState, id: Uuid, user_id: Uuid) -> AppResult<AttachmentRow> {
    let attachment = load_attachment(&state.pool, id).await?;
    if attachment.uploader_id != Some(user_id) {
        return Err(AppError::forbidden("Fremder Upload"));
    }
    Ok(attachment)
}

async fn upload_data(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    multipart: Multipart,
) -> AppResult<Json<AttachmentDto>> {
    let attachment = require_own(&state, id, user.id()).await?;
    if attachment.message_id.is_some() || attachment.status != "pending" {
        return Err(AppError::bad_request("Upload wurde bereits abgeschlossen"));
    }

    /*
     * Den Anhang für DIESEN Upload beanspruchen – bedingt, in einer Anweisung.
     *
     * Zwei gleichzeitige Uploads auf denselben `pending`-Anhang (ein
     * Neuversuch, während der erste noch läuft; zwei Tabs) schrieben beide in
     * denselben Speicherschlüssel. Wer zuletzt fertig war, gewann die Bytes,
     * und die Grösse in der Zeile konnte vom anderen stammen. Jetzt gewinnt
     * genau einer; der zweite bekommt 409 und kann warten oder neu anlegen.
     *
     * Die Frist gibt einen Anspruch frei, dessen Upload abgestürzt ist, ohne
     * aufzuräumen – länger als das grösste Zeitlimit unten (15 Minuten).
     */
    let beansprucht: Option<chrono::DateTime<chrono::Utc>> = sqlx::query_scalar(
        "update attachments set empfang_seit = now()
          where id = $1 and status = 'pending' and message_id is null
            and (empfang_seit is null or empfang_seit < now() - interval '20 minutes')
          returning empfang_seit",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some(marke) = beansprucht else {
        return Err(AppError::conflict(
            "Für diese Datei läuft schon ein Upload – bitte kurz warten",
        ));
    };
    let ergebnis = upload_empfangen(&state, id, attachment, multipart, marke).await;
    if ergebnis.is_err() {
        // Den Anspruch freigeben, damit ein Neuversuch nicht 20 Minuten warten
        // muss. Nur den eigenen (`marke`) – ein späterer gehört jemand anderem.
        let _ = sqlx::query(
            "update attachments set empfang_seit = null
              where id = $1 and status = 'pending' and empfang_seit = $2",
        )
        .bind(id)
        .bind(marke)
        .execute(&state.pool)
        .await;
    }
    ergebnis
}

/// Die Bytes eines beanspruchten Uploads annehmen (siehe [`upload_data`]).
async fn upload_empfangen(
    state: &AppState,
    id: Uuid,
    attachment: AttachmentRow,
    mut multipart: Multipart,
    marke: chrono::DateTime<chrono::Utc>,
) -> AppResult<Json<AttachmentDto>> {
    let limit = max_upload_bytes(&attachment.kind);
    let mut stored: Option<i64> = None;
    let mut original_name: Option<String> = None;

    // Ab hier wird gepuffert – erst der Platz, dann die Bytes.
    let _platz = UPLOAD_PLAETZE
        .acquire()
        .await
        .map_err(|_| AppError::internal("Upload-Warteschlange nicht verfügbar"))?;

    // Ein Zeitlimit, das sich nach der angemeldeten Grösse richtet.
    //
    // Ein fester Deckel geht hier nicht: Bilder sind in Sekunden da, ein Video
    // darf 200 MiB haben (`constants.rs`). Zwanzig Sekunden für beides hiesse,
    // dass jedes Video über etwa 50 MB zuverlässig scheitert – und zwar mit
    // einer Meldung, die nach schlechtem Netz aussieht, nicht nach einem
    // falschen Grenzwert.
    //
    // Also: mindestens 25 KiB/s zugestehen. Das liegt weit unter jeder echten
    // Verbindung und weit über dem, was ein Slowloris-Versuch schickt – der
    // hält die Leitung mit ein paar Bytes je Minute offen. Untergrenze eine
    // Minute, Obergrenze eine Viertelstunde, damit weder ein winziger Upload
    // sofort abbricht noch ein Platz unbegrenzt belegt bleibt.
    let frist = Duration::from_secs((attachment.size.max(0) as u64 / (25 * 1024)).clamp(60, 900));

    timeout(frist, async {
        while let Some(field) = multipart
            .next_field()
            .await
            .map_err(|error| AppError::bad_request(format!("Upload fehlgeschlagen: {error}")))?
        {
            if field.name() != Some("file") {
                continue;
            }
            original_name = field.file_name().map(sanitise_file_name);
            let bytes = field.bytes().await.map_err(|error| {
                AppError::bad_request(format!("Upload fehlgeschlagen: {error}"))
            })?;
            if bytes.len() as i64 > limit {
                state.storage.delete(&attachment.storage_key).await.ok();
                sqlx::query("delete from attachments where id = $1")
                    .bind(id)
                    .execute(&state.pool)
                    .await?;
                return Err(AppError::too_large("Datei überschreitet das Upload-Limit"));
            }
            state
                .storage
                .put(&attachment.storage_key, bytes.clone(), &attachment.mime)
                .await?;
            // Die Grösse kommt mit `ready` unten in EINER Anweisung – vorher
            // zwei, und dazwischen stand eine Zeile mit der neuen Grösse, aber
            // noch `pending`.
            stored = Some(bytes.len() as i64);
            break;
        }
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|_| AppError::bad_request("Upload-Timeout: Anfrage dauerte zu lange"))??;

    let Some(groesse) = stored else {
        return Err(AppError::bad_request("Es wurde keine Datei übertragen"));
    };

    // Erst die Bytes (oben), dann die Zeile: Bricht es dazwischen ab, liegt
    // eine Datei zu einer `pending`-Zeile, die das Aufräumen nach einem Tag
    // samt Datei (Müll-Auslöser) entfernt – nie eine `ready`-Zeile ohne Datei.
    // Nur mit dem eigenen Anspruch (`marke`): Wurde er nach der Frist von
    // einem anderen Upload übernommen, gehören die Bytes jetzt jenem.
    let row = sqlx::query_as::<_, AttachmentRow>(
        "update attachments set status = 'ready', size = $3, file_name = coalesce(file_name, $2),
                empfang_seit = null
         where id = $1 and status = 'pending' and empfang_seit = $4 returning *",
    )
    .bind(id)
    .bind(original_name)
    .bind(groesse)
    .bind(marke)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::conflict("Der Upload wurde inzwischen von einem anderen ersetzt"))?;

    Ok(Json(to_attachment_dto(&row, &state.config)))
}

/// Wie viele Werte eine Wellenform höchstens hat – `waveform` in
/// `completeUploadSchema` (gemeinsames Paket).
const WELLENFORM_MAX: usize = 512;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompleteUploadInput {
    width: Option<i32>,
    height: Option<i32>,
    duration_ms: Option<i32>,
    waveform: Option<Vec<f32>>,
    preview_data_url: Option<String>,
    /// Wann das Foto/Video entstand – vom Gerät aus dem Original gelesen,
    /// bevor es für den Versand neu gerechnet wurde (`services::aufnahme`).
    aufgenommen_at: Option<chrono::DateTime<chrono::Utc>>,
    /// Häkchen beim Hochladen: „Von der normalen Suche ausnehmen“ …
    suche_aus: Option<bool>,
    /// … und „Von der Kontextsuche ausnehmen“ (`modules::dateisuche`).
    kontext_aus: Option<bool>,
}

async fn complete_upload(
    State(state): State<AppState>,
    user: AuthUser,
    geraet: crate::auth::AktuelleSitzung,
    Path(id): Path<Uuid>,
    Json(input): Json<CompleteUploadInput>,
) -> AppResult<Json<AttachmentDto>> {
    require_own(&state, id, user.id()).await?;
    metadaten_pruefen(&input)?;
    let mut conn = state.pool.acquire().await?;
    let dto = fertig_melden(&mut conn, &state.config, id, input).await?;
    // Verschlüsselt hochgeladen: Den Inhalt erfasst dieses Gerät.
    crate::services::inhalt::geraet::vormerken(&mut conn, id, user.id(), geraet.sitzung).await?;
    drop(conn);
    // Das Aufnahmedatum aus den Bytes – gleich, statt erst in der nächsten Runde.
    crate::services::aufnahme::gleich(&state, id);
    // Ebenso den Inhalt für die Kontextsuche (solange die Datei warm liegt).
    crate::services::inhalt::gleich(&state, id);
    Ok(Json(dto))
}

/// Wellenform und Vorschau prüfen – für beide Upload-Wege dieselbe Regel.
pub(crate) fn metadaten_pruefen(input: &CompleteUploadInput) -> AppResult<()> {
    // Die Wellenform steht bei jeder Sprachnachricht im Anhang und geht an
    // jedes Mitglied. Die Oberfläche schickt 64 Werte zwischen 0 und 1; ohne
    // Grenze nahm der Server hier Megabytes an (und `NaN`, das als JSON nicht
    // einmal darstellbar ist). Die Grenze ist die des gemeinsamen Schemas.
    if let Some(werte) = &input.waveform {
        if werte.len() > WELLENFORM_MAX || werte.iter().any(|wert| !(0.0..=1.0).contains(wert)) {
            return Err(AppError::bad_request(format!(
                "Wellenform: höchstens {WELLENFORM_MAX} Werte zwischen 0 und 1"
            )));
        }
    }

    if let Some(preview) = &input.preview_data_url {
        if preview.len() > PREVIEW_DATA_URL_MAX {
            return Err(AppError::bad_request("Vorschaubild ist zu groß"));
        }
        if !preview.starts_with("data:") {
            return Err(AppError::bad_request(
                "Vorschaubild muss eine data-URL sein",
            ));
        }
    }

    Ok(())
}

/// Den Anhang auf `ready` setzen und die Masse nachtragen.
pub(crate) async fn fertig_melden(
    conn: &mut sqlx::PgConnection,
    config: &crate::config::Config,
    id: Uuid,
    input: CompleteUploadInput,
) -> AppResult<AttachmentDto> {
    let ausnehmen = (input.suche_aus, input.kontext_aus);
    let row = sqlx::query_as::<_, AttachmentRow>(
        "update attachments set
           status = 'ready',
           width = coalesce($2, width),
           height = coalesce($3, height),
           duration_ms = coalesce($4, duration_ms),
           waveform = coalesce($5, waveform),
           preview_data_url = coalesce($6, preview_data_url),
           aufgenommen_at = coalesce($7, aufgenommen_at),
           aufnahme_geprueft = case when $7::timestamptz is null then aufnahme_geprueft
                                    else true end
         where id = $1
         returning *",
    )
    .bind(id)
    .bind(input.width)
    .bind(input.height)
    .bind(input.duration_ms)
    .bind(input.waveform.map(|values| serde_json::json!(values)))
    .bind(input.preview_data_url)
    // Unglaubhaftes (Uhr der Kamera nie gestellt) fällt still weg.
    .bind(
        input
            .aufgenommen_at
            .filter(|zeit| crate::services::aufnahme::glaubhaft(*zeit)),
    )
    .fetch_one(&mut *conn)
    .await?;
    crate::modules::dateisuche::beim_hochladen(conn, id, ausnehmen.0, ausnehmen.1).await?;

    Ok(to_attachment_dto(&row, config))
}

fn parse_range(header: Option<&str>, total: Option<u64>) -> Option<ByteRange> {
    let value = header?.strip_prefix("bytes=")?;
    let (start_raw, end_raw) = value.split_once('-')?;
    let end = end_raw.trim().parse::<u64>().ok();
    match start_raw.trim().parse::<u64>() {
        Ok(start) => Some(ByteRange { start, end }),
        // Suffix range ("bytes=-500") is only answerable with a known size.
        Err(_) => match (end, total) {
            (Some(length), Some(total)) => Some(ByteRange {
                start: total.saturating_sub(length),
                end: None,
            }),
            _ => None,
        },
    }
}

/**
 * Die Auslieferung – und die Stelle, an der entschieden wird, wer etwas sieht.
 *
 * Lange stand hier, die Anhangskennung sei eine „capability URL": 74
 * Zufallsbits, und wer sie kennt, bekommt die Datei. Das war die einzige
 * Antwort, die es damals gab – `<img>`, `<video>` und der Dienst-Arbeiter
 * können keinen `Authorization`-Kopf setzen, und ohne Ausweis lässt sich
 * niemand fragen.
 *
 * Seit dem Medien-Keks (`auth::medienkeks`) gibt es diesen Ausweis: Der
 * Browser schickt ihn bei genau diesen Anfragen von selbst mit. Damit ist ein
 * weitergegebener Verweis nicht mehr auf Dauer gültig, und `darf_anhang_sehen`
 * entscheidet nach der HEUTIGEN Lage – ein Austritt aus einem Gespräch entzieht
 * den Zugriff rückwirkend.
 *
 * Die Kennung bleibt trotzdem schwer zu raten. Sie ist jetzt nur nicht mehr
 * der einzige Riegel.
 */
async fn serve(
    state: AppState,
    id: Uuid,
    headers: HeaderMap,
    betrachter: Option<AuthUser>,
    abfrage: Option<String>,
    as_download: bool,
    direkt: bool,
) -> AppResult<Response> {
    let attachment = load_attachment(&state.pool, id).await?;
    // Einmal ansehbar: nie über diesen Weg – auch nicht ohne `media_auth`
    // (siehe `zugriff::einmal_gebunden`).
    if crate::services::zugriff::einmal_gebunden(&state.pool, attachment.id).await? {
        return Err(AppError::not_found("Datei nicht gefunden"));
    }

    /*
     * Wer darf das hier sehen?
     *
     * Bis hierher war die Anhangskennung der Schlüssel: Wer sie kannte, bekam
     * die Datei – ohne Konto, ohne Ablauf, für immer. Das war kein Versehen,
     * sondern der Preis dafür, dass `<img>`, `<video>` und der Dienst-Arbeiter
     * keinen `Authorization`-Kopf setzen können.
     *
     * Der Keks löst genau diesen Knoten (siehe `auth::medienkeks`): Ihn
     * schickt der Browser bei einem `<img>` von selbst mit. Damit lässt sich
     * die Frage stellen, die vorher niemand stellen konnte – und `$2` ist
     * dabei die HEUTIGE Mitgliedschaft, ein Austritt entzieht den Zugriff also
     * rückwirkend.
     *
     * `not_found` statt `forbidden`: Ob es eine Datei mit dieser Kennung gibt,
     * geht den Fragenden nichts an.
     */
    /*
     * Zwei Wege zur selben Auskunft.
     *
     * Der Kopf trägt, was die App selbst holt (`fetch` im Foto-Editor, im
     * Sticker-Studio). Der Keks trägt alles, was der BROWSER holt – jedes
     * `<img>`, jedes `<video>`, jeder Herunterladen-Anker, jede Anfrage des
     * Dienst-Arbeiters. Beide führen auf dieselbe Person; keiner taugt für den
     * Weg des anderen (`medienkeks` prüft `typ`).
     */
    let wer = betrachter
        .map(|user| user.id())
        .or_else(|| medienkeks::betrachter_in(&headers, &state.config))
        /*
         * Und der dritte Weg: die Eintrittskarte in der Adresse.
         *
         * Für ein Gerät im Zimmer, das die Datei SELBST holt. Es hat weder
         * Kopf noch Keks – siehe `auth::fernsehticket`. Die Karte nennt die
         * Person, weshalb `darf_anhang_sehen` gleich darunter genauso
         * greift wie auf den anderen beiden Wegen: Wer aus dem Gespräch
         * austritt, verliert auch das Bild auf dem Fernseher, und nicht
         * erst, wenn die Karte abläuft.
         */
        .or_else(|| {
            let karte = fernsehticket::aus_abfrage(abfrage.as_deref())?;
            fernsehticket::betrachter(&karte, id, &state.config.jwt_secret)
        });

    if state.config.media_auth {
        let Some(user) = wer else {
            return Err(AppError::unauthorized("Nicht angemeldet"));
        };
        if !darf_anhang_sehen(&state.pool, attachment.id, user).await? {
            return Err(AppError::not_found("Datei nicht gefunden"));
        }
    }

    /*
     * Ein unbestätigter Upload gehört nur dem, der ihn hochlädt.
     *
     * Der Fall ist schmal, aber er existiert: Beim Hochladen über eine
     * signierte Adresse liegen die Bytes im Speicher, sobald der Browser
     * fertig ist – `status` wird aber erst von `complete_upload` auf `ready`
     * gesetzt. Bleibt dieser Aufruf aus (Netz weg, App geschlossen), steht
     * eine Datei im Speicher, die niemand je abgeschickt hat und die trotzdem
     * über ihre Kennung vollständig abrufbar war.
     *
     * Beim Weg durch die API ist der Zustand folgenlos – dort gibt es ohne
     * `ready` auch keine Bytes –, und für fertige Anhänge ändert sich nichts.
     * Die Kennung bleibt für sie der Schlüssel; das ist Absicht und der Grund,
     * warum `<img>` und der Service Worker ohne Anmeldung funktionieren.
     */
    if attachment.status != "ready" {
        let eigen = wer == attachment.uploader_id && attachment.uploader_id.is_some();
        if !eigen {
            return Err(AppError::not_found("Datei nicht gefunden"));
        }
    }
    // Ferne Dateien: den Zugriff zählen (gebündelt, nie in der Anfrage
    // schreiben) – wer eine ferne Datei oft liest, wird zurückgeholt.
    crate::services::lesen::melden(&state.pool, attachment.id, &attachment.ablage);
    let options = DownloadOptions {
        file_name: attachment.file_name.clone(),
        mime: Some(attachment.mime.clone()),
        download: as_download,
    };

    // Nur auf dem Umleitungsweg fragen wir den Speicher nach einer Adresse;
    // ein Fehler dabei bleibt ein Fehler und wird nicht stillschweigend zum
    // Weiterreichen umgedeutet.
    /*
     * Umgeleitet wird nur, was auch angezeigt werden darf.
     *
     * Der ganze Schutz gegen eine hochgeladene `.html` – die Positivliste,
     * `nosniff`, die `sandbox`-CSP und `Content-Disposition: attachment` –
     * entsteht weiter unten beim Zusammenbauen der Antwort. Auf dem
     * Umleitungsweg wurde davon nichts gesetzt: Die Antwort ist ein 307, und
     * über Typ und Darstellung entschied allein der Speicher. Die signierte
     * Adresse trägt `response-content-type` aus der Datenbank, also brav
     * `text/html` – ohne `nosniff`, ohne CSP, ohne Anhang-Kopfzeile.
     *
     * Dass der Eimer meist auf einer anderen Herkunft liegt, hat das bisher
     * entschärft. Darauf ist aber kein Verlass: Mit `S3_PUBLIC_BASE_URL` auf
     * derselben Domain fällt auch das weg.
     *
     * Deshalb: Was nicht auf der Positivliste steht, geht durch die API. Das
     * kostet Bandbreite für Dateien, die ohnehin heruntergeladen werden – und
     * lässt den Schutz überall gleich wirken statt nur bei einer von zwei
     * Speicherarten.
     */
    let umleitung = if direkt && darf_angezeigt_werden(&attachment.mime) {
        state
            .storage
            .adresse(&attachment.storage_key, &options)
            .await?
    } else {
        None
    };

    if let Some(url) = umleitung {
        // R2/S3 serve the bytes directly – the API never proxies media.
        return Ok((
            [(header::CACHE_CONTROL, "private, max-age=60")],
            Redirect::temporary(&url),
        )
            .into_response());
    }

    let range_header = headers
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);

    // Die Gesamtgrösse steht in der Datenbank. Früher wurde dafür das Objekt
    // ein zweites Mal gelesen und der Strom weggeworfen – bei einem lokalen
    // Dateisystem ist das billig, seit der S3-Treiber wirklich liest aber eine
    // vollständige Anfrage an den Speicher, deren Antwort niemand ansieht.
    // Bei jedem Vorspulen in einem Video.
    let total = if range_header.is_some() && attachment.size > 0 {
        Some(attachment.size as u64)
    } else {
        None
    };
    let range = parse_range(range_header.as_deref(), total);

    /*
     * Ein Bereich jenseits des Dateiendes ist nicht erfüllbar – und wird auch
     * so beantwortet.
     *
     * Vorher entstand daraus eine in sich widersprüchliche Antwort: Der
     * Speicher klemmt den Anfang auf das letzte Byte (`local.rs`), die
     * Kopfzeile nannte aber weiter den ANGEFRAGTEN Anfang. Bei einer Datei von
     * 100 Byte und `Range: bytes=999999-` stand da `Content-Range: bytes
     * 999999-99/100` mit `Content-Length: 1` und Status 206 – ein Bereich,
     * dessen Anfang hinter seinem Ende liegt, mit einem Byte Inhalt, das
     * niemand angefragt hat. RFC 7233 sieht dafür 416 vor.
     *
     * Die Prüfung steht vor dem Lesen: Sie spart dem Speicher die Anfrage.
     */
    if let (Some(bereich), Some(gesamt)) = (range, total) {
        if bereich.start >= gesamt {
            return Ok((
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, format!("bytes */{gesamt}"))],
            )
                .into_response());
        }
    }

    let object = state
        .storage
        .read(&attachment.storage_key, range)
        .await?
        .ok_or_else(|| AppError::not_found("Datei nicht gefunden"))?;

    // Der Typ, mit dem wirklich ausgeliefert wird – nicht der aus der
    // Datenbank. Beide können auseinanderlaufen (der lokale Speicher rät ihn
    // aus der Dateiendung), und die Entscheidung darüber, was im Browser
    // angezeigt werden darf, muss sich auf das beziehen, was tatsächlich im
    // Content-Type steht.
    let typ = object
        .mime
        .clone()
        .unwrap_or_else(|| attachment.mime.clone());

    // Alles, was nicht ausdrücklich anzeigbar ist, wird zum Herunterladen
    // angeboten statt dargestellt.
    let als_anhang = as_download || !darf_angezeigt_werden(&typ);

    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, &typ)
        .header(
            header::CACHE_CONTROL,
            "private, max-age=31536000, immutable",
        )
        .header(header::ACCEPT_RANGES, "bytes")
        .header("x-content-type-options", "nosniff")
        /*
         * Nicht in einen Suchindex.
         *
         * Diese Adressen tragen ihre Berechtigung in sich: Wer sie kennt,
         * bekommt die Datei (siehe der Kommentar weiter oben). Das ist
         * gewollt – nur so lassen sich Bilder über `<img src>` anzeigen,
         * ohne dass ein Token mitfahren müsste. Die Kehrseite: Eine einmal
         * weitergegebene Adresse bleibt gültig.
         *
         * Wenigstens soll sie nicht auch noch auffindbar werden. Landet ein
         * Link versehentlich in einem öffentlichen Beitrag, sagt diese
         * Kopfzeile jedem Suchdienst, dass er ihn weder aufnehmen noch
         * archivieren soll. Das schützt nicht vor dem, der die Adresse hat –
         * aber davor, dass sie jemand FINDET, ohne sie zu haben.
         */
        .header("x-robots-tag", "noindex, nofollow, noarchive, noimageindex");

    // `sandbox` steckt die Antwort in einen eigenen, leeren Ursprung: Selbst
    // wenn ein Browser sie doch als Dokument darstellt, läuft darin kein
    // Skript und es gibt keinen Zugriff auf das, was der App gehört.
    //
    // Für Bilder, Videos und Ton ist das folgenlos – die sind keine Dokumente,
    // die Kopfzeile greift dort gar nicht. PDFs sind ausgenommen, weil der
    // eingebaute Betrachter sonst je nach Browser nichts mehr anzeigt; ein PDF
    // kann ohnehin kein Skript im Ursprung der Seite ausführen.
    if !typ.starts_with("application/pdf") {
        response = response.header(
            "content-security-policy",
            "default-src 'none'; sandbox; base-uri 'none'; form-action 'none'",
        );
    }

    if als_anhang {
        let name = sanitise_file_name(attachment.file_name.as_deref().unwrap_or("datei"));
        response = response.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{name}\""),
        );
    }

    /*
     * Die Gesamtgrösse aus der Datenbank springt ein, wenn der Speicher keine
     * meldet.
     *
     * Sonst fiel eine Bereichsanfrage in den `_`-Zweig und wurde mit 200 und
     * dem Rumpf beantwortet, den der Speicher für den BEREICH geliefert hat –
     * der Client hielte ein Stück für die ganze Datei. Ein Video lüde still
     * von vorn, eine Datei käme abgeschnitten an. Dieselbe Zahl hat schon
     * `parse_range` benutzt, sie passt also zum geklemmten Bereich.
     */
    let response = match (range, object.total_size.or(total)) {
        (Some(range), Some(total)) => {
            let end = range
                .end
                .unwrap_or(total.saturating_sub(1))
                .min(total.saturating_sub(1));
            response
                .status(StatusCode::PARTIAL_CONTENT)
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {}-{}/{}", range.start, end, total),
                )
                .header(
                    header::CONTENT_LENGTH,
                    object.size.unwrap_or(end - range.start + 1).to_string(),
                )
        }
        _ => match object.size {
            Some(size) => response.header(header::CONTENT_LENGTH, size.to_string()),
            None => response,
        },
    };

    response
        .body(Body::from_stream(object.stream))
        .map_err(|error| AppError::internal(error.to_string()))
}

async fn deliver(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    betrachter: Option<AuthUser>,
    RawQuery(abfrage): RawQuery,
    headers: HeaderMap,
) -> AppResult<Response> {
    serve(state, id, headers, betrachter, abfrage, false, true).await
}

/**
 * Dieselben Bytes, aber garantiert über die API statt per Umleitung.
 *
 * Für `<img src>` ist die Umleitung zum Speicher richtig – der Browser holt
 * dort direkt, die API bleibt aus dem Weg. Für alles, was die Bilddaten
 * *lesen* muss (Bearbeiten, Sticker daraus machen), ist sie ein Problem:
 * Nach einer Umleitung auf eine andere Herkunft schickt der Browser
 * `Origin: null` mit, und eine CORS-Regel, die auf die Adresse der App
 * ausgestellt ist, greift dann nicht mehr. Das Ergebnis wäre ein Bild, das
 * man sehen, aber nicht anfassen kann.
 *
 * Deshalb hier der gerade Weg. Er kostet Bandbreite auf dem Server, aber nur
 * beim Bearbeiten – nicht beim Anschauen.
 */
async fn bytes_through_api(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    betrachter: Option<AuthUser>,
    RawQuery(abfrage): RawQuery,
    headers: HeaderMap,
) -> AppResult<Response> {
    serve(state, id, headers, betrachter, abfrage, false, false).await
}

async fn download(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    betrachter: Option<AuthUser>,
    RawQuery(abfrage): RawQuery,
    headers: HeaderMap,
) -> AppResult<Response> {
    serve(state, id, headers, betrachter, abfrage, true, true).await
}

/**
 * Wer sieht diese Datei – und warum?
 *
 * Die Gegenrichtung zur Prüfung, die vor jeder Auslieferung steht. Sie ist der
 * Teil, den eine Leihtabelle von sich aus hätte und den ein abgeleitetes
 * Modell nachreichen muss: Ohne sie wüsste man zwar, dass die Rechte stimmen,
 * könnte es aber niemandem zeigen.
 *
 * Fragen darf, wer die Datei hochgeladen hat. Die Antwort nennt Menschen samt
 * Grund, und das ist genau die Auskunft, die man niemandem geben will, der
 * nicht ohnehin darüber verfügt.
 */
async fn zugriff(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<crate::services::zugriff::Kreis>> {
    let attachment = load_attachment(&state.pool, id).await?;
    if attachment.besitzer_id != Some(user.id()) {
        // Wie überall auf diesen Routen: nicht verraten, dass es sie gibt.
        return Err(AppError::not_found("Datei nicht gefunden"));
    }
    Ok(Json(
        crate::services::zugriff::wer_sieht_anhang(&state.pool, id).await?,
    ))
}

/// Höchstens so viele Kennungen je Prüfung – eine Bildschirmseite voll.
const PRUEFEN_HOECHSTENS: usize = 200;

#[derive(Debug, Deserialize)]
struct EntzogenAnfrage {
    ids: Vec<Uuid>,
}

/**
 * Welche dieser Dateien darf ich NICHT mehr sehen?
 *
 * # Wofür
 *
 * Der Dienst-Arbeiter legt Medien ab und liefert sie danach aus dem Gerät –
 * ohne den Server zu fragen. Die Prüfung in `serve` greift dann nie wieder:
 * Wer aus einem Gespräch austrat, wem ein Bild aus einer Sammlung genommen
 * oder wer gesperrt wurde, sah es bis zum Abmelden weiter.
 *
 * Deshalb fragt der Arbeiter in Abständen nach – gebündelt, eine Anfrage für
 * alles, was gerade auf dem Schirm steht, statt einer je Bild. Was hier
 * zurückkommt, wirft er aus dem Speicher.
 *
 * # Warum die Gegenrichtung
 *
 * Die Antwort nennt nur, was man schon kannte (die Kennungen kamen ja vom
 * Fragenden), und verrät damit nicht, ob es eine Datei gibt: Unbekanntes und
 * Verbotenes stehen gleich in der Liste – wie `not_found` in `serve`.
 *
 * # Ausweis
 *
 * Wie bei der Auslieferung Kopf ODER Medien-Keks: Der Arbeiter hat kein
 * Token, aber der Keks gilt für `/api/v1/media` und fährt hier von selbst mit.
 * Ohne beides 401 – dann entscheidet der Arbeiter nichts und behält, was er
 * hat (die Abmeldung räumt ohnehin den ganzen Speicher).
 */
async fn entzogen_pruefen(
    State(state): State<AppState>,
    betrachter: Option<AuthUser>,
    headers: HeaderMap,
    Json(anfrage): Json<EntzogenAnfrage>,
) -> AppResult<Json<serde_json::Value>> {
    let Some(wer) = betrachter
        .map(|user| user.id())
        .or_else(|| medienkeks::betrachter_in(&headers, &state.config))
    else {
        return Err(AppError::unauthorized("Nicht angemeldet"));
    };
    Validator::new()
        .require(
            "ids",
            anfrage.ids.len() <= PRUEFEN_HOECHSTENS,
            "zu viele Kennungen auf einmal",
        )
        .finish()?;
    if anfrage.ids.is_empty() {
        return Ok(Json(json!({ "ids": [] })));
    }

    // Dieselben Riegel wie in `serve`, in derselben Reihenfolge – nur für
    // alle Kennungen in einer Abfrage statt einer je Bild.
    let entzogen: Vec<Uuid> = sqlx::query_scalar(
        "select i.id from unnest($1::uuid[]) as i(id)
          where not exists (
            select 1 from attachments a
             where a.id = i.id
               and not exists (select 1 from messages m
                                where m.id = a.message_id
                                  and m.metadata ->> 'einmalAnsehen' = 'true')
               and (a.status = 'ready' or a.uploader_id = $2)
               and (not $3 or darf_anhang_sehen(a.id, $2)))",
    )
    .bind(&anfrage.ids)
    .bind(wer)
    .bind(state.config.media_auth)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({ "ids": entzogen })))
}

/**
 * Eine Eintrittskarte für den Fernseher.
 *
 * # Wofür
 *
 * Beim Streamen holt das Gerät die Datei selbst – es bekommt nichts als eine
 * Adresse, und in dieser Adresse muss der Ausweis stecken (die lange
 * Begründung steht in `auth::fernsehticket`). Diese Route ist die einzige
 * Stelle, an der so eine Adresse entsteht, und sie stellt vorher dieselbe
 * Frage wie die Auslieferung: Darf die fragende Person das überhaupt sehen?
 *
 * # Warum eine eigene Route und nicht einfach ein Feld im Anhang
 *
 * Weil sonst jede Nachrichtenliste Karten für alles mitlieferte, was darin
 * vorkommt – hunderte gültiger Adressen, für die niemand je einen Fernseher
 * eingeschaltet hat. Eine Karte entsteht, wenn jemand auf den Knopf drückt,
 * und sonst nie.
 *
 * # Warum die volle Adresse und nicht nur die Karte
 *
 * Weil die App sie selbst gar nicht zusammensetzen könnte, ohne zu wissen,
 * unter welchem Namen die API von aussen erreichbar ist. `public_api_url` ist
 * genau diese Angabe, und sie steht auf dem Server.
 */
async fn fernsehticket_ausstellen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let attachment = load_attachment(&state.pool, id).await?;
    if attachment.status != "ready" {
        return Err(AppError::not_found("Datei nicht gefunden"));
    }
    // Auch wenn `media_auth` aus ist: Eine Karte auszustellen ist ein eigener
    // Vorgang, und wer sie bekommt, soll die Datei auch sehen dürfen.
    if !darf_anhang_sehen(&state.pool, attachment.id, user.id()).await? {
        return Err(AppError::not_found("Datei nicht gefunden"));
    }
    let karte = fernsehticket::ausstellen(user.id(), attachment.id, &state.config.jwt_secret);
    let basis = state.config.public_api_url.trim_end_matches('/');
    Ok(Json(json!({
        "url": state.config.mit_instanz(format!("{basis}/api/v1/media/{id}?{}={karte}", fernsehticket::FELD)),
        /*
         * Die Karte auch einzeln.
         *
         * Wer auf einen Fernseher streamt, braucht manchmal eine ANDERE
         * Adresse derselben Datei – für ein Foto etwa das Miniaturbild in
         * Fernsehgrösse statt des Originals von zwölf Megapunkten. Ohne die
         * rohe Karte müsste die App sie aus der fertigen Adresse
         * herausschneiden, und das ist genau die Art Zeichenkettenarbeit, die
         * beim ersten Umbau bricht.
         */
        "karte": karte,
        "feld": fernsehticket::FELD,
        "basis": format!("{basis}/api/v1/media/{id}"),
        "mime": attachment.mime,
        "art": attachment.kind,
        "breite": attachment.width,
        "hoehe": attachment.height,
        "name": attachment.file_name,
        "gueltigSekunden": fernsehticket::DAUER_S,
    })))
}

/**
 * Wie viele Miniaturbilder gleichzeitig gerechnet werden.
 *
 * Entschlüsseln und Verkleinern sind reine Rechenarbeit. Ohne Deckel öffnet
 * ein Ordner mit vierzig Kacheln vierzig gleichzeitige Läufe, von denen jeder
 * ein ganzes Foto im Arbeitsspeicher hält – auf einer kleinen Maschine reicht
 * das, um den Dienst umzuwerfen. Vier Plätze halten einen einzelnen Kern
 * beschäftigt und lassen die Warteschlange kurz; wer als Fünfter kommt,
 * wartet Millisekunden.
 */
static MINIATUR_PLAETZE: std::sync::LazyLock<tokio::sync::Semaphore> =
    std::sync::LazyLock::new(|| tokio::sync::Semaphore::new(4));

#[derive(Debug, Deserialize)]
struct MiniaturFrage {
    kante: Option<u32>,
}

/**
 * Ein Miniaturbild – einmal gerechnet, dann aus dem Speicher.
 *
 * # Wofür
 *
 * Für Kachelansichten. Dort war die eingebettete `previewDataUrl` bisher das
 * ENDGÜLTIGE Bild – anders als in der Chatblase wird daneben nichts
 * Schärferes nachgeladen –, und die ist 160 Punkte lang und darf nicht
 * wachsen: Sie fährt in jeder Nachrichtenliste mit.
 *
 * Das Original zu laden wäre die falsche Antwort: vierzig Urlaubsfotos zu je
 * zwei Megabyte für Kacheln von 110 Punkten.
 *
 * # Die Rechte
 *
 * Dieselben drei Wege wie bei der Auslieferung – Kopf, Keks, Eintrittskarte –
 * und dieselbe Frage nach der HEUTIGEN Lage. Ein Miniaturbild ist das Bild,
 * nur kleiner; es darf keine Hintertür daneben sein.
 *
 * # Was es NICHT gibt
 *
 * Video und HEIC. Für Video bräuchte es einen Videodekodierer auf dem Server,
 * für HEIC libheif (LGPL) und HEVC-Patente. Beide bekommen eine 404, und der
 * Browser bleibt bei der eingebetteten Vorschau – deshalb steht sie weiterhin
 * an jedem Anhang.
 */
async fn miniatur(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    betrachter: Option<AuthUser>,
    RawQuery(abfrage): RawQuery,
    Query(frage): Query<MiniaturFrage>,
    headers: HeaderMap,
) -> AppResult<Response> {
    let attachment = load_attachment(&state.pool, id).await?;
    // Einmal ansehbar: auch nicht als Miniaturbild – dieselbe Regel wie bei
    // der Auslieferung (`serve`), sonst wäre die Kachel die Hintertür.
    if crate::services::zugriff::einmal_gebunden(&state.pool, attachment.id).await? {
        return Err(AppError::not_found("Datei nicht gefunden"));
    }

    let wer = betrachter
        .map(|user| user.id())
        .or_else(|| medienkeks::betrachter_in(&headers, &state.config))
        .or_else(|| {
            let karte = fernsehticket::aus_abfrage(abfrage.as_deref())?;
            fernsehticket::betrachter(&karte, id, &state.config.jwt_secret)
        });
    if state.config.media_auth {
        let Some(user) = wer else {
            return Err(AppError::unauthorized("Nicht angemeldet"));
        };
        if !darf_anhang_sehen(&state.pool, attachment.id, user).await? {
            return Err(AppError::not_found("Datei nicht gefunden"));
        }
    }
    if attachment.status != "ready" {
        return Err(AppError::not_found("Datei nicht gefunden"));
    }
    if !miniatur::wandelbar(&attachment.mime) {
        // Nicht „geht nicht", sondern „gibt es nicht": Der Browser fällt auf
        // die eingebettete Vorschau zurück, und das ist die richtige Antwort.
        return Err(AppError::not_found("Kein Miniaturbild für diesen Typ"));
    }

    let kante = miniatur::kante_waehlen(frage.kante.unwrap_or(320));
    let schluessel = miniatur::schluessel(&attachment.storage_key, kante);

    // Schon einmal gerechnet? Dann nur noch ausliefern.
    if let Some(objekt) = state.storage.read(&schluessel, None).await? {
        return Ok(antwort_mit(objekt.stream, kante));
    }

    let _platz = MINIATUR_PLAETZE
        .acquire()
        .await
        .map_err(|_| AppError::internal("Miniaturbilder stehen gerade nicht bereit"))?;

    /*
     * Zwischen dem Nachsehen oben und hier kann ein anderer Aufruf fertig
     * geworden sein – vierzig Kacheln fragen gleichzeitig. Noch einmal
     * nachsehen kostet eine Abfrage und spart einen ganzen Durchgang durch
     * den Bildwandler.
     */
    if let Some(objekt) = state.storage.read(&schluessel, None).await? {
        return Ok(antwort_mit(objekt.stream, kante));
    }

    let Some(objekt) = state.storage.read(&attachment.storage_key, None).await? else {
        return Err(AppError::not_found("Datei nicht gefunden"));
    };
    let roh = axum::body::to_bytes(Body::from_stream(objekt.stream), MINIATUR_QUELLE_MAX)
        .await
        .map_err(|_| AppError::bad_request("Das Bild ist zu gross für ein Miniaturbild"))?;

    // Rechnen gehört nicht auf einen Faden der Laufzeit: Dort warten sonst
    // alle anderen Anfragen mit.
    let bytes = tokio::task::spawn_blocking(move || miniatur::rechnen(&roh, kante))
        .await
        .map_err(|_| AppError::internal("Das Miniaturbild ist abgestürzt"))??;

    /*
     * Ablegen, aber nicht darauf warten, ob es geklappt hat.
     *
     * Der Speicher kann voll sein oder gerade streiken. Dann ist die richtige
     * Antwort trotzdem das Bild, das schon fertig im Arbeitsspeicher liegt –
     * nur eben ohne Vorrat für das nächste Mal.
     */
    if let Err(fehler) = state
        .storage
        .put(&schluessel, Bytes::from(bytes.clone()), "image/jpeg")
        .await
    {
        tracing::warn!(?fehler, "Miniaturbild liess sich nicht ablegen");
    }

    Ok(antwort_mit(
        Box::pin(futures_util::stream::once(async move {
            Ok::<_, std::io::Error>(Bytes::from(bytes))
        })),
        kante,
    ))
}

/// Wie gross ein Original höchstens sein darf, um daraus eine Kachel zu machen.
const MINIATUR_QUELLE_MAX: usize = 40 * 1024 * 1024;

fn antwort_mit(strom: crate::storage::ByteStream, kante: u32) -> Response {
    (
        [
            (header::CONTENT_TYPE, "image/jpeg".to_string()),
            /*
             * Dieselben Schutzzeilen wie an der gewöhnlichen Auslieferung.
             *
             * `nosniff`, damit der Browser den Typ nicht selbst rät – hier
             * kommt immer ein JPEG heraus, und wenn doch einmal etwas
             * anderes, soll es nicht als Dokument dargestellt werden.
             *
             * (Nachgemessen und deshalb hier vermerkt: Diese Zeile war NICHT
             * die Antwort auf `ERR_BLOCKED_BY_ORB` in der Kachel. Das war
             * eine 401 mit JSON-Rumpf – ein `<img>`, das ein JSON bekommt,
             * meldet Chrome als Blockade, und man sucht den Fehler an der
             * falschen Stelle. Die Anmeldung fehlte, nicht die Kopfzeile.)
             */
            (
                axum::http::HeaderName::from_static("x-content-type-options"),
                "nosniff".to_string(),
            ),
            /*
             * Nicht in einen Suchindex – dieselbe Begründung wie bei der
             * Auslieferung: Die Adresse trägt ihre Berechtigung nicht in
             * sich, aber sie soll auch nicht AUFFINDBAR werden.
             */
            (
                axum::http::HeaderName::from_static("x-robots-tag"),
                "noindex, nofollow, noarchive, noimageindex".to_string(),
            ),
            /*
             * Ein Jahr und `immutable`: Der Schlüssel trägt die Kante und
             * hängt am Ablageschlüssel des Originals, der sich nie ändert.
             * Ein anderes Bild bekommt einen anderen Schlüssel – dieses hier
             * kann sich nicht ändern.
             *
             * `private`, weil es hinter einer Rechteprüfung steht: Ein
             * gemeinsamer Zwischenspeicher unterwegs dürfte es nicht an den
             * Nächsten weitergeben.
             */
            (
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable".to_string(),
            ),
            (header::VARY, "Cookie, Authorization".to_string()),
            (
                axum::http::HeaderName::from_static("x-miniatur-kante"),
                kante.to_string(),
            ),
        ],
        Body::from_stream(strom),
    )
        .into_response()
}

async fn remove(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let attachment = require_own(&state, id, user.id()).await?;
    if attachment.message_id.is_some() {
        return Err(AppError::forbidden(
            "Bereits gesendete Anhänge können nicht gelöscht werden",
        ));
    }
    /*
     * Erst die Zeile, dann die Bytes – und die Zeile nur, wenn sie noch frei ist.
     *
     * Vorher: nachsehen, ob die Datei geteilt ist, die Bytes löschen, dann die
     * Zeile. Wurde der Anhang dazwischen gesendet (die Outbox im anderen Tab),
     * waren die Bytes einer gesendeten Nachricht fort; und eine Weitergabe in
     * diesem Augenblick sah die Rückfrage „geteilt?“ zu früh.
     *
     * Jetzt entscheidet eine Anweisung: Die Zeile geht nur, wenn sie an keiner
     * Nachricht hängt. Ob die Bytes noch jemand hält, beantwortet der
     * Müll-Auslöser (Migration 0020) in derselben Anweisung – steht danach ein
     * Müll-Eintrag, gehören sie niemandem mehr. Der Aufräumdienst erledigt
     * sie dann sicher; hier wird nur versucht, sie gleich loszuwerden.
     */
    let geloescht = sqlx::query(
        "delete from attachments where id = $1 and uploader_id = $2 and message_id is null",
    )
    .bind(id)
    .bind(user.id())
    .execute(&state.pool)
    .await?
    .rows_affected();
    if geloescht == 0 {
        return Err(AppError::forbidden(
            "Bereits gesendete Anhänge können nicht gelöscht werden",
        ));
    }
    let im_muell: bool =
        sqlx::query_scalar("select exists (select 1 from storage_muell where storage_key = $1)")
            .bind(&attachment.storage_key)
            .fetch_one(&state.pool)
            .await?;
    if im_muell {
        state.storage.delete(&attachment.storage_key).await.ok();
    }
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Priorität und Weitergeben ---------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrioritaetInput {
    ids: Vec<Uuid>,
    prioritaet: String,
}

/**
 * Die Priorität mehrerer Dateien setzen.
 *
 * # Warum eine Liste und kein einzelner Anhang
 *
 * Weil die Oberfläche es so braucht: In einer Sammlung hält man ein Foto
 * gedrückt, wählt zwanzig weitere aus und stellt sie gemeinsam auf „niedrig".
 * Zwanzig einzelne Anfragen wären zwanzig Gelegenheiten, dass die Hälfte
 * durchgeht und die andere nicht – und die Oberfläche müsste erklären, welche.
 *
 * # Was zurückkommt
 *
 * `geaendert` und `abgelehnt`. Nicht ein Fehler für alles: Wer zwanzig Dateien
 * auswählt und bei einer das Recht nicht hat, soll die neunzehn trotzdem
 * bekommen und erfahren, dass eine übrig blieb. Ein Alles-oder-nichts wäre
 * hier die unfreundlichere Wahrheit.
 */
async fn prioritaet_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<PrioritaetInput>,
) -> AppResult<Json<serde_json::Value>> {
    if !matches!(input.prioritaet.as_str(), "niedrig" | "normal" | "hoch") {
        return Err(AppError::bad_request(
            "Priorität kennt nur niedrig, normal oder hoch",
        ));
    }
    Validator::new()
        .require("ids", !input.ids.is_empty(), "keine Datei ausgewählt")
        .require("ids", input.ids.len() <= 200, "zu viele Dateien auf einmal")
        .finish()?;

    let mut geaendert = 0usize;
    let mut abgelehnt: Vec<Uuid> = Vec::new();
    for id in &input.ids {
        if !darf_anhang_verwalten(&state.pool, *id, user.id()).await? {
            abgelehnt.push(*id);
            continue;
        }
        /*
         * Alle Zeilen mit derselben Wurzel, nicht nur die angetippte.
         *
         * Auslagern richtet sich ohnehin nur nach dem Original – aber eine
         * Kopie, die weiter „normal" anzeigt, während das Original auf „hoch"
         * steht, wäre in der Oberfläche schlicht gelogen.
         */
        sqlx::query(
            "update attachments set prioritaet = $2
              where coalesce(quelle_id, id) = (
                      select coalesce(quelle_id, id) from attachments where id = $1
                    )",
        )
        .bind(id)
        .bind(&input.prioritaet)
        .execute(&state.pool)
        .await?;
        geaendert += 1;
    }
    // „Niedrig" heisst „darf sofort auf die Box" – nicht erst beim nächsten
    // Viertelstunden-Takt.
    if geaendert > 0 && input.prioritaet == "niedrig" {
        crate::services::auslagern::wecken();
    }

    Ok(Json(json!({
        "geaendert": geaendert,
        "abgelehnt": abgelehnt,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TeilenInput {
    ids: Vec<Uuid>,
    conversation_id: Uuid,
    #[serde(default)]
    body: Option<String>,
    /// Verschlüsselter Chat: `{ "e2e": … }` – Text und Dateischlüssel im
    /// Geheimtext, die Dateien selbst schon verschlüsselt (Stufe 3).
    #[serde(default)]
    metadata: Option<serde_json::Value>,
    /// … und die Kennungen der neuen Fassungen, vom Gerät vergeben – der
    /// Geheimtext nennt die Dateien bei diesen Kennungen.
    #[serde(default)]
    kopie_ids: Option<Vec<Uuid>>,
    #[serde(default)]
    suchindex: Option<Vec<String>>,
}

/**
 * Dateien in einen Chat weitergeben.
 *
 * # Warum das nicht der gewöhnliche Weg sein kann
 *
 * `create_message` bindet einen Anhang an eine Nachricht – aber nur, wenn er
 * an keiner hängt und der Absender ihn selbst hochgeladen hat. Beides ist
 * richtig so (sonst könnte man fremde Dateien in eigene Nachrichten hängen und
 * eine bestehende Nachricht nachträglich um einen Anhang erleichtern), und
 * beides schliesst genau das aus, was hier verlangt ist.
 *
 * # Weitergeben heisst nicht kopieren
 *
 * Es entsteht eine zweite Zeile, aber kein zweites Byte: `storage_key` bleibt
 * derselbe, `quelle_id` zeigt aufs Original. Ein Video von zweihundert
 * Megabyte, dreimal weitergegeben, läge sonst viermal auf einer Platte, deren
 * Enge der Grund für die ganze Auslagerung war.
 *
 * `ablage` und `prioritaet` werden mitgenommen, nicht zurückgesetzt: Liegt die
 * Datei schon auf dem grossen Speicher, liegt die weitergegebene Fassung
 * genauso dort – es ist dieselbe. Eine Zeile, die „lokal" behauptet, während
 * die Bytes drüben liegen, führte die Weiche in die Irre.
 */
async fn in_chat_teilen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<TeilenInput>,
) -> AppResult<Json<crate::dto::MessageDto>> {
    Validator::new()
        .require("ids", !input.ids.is_empty(), "keine Datei ausgewählt")
        .require(
            "ids",
            input.ids.len() <= crate::constants::ATTACHMENTS_PER_MESSAGE,
            "zu viele Dateien für eine Nachricht",
        )
        // Dieselbe Grenze wie beim gewöhnlichen Senden. `create_message`
        // prüft sie nicht selbst – sie stand nur im Handler fürs Senden, und
        // dieser Weg ging daran vorbei.
        .require(
            "body",
            input
                .body
                .as_deref()
                .map(|text| text.trim().chars().count())
                .unwrap_or(0)
                <= crate::constants::MESSAGE_BODY_MAX,
            "Nachricht ist zu lang",
        )
        .finish()?;
    // `senden_erlaubt`, nicht nur die Mitgliedschaft: Weitergeben schreibt
    // eine Nachricht wie jede andere. Mit der blossen Mitgliedschaft gingen
    // Sperre, „Nur Admins senden“ und der langsame Modus hier vorbei.
    crate::services::conversations::senden_erlaubt(
        &state.pool,
        input.conversation_id,
        user.id(),
        None,
    )
    .await?;

    /*
     * Kopien und Nachricht in EINER Transaktion.
     *
     * Vorher entstand jede Kopie für sich, und die Nachricht kam danach.
     * Scheiterte die Nachricht, blieben Zeilen ohne Nachricht zurück, die
     * dieselbe Datei hielten wie das Original.
     *
     * Und das Original wird `for share` gesperrt: Löscht jemand es zugleich,
     * fragt der Müll-Auslöser (Migration 0020), ob noch jemand denselben
     * `storage_key` hält – und sah die noch nicht festgeschriebene Kopie
     * nicht. Die Bytes wanderten in den Müll, die Kopie zeigte ins Leere.
     * Mit der Sperre wartet das Löschen, bis die Kopie steht (oder nicht).
     */
    // Verschlüsselter Chat: nur schon verschlüsselte Dateien, Text nur im
    // Geheimtext – sonst stünde hier Klartext, wo alle Verschlüsselung erwarten.
    let mut metadata = input.metadata.clone().unwrap_or_else(|| json!({}));
    let e2e = crate::services::verschluesselung::e2e_herausnehmen(&mut metadata)?;
    if metadata.as_object().is_some_and(|m| !m.is_empty()) {
        return Err(AppError::bad_request("Unbekannte Zusatzangaben"));
    }
    if let Some(index) = input.suchindex.as_deref() {
        crate::services::verschluesselung::suchindex_pruefen(index)?;
    }
    let body = input
        .body
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
        .map(str::to_string);
    crate::services::verschluesselung::senden_pruefen(
        &state.pool,
        input.conversation_id,
        user.id(),
        body.as_deref(),
        &input.ids,
        &mut metadata,
        e2e,
    )
    .await?;
    let verschluesselt = metadata.get("e2e").is_some();
    let kopie_ids = match (&input.kopie_ids, verschluesselt) {
        (Some(k), _) if k.len() == input.ids.len() => Some(k.clone()),
        (None, false) => None,
        _ => {
            return Err(AppError::bad_request(
                "Für verschlüsselte Chats fehlen die Kennungen der neuen Fassungen",
            ))
        }
    };

    // Vor der Transaktion: Wer eine Verbindung hält und auf eine zweite wartet,
    // legt bei kleinem Vorrat alle lahm.
    for id in &input.ids {
        if !darf_anhang_sehen(&state.pool, *id, user.id()).await? {
            return Err(AppError::forbidden(
                "Auf mindestens eine dieser Dateien hast du keinen Zugriff",
            ));
        }
    }

    let mut tx = state.pool.begin().await?;
    let mut neue: Vec<Uuid> = Vec::new();
    let mut arten: Vec<String> = Vec::new();
    for (stelle, id) in input.ids.iter().enumerate() {
        let row =
            sqlx::query_as::<_, AttachmentRow>("select * from attachments where id = $1 for share")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| AppError::not_found("Datei nicht gefunden"))?;
        if row.status != "ready" {
            return Err(AppError::bad_request(
                "Diese Datei ist noch nicht fertig hochgeladen",
            ));
        }
        let neu = kopie_ids
            .as_ref()
            .map(|k| k[stelle])
            .unwrap_or_else(Uuid::now_v7);
        sqlx::query(
            "insert into attachments
               (id, message_id, uploader_id, kind, mime, size, file_name, storage_key,
                width, height, duration_ms, waveform, preview_data_url, status,
                ablage, prioritaet, ausgelagert_at, quelle_id)
             values ($1, null, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'ready',
                     $13, $14, $15, $16)",
        )
        .bind(neu)
        .bind(user.id())
        .bind(&row.kind)
        .bind(&row.mime)
        .bind(row.size)
        .bind(&row.file_name)
        .bind(&row.storage_key)
        .bind(row.width)
        .bind(row.height)
        .bind(row.duration_ms)
        .bind(&row.waveform)
        .bind(&row.preview_data_url)
        .bind(&row.ablage)
        .bind(&row.prioritaet)
        .bind(row.ausgelagert_at)
        .bind(row.quelle_id.unwrap_or(row.id))
        .execute(&mut *tx)
        .await?;
        neue.push(neu);
        arten.push(row.kind.clone());
    }

    /*
     * Der Typ der Nachricht entscheidet, wie die Blase aussieht.
     *
     * `text` wäre bequem und falsch: Die Oberfläche wählt die Blase nach dem
     * Typ aus (`messageRenderers` in `modules/media/module.ts`), und ein
     * weitergegebenes Foto käme als Textnachricht mit einem Anhang daneben an
     * statt als Bild. Die Anhangsarten heissen genau wie die Nachrichtentypen,
     * also lässt sich das ableiten.
     *
     * Zwei Sonderfälle:
     *
     * **Gemischt** wird `file`. Eine Bildblase mit einem PDF darin gibt es
     * nicht, und `file` zeigt jede Art ehrlich als Karte mit Namen und Grösse.
     *
     * **Sticker** wird `image`. Für `sticker` gibt es keine Blase – der Typ
     * meint im Chat etwas anderes (ein Sticker aus einem Paket, ohne Rahmen
     * und ohne Grösse). Ein weitergegebener Sticker ist hier schlicht ein
     * Bild.
     */
    let typ = match arten.first() {
        Some(erste) if arten.iter().all(|art| art == erste) => match erste.as_str() {
            "sticker" => "image".to_string(),
            anderes => anderes.to_string(),
        },
        _ => "file".to_string(),
    };

    let angelegt = crate::services::messages::nachricht_anlegen(
        &mut tx,
        crate::services::messages::NewMessage {
            conversation_id: input.conversation_id,
            sender_id: Some(user.id()),
            r#type: typ,
            body: if verschluesselt { None } else { input.body },
            attachment_ids: neue,
            reply_to_id: None,
            client_id: None,
            metadata: if verschluesselt {
                metadata
            } else {
                serde_json::Value::Null
            },
            silent: false,
        },
    )
    .await?;
    tx.commit().await?;
    let nachricht = crate::services::messages::ausliefern(&state, angelegt).await?;
    if let Some(index) = input.suchindex.as_deref() {
        crate::services::verschluesselung::suchindex_nach_senden(&state.pool, &nachricht, index)
            .await?;
    }
    Ok(Json(nachricht))
}

/// Darf dieser Typ im Browser dargestellt werden, statt heruntergeladen?
///
/// # Warum es diese Liste gibt
///
/// Für `kind: "file"` ist jeder MIME-Typ erlaubt – das ist Absicht, in einen
/// Chat gehört auch mal ein Kalendereintrag oder eine Tabelle. Solange die
/// Dateien von einer anderen Domain kamen (Vercel für die App, R2 für die
/// Medien), war das folgenlos.
///
/// Auf einem eigenen Server liegen App und Dateien unter **derselben** Domain.
/// Damit wird aus einer hochgeladenen `.html` ein Dokument im Ursprung der App:
/// Es liest den Anmelde-Token aus dem Speicher des Browsers und schickt ihn
/// weg. Seit dem Medien-Keks braucht es dafür zwar ein Konto – aber das hat
/// jeder, dem man eine Datei schicken kann, und ein Angreifer schickt sie
/// gerade jemandem, der eines hat.
///
/// `nosniff` allein hilft dagegen nicht: Es verhindert, dass der Browser einen
/// Typ *errät*, nicht dass er einen mitgeschickten befolgt. Wenn im
/// Content-Type `text/html` steht, ist es HTML.
///
/// Deshalb wird hier ausdrücklich aufgezählt, statt `image/*` zu erlauben:
/// `image/svg+xml` ist ein Bild und gleichzeitig ein Dokument, in dem Skript
/// läuft. Es steht bewusst nicht auf der Liste.
fn darf_angezeigt_werden(mime: &str) -> bool {
    let basis = mime
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    matches!(
        basis.as_str(),
        "image/jpeg"
            | "image/pjpeg"
            | "image/png"
            | "image/webp"
            | "image/gif"
            | "image/avif"
            | "image/heic"
            | "image/heif"
            | "application/pdf"
    ) || basis.starts_with("video/")
        || basis.starts_with("audio/")
}

#[cfg(test)]
mod anzeige_tests {
    use super::darf_angezeigt_werden;

    #[test]
    fn bilder_videos_und_ton_werden_angezeigt() {
        for typ in [
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/gif",
            "video/mp4",
            "video/quicktime",
            "audio/mpeg",
            "application/pdf",
        ] {
            assert!(darf_angezeigt_werden(typ), "{typ} sollte anzeigbar sein");
        }
    }

    #[test]
    fn was_skript_ausfuehren_koennte_wird_heruntergeladen() {
        // Der eigentliche Grund für diese Funktion. Alle vier waren über
        // `kind: "file"` erlaubt und wären auf einer gemeinsamen Domain als
        // Dokument im Ursprung der App gelandet.
        for typ in [
            "text/html",
            "application/xhtml+xml",
            "image/svg+xml",
            "text/xml",
            "application/xml",
            "application/javascript",
        ] {
            assert!(
                !darf_angezeigt_werden(typ),
                "{typ} darf nicht angezeigt werden"
            );
        }
    }

    #[test]
    fn der_zusatz_hinter_dem_semikolon_aendert_nichts() {
        // `text/html; charset=utf-8` ist derselbe Typ. Ein Vergleich auf die
        // ganze Zeichenkette hätte hier danebengegriffen.
        assert!(!darf_angezeigt_werden("text/html; charset=utf-8"));
        assert!(darf_angezeigt_werden("image/jpeg; charset=binary"));
    }

    #[test]
    fn grossschreibung_hilft_niemandem_daran_vorbei() {
        assert!(!darf_angezeigt_werden("TEXT/HTML"));
        assert!(darf_angezeigt_werden("Image/PNG"));
    }

    #[test]
    fn unbekanntes_wird_im_zweifel_heruntergeladen() {
        assert!(!darf_angezeigt_werden(""));
        assert!(!darf_angezeigt_werden("application/octet-stream"));
        assert!(!darf_angezeigt_werden("text/plain"));
    }
}
