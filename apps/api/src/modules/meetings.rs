//! Sitzungen (Versammlungen) eines Chats: Tagesordnung vorab sammeln, in der
//! Sitzung Beschlüsse mit Abstimmungsergebnis festhalten, danach das Protokoll
//! freigeben.
//!
//! Nicht zu verwechseln mit [`super::sitzungen`] – das ist die Geräteliste.
//! Darum heissen Tabellen und Pfade hier `meetings`.
//!
//! # Rechte
//!
//! * **Lesen**: wer im Chat ist.
//! * **TOP vorschlagen**: wer im Chat ist (solange die Sitzung nicht beendet ist).
//!   Den eigenen Vorschlag ändern oder zurückziehen, solange er nur vorgeschlagen ist.
//! * **Leiten** (TOPs annehmen/ablehnen/ordnen/zusammenführen, Sitzung starten
//!   und beenden, Leitung und Protokoll bestimmen): die Sitzungsleitung, die
//!   Admins des Chats – und solange niemand leitet, wer sie angelegt hat.
//! * **Protokollieren** (Notizen, Beschlüsse, Anwesenheit, Protokolltext,
//!   Freigabe): wer leiten darf, die Protokollführung – eine Person oder ein
//!   Amt (wer es gerade hat) – und jedes Amt mit dem Bündel „protokoll“
//!   (Schriftführer, `services::aemter`).
//! * Nach der **Freigabe** ist alles schreibgeschützt – für alle.
//!
//! # Geheime Abstimmung
//!
//! Die schnelle Abstimmung ist eine gewöhnliche Umfrage im Chat
//! (`services::polls`). Anonyme Umfragen zeigen die Einzelstimmen sonst ihrem
//! Ersteller; bei einer geheimen Abstimmung trägt die Umfrage deshalb gar
//! keinen Ersteller – so sieht sie niemand, auch die Leitung nicht. Übernommen
//! werden nur die Summen.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::db::AttachmentRow;
use crate::dto::{AttachmentDto, ListResult};
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::aemter::{self, Recht};
use crate::services::conversations::{get_membership, member_ids, senden_erlaubt};
use crate::services::messages::{ausliefern, nachricht_anlegen, NewMessage};
use crate::state::AppState;
use crate::validate::{clean, Validator};

pub const TITEL_MAX: usize = 200;
pub const TEXT_MAX: usize = 4000;
pub const NOTIZEN_MAX: usize = 20_000;
pub const PROTOKOLL_MAX: usize = 200_000;
pub const GAESTE_MAX: usize = 100;
const MEHRHEITEN: &[&str] = &["einfach", "absolut", "zweidrittel"];
const TOP_STATUS: &[&str] = &["vorgeschlagen", "angenommen", "abgelehnt"];
const ANWESENHEIT: &[&str] = &["anwesend", "entschuldigt", "abwesend"];
/// Höchstlänge einer Chatnachricht (`constants::MESSAGE_BODY_MAX`) mit Luft
/// für den Hinweis aufs PDF.
const NOTIZ_MAX: usize = crate::constants::MESSAGE_BODY_MAX - 120;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/meetings", post(anlegen))
        .route(
            "/meetings/{id}",
            get(einzeln).patch(aendern).delete(loeschen),
        )
        .route("/meetings/{id}/tops", post(top_vorschlagen))
        .route("/meetings/{id}/tops/reihenfolge", post(reihenfolge))
        .route(
            "/meetings/{id}/tops/{top}",
            axum::routing::patch(top_aendern).delete(top_loeschen),
        )
        .route(
            "/meetings/{id}/tops/{top}/zusammenfuehren",
            post(zusammenfuehren),
        )
        .route("/meetings/{id}/anwesenheit", put(anwesenheit))
        .route("/meetings/{id}/beschluesse", post(beschluss_anlegen))
        .route(
            "/meetings/{id}/beschluesse/{b}",
            axum::routing::patch(beschluss_aendern).delete(beschluss_loeschen),
        )
        .route(
            "/meetings/{id}/beschluesse/{b}/abstimmung",
            post(abstimmung_starten),
        )
        .route(
            "/meetings/{id}/beschluesse/{b}/abstimmung/uebernehmen",
            post(abstimmung_uebernehmen),
        )
        .route("/meetings/{id}/protokoll", put(protokoll_speichern))
        .route("/meetings/{id}/freigeben", post(freigeben))
        .route("/conversations/{id}/meetings", get(im_chat))
        .route("/conversations/{id}/beschluesse", get(beschlusssammlung))
        .route("/calendar/events/{id}/meetings", get(am_termin))
}

/* ---------- Reine Regeln ---------------------------------------------------- */

/// Ist ein Beschluss angenommen?
///
/// * `einfach`: mehr Ja als Nein; Enthaltungen zählen nicht. Gleichstand ist
///   abgelehnt.
/// * `absolut`: mehr als die Hälfte aller abgegebenen Stimmen (Enthaltungen
///   zählen mit – wie „Nein“).
/// * `zweidrittel`: mindestens zwei Drittel der Ja- und Nein-Stimmen.
///
/// Ohne eine einzige Ja-Stimme ist nichts angenommen.
pub fn ergebnis(mehrheit: &str, ja: i32, nein: i32, enthaltung: i32) -> &'static str {
    let ja = i64::from(ja.max(0));
    let nein = i64::from(nein.max(0));
    let enthaltung = i64::from(enthaltung.max(0));
    let angenommen = ja > 0
        && match mehrheit {
            "absolut" => ja * 2 > ja + nein + enthaltung,
            "zweidrittel" => ja * 3 >= (ja + nein) * 2,
            _ => ja > nein,
        };
    if angenommen {
        "angenommen"
    } else {
        "abgelehnt"
    }
}

/// Das Protokoll als Chatnachricht: Überschriften (`# `, `## `) werden fett,
/// alles andere bleibt. Zu lang wird gekürzt – vollständig steht es im PDF.
pub fn als_notiz(text: &str) -> String {
    let mut aus = String::with_capacity(text.len());
    for zeile in text.lines() {
        let ohne = zeile
            .strip_prefix("## ")
            .or_else(|| zeile.strip_prefix("# "))
            .map(str::trim);
        match ohne {
            Some(titel) if !titel.is_empty() => {
                aus.push('*');
                aus.push_str(&titel.replace('*', ""));
                aus.push('*');
            }
            _ => aus.push_str(zeile),
        }
        aus.push('\n');
    }
    let aus = aus.trim_end().to_string();
    if aus.chars().count() <= NOTIZ_MAX {
        return aus;
    }
    let gekuerzt: String = aus.chars().take(NOTIZ_MAX).collect();
    format!("{}\n\n… gekürzt – vollständig im PDF.", gekuerzt.trim_end())
}

/* ---------- Zeilen und DTOs ------------------------------------------------- */

