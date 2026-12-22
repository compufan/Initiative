//! „Fehler melden“ aus der App.
//!
//! Wer etwas kaputt findet, schreibt, was passiert ist; die App hängt die
//! Gerätedaten an, die der Meldende vor dem Absenden gesehen hat (Stand von
//! App und API, Browser, Bildschirm, Zustand von Push und Dienst-Arbeiter,
//! die letzten Fehlermeldungen des Browsers – nie Nachrichteninhalte oder
//! Tokens), und auf Wunsch ein Bildschirmfoto aus der Galerie.
//!
//! # Wer was sieht
//!
//! * Lesen dürfen nur **Admins** – alle Meldungen.
//! * Der **Meldende** sieht seine eigenen, samt Stand und Antwort.
//! * Niemand sonst, auch nicht über die Kennung: fremde Meldungen sind
//!   `not_found`, nicht `forbidden` – ob es sie gibt, geht niemanden etwas an.
//!
//! # Das Bildschirmfoto
//!
//! Ein gewöhnlicher Anhang, hochgeladen vom Meldenden und ihm gehörend. Die
//! Verwaltung sieht ihn nicht über eine Ausnahme in `anhang_gruende` – die
//! Regel dort gilt für jeden Anhang und jede Liste –, sondern ausschliesslich
//! über [`bildschirmfoto`], das dieselbe Frage stellt wie das Lesen der
//! Meldung selbst.
//!
//! # Benachrichtigen
//!
//! Admins bekommen Mail (Schalter „Verwaltung“ in den Mail-Einstellungen) und
//! Push – gedrosselt, damit ein Fehler, den zehn Leute gleichzeitig sehen,
//! nicht zehn Mails an jeden Admin auslöst. Die Meldung selbst geht nie
//! verloren; gedrosselt wird nur das Klingeln.

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use uuid::Uuid;

use crate::auth::{AdminUser, AuthUser};
use crate::drossel::Regel;
use crate::dto::{ListResult, PushPayload};
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::validate::Validator;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/fehlermeldungen", post(melden))
        .route("/fehlermeldungen/meine", get(meine))
        .route("/fehlermeldungen/{id}", get(eine))
        .route("/fehlermeldungen/{id}/bildschirmfoto", get(bildschirmfoto))
        .route("/admin/fehlermeldungen", get(alle))
        .route("/admin/fehlermeldungen/{id}", patch(bearbeiten))
}

