//! Ende-zu-Ende-Verschlüsselung: Kontoschlüssel, Geräte, Chat-Schlüssel.
//!
//! Der Server sieht hier nur öffentliche Schlüssel und undurchsichtige,
//! verpackte Blobs. Was er prüft, ist WER welchen Blob ablegen und abholen
//! darf – die Schlüssel selbst kann er weder lesen noch erzeugen.
//!
//! Die Chat-Seite (Epochen, Verteilung, Abschalten) steht in
//! [`chats`], die Logik dahinter in `services::verschluesselung`.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::services::verschluesselung as dienst;
use crate::state::AppState;
use crate::validate::Validator;

mod absender;
mod abwesenheit;
mod chats;
mod dateien;
mod nachrichten;
mod sammlungen;

/// Ein verpackter Schlüssel ist ein paar hundert Bytes; die Sicherung des
/// Kontoschlüssels etwas mehr. Großzügig, aber begrenzt.
pub(crate) const BLOB_MAX: usize = 4096;
/// So lange wartet eine Geräteanfrage auf ihre Freigabe.
const ANFRAGE_MINUTEN: i64 = 15;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/e2e/konto", get(konto_lesen).put(konto_setzen))
        .route(
            "/e2e/konto/sicherung",
            get(sicherung_lesen).put(sicherung_setzen),
        )
        .route("/e2e/schluessel", get(schluessel_lesen))
        .route(
            "/e2e/geraete/anfragen",
            get(anfragen_offen).post(anfrage_anlegen),
        )
        .route(
            "/e2e/geraete/anfragen/{id}",
            get(anfrage_lesen).delete(anfrage_loeschen),
        )
        .merge(chats::router())
        .merge(nachrichten::router())
        .merge(sammlungen::router())
        .merge(dateien::router())
        .merge(abwesenheit::router())
        .merge(absender::router())
        .route(
            "/e2e/geraete/anfragen/{id}/antwort",
            post(anfrage_beantworten),
        )
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct KontoDto {
    user_id: Uuid,
    ecdh_public: String,
    ecdsa_public: String,
    fingerabdruck: String,
    geaendert_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct EigenesKonto {
    #[serde(flatten)]
    #[sqlx(flatten)]
    konto: KontoDto,
    hat_sicherung: bool,
}

async fn konto_lesen(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Option<EigenesKonto>>> {
    let konto = sqlx::query_as::<_, EigenesKonto>(
        "select user_id, ecdh_public, ecdsa_public, fingerabdruck, geaendert_at,
                sicherung is not null as hat_sicherung
           from e2e_konten where user_id = $1",
    )
    .bind(user.id())
    .fetch_optional(&state.pool)
    .await?;
    Ok(Json(konto))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KontoEingabe {
    ecdh_public: String,
    ecdsa_public: String,
    /// Der private Schlüssel, verschlüsselt mit dem Wiederherstellungsschlüssel.
    sicherung: Option<String>,
    /// Nur nötig, wenn schon andere Schlüssel bestehen.
    passwort: Option<String>,
}

/**
 * Schlüssel anlegen – oder ersetzen, wenn alle Geräte und der
 * Wiederherstellungsschlüssel verloren sind.
 *
 * Beim Ersetzen werden die alten verpackten Chat-Schlüssel wertlos und fallen
 * weg; die anderen Mitglieder verpacken die Epochen, die man sehen darf, neu
 * (`fehlend`), und sehen eine Warnung „Schlüssel geändert“.
 */
async fn konto_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<KontoEingabe>,
) -> AppResult<Json<KontoDto>> {
    let fingerabdruck = dienst::fingerabdruck(&eingabe.ecdh_public, &eingabe.ecdsa_public)?;
    if let Some(s) = eingabe.sicherung.as_deref() {
        blob_pruefen("sicherung", s)?;
    }
    // Ersetzen macht die bisherigen Schlüssel wertlos – nur mit Passwort.
    // Vor der Transaktion geprüft (Argon2 rechnet lange).
    let bisher: Option<String> =
        sqlx::query_scalar("select fingerabdruck from e2e_konten where user_id = $1")
            .bind(user.id())
            .fetch_optional(&state.pool)
            .await?;
    let bestaetigt = bisher.is_some_and(|b| b != fingerabdruck);
    if bestaetigt {
        super::zweiter_faktor::passwort_bestaetigen(&state, user.id(), eingabe.passwort.as_deref())
            .await?;
    }
    let mut tx = state.pool.begin().await?;
    let vorher: Option<(String, String)> = sqlx::query_as(
        "select fingerabdruck, ecdsa_public from e2e_konten where user_id = $1 for update",
    )
    .bind(user.id())
    .fetch_optional(&mut *tx)
    .await?;
    if !bestaetigt && vorher.as_ref().is_some_and(|(v, _)| *v != fingerabdruck) {
        // Zwischen Prüfung und Sperre hat ein anderes Gerät eingerichtet.
        return Err(AppError::conflict(
            "Ein anderes Gerät hat gerade Schlüssel eingerichtet. Bitte lade die Seite neu.",
        ));
    }
    let konto = sqlx::query_as::<_, KontoDto>(
        "insert into e2e_konten (user_id, ecdh_public, ecdsa_public, fingerabdruck, sicherung)
         values ($1, $2, $3, $4, $5)
         on conflict (user_id) do update
            set ecdh_public = excluded.ecdh_public,
                ecdsa_public = excluded.ecdsa_public,
                fingerabdruck = excluded.fingerabdruck,
                sicherung = excluded.sicherung,
                geaendert_at = case when e2e_konten.fingerabdruck = excluded.fingerabdruck
                                    then e2e_konten.geaendert_at else now() end
         returning user_id, ecdh_public, ecdsa_public, fingerabdruck, geaendert_at",
    )
    .bind(user.id())
    .bind(&eingabe.ecdh_public)
    .bind(&eingabe.ecdsa_public)
    .bind(&fingerabdruck)
    .bind(eingabe.sicherung.as_deref())
    .fetch_one(&mut *tx)
    .await?;
    if let Some((alt_fp, alt_ecdsa)) = vorher.filter(|(v, _)| *v != fingerabdruck) {
        // Den alten Signaturschlüssel aufheben: Nachrichten von damals
        // bleiben prüfbar (Stufe 6).
        sqlx::query(
            "insert into e2e_konten_frueher (user_id, ecdsa_public, fingerabdruck)
             values ($1, $2, $3) on conflict (user_id, fingerabdruck) do update set bis = now()",
        )
        .bind(user.id())
        .bind(&alt_ecdsa)
        .bind(&alt_fp)
        .execute(&mut *tx)
        .await?;
        dienst::schluessel_gewechselt(&mut tx, user.id()).await?;
    }
    tx.commit().await?;
    Ok(Json(konto))
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sicherung {
    sicherung: Option<String>,
}

async fn sicherung_lesen(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Sicherung>> {
    let sicherung: Option<Option<String>> =
        sqlx::query_scalar("select sicherung from e2e_konten where user_id = $1")
            .bind(user.id())
            .fetch_optional(&state.pool)
            .await?;
    Ok(Json(Sicherung {
        sicherung: sicherung.flatten(),
    }))
}

async fn sicherung_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<Sicherung>,
) -> AppResult<StatusCode> {
    if let Some(s) = eingabe.sicherung.as_deref() {
        blob_pruefen("sicherung", s)?;
    }
    let n = sqlx::query("update e2e_konten set sicherung = $2 where user_id = $1")
        .bind(user.id())
        .bind(eingabe.sicherung.as_deref())
        .execute(&state.pool)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(AppError::not_found("Noch keine Schlüssel eingerichtet"));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
pub(crate) struct IdsQuery {
    pub(crate) ids: String,
}

/// Öffentliche Schlüssel – nur von sich selbst und von Menschen, mit denen
/// man einen Chat teilt. Wer gar keine Schlüssel hat, fehlt in der Liste.
async fn schluessel_lesen(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<IdsQuery>,
) -> AppResult<Json<Vec<KontoDto>>> {
    let ids: Vec<Uuid> = query
        .ids
        .split(',')
        .filter_map(|s| Uuid::parse_str(s.trim()).ok())
        .take(500)
        .collect();
    let liste = sqlx::query_as::<_, KontoDto>(
        "select k.user_id, k.ecdh_public, k.ecdsa_public, k.fingerabdruck, k.geaendert_at
           from e2e_konten k
          where k.user_id = any($2)
            and (k.user_id = $1 or exists (
                  select 1 from conversation_members a
                    join conversation_members b on b.conversation_id = a.conversation_id
                   where a.user_id = $1 and b.user_id = k.user_id))",
    )
    .bind(user.id())
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(liste))
}

pub(crate) fn blob_pruefen(feld: &'static str, wert: &str) -> AppResult<()> {
    Validator::new()
        .require(
            feld,
            !wert.is_empty()
                && wert.len() <= BLOB_MAX
                && wert
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "ungültiger Schlüssel",
        )
        .finish()
}

// ---------------------------------------------------------------------------
// Neues Gerät freigeben
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct AnfrageDto {
    id: Uuid,
    oeffentlich: String,
    geraet: Option<String>,
    antwort: Option<String>,
    erstellt_at: DateTime<Utc>,
    laeuft_ab: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnfrageEingabe {
    oeffentlich: String,
    geraet: Option<String>,
}

async fn anfrage_anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<AnfrageEingabe>,
) -> AppResult<(StatusCode, Json<AnfrageDto>)> {
    dienst::spki_pruefen(&eingabe.oeffentlich)?;
    let geraet = eingabe
        .geraet
        .map(|g| g.chars().take(80).collect::<String>());
    // Alte und abgelaufene Anfragen räumen; höchstens fünf offene je Konto.
    sqlx::query("delete from e2e_geraete_anfragen where laeuft_ab < now()")
        .execute(&state.pool)
        .await?;
    let offen: i64 =
        sqlx::query_scalar("select count(*) from e2e_geraete_anfragen where user_id = $1")
            .bind(user.id())
            .fetch_one(&state.pool)
            .await?;
    if offen >= 5 {
        return Err(AppError::conflict(
            "Zu viele offene Anfragen – bitte kurz warten",
        ));
    }
    let anfrage = sqlx::query_as::<_, AnfrageDto>(
        "insert into e2e_geraete_anfragen (id, user_id, oeffentlich, geraet, laeuft_ab)
         values ($1, $2, $3, $4, $5)
         returning id, oeffentlich, geraet, antwort, erstellt_at, laeuft_ab",
    )
    .bind(Uuid::now_v7())
    .bind(user.id())
    .bind(&eingabe.oeffentlich)
    .bind(geraet)
    .bind(Utc::now() + Duration::minutes(ANFRAGE_MINUTEN))
    .fetch_one(&state.pool)
    .await?;
    Ok((StatusCode::CREATED, Json(anfrage)))
}

/// Offene Anfragen des eigenen Kontos – für das Gerät, das freigeben soll.
async fn anfragen_offen(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Vec<AnfrageDto>>> {
    let liste = sqlx::query_as::<_, AnfrageDto>(
        "select id, oeffentlich, geraet, antwort, erstellt_at, laeuft_ab
           from e2e_geraete_anfragen
          where user_id = $1 and antwort is null and laeuft_ab > now()
          order by erstellt_at desc",
    )
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(liste))
}

async fn anfrage_lesen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<AnfrageDto>> {
    sqlx::query_as::<_, AnfrageDto>(
        "select id, oeffentlich, geraet, antwort, erstellt_at, laeuft_ab
           from e2e_geraete_anfragen
          where id = $1 and user_id = $2 and laeuft_ab > now()",
    )
    .bind(id)
    .bind(user.id())
    .fetch_optional(&state.pool)
    .await?
    .map(Json)
    .ok_or_else(|| AppError::not_found("Anfrage abgelaufen"))
}

#[derive(Debug, Deserialize)]
struct Antwort {
    verpackt: String,
}

async fn anfrage_beantworten(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<Antwort>,
) -> AppResult<StatusCode> {
    blob_pruefen("verpackt", &eingabe.verpackt)?;
    let n = sqlx::query(
        "update e2e_geraete_anfragen set antwort = $3
          where id = $1 and user_id = $2 and antwort is null and laeuft_ab > now()",
    )
    .bind(id)
    .bind(user.id())
    .bind(&eingabe.verpackt)
    .execute(&state.pool)
    .await?
    .rows_affected();
    if n == 0 {
        return Err(AppError::not_found("Anfrage abgelaufen"));
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn anfrage_loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    sqlx::query("delete from e2e_geraete_anfragen where id = $1 and user_id = $2")
        .bind(id)
        .bind(user.id())
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