#[derive(Debug, Clone, sqlx::FromRow)]
struct MeetingRow {
    id: Uuid,
    conversation_id: Uuid,
    event_id: Option<Uuid>,
    message_id: Option<Uuid>,
    created_by: Option<Uuid>,
    titel: String,
    beginn: DateTime<Utc>,
    ort: Option<String>,
    leitung_id: Option<Uuid>,
    protokoll_id: Option<Uuid>,
    /// Protokoll führt ein Amt (wer es gerade hat), Migration 0108.
    protokoll_amt_id: Option<Uuid>,
    mehrheit: String,
    status: String,
    aktueller_top: Option<Uuid>,
    gaeste: Vec<String>,
    protokoll_text: Option<String>,
    protokoll_fassung: i32,
    freigegeben_at: Option<DateTime<Utc>>,
    freigegeben_von: Option<Uuid>,
    protokoll_message_id: Option<Uuid>,
    pdf_message_id: Option<Uuid>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct TopRow {
    id: Uuid,
    position: i32,
    titel: String,
    beschreibung: Option<String>,
    vorgeschlagen_von: Option<Uuid>,
    dauer_min: Option<i32>,
    status: String,
    zusammengefuehrt_in: Option<Uuid>,
    notizen: String,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct BeschlussDto {
    id: Uuid,
    meeting_id: Uuid,
    top_id: Option<Uuid>,
    position: i32,
    text: String,
    ja: Option<i32>,
    nein: Option<i32>,
    enthaltung: Option<i32>,
    ergebnis: Option<String>,
    poll_id: Option<Uuid>,
    geheim: bool,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopDto {
    id: Uuid,
    position: i32,
    titel: String,
    beschreibung: Option<String>,
    vorgeschlagen_von: Option<Uuid>,
    vorgeschlagen_von_name: Option<String>,
    dauer_min: Option<i32>,
    status: String,
    zusammengefuehrt_in: Option<Uuid>,
    notizen: String,
    anhaenge: Vec<AttachmentDto>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct TeilnehmerDto {
    user_id: Uuid,
    name: String,
    anwesenheit: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RechteDto {
    leiten: bool,
    protokollieren: bool,
    vorschlagen: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingDto {
    id: Uuid,
    conversation_id: Uuid,
    event_id: Option<Uuid>,
    message_id: Option<Uuid>,
    created_by: Option<Uuid>,
    titel: String,
    beginn: DateTime<Utc>,
    ort: Option<String>,
    leitung_id: Option<Uuid>,
    protokoll_id: Option<Uuid>,
    protokoll_amt_id: Option<Uuid>,
    mehrheit: String,
    status: String,
    aktueller_top: Option<Uuid>,
    gaeste: Vec<String>,
    protokoll_text: Option<String>,
    protokoll_fassung: i32,
    freigegeben_at: Option<DateTime<Utc>>,
    freigegeben_von: Option<Uuid>,
    protokoll_message_id: Option<Uuid>,
    pdf_message_id: Option<Uuid>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    tops: Vec<TopDto>,
    beschluesse: Vec<BeschlussDto>,
    teilnehmer: Vec<TeilnehmerDto>,
    rechte: RechteDto,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct MeetingKurzDto {
    id: Uuid,
    conversation_id: Uuid,
    event_id: Option<Uuid>,
    titel: String,
    beginn: DateTime<Utc>,
    ort: Option<String>,
    status: String,
    top_anzahl: i64,
    beschluss_anzahl: i64,
    freigegeben_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct BeschlussEintragDto {
    id: Uuid,
    meeting_id: Uuid,
    meeting_titel: String,
    beginn: DateTime<Utc>,
    meeting_status: String,
    top_id: Option<Uuid>,
    top_titel: Option<String>,
    text: String,
    ja: Option<i32>,
    nein: Option<i32>,
    enthaltung: Option<i32>,
    ergebnis: Option<String>,
    geheim: bool,
}

/* ---------- Laden und Rechte ------------------------------------------------ */

struct Zugang {
    m: MeetingRow,
    leiten: bool,
    protokollieren: bool,
}

async fn zeile(pool: &PgPool, id: Uuid) -> AppResult<MeetingRow> {
    sqlx::query_as::<_, MeetingRow>("select * from meetings where id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("Sitzung nicht gefunden"))
}

/// Lädt die Sitzung und prüft, dass die Person im Chat ist. 404 statt 403:
/// Eine Sitzung in einem fremden Chat geht einen nichts an.
async fn zugang(pool: &PgPool, id: Uuid, ich: Uuid) -> AppResult<Zugang> {
    let m = zeile(pool, id).await?;
    let mitglied = get_membership(pool, m.conversation_id, ich)
        .await?
        .ok_or_else(|| AppError::not_found("Sitzung nicht gefunden"))?;
    let admin = mitglied.role != "member";
    let leiten =
        admin || m.leitung_id == Some(ich) || (m.leitung_id.is_none() && m.created_by == Some(ich));
    // Protokollieren dürfen auch der Schriftführer (jedes Amt mit dem Bündel
    // „protokoll“, in jeder Sitzung des Chats) und, wenn die Sitzung die
    // Protokollführung einem Amt gegeben hat, wer dieses Amt gerade hat.
    let protokollieren = leiten
        || m.protokoll_id == Some(ich)
        || aemter::hat_recht(pool, m.conversation_id, ich, Recht::Protokoll).await?
        || match m.protokoll_amt_id {
            Some(amt) => aemter::haelt(pool, amt, ich).await?,
            None => false,
        };
    Ok(Zugang {
        m,
        leiten,
        protokollieren,
    })
}

fn offen(m: &MeetingRow) -> AppResult<()> {
    if m.status == "freigegeben" {
        return Err(AppError::conflict(
            "Das Protokoll ist freigegeben – die Sitzung lässt sich nicht mehr ändern.",
        ));
    }
    Ok(())
}

fn darf_leiten(z: &Zugang) -> AppResult<()> {
    offen(&z.m)?;
    if !z.leiten {
        return Err(AppError::forbidden("Das darf nur die Sitzungsleitung."));
    }
    Ok(())
}

fn darf_protokollieren(z: &Zugang) -> AppResult<()> {
    offen(&z.m)?;
    if !z.protokollieren {
        return Err(AppError::forbidden(
            "Das dürfen nur Sitzungsleitung und Protokollführung.",
        ));
    }
    Ok(())
}

async fn ist_mitglied(pool: &PgPool, chat: Uuid, person: Uuid) -> AppResult<bool> {
    Ok(get_membership(pool, chat, person).await?.is_some())
}

async fn dto(state: &AppState, z: &Zugang, ich: Uuid) -> AppResult<MeetingDto> {
    let pool = &state.pool;
    let m = &z.m;
    let tops = sqlx::query_as::<_, TopRow>(
        "select id, position, titel, beschreibung, vorgeschlagen_von, dauer_min,
                status, zusammengefuehrt_in, notizen
           from meeting_tops where meeting_id = $1 order by position, created_at",
    )
    .bind(m.id)
    .fetch_all(pool)
    .await?;
    let namen: Vec<(Uuid, String)> = sqlx::query_as(
        "select id, display_name from users
          where id in (select vorgeschlagen_von from meeting_tops where meeting_id = $1)",
    )
    .bind(m.id)
    .fetch_all(pool)
    .await?;
    let anhaenge: Vec<(Uuid, AttachmentRow)> = {
        #[derive(sqlx::FromRow)]
        struct Zeile {
            top_id: Uuid,
            #[sqlx(flatten)]
            a: AttachmentRow,
        }
        sqlx::query_as::<_, Zeile>(
            "select t.top_id, a.* from meeting_top_anhaenge t
               join attachments a on a.id = t.attachment_id
              where t.top_id in (select id from meeting_tops where meeting_id = $1)
              order by a.created_at",
        )
        .bind(m.id)
        .fetch_all(pool)
        .await?
        .into_iter()
        .map(|z| (z.top_id, z.a))
        .collect()
    };
    // Unterlagen nur, wenn man sie sehen darf – die Verlaufsgrenze eines
    // später Beigetretenen oder eine gelöschte Nachricht gelten auch hier.
    let mut sichtbar: Vec<(Uuid, AttachmentDto)> = Vec::new();
    for (top, a) in &anhaenge {
        if crate::services::attachments::darf_anhang_sehen(pool, a.id, ich).await? {
            sichtbar.push((
                *top,
                crate::services::attachments::to_attachment_dto(a, &state.config),
            ));
        }
    }
    let tops = tops
        .into_iter()
        .map(|t| TopDto {
            anhaenge: sichtbar
                .iter()
                .filter(|(top, _)| *top == t.id)
                .map(|(_, a)| a.clone())
                .collect(),
            vorgeschlagen_von_name: t.vorgeschlagen_von.and_then(|v| {
                namen
                    .iter()
                    .find(|(id, _)| *id == v)
                    .map(|(_, n)| n.clone())
            }),
            id: t.id,
            position: t.position,
            titel: t.titel,
            beschreibung: t.beschreibung,
            vorgeschlagen_von: t.vorgeschlagen_von,
            dauer_min: t.dauer_min,
            status: t.status,
            zusammengefuehrt_in: t.zusammengefuehrt_in,
            notizen: t.notizen,
        })
        .collect();
    let beschluesse = sqlx::query_as::<_, BeschlussDto>(
        "select id, meeting_id, top_id, position, text, ja, nein, enthaltung, ergebnis, poll_id,
                geheim, created_at
           from meeting_beschluesse where meeting_id = $1 order by position, created_at",
    )
    .bind(m.id)
    .fetch_all(pool)
    .await?;
    // Alle, die jetzt im Chat sind, plus wer eingetragen ist und inzwischen
    // ausgetreten ist (das Protokoll soll sie weiter nennen).
    let teilnehmer = sqlx::query_as::<_, TeilnehmerDto>(
        "select u.id as user_id, u.display_name as name, a.status as anwesenheit
           from users u
           left join meeting_anwesenheit a on a.meeting_id = $1 and a.user_id = u.id
          where u.id in (select user_id from conversation_members where conversation_id = $2)
             or a.user_id is not null
          order by lower(u.display_name)",
    )
    .bind(m.id)
    .bind(m.conversation_id)
    .fetch_all(pool)
    .await?;
    let beendet = matches!(m.status.as_str(), "beendet" | "freigegeben");
    Ok(MeetingDto {
        id: m.id,
        conversation_id: m.conversation_id,
        event_id: m.event_id,
        message_id: m.message_id,
        created_by: m.created_by,
        titel: m.titel.clone(),
        beginn: m.beginn,
        ort: m.ort.clone(),
        leitung_id: m.leitung_id,
        protokoll_id: m.protokoll_id,
        protokoll_amt_id: m.protokoll_amt_id,
        mehrheit: m.mehrheit.clone(),
        status: m.status.clone(),
        aktueller_top: m.aktueller_top,
        gaeste: m.gaeste.clone(),
        protokoll_text: m.protokoll_text.clone(),
        protokoll_fassung: m.protokoll_fassung,
        freigegeben_at: m.freigegeben_at,
        freigegeben_von: m.freigegeben_von,
        protokoll_message_id: m.protokoll_message_id,
        pdf_message_id: m.pdf_message_id,
        created_at: m.created_at,
        updated_at: m.updated_at,
        tops,
        beschluesse,
        teilnehmer,
        rechte: RechteDto {
            leiten: z.leiten && m.status != "freigegeben",
            protokollieren: z.protokollieren && m.status != "freigegeben",
            vorschlagen: !beendet,
        },
    })
}

/// Neu laden (nach einer Änderung) und an alle im Chat melden. Der Rundruf
/// trägt keinen Inhalt – was jemand sieht (Rechte, Unterlagen), hängt am
/// Betrachter, also holt jeder selbst.
async fn neu_und_melden(state: &AppState, id: Uuid, ich: Uuid) -> AppResult<Json<MeetingDto>> {
    sqlx::query("update meetings set updated_at = now() where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    let z = zugang(&state.pool, id, ich).await?;
    melden(state, z.m.conversation_id, id, "meeting.updated").await;
    Ok(Json(dto(state, &z, ich).await?))
}

async fn melden(state: &AppState, chat: Uuid, id: Uuid, art: &'static str) {
    match member_ids(&state.pool, chat).await {
        Ok(mitglieder) => {
            state
                .hub
                .publish(
                    mitglieder,
                    Event::new(art, json!({ "meetingId": id, "conversationId": chat })),
                )
                .await;
        }
        Err(fehler) => tracing::warn!(%fehler, "Sitzung: Mitglieder nicht geladen"),
    }
}

/* ---------- Sitzung --------------------------------------------------------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Anlegen {
    conversation_id: Uuid,
    titel: Option<String>,
    beginn: Option<DateTime<Utc>>,
    event_id: Option<Uuid>,
    ort: Option<String>,
    leitung_id: Option<Uuid>,
    protokoll_id: Option<Uuid>,
    protokoll_amt_id: Option<Uuid>,
    mehrheit: Option<String>,
}

async fn anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(e): Json<Anlegen>,
) -> AppResult<(StatusCode, Json<MeetingDto>)> {
    let ich = user.id();
    senden_erlaubt(&state.pool, e.conversation_id, ich, None).await?;
    let mut titel = clean(e.titel);
    let mut beginn = e.beginn;
    let mut ort = clean(e.ort);
    if let Some(termin) = e.event_id {
        let row = crate::services::calendar::require_event(&state, termin).await?;
        if row.deleted_at.is_some() {
            return Err(AppError::not_found("Termin nicht gefunden"));
        }
        crate::services::events::assert_attendee(&state.pool, &row, ich).await?;
        titel = titel.or(Some(row.title.clone()));
        beginn = beginn.or(Some(row.starts_at));
        ort = ort.or(row.location.clone());
    }
    let titel = titel.unwrap_or_default();
    let mehrheit = e.mehrheit.unwrap_or_else(|| "einfach".into());
    let mut v = Validator::new();
    v.length("titel", &titel, 1, TITEL_MAX)
        .require("beginn", beginn.is_some(), "Datum fehlt")
        .one_of("mehrheit", &mehrheit, MEHRHEITEN);
    if let Some(o) = &ort {
        v.length("ort", o, 0, TITEL_MAX);
    }
    v.finish()?;
    let leitung = e.leitung_id.unwrap_or(ich);
    for person in [Some(leitung), e.protokoll_id].into_iter().flatten() {
        if !ist_mitglied(&state.pool, e.conversation_id, person).await? {
            return Err(AppError::bad_request(
                "Leitung und Protokoll müssen im Chat sein.",
            ));
        }
    }
    if let Some(amt) = e.protokoll_amt_id {
        aemter::ziel_pruefen(&state.pool, e.conversation_id, amt).await?;
    }

    let id = Uuid::now_v7();
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "insert into meetings (id, conversation_id, event_id, created_by, titel, beginn, ort,
                               leitung_id, protokoll_id, mehrheit, protokoll_amt_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    )
    .bind(id)
    .bind(e.conversation_id)
    .bind(e.event_id)
    .bind(ich)
    .bind(&titel)
    .bind(beginn)
    .bind(&ort)
    .bind(leitung)
    .bind(e.protokoll_id)
    .bind(&mehrheit)
    .bind(e.protokoll_amt_id)
    .execute(&mut *tx)
    .await?;
    // Karte und Sitzung zusammen oder gar nicht (wie bei der Umfrage).
    let mut karte = NewMessage::entity(e.conversation_id, ich, "sitzung", "sitzungId", id);
    karte.body = Some(format!("📋 Sitzung: {titel}"));
    let karte = nachricht_anlegen(&mut tx, karte).await?;
    sqlx::query("update meetings set message_id = $1 where id = $2")
        .bind(karte.id())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    ausliefern(&state, karte).await?;

    let z = zugang(&state.pool, id, ich).await?;
    melden(&state, e.conversation_id, id, "meeting.updated").await;
    Ok((StatusCode::CREATED, Json(dto(&state, &z, ich).await?)))
}

async fn einzeln(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<MeetingDto>> {
    let z = zugang(&state.pool, id, user.id()).await?;
    Ok(Json(dto(&state, &z, user.id()).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Aendern {
    titel: Option<String>,
    beginn: Option<DateTime<Utc>>,
    #[serde(default, deserialize_with = "super::double_option")]
    ort: Option<Option<String>>,
    #[serde(default, deserialize_with = "super::double_option")]
    leitung_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "super::double_option")]
    protokoll_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "super::double_option")]
    protokoll_amt_id: Option<Option<Uuid>>,
    mehrheit: Option<String>,
    status: Option<String>,
    #[serde(default, deserialize_with = "super::double_option")]
    aktueller_top: Option<Option<Uuid>>,
    gaeste: Option<Vec<String>>,
}

async fn aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Aendern>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    let m = &z.m;
    let leitet = e.titel.is_some()
        || e.beginn.is_some()
        || e.ort.is_some()
        || e.leitung_id.is_some()
        || e.protokoll_id.is_some()
        || e.protokoll_amt_id.is_some()
        || e.mehrheit.is_some()
        || e.status.is_some();
    if leitet {
        darf_leiten(&z)?;
    } else {
        darf_protokollieren(&z)?;
    }
    let mut v = Validator::new();
    if let Some(t) = &e.titel {
        v.length("titel", t.trim(), 1, TITEL_MAX);
    }
    if let Some(Some(o)) = &e.ort {
        v.length("ort", o, 0, TITEL_MAX);
    }
    if let Some(mh) = &e.mehrheit {
        v.one_of("mehrheit", mh, MEHRHEITEN);
    }
    if let Some(s) = &e.status {
        v.one_of("status", s, &["vorbereitung", "laufend", "beendet"]);
    }
    if let Some(g) = &e.gaeste {
        v.require("gaeste", g.len() <= GAESTE_MAX, "zu viele Gäste");
        for name in g {
            v.length("gaeste", name.trim(), 1, TITEL_MAX);
        }
    }
    v.finish()?;
    for person in [e.leitung_id.flatten(), e.protokoll_id.flatten()]
        .into_iter()
        .flatten()
    {
        if !ist_mitglied(&state.pool, m.conversation_id, person).await? {
            return Err(AppError::bad_request(
                "Leitung und Protokoll müssen im Chat sein.",
            ));
        }
    }
    if let Some(Some(amt)) = e.protokoll_amt_id {
        aemter::ziel_pruefen(&state.pool, m.conversation_id, amt).await?;
    }
    if let Some(Some(top)) = e.aktueller_top {
        let passt: bool = sqlx::query_scalar(
            "select exists (select 1 from meeting_tops where id = $1 and meeting_id = $2)",
        )
        .bind(top)
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
        if !passt {
            return Err(AppError::bad_request("Unbekannter TOP"));
        }
    }
    let gaeste: Option<Vec<String>> = e
        .gaeste
        .map(|g| g.into_iter().map(|n| n.trim().to_string()).collect());
    // Wer die Sitzung startet, landet beim ersten angenommenen TOP.
    let aktueller = match (&e.status, e.aktueller_top) {
        (_, Some(wahl)) => Some(wahl),
        (Some(s), None) if s == "laufend" && m.aktueller_top.is_none() => Some(
            sqlx::query_scalar::<_, Uuid>(
                "select id from meeting_tops where meeting_id = $1 and status = 'angenommen'
                  order by position, created_at limit 1",
            )
            .bind(id)
            .fetch_optional(&state.pool)
            .await?,
        ),
        _ => None,
    };
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "update meetings set
            titel = coalesce($2, titel),
            beginn = coalesce($3, beginn),
            ort = case when $4 then $5 else ort end,
            leitung_id = case when $6 then $7 else leitung_id end,
            protokoll_id = case when $8 then $9 else protokoll_id end,
            mehrheit = coalesce($10, mehrheit),
            status = coalesce($11, status),
            aktueller_top = case when $12 then $13 else aktueller_top end,
            gaeste = coalesce($14, gaeste),
            protokoll_amt_id = case when $15 then $16 else protokoll_amt_id end
          where id = $1 and status <> 'freigegeben'",
    )
    .bind(id)
    .bind(e.titel.as_deref().map(str::trim))
    .bind(e.beginn)
    .bind(e.ort.is_some())
    .bind(
        e.ort
            .flatten()
            .map(|o| o.trim().to_string())
            .filter(|o| !o.is_empty()),
    )
    .bind(e.leitung_id.is_some())
    .bind(e.leitung_id.flatten())
    .bind(e.protokoll_id.is_some())
    .bind(e.protokoll_id.flatten())
    .bind(&e.mehrheit)
    .bind(&e.status)
    .bind(aktueller.is_some())
    .bind(aktueller.flatten())
    .bind(&gaeste)
    .bind(e.protokoll_amt_id.is_some())
    .bind(e.protokoll_amt_id.flatten())
    .execute(&mut *tx)
    .await?;
    // Eine andere Mehrheit gilt auch für schon gezählte Beschlüsse – sonst
    // stünde „angenommen“ neben Zahlen, die nach der neuen Regel nicht reichen.
    // Beschlüsse ohne Zahlen („einstimmig per Zuruf“) bleiben, wie sie sind.
    if let Some(mehrheit) = e.mehrheit.as_deref().filter(|mh| *mh != m.mehrheit) {
        let gezaehlt: Vec<(Uuid, i32, i32, i32)> = sqlx::query_as(
            "select id, coalesce(ja, 0), coalesce(nein, 0), coalesce(enthaltung, 0)
               from meeting_beschluesse
              where meeting_id = $1 and (ja is not null or nein is not null or enthaltung is not null)",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        for (b, ja, nein, enthaltung) in gezaehlt {
            sqlx::query("update meeting_beschluesse set ergebnis = $2 where id = $1")
                .bind(b)
                .bind(ergebnis(mehrheit, ja, nein, enthaltung))
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    neu_und_melden(&state, id, ich).await
}

async fn loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    // Ein freigegebenes Protokoll ist ein Dokument; weg damit dürfen nur die
    // Admins des Chats (Moderation), nicht die Leitung.
    if z.m.status == "freigegeben" {
        let admin = get_membership(&state.pool, z.m.conversation_id, ich)
            .await?
            .is_some_and(|m| m.role != "member");
        if !admin {
            offen(&z.m)?;
        }
    } else if !z.leiten {
        return Err(AppError::forbidden("Das darf nur die Sitzungsleitung."));
    }
    sqlx::query("delete from meetings where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    melden(&state, z.m.conversation_id, id, "meeting.deleted").await;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Listen ---------------------------------------------------------- */

async fn im_chat(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
) -> AppResult<Json<ListResult<MeetingKurzDto>>> {
    crate::services::conversations::assert_membership(&state.pool, chat, user.id()).await?;
    let items = sqlx::query_as::<_, MeetingKurzDto>(
        "select m.id, m.conversation_id, m.event_id, m.titel, m.beginn, m.ort, m.status,
                (select count(*) from meeting_tops t
                  where t.meeting_id = m.id and t.status = 'angenommen') as top_anzahl,
                (select count(*) from meeting_beschluesse b where b.meeting_id = m.id)
                  as beschluss_anzahl,
                m.freigegeben_at
           from meetings m where m.conversation_id = $1
          order by m.beginn desc limit 500",
    )
    .bind(chat)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult::new(items)))
}

async fn am_termin(
    State(state): State<AppState>,
    user: AuthUser,
    Path(termin): Path<Uuid>,
) -> AppResult<Json<ListResult<MeetingKurzDto>>> {
    // Nur Sitzungen in Chats, in denen man ist – der Termin allein öffnet nichts.
    let items = sqlx::query_as::<_, MeetingKurzDto>(
        "select m.id, m.conversation_id, m.event_id, m.titel, m.beginn, m.ort, m.status,
                (select count(*) from meeting_tops t
                  where t.meeting_id = m.id and t.status = 'angenommen') as top_anzahl,
                (select count(*) from meeting_beschluesse b where b.meeting_id = m.id)
                  as beschluss_anzahl,
                m.freigegeben_at
           from meetings m
          where m.event_id = $1
            and exists (select 1 from conversation_members c
                         where c.conversation_id = m.conversation_id and c.user_id = $2)
          order by m.beginn desc",
    )
    .bind(termin)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult::new(items)))
}

#[derive(Debug, Deserialize)]
struct SammlungQuery {
    q: Option<String>,
    von: Option<DateTime<Utc>>,
    bis: Option<DateTime<Utc>>,
}

async fn beschlusssammlung(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Query(q): Query<SammlungQuery>,
) -> AppResult<Json<ListResult<BeschlussEintragDto>>> {
    crate::services::conversations::assert_membership(&state.pool, chat, user.id()).await?;
    let begriff = clean(q.q).map(|b| {
        format!(
            "%{}%",
            b.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        )
    });
    let items = sqlx::query_as::<_, BeschlussEintragDto>(
        "select b.id, b.meeting_id, m.titel as meeting_titel, m.beginn, m.status as meeting_status,
                b.top_id, t.titel as top_titel, b.text, b.ja, b.nein, b.enthaltung, b.ergebnis,
                b.geheim
           from meeting_beschluesse b
           join meetings m on m.id = b.meeting_id
           left join meeting_tops t on t.id = b.top_id
          where m.conversation_id = $1
            and ($2::text is null or b.text ilike $2 or t.titel ilike $2 or m.titel ilike $2)
            and ($3::timestamptz is null or m.beginn >= $3)
            and ($4::timestamptz is null or m.beginn < $4)
          order by m.beginn desc, b.position, b.created_at
          limit 1000",
    )
    .bind(chat)
    .bind(begriff)
    .bind(q.von)
    .bind(q.bis)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult::new(items)))
}

/* ---------- Tagesordnung ---------------------------------------------------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TopEingabe {
    titel: String,
    beschreibung: Option<String>,
    dauer_min: Option<i32>,
    #[serde(default)]
    attachment_ids: Vec<Uuid>,
}

fn top_pruefen(
    titel: Option<&str>,
    beschreibung: Option<&str>,
    dauer: Option<i32>,
) -> AppResult<()> {
    let mut v = Validator::new();
    if let Some(t) = titel {
        v.length("titel", t, 1, TITEL_MAX);
    }
    if let Some(b) = beschreibung {
        v.length("beschreibung", b, 0, TEXT_MAX);
    }
    if let Some(d) = dauer {
        v.require(
            "dauerMin",
            (1..=600).contains(&d),
            "zwischen 1 und 600 Minuten",
        );
    }
    v.finish()
}

fn nachrichtenart(anhaenge: &[(Uuid, String)]) -> &'static str {
    let alle = |art: &str| !anhaenge.is_empty() && anhaenge.iter().all(|(_, k)| k == art);
    if alle("image") {
        "image"
    } else if alle("video") {
        "video"
    } else {
        "file"
    }
}

async fn top_vorschlagen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<TopEingabe>,
) -> AppResult<(StatusCode, Json<MeetingDto>)> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    offen(&z.m)?;
    if z.m.status == "beendet" {
        return Err(AppError::conflict(
            "Die Sitzung ist beendet – neue TOPs gehen nicht mehr.",
        ));
    }
    let titel = e.titel.trim().to_string();
    let beschreibung = clean(e.beschreibung);
    top_pruefen(Some(&titel), beschreibung.as_deref(), e.dauer_min)?;
    let mut anhaenge = e.attachment_ids.clone();
    anhaenge.sort();
    anhaenge.dedup();
    if anhaenge.len() > crate::constants::ATTACHMENTS_PER_MESSAGE {
        return Err(AppError::bad_request("zu viele Anhänge"));
    }
    if !anhaenge.is_empty() {
        senden_erlaubt(&state.pool, z.m.conversation_id, ich, None).await?;
    }
    let arten: Vec<(Uuid, String)> =
        sqlx::query_as("select id, kind from attachments where id = any($1)")
            .bind(&anhaenge)
            .fetch_all(&state.pool)
            .await?;

    let top = Uuid::now_v7();
    // Wer leitet, braucht sich nichts vorzuschlagen.
    let status = if z.leiten {
        "angenommen"
    } else {
        "vorgeschlagen"
    };
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "insert into meeting_tops (id, meeting_id, position, titel, beschreibung,
                                   vorgeschlagen_von, dauer_min, status)
         values ($1, $2,
                 (select coalesce(max(position), -1) + 1 from meeting_tops where meeting_id = $2),
                 $3, $4, $5, $6, $7)",
    )
    .bind(top)
    .bind(id)
    .bind(&titel)
    .bind(&beschreibung)
    .bind(ich)
    .bind(e.dauer_min)
    .bind(status)
    .execute(&mut *tx)
    .await?;
    /*
     * Unterlagen gehen als Nachricht in den Chat. Dort entsteht das Sehrecht
     * auf genau dem Weg, den es für jede Datei im Chat schon gibt
     * (`services::zugriff`, Verlaufsgrenze inklusive) – die Sitzung öffnet
     * nichts, was der Chat nicht ohnehin öffnet. `nachricht_anlegen` prüft,
     * dass jede Datei fertig, eigen und noch nirgends angehängt ist.
     */
    let karte = if anhaenge.is_empty() {
        None
    } else {
        let mut n = NewMessage::text(
            z.m.conversation_id,
            ich,
            format!("📎 Unterlage zu TOP „{titel}“ ({})", z.m.titel),
        );
        n.r#type = nachrichtenart(&arten).to_string();
        n.attachment_ids = anhaenge.clone();
        n.silent = true;
        let karte = nachricht_anlegen(&mut tx, n).await?;
        sqlx::query(
            "insert into meeting_top_anhaenge (top_id, attachment_id)
             select $1, unnest($2::uuid[]) on conflict do nothing",
        )
        .bind(top)
        .bind(&anhaenge)
        .execute(&mut *tx)
        .await?;
        Some(karte)
    };
    tx.commit().await?;
    if let Some(karte) = karte {
        ausliefern(&state, karte).await?;
    }
    let Json(d) = neu_und_melden(&state, id, ich).await?;
    Ok((StatusCode::CREATED, Json(d)))
}

async fn top_laden(pool: &PgPool, meeting: Uuid, top: Uuid) -> AppResult<TopRow> {
    sqlx::query_as::<_, TopRow>(
        "select id, position, titel, beschreibung, vorgeschlagen_von, dauer_min,
                status, zusammengefuehrt_in, notizen
           from meeting_tops where id = $1 and meeting_id = $2",
    )
    .bind(top)
    .bind(meeting)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("TOP nicht gefunden"))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TopAendern {
    titel: Option<String>,
    #[serde(default, deserialize_with = "super::double_option")]
    beschreibung: Option<Option<String>>,
    #[serde(default, deserialize_with = "super::double_option")]
    dauer_min: Option<Option<i32>>,
    status: Option<String>,
    notizen: Option<String>,
}

async fn top_aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, top)): Path<(Uuid, Uuid)>,
    Json(e): Json<TopAendern>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    offen(&z.m)?;
    let t = top_laden(&state.pool, id, top).await?;
    let eigener_vorschlag = t.vorgeschlagen_von == Some(ich) && t.status == "vorgeschlagen";
    let inhalt = e.titel.is_some() || e.beschreibung.is_some() || e.dauer_min.is_some();
    if (inhalt && !(z.leiten || eigener_vorschlag)) || (e.status.is_some() && !z.leiten) {
        return Err(AppError::forbidden("Das darf nur die Sitzungsleitung."));
    }
    if e.notizen.is_some() && !z.protokollieren {
        return Err(AppError::forbidden(
            "Notizen schreiben nur Sitzungsleitung und Protokollführung.",
        ));
    }
    let beschreibung = e.beschreibung.clone().map(clean);
    top_pruefen(
        e.titel.as_deref().map(str::trim),
        beschreibung.clone().flatten().as_deref(),
        e.dauer_min.flatten(),
    )?;
    let mut v = Validator::new();
    if let Some(s) = &e.status {
        v.one_of("status", s, TOP_STATUS);
    }
    if let Some(n) = &e.notizen {
        v.length("notizen", n, 0, NOTIZEN_MAX);
    }
    v.finish()?;
    if t.status == "zusammengefuehrt" && e.status.is_some() {
        return Err(AppError::conflict("Dieser TOP ist schon zusammengeführt."));
    }
    sqlx::query(
        "update meeting_tops set
            titel = coalesce($2, titel),
            beschreibung = case when $3 then $4 else beschreibung end,
            dauer_min = case when $5 then $6 else dauer_min end,
            status = coalesce($7, status),
            notizen = coalesce($8, notizen),
            updated_at = now()
          where id = $1",
    )
    .bind(top)
    .bind(e.titel.as_deref().map(str::trim))
    .bind(beschreibung.is_some())
    .bind(beschreibung.flatten())
    .bind(e.dauer_min.is_some())
    .bind(e.dauer_min.flatten())
    .bind(&e.status)
    .bind(&e.notizen)
    .execute(&state.pool)
    .await?;
    neu_und_melden(&state, id, ich).await
}