pub const STATUS: &[&str] = &["offen", "erledigt"];
const BESCHREIBUNG_MAX: usize = 4000;
const ANTWORT_MAX: usize = 2000;
/// Die Gerätedaten als JSON – grosszügig für 50 Browserfehler, aber kein
/// Ablageplatz für beliebige Daten.
const DIAGNOSE_MAX_BYTES: usize = 48 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeldenInput {
    beschreibung: String,
    #[serde(default)]
    diagnose: serde_json::Value,
    bildschirmfoto_id: Option<Uuid>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct FehlermeldungDto {
    id: Uuid,
    reporter_id: Uuid,
    reporter_name: Option<String>,
    reporter_username: Option<String>,
    beschreibung: String,
    diagnose: serde_json::Value,
    bildschirmfoto_id: Option<Uuid>,
    status: String,
    antwort: Option<String>,
    bearbeitet_von: Option<Uuid>,
    bearbeitet_at: Option<chrono::DateTime<chrono::Utc>>,
    created_at: chrono::DateTime<chrono::Utc>,
}

const SPALTEN: &str = "f.id, f.reporter_id, u.display_name as reporter_name,
    u.username as reporter_username, f.beschreibung, f.diagnose, f.bildschirmfoto_id,
    f.status, f.antwort, f.bearbeitet_von, f.bearbeitet_at, f.created_at";

async fn laden(pool: &sqlx::PgPool, id: Uuid) -> AppResult<Option<FehlermeldungDto>> {
    Ok(sqlx::query_as::<_, FehlermeldungDto>(&format!(
        "select {SPALTEN} from fehlermeldungen f join users u on u.id = f.reporter_id
          where f.id = $1"
    ))
    .bind(id)
    .fetch_optional(pool)
    .await?)
}

async fn ist_admin(pool: &sqlx::PgPool, user: Uuid) -> AppResult<bool> {
    Ok(
        sqlx::query_scalar::<_, bool>("select is_admin from users where id = $1")
            .bind(user)
            .fetch_optional(pool)
            .await?
            .unwrap_or(false),
    )
}

/// Die Meldung, wenn diese Person sie sehen darf – sonst „nicht gefunden“.
async fn sichtbar(state: &AppState, id: Uuid, user: Uuid) -> AppResult<FehlermeldungDto> {
    let meldung = laden(&state.pool, id).await?;
    match meldung {
        Some(meldung) if meldung.reporter_id == user || ist_admin(&state.pool, user).await? => {
            Ok(meldung)
        }
        _ => Err(AppError::not_found("Fehlermeldung nicht gefunden")),
    }
}

async fn melden(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<MeldenInput>,
) -> AppResult<(StatusCode, Json<FehlermeldungDto>)> {
    let beschreibung = input.beschreibung.trim().to_string();
    let diagnose = if input.diagnose.is_object() {
        input.diagnose
    } else {
        serde_json::json!({})
    };
    let diagnose_bytes = serde_json::to_vec(&diagnose).map(|v| v.len()).unwrap_or(0);
    Validator::new()
        .length("beschreibung", &beschreibung, 3, BESCHREIBUNG_MAX)
        .require(
            "diagnose",
            diagnose_bytes <= DIAGNOSE_MAX_BYTES,
            "Gerätedaten sind zu umfangreich",
        )
        .finish()?;
    if !state.drossel.erlaubt(
        &format!("fehlermeldung:{}", user.id()),
        Regel::neu(10, Duration::from_secs(3600)),
    ) {
        return Err(AppError::too_many(
            "Du hast gerade schon einige Fehler gemeldet. Versuch es später noch einmal.",
        ));
    }

    // Nur ein eigenes, fertiges Bild – sonst liesse sich über eine Meldung
    // ein fremder Anhang in die Verwaltung schleusen.
    if let Some(foto) = input.bildschirmfoto_id {
        let passt: bool = sqlx::query_scalar(
            "select exists (select 1 from attachments
                             where id = $1 and uploader_id = $2 and status = 'ready'
                               and mime like 'image/%')",
        )
        .bind(foto)
        .bind(user.id())
        .fetch_one(&state.pool)
        .await?;
        if !passt {
            return Err(AppError::bad_request(
                "Das Bildschirmfoto wurde nicht gefunden",
            ));
        }
    }

    let id = Uuid::now_v7();
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "insert into fehlermeldungen (id, reporter_id, beschreibung, diagnose, bildschirmfoto_id)
         values ($1, $2, $3, $4, $5)",
    )
    .bind(id)
    .bind(user.id())
    .bind(&beschreibung)
    .bind(&diagnose)
    .bind(input.bildschirmfoto_id)
    .execute(&mut *tx)
    .await?;

    // Das Klingeln, gedrosselt: je Meldendem höchstens eins in zehn Minuten,
    // insgesamt höchstens zwölf in der Stunde. In derselben Transaktion wie
    // die Meldung – keine Mail zu einer Meldung, die es nicht gibt.
    let klingeln = state.drossel.erlaubt(
        &format!("fehlermeldung-klingeln:{}", user.id()),
        Regel::neu(1, Duration::from_secs(600)),
    ) && state.drossel.erlaubt(
        "fehlermeldung-klingeln",
        Regel::neu(12, Duration::from_secs(3600)),
    );
    let mut admins = Vec::new();
    if klingeln {
        for admin in crate::mail::arten::admins(&mut tx).await? {
            if admin.user_id == user.id() {
                continue;
            }
            crate::mail::arten::an(
                &mut tx,
                &state.config.mail,
                &admin,
                "verwaltung_fehlermeldung",
                serde_json::json!({ "pfad": "/verwaltung#fehlermeldungen" }),
                None,
            )
            .await?;
        }
        admins = sqlx::query_scalar::<_, Uuid>("select id from users where is_admin and id <> $1")
            .bind(user.id())
            .fetch_all(&mut *tx)
            .await?;
    }
    tx.commit().await?;

    if !admins.is_empty() {
        crate::services::notify::notify_users(
            &state,
            &admins,
            &PushPayload {
                title: "Neue Fehlermeldung".to_string(),
                // Bewusst ohne die Beschreibung: Sperrbildschirme lesen mit.
                body: "Jemand hat einen Fehler gemeldet. Sieh ihn dir in der Verwaltung an."
                    .to_string(),
                tag: Some("fehlermeldung".to_string()),
                url: "/verwaltung#fehlermeldungen".to_string(),
                conversation_id: None,
                message_id: None,
                kind: "system".to_string(),
            },
        )
        .await;
    }

    let meldung = laden(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::internal("Fehlermeldung verschwunden"))?;
    Ok((StatusCode::CREATED, Json(meldung)))
}

async fn meine(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<ListResult<FehlermeldungDto>>> {
    let liste = sqlx::query_as::<_, FehlermeldungDto>(&format!(
        "select {SPALTEN} from fehlermeldungen f join users u on u.id = f.reporter_id
          where f.reporter_id = $1
          order by f.created_at desc
          limit 100"
    ))
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult::new(liste)))
}