async fn top_loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, top)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    offen(&z.m)?;
    let t = top_laden(&state.pool, id, top).await?;
    let eigener_vorschlag = t.vorgeschlagen_von == Some(ich) && t.status == "vorgeschlagen";
    if !(z.leiten || eigener_vorschlag) {
        return Err(AppError::forbidden("Das darf nur die Sitzungsleitung."));
    }
    sqlx::query("delete from meeting_tops where id = $1")
        .bind(top)
        .execute(&state.pool)
        .await?;
    sqlx::query("update meetings set aktueller_top = null where id = $1 and aktueller_top = $2")
        .bind(id)
        .bind(top)
        .execute(&state.pool)
        .await?;
    neu_und_melden(&state, id, ich).await
}

#[derive(Debug, Deserialize)]
struct Reihenfolge {
    ids: Vec<Uuid>,
}

async fn reihenfolge(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Reihenfolge>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    darf_leiten(&z)?;
    // Genannte zuerst in dieser Reihenfolge, der Rest dahinter wie bisher.
    // Fremde Kennungen ändern nichts (die Bedingung `meeting_id`).
    sqlx::query(
        "with neu as (
            select t.id, row_number() over (
                     order by coalesce(array_position($2::uuid[], t.id), 1000000 + t.position),
                              t.created_at) - 1 as pos
              from meeting_tops t where t.meeting_id = $1)
         update meeting_tops t set position = neu.pos
           from neu where neu.id = t.id",
    )
    .bind(id)
    .bind(&e.ids)
    .execute(&state.pool)
    .await?;
    neu_und_melden(&state, id, ich).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Zusammenfuehren {
    ziel: Uuid,
}

async fn zusammenfuehren(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, top)): Path<(Uuid, Uuid)>,
    Json(e): Json<Zusammenfuehren>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    darf_leiten(&z)?;
    if top == e.ziel {
        return Err(AppError::bad_request(
            "Ein TOP lässt sich nicht mit sich selbst zusammenführen.",
        ));
    }
    let quelle = top_laden(&state.pool, id, top).await?;
    let ziel = top_laden(&state.pool, id, e.ziel).await?;
    if quelle.status == "zusammengefuehrt" || ziel.status == "zusammengefuehrt" {
        return Err(AppError::conflict("Dieser TOP ist schon zusammengeführt."));
    }
    let zusatz = match &quelle.beschreibung {
        Some(b) => format!("{} – {}", quelle.titel, b),
        None => quelle.titel.clone(),
    };
    let beschreibung = match &ziel.beschreibung {
        Some(b) => format!("{b}\n\nZusammengeführt: {zusatz}"),
        None => format!("Zusammengeführt: {zusatz}"),
    };
    let beschreibung: String = beschreibung.chars().take(TEXT_MAX).collect();
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "update meeting_tops set beschreibung = $2,
                status = case when status = 'vorgeschlagen' then 'angenommen' else status end,
                notizen = case when $3 = '' then notizen
                               when notizen = '' then $3
                               else notizen || E'\\n\\n' || $3 end,
                updated_at = now()
          where id = $1",
    )
    .bind(ziel.id)
    .bind(&beschreibung)
    .bind(&quelle.notizen)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into meeting_top_anhaenge (top_id, attachment_id)
         select $2, attachment_id from meeting_top_anhaenge where top_id = $1
         on conflict do nothing",
    )
    .bind(quelle.id)
    .bind(ziel.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("update meeting_beschluesse set top_id = $2 where top_id = $1")
        .bind(quelle.id)
        .bind(ziel.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "update meeting_tops set status = 'zusammengefuehrt', zusammengefuehrt_in = $2,
                updated_at = now() where id = $1",
    )
    .bind(quelle.id)
    .bind(ziel.id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    neu_und_melden(&state, id, ich).await
}

/* ---------- Anwesenheit ----------------------------------------------------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnwesenheitEingabe {
    user_id: Uuid,
    status: Option<String>,
}

async fn anwesenheit(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<AnwesenheitEingabe>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    darf_protokollieren(&z)?;
    match e.status {
        None => {
            sqlx::query("delete from meeting_anwesenheit where meeting_id = $1 and user_id = $2")
                .bind(id)
                .bind(e.user_id)
                .execute(&state.pool)
                .await?;
        }
        Some(status) => {
            Validator::new()
                .one_of("status", &status, ANWESENHEIT)
                .finish()?;
            if !ist_mitglied(&state.pool, z.m.conversation_id, e.user_id).await? {
                return Err(AppError::bad_request(
                    "Diese Person ist nicht im Chat – als Gast eintragen.",
                ));
            }
            sqlx::query(
                "insert into meeting_anwesenheit (meeting_id, user_id, status) values ($1, $2, $3)
                 on conflict (meeting_id, user_id) do update set status = excluded.status",
            )
            .bind(id)
            .bind(e.user_id)
            .bind(&status)
            .execute(&state.pool)
            .await?;
        }
    }
    neu_und_melden(&state, id, ich).await
}

/* ---------- Beschlüsse ------------------------------------------------------ */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BeschlussEingabe {
    #[serde(default, deserialize_with = "super::double_option")]
    top_id: Option<Option<Uuid>>,
    text: Option<String>,
    #[serde(default, deserialize_with = "super::double_option")]
    ja: Option<Option<i32>>,
    #[serde(default, deserialize_with = "super::double_option")]
    nein: Option<Option<i32>>,
    #[serde(default, deserialize_with = "super::double_option")]
    enthaltung: Option<Option<i32>>,
    /// Nur ohne Stimmenzahlen („einstimmig per Zuruf“, „zur Kenntnis“).
    #[serde(default, deserialize_with = "super::double_option")]
    ergebnis: Option<Option<String>>,
}

/// Ja, Nein, Enthaltung und das Ergebnis eines Beschlusses.
type Stimmen = (Option<i32>, Option<i32>, Option<i32>, Option<String>);

/// Das Ergebnis aus den Zahlen – oder, wenn es keine gibt, das angegebene.
fn ergebnis_bestimmen(
    mehrheit: &str,
    zahlen: (Option<i32>, Option<i32>, Option<i32>),
    angegeben: Option<String>,
) -> AppResult<Stimmen> {
    let (ja, nein, enthaltung) = zahlen;
    for zahl in [ja, nein, enthaltung].into_iter().flatten() {
        if !(0..=100_000).contains(&zahl) {
            return Err(AppError::bad_request("Stimmen zwischen 0 und 100000"));
        }
    }
    if ja.is_none() && nein.is_none() && enthaltung.is_none() {
        if let Some(a) = &angegeben {
            Validator::new()
                .one_of("ergebnis", a, &["angenommen", "abgelehnt"])
                .finish()?;
        }
        return Ok((None, None, None, angegeben));
    }
    let (ja, nein, enthaltung) = (ja.unwrap_or(0), nein.unwrap_or(0), enthaltung.unwrap_or(0));
    Ok((
        Some(ja),
        Some(nein),
        Some(enthaltung),
        Some(ergebnis(mehrheit, ja, nein, enthaltung).to_string()),
    ))
}

async fn top_gehoert(pool: &PgPool, meeting: Uuid, top: Option<Uuid>) -> AppResult<()> {
    if let Some(top) = top {
        top_laden(pool, meeting, top).await?;
    }
    Ok(())
}

async fn beschluss_anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<BeschlussEingabe>,
) -> AppResult<(StatusCode, Json<MeetingDto>)> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    darf_protokollieren(&z)?;
    let text = e.text.unwrap_or_default().trim().to_string();
    Validator::new()
        .length("text", &text, 1, TEXT_MAX)
        .finish()?;
    let top = e.top_id.flatten();
    top_gehoert(&state.pool, id, top).await?;
    let (ja, nein, enthaltung, erg) = ergebnis_bestimmen(
        &z.m.mehrheit,
        (e.ja.flatten(), e.nein.flatten(), e.enthaltung.flatten()),
        e.ergebnis.flatten(),
    )?;
    sqlx::query(
        "insert into meeting_beschluesse (id, meeting_id, top_id, position, text, ja, nein,
                                          enthaltung, ergebnis, created_by)
         values ($1, $2, $3,
                 (select coalesce(max(position), -1) + 1 from meeting_beschluesse
                   where meeting_id = $2),
                 $4, $5, $6, $7, $8, $9)",
    )
    .bind(Uuid::now_v7())
    .bind(id)
    .bind(top)
    .bind(&text)
    .bind(ja)
    .bind(nein)
    .bind(enthaltung)
    .bind(&erg)
    .bind(ich)
    .execute(&state.pool)
    .await?;
    let Json(d) = neu_und_melden(&state, id, ich).await?;
    Ok((StatusCode::CREATED, Json(d)))
}