async fn eine(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<FehlermeldungDto>> {
    Ok(Json(sichtbar(&state, id, user.id()).await?))
}

#[derive(Debug, Deserialize)]
struct AlleQuery {
    status: Option<String>,
}

async fn alle(
    State(state): State<AppState>,
    _admin: AdminUser,
    Query(query): Query<AlleQuery>,
) -> AppResult<Json<ListResult<FehlermeldungDto>>> {
    if let Some(status) = &query.status {
        Validator::new().one_of("status", status, STATUS).finish()?;
    }
    let liste = sqlx::query_as::<_, FehlermeldungDto>(&format!(
        "select {SPALTEN} from fehlermeldungen f join users u on u.id = f.reporter_id
          where ($1::text is null or f.status = $1)
          order by (f.status = 'offen') desc, f.created_at desc
          limit 200"
    ))
    .bind(&query.status)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult::new(liste)))
}

#[derive(Debug, Deserialize)]
struct BearbeitenInput {
    status: Option<String>,
    /// Antwort an den Meldenden. Er sieht sie bei seinen Meldungen und
    /// bekommt dazu eine Mitteilung.
    antwort: Option<String>,
}

async fn bearbeiten(
    State(state): State<AppState>,
    admin: AdminUser,
    Path(id): Path<Uuid>,
    Json(input): Json<BearbeitenInput>,
) -> AppResult<Json<FehlermeldungDto>> {
    let antwort = input.antwort.as_deref().map(str::trim);
    let mut pruefung = Validator::new();
    if let Some(status) = &input.status {
        pruefung.one_of("status", status, STATUS);
    }
    if let Some(antwort) = antwort {
        pruefung.length("antwort", antwort, 0, ANTWORT_MAX);
    }
    pruefung.finish()?;

    let vorher = laden(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::not_found("Fehlermeldung nicht gefunden"))?;
    sqlx::query(
        "update fehlermeldungen set
           status = coalesce($2, status),
           antwort = case when $3::text is null then antwort else nullif($3, '') end,
           bearbeitet_von = $4,
           bearbeitet_at = now()
         where id = $1",
    )
    .bind(id)
    .bind(&input.status)
    .bind(antwort)
    .bind(admin.id())
    .execute(&state.pool)
    .await?;
    let meldung = laden(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::not_found("Fehlermeldung nicht gefunden"))?;

    // Neue Antwort: der Meldende erfährt es – ohne den Text auf dem
    // Sperrbildschirm.
    let neu_beantwortet = meldung.antwort.is_some()
        && meldung.antwort != vorher.antwort
        && vorher.reporter_id != admin.id();
    let erledigt = meldung.status == "erledigt" && vorher.status != "erledigt";
    if neu_beantwortet || erledigt {
        crate::services::notify::notify_users(
            &state,
            &[meldung.reporter_id],
            &PushPayload {
                title: "Deine Fehlermeldung".to_string(),
                body: if neu_beantwortet {
                    "Ein Admin hat dir geantwortet.".to_string()
                } else {
                    "Ein Admin hat deine Meldung als erledigt markiert.".to_string()
                },
                tag: Some(format!("fehlermeldung-{id}")),
                url: "/profil/einstellungen#hilfe".to_string(),
                conversation_id: None,
                message_id: None,
                kind: "system".to_string(),
            },
        )
        .await;
    }
    Ok(Json(meldung))
}

/// Das Bildschirmfoto einer Meldung – für Admins und den Meldenden.
async fn bildschirmfoto(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Response> {
    let meldung = sichtbar(&state, id, user.id()).await?;
    let foto = meldung
        .bildschirmfoto_id
        .ok_or_else(|| AppError::not_found("Kein Bildschirmfoto"))?;
    let (schluessel, mime): (String, String) = sqlx::query_as(
        "select storage_key, mime from attachments where id = $1 and status = 'ready'",
    )
    .bind(foto)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("Kein Bildschirmfoto"))?;
    // Nur Bilder, und die mit festem Typ: Mehr als anzeigen soll der Browser
    // damit nicht tun.
    if !mime.starts_with("image/") || mime.contains("svg") {
        return Err(AppError::not_found("Kein Bildschirmfoto"));
    }
    let objekt = state
        .storage
        .read(&schluessel, None)
        .await?
        .ok_or_else(|| AppError::not_found("Kein Bildschirmfoto"))?;
    let mut antwort = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "private, no-store")
        .header("x-content-type-options", "nosniff")
        .header(
            "content-security-policy",
            "default-src 'none'; sandbox; base-uri 'none'; form-action 'none'",
        );
    if let Some(groesse) = objekt.size {
        antwort = antwort.header(header::CONTENT_LENGTH, groesse.to_string());
    }
    antwort
        .body(Body::from_stream(objekt.stream))
        .map_err(|fehler| AppError::internal(fehler.to_string()))
}