#[derive(Debug, sqlx::FromRow)]
struct BeschlussRow {
    text: String,
    ja: Option<i32>,
    nein: Option<i32>,
    enthaltung: Option<i32>,
    ergebnis: Option<String>,
    poll_id: Option<Uuid>,
    top_id: Option<Uuid>,
}

async fn beschluss_laden(pool: &PgPool, meeting: Uuid, b: Uuid) -> AppResult<BeschlussRow> {
    sqlx::query_as::<_, BeschlussRow>(
        "select text, ja, nein, enthaltung, ergebnis, poll_id, top_id
           from meeting_beschluesse where id = $1 and meeting_id = $2",
    )
    .bind(b)
    .bind(meeting)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("Beschluss nicht gefunden"))
}

async fn beschluss_aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, b)): Path<(Uuid, Uuid)>,
    Json(e): Json<BeschlussEingabe>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    darf_protokollieren(&z)?;
    let alt = beschluss_laden(&state.pool, id, b).await?;
    let text = e.text.map(|t| t.trim().to_string()).unwrap_or(alt.text);
    Validator::new()
        .length("text", &text, 1, TEXT_MAX)
        .finish()?;
    let top = e.top_id.unwrap_or(alt.top_id);
    top_gehoert(&state.pool, id, top).await?;
    let zahlen_neu = e.ja.is_some() || e.nein.is_some() || e.enthaltung.is_some();
    let (ja, nein, enthaltung, erg) = if zahlen_neu || e.ergebnis.is_some() {
        ergebnis_bestimmen(
            &z.m.mehrheit,
            (
                e.ja.unwrap_or(alt.ja),
                e.nein.unwrap_or(alt.nein),
                e.enthaltung.unwrap_or(alt.enthaltung),
            ),
            e.ergebnis.unwrap_or(alt.ergebnis.clone()),
        )?
    } else {
        (alt.ja, alt.nein, alt.enthaltung, alt.ergebnis)
    };
    sqlx::query(
        "update meeting_beschluesse set text = $2, top_id = $3, ja = $4, nein = $5,
                enthaltung = $6, ergebnis = $7 where id = $1",
    )
    .bind(b)
    .bind(&text)
    .bind(top)
    .bind(ja)
    .bind(nein)
    .bind(enthaltung)
    .bind(&erg)
    .execute(&state.pool)
    .await?;
    neu_und_melden(&state, id, ich).await
}

async fn beschluss_loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, b)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    darf_protokollieren(&z)?;
    beschluss_laden(&state.pool, id, b).await?;
    sqlx::query("delete from meeting_beschluesse where id = $1")
        .bind(b)
        .execute(&state.pool)
        .await?;
    neu_und_melden(&state, id, ich).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AbstimmungEingabe {
    #[serde(default)]
    geheim: bool,
}

async fn abstimmung_starten(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, b)): Path<(Uuid, Uuid)>,
    Json(e): Json<AbstimmungEingabe>,
) -> AppResult<(StatusCode, Json<MeetingDto>)> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    darf_protokollieren(&z)?;
    let alt = beschluss_laden(&state.pool, id, b).await?;
    senden_erlaubt(&state.pool, z.m.conversation_id, ich, None).await?;
    // Den Beschluss sperren, bis die Umfrage an ihm hängt: Zwei, die
    // gleichzeitig „Abstimmen“ tippen, legten sonst zwei Umfragen in den
    // Chat – und nur die zweite zählte.
    let mut tx = state.pool.begin().await?;
    let laeuft: Option<Option<Uuid>> = sqlx::query_scalar(
        "select poll_id from meeting_beschluesse where id = $1 and meeting_id = $2 for update",
    )
    .bind(b)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    match laeuft {
        None => return Err(AppError::not_found("Beschluss nicht gefunden")),
        Some(Some(_)) => {
            return Err(AppError::conflict(
                "Zu diesem Beschluss läuft schon eine Abstimmung.",
            ))
        }
        Some(None) => {}
    }
    let frage: String = format!("Beschluss: {}", alt.text)
        .chars()
        .take(200)
        .collect();
    let option = |label: &str| crate::services::polls::NewPollOption {
        label: Some(label.to_string()),
        starts_at: None,
        ends_at: None,
    };
    let umfrage = crate::services::polls::create_poll(
        &state,
        crate::services::polls::NewPoll {
            quiz: None,
            conversation_id: z.m.conversation_id,
            created_by: ich,
            kind: "choice".into(),
            question: frage,
            description: Some(
                format!(
                    "Abstimmung in der Sitzung „{}“{}",
                    z.m.titel,
                    if e.geheim { " – geheim" } else { "" }
                )
                .chars()
                .take(500)
                .collect(),
            ),
            multiple: false,
            anonymous: e.geheim,
            allow_add_options: false,
            closes_at: None,
            options: vec![option("Ja"), option("Nein"), option("Enthaltung")],
        },
    )
    .await?;
    if e.geheim {
        // Ohne Ersteller sieht niemand die Einzelstimmen – auch nicht, wer
        // die Abstimmung gestartet hat (`polls::to_poll_dto`). Noch hat
        // niemand abgestimmt, es ist also nichts durchgesickert.
        sqlx::query("update polls set created_by = null where id = $1")
            .bind(umfrage.id)
            .execute(&state.pool)
            .await?;
    }
    sqlx::query("update meeting_beschluesse set poll_id = $2, geheim = $3 where id = $1")
        .bind(b)
        .bind(umfrage.id)
        .bind(e.geheim)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let Json(d) = neu_und_melden(&state, id, ich).await?;
    Ok((StatusCode::CREATED, Json(d)))
}

/// Die Stimmen je Antwort (Ja, Nein, Enthaltung – in dieser Reihenfolge der
/// Optionen). Nur Summen; wer wie gestimmt hat, verlässt die Datenbank nicht.
async fn stimmen_zaehlen(pool: &PgPool, poll: Uuid) -> AppResult<(i32, i32, i32)> {
    let zeilen: Vec<(i32, i64)> = sqlx::query_as(
        "select o.position, count(v.user_id)
           from poll_options o
           left join poll_votes v on v.option_id = o.id and v.poll_id = o.poll_id
          where o.poll_id = $1
          group by o.position order by o.position",
    )
    .bind(poll)
    .fetch_all(pool)
    .await?;
    let zahl = |p: i32| {
        zeilen
            .iter()
            .find(|(pos, _)| *pos == p)
            .map(|(_, n)| i32::try_from(*n).unwrap_or(i32::MAX))
            .unwrap_or(0)
    };
    Ok((zahl(0), zahl(1), zahl(2)))
}

async fn abstimmung_uebernehmen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, b)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    darf_protokollieren(&z)?;
    let alt = beschluss_laden(&state.pool, id, b).await?;
    let Some(poll) = alt.poll_id else {
        return Err(AppError::conflict(
            "Zu diesem Beschluss gibt es keine Abstimmung.",
        ));
    };
    sqlx::query("update polls set closed_at = now() where id = $1 and closed_at is null")
        .bind(poll)
        .execute(&state.pool)
        .await?;
    let (ja, nein, enthaltung) = stimmen_zaehlen(&state.pool, poll).await?;
    sqlx::query(
        "update meeting_beschluesse set ja = $2, nein = $3, enthaltung = $4, ergebnis = $5
          where id = $1",
    )
    .bind(b)
    .bind(ja)
    .bind(nein)
    .bind(enthaltung)
    .bind(ergebnis(&z.m.mehrheit, ja, nein, enthaltung))
    .execute(&state.pool)
    .await?;
    // Die Karte im Chat zeigt jetzt „beendet“.
    if let Ok(umfrage) = crate::services::polls::load_poll_dto(&state, poll, ich).await {
        if let Err(fehler) = crate::services::polls::broadcast_poll(&state, &umfrage).await {
            tracing::warn!(%fehler, "Sitzung: Abstimmung nicht neu gemeldet");
        }
    }
    neu_und_melden(&state, id, ich).await
}

/* ---------- Protokoll ------------------------------------------------------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProtokollEingabe {
    text: String,
}

async fn protokoll_speichern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<ProtokollEingabe>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    darf_protokollieren(&z)?;
    Validator::new()
        .length("text", e.text.trim(), 1, PROTOKOLL_MAX)
        .finish()?;
    sqlx::query(
        "update meetings set protokoll_text = $2, protokoll_fassung = protokoll_fassung + 1
          where id = $1 and status <> 'freigegeben'",
    )
    .bind(id)
    .bind(e.text.trim_end())
    .execute(&state.pool)
    .await?;
    neu_und_melden(&state, id, ich).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FreigebenEingabe {
    /// Das PDF, im Browser aus genau diesem Protokoll erzeugt und hochgeladen.
    pdf_attachment_id: Option<Uuid>,
    /// Die Fassung, die der Freigebende vor sich hatte – eine inzwischen
    /// geänderte wird nicht ungesehen freigegeben.
    fassung: i32,
}

async fn freigeben(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<FreigebenEingabe>,
) -> AppResult<Json<MeetingDto>> {
    let ich = user.id();
    let z = zugang(&state.pool, id, ich).await?;
    darf_protokollieren(&z)?;
    senden_erlaubt(&state.pool, z.m.conversation_id, ich, None).await?;
    if let Some(pdf) = e.pdf_attachment_id {
        let mime: Option<String> = sqlx::query_scalar("select mime from attachments where id = $1")
            .bind(pdf)
            .fetch_optional(&state.pool)
            .await?;
        if mime.as_deref() != Some("application/pdf") {
            return Err(AppError::bad_request("Das Protokoll muss ein PDF sein."));
        }
    }

    let mut tx = state.pool.begin().await?;
    // Die Zeile sperren: Zwei gleichzeitige Freigaben ergäben sonst zwei
    // Protokolle im Chat.
    let m = sqlx::query_as::<_, MeetingRow>("select * from meetings where id = $1 for update")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    offen(&m)?;
    let Some(text) = m.protokoll_text.clone().filter(|t| !t.trim().is_empty()) else {
        return Err(AppError::conflict("Erst das Protokoll erstellen."));
    };
    if m.protokoll_fassung != e.fassung {
        return Err(AppError::conflict(
            "Das Protokoll wurde inzwischen geändert – bitte die neue Fassung ansehen.",
        ));
    }
    let datum = m.beginn.format("%d.%m.%Y");
    let mut notiz = NewMessage::text(m.conversation_id, ich, als_notiz(&text));
    notiz.metadata =
        json!({ "sitzungProtokoll": { "sitzungId": id, "fassung": m.protokoll_fassung } });
    let notiz = nachricht_anlegen(&mut tx, notiz).await?;
    let pdf = match e.pdf_attachment_id {
        Some(anhang) => {
            let mut n = NewMessage::text(
                m.conversation_id,
                ich,
                format!("📄 Protokoll „{}“ vom {datum} (PDF)", m.titel),
            );
            n.r#type = "file".into();
            n.attachment_ids = vec![anhang];
            n.silent = true;
            Some(nachricht_anlegen(&mut tx, n).await?)
        }
        None => None,
    };
    sqlx::query(
        "update meetings set status = 'freigegeben', freigegeben_at = now(), freigegeben_von = $2,
                protokoll_message_id = $3, pdf_message_id = $4, updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(ich)
    .bind(notiz.id())
    .bind(pdf.as_ref().map(|p| p.id()))
    .execute(&mut *tx)
    .await?;
    // Am Termin steht das Protokoll zusätzlich als Notiz – wenn man dort
    // eingeladen ist (sonst schriebe man an einen Termin, den man nicht sieht).
    let mut termin_melden = None;
    if let Some(termin) = m.event_id {
        if let Ok(row) = crate::services::calendar::require_event(&state, termin).await {
            if row.deleted_at.is_none()
                && crate::services::events::is_attendee(&state.pool, &row, ich).await?
            {
                sqlx::query(
                    "insert into event_notes (id, event_id, author_id, title, body, edit_scope,
                                              position)
                     values ($1, $2, $3, $4, $5, 'author',
                             (select coalesce(max(position), -1) + 1 from event_notes
                               where event_id = $2))",
                )
                .bind(Uuid::now_v7())
                .bind(termin)
                .bind(ich)
                .bind(format!("Protokoll: {}", m.titel))
                .bind(&text)
                .execute(&mut *tx)
                .await?;
                termin_melden = Some(termin);
            }
        }
    }
    tx.commit().await?;
    ausliefern(&state, notiz).await?;
    if let Some(pdf) = pdf {
        ausliefern(&state, pdf).await?;
    }
    if let Some(termin) = termin_melden {
        if let Err(fehler) = crate::services::calendar::melde_termin(&state, termin).await {
            tracing::warn!(%fehler, "Sitzung: Termin nicht gemeldet");
        }
    }
    neu_und_melden(&state, id, ich).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn einfache_mehrheit() {
        assert_eq!(ergebnis("einfach", 5, 4, 10), "angenommen");
        // Gleichstand ist abgelehnt, Enthaltungen zählen nicht.
        assert_eq!(ergebnis("einfach", 4, 4, 0), "abgelehnt");
        assert_eq!(ergebnis("einfach", 0, 0, 7), "abgelehnt");
    }

    #[test]
    fn absolute_mehrheit_zaehlt_enthaltungen() {
        assert_eq!(ergebnis("absolut", 5, 4, 10), "abgelehnt");
        assert_eq!(ergebnis("absolut", 6, 2, 3), "angenommen");
        assert_eq!(ergebnis("absolut", 5, 0, 5), "abgelehnt");
    }

    #[test]
    fn zwei_drittel() {
        assert_eq!(ergebnis("zweidrittel", 6, 3, 9), "angenommen");
        assert_eq!(ergebnis("zweidrittel", 5, 3, 0), "abgelehnt");
        assert_eq!(ergebnis("zweidrittel", 0, 0, 0), "abgelehnt");
    }

    #[test]
    fn notiz_macht_ueberschriften_fett_und_kuerzt() {
        assert_eq!(
            als_notiz("# Protokoll\n## TOP 1\nText"),
            "*Protokoll*\n*TOP 1*\nText"
        );
        let lang = "x".repeat(20_000);
        let notiz = als_notiz(&lang);
        assert!(notiz.chars().count() <= crate::constants::MESSAGE_BODY_MAX);
        assert!(notiz.ends_with("vollständig im PDF."));
    }
}
