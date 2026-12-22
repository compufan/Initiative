//! Mitfahrgelegenheiten zu Terminen – die Regeln stehen in
//! [`crate::services::fahrten`].

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::db::CalendarEventRow;
use crate::error::{AppError, AppResult};
use crate::services::aufgaben::{anzeigename, mitteilen};
use crate::services::fahrten::{
    melden, uebersicht, AnfrageRow, FahrtRow, FahrtenDto, ORT_MAX, PLAETZE_MAX,
};
use crate::state::AppState;
use crate::validate::{clean, Validator};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/calendar/events/{id}/fahrten", get(liste).post(eintragen))
        .route("/fahrten/{id}", patch(aendern).delete(austragen))
        .route("/fahrten/{id}/anfragen", post(anfragen))
        .route("/fahrten/anfragen/{id}/bestaetigen", post(bestaetigen))
        .route("/fahrten/anfragen/{id}/ablehnen", post(ablehnen))
        .route(
            "/fahrten/anfragen/{id}",
            axum::routing::delete(zurueckziehen),
        )
}

/// Der Termin, sofern die Person eingeladen ist (sonst 404).
async fn termin(state: &AppState, id: Uuid, person: Uuid) -> AppResult<CalendarEventRow> {
    let row = crate::services::calendar::require_event(state, id).await?;
    if row.deleted_at.is_some() {
        return Err(AppError::not_found("Termin nicht gefunden"));
    }
    crate::services::events::assert_attendee(&state.pool, &row, person).await?;
    Ok(row)
}

/// Wie [`termin`], aber nur, solange er stattfindet.
async fn termin_offen(state: &AppState, id: Uuid, person: Uuid) -> AppResult<CalendarEventRow> {
    let row = termin(state, id, person).await?;
    if row.status == "cancelled" {
        return Err(AppError::conflict("Der Termin ist abgesagt."));
    }
    Ok(row)
}

fn link(termin: Uuid) -> String {
    format!("/kalender/termin/{termin}")
}

async fn liste(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<FahrtenDto>> {
    termin(&state, id, user.id()).await?;
    Ok(Json(uebersicht(&state.pool, id).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Eintragen {
    /// `angebot` oder `gesuch`.
    art: String,
    ort: Option<String>,
    abfahrt: Option<DateTime<Utc>>,
    plaetze: Option<i16>,
    #[serde(default)]
    auto_bestaetigen: bool,
}

fn ort_pruefen(ort: Option<&str>) -> AppResult<()> {
    Validator::new()
        .length("ort", ort.unwrap_or_default(), 0, ORT_MAX)
        .finish()
}

fn plaetze_pruefen(plaetze: i16) -> AppResult<()> {
    Validator::new()
        .require(
            "plaetze",
            (1..=PLAETZE_MAX).contains(&plaetze),
            "zwischen 1 und 50",
        )
        .finish()
}

async fn eintragen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Eintragen>,
) -> AppResult<(StatusCode, Json<FahrtenDto>)> {
    let ich = user.id();
    termin_offen(&state, id, ich).await?;
    Validator::new()
        .one_of("art", &e.art, &["angebot", "gesuch"])
        .finish()?;
    let ort = clean(e.ort);
    ort_pruefen(ort.as_deref())?;
    let angebot = e.art == "angebot";
    let plaetze = if angebot { e.plaetze.unwrap_or(1) } else { 0 };
    if angebot {
        plaetze_pruefen(plaetze)?;
    }
    let neu = sqlx::query(
        "insert into fahrten (id, event_id, user_id, art, ort, abfahrt, plaetze, auto_bestaetigen)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (event_id, user_id, art) do nothing",
    )
    .bind(Uuid::now_v7())
    .bind(id)
    .bind(ich)
    .bind(&e.art)
    .bind(&ort)
    .bind(if angebot { e.abfahrt } else { None })
    .bind(plaetze)
    .bind(angebot && e.auto_bestaetigen)
    .execute(&state.pool)
    .await?;
    if neu.rows_affected() == 0 {
        return Err(AppError::conflict(if angebot {
            "Du bietest für diesen Termin schon eine Fahrt an."
        } else {
            "Du suchst für diesen Termin schon eine Mitfahrt."
        }));
    }
    melden(&state, id).await;
    Ok((
        StatusCode::CREATED,
        Json(uebersicht(&state.pool, id).await?),
    ))
}

/// Das Angebot unter Zeilensperre – alles, was Plätze ändert, geht hier durch.
async fn fahrt_sperren(tx: &mut Transaction<'_, Postgres>, id: Uuid) -> AppResult<FahrtRow> {
    sqlx::query_as::<_, FahrtRow>("select * from fahrten where id = $1 for update")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| AppError::not_found("Fahrt nicht gefunden"))
}

async fn fahrt_laden(state: &AppState, id: Uuid) -> AppResult<FahrtRow> {
    sqlx::query_as::<_, FahrtRow>("select * from fahrten where id = $1")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("Fahrt nicht gefunden"))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Aendern {
    #[serde(default, deserialize_with = "super::double_option")]
    ort: Option<Option<String>>,
    #[serde(default, deserialize_with = "super::double_option")]
    abfahrt: Option<Option<DateTime<Utc>>>,
    plaetze: Option<i16>,
    auto_bestaetigen: Option<bool>,
}

async fn aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Aendern>,
) -> AppResult<Json<FahrtenDto>> {
    let ich = user.id();
    let f = fahrt_laden(&state, id).await?;
    termin_offen(&state, f.event_id, ich).await?;
    if f.user_id != ich {
        return Err(AppError::forbidden("Nur deine eigene Fahrt."));
    }
    let ort = e.ort.map(clean);
    ort_pruefen(ort.clone().flatten().as_deref())?;
    if let Some(p) = e.plaetze {
        if f.art == "angebot" {
            plaetze_pruefen(p)?;
        }
    }
    let mut tx = state.pool.begin().await?;
    let f = fahrt_sperren(&mut tx, id).await?;
    let plaetze = if f.art == "angebot" {
        e.plaetze.unwrap_or(f.plaetze)
    } else {
        0
    };
    if plaetze < f.belegt {
        return Err(AppError::conflict(format!(
            "Es fahren schon {} mit – erst jemanden austragen.",
            f.belegt
        )));
    }
    sqlx::query(
        "update fahrten set ort = $2, abfahrt = $3, plaetze = $4, auto_bestaetigen = $5
          where id = $1",
    )
    .bind(id)
    .bind(ort.unwrap_or(f.ort.clone()))
    .bind(if f.art == "angebot" {
        e.abfahrt.unwrap_or(f.abfahrt)
    } else {
        None
    })
    .bind(plaetze)
    .bind(f.art == "angebot" && e.auto_bestaetigen.unwrap_or(f.auto_bestaetigen))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    melden(&state, f.event_id).await;
    Ok(Json(uebersicht(&state.pool, f.event_id).await?))
}

async fn austragen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let ich = user.id();
    let f = fahrt_laden(&state, id).await?;
    let t = termin(&state, f.event_id, ich).await?;
    if f.user_id != ich {
        return Err(AppError::forbidden("Nur deine eigene Fahrt."));
    }
    let mitfahrer: Vec<Uuid> = sqlx::query_scalar(
        "delete from fahrt_anfragen where fahrt_id = $1 and status <> 'abgelehnt' returning user_id",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    sqlx::query("delete from fahrten where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    melden(&state, f.event_id).await;
    if f.art == "angebot" && !mitfahrer.is_empty() {
        let name = anzeigename(&state.pool, ich).await;
        mitteilen(
            &state,
            None,
            &mitfahrer,
            format!("fahrt:{}", f.event_id),
            link(f.event_id),
            &format!(
                "{name} fährt nicht mehr zu „{}“ – such dir eine andere Mitfahrt",
                t.title
            ),
            "Eine Mitfahrt ist entfallen",
        )
        .await;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn anfragen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<(StatusCode, Json<FahrtenDto>)> {
    let ich = user.id();
    let f = fahrt_laden(&state, id).await?;
    let t = termin_offen(&state, f.event_id, ich).await?;
    if f.art != "angebot" {
        return Err(AppError::bad_request("Das ist kein Angebot."));
    }
    if f.user_id == ich {
        return Err(AppError::bad_request(
            "Bei dir selbst fährst du ohnehin mit.",
        ));
    }
    let mut tx = state.pool.begin().await?;
    // Je Termin und Person nacheinander: Zwei Anfragen an zwei Autos zugleich
    // sollen nicht beide durchgehen.
    sqlx::query(
        "select pg_advisory_xact_lock(hashtextextended('fahrt:' || $1::text || ':' || $2::text, 0))",
    )
    .bind(f.event_id)
    .bind(ich)
    .execute(&mut *tx)
    .await?;
    let schon: Option<(Uuid, String)> = sqlx::query_as(
        "select a.fahrt_id, a.status from fahrt_anfragen a join fahrten f on f.id = a.fahrt_id
          where f.event_id = $1 and a.user_id = $2
            and (a.status <> 'abgelehnt' or a.fahrt_id = $3)
          limit 1",
    )
    .bind(f.event_id)
    .bind(ich)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((fahrt, status)) = schon {
        return Err(AppError::conflict(
            if status == "abgelehnt" && fahrt == id {
                "Die Fahrerin oder der Fahrer hat schon abgelehnt."
            } else {
                "Du hast für diesen Termin schon eine Mitfahrt angefragt."
            },
        ));
    }
    let f = fahrt_sperren(&mut tx, id).await?;
    if f.belegt >= f.plaetze {
        return Err(AppError::conflict("Keine Plätze mehr frei."));
    }
    let status = if f.auto_bestaetigen {
        "bestaetigt"
    } else {
        "offen"
    };
    sqlx::query(
        "insert into fahrt_anfragen (id, fahrt_id, user_id, status) values ($1, $2, $3, $4)",
    )
    .bind(Uuid::now_v7())
    .bind(id)
    .bind(ich)
    .bind(status)
    .execute(&mut *tx)
    .await?;
    if f.auto_bestaetigen {
        platz_belegen(&mut tx, &f, ich).await?;
    }
    tx.commit().await?;
    melden(&state, f.event_id).await;
    let name = anzeigename(&state.pool, ich).await;
    let (text, ohne) = if f.auto_bestaetigen {
        (
            format!("{name} fährt bei dir mit zu „{}“", t.title),
            "Jemand fährt bei dir mit",
        )
    } else {
        (
            format!("{name} möchte bei dir mitfahren zu „{}“", t.title),
            "Jemand möchte bei dir mitfahren",
        )
    };
    mitteilen(
        &state,
        None,
        &[f.user_id],
        format!("fahrt:{}", f.event_id),
        link(f.event_id),
        &text,
        ohne,
    )
    .await;
    Ok((
        StatusCode::CREATED,
        Json(uebersicht(&state.pool, f.event_id).await?),
    ))
}

/// Unter der Sperre des Angebots: einen Platz vergeben und das „Suche
/// Mitfahrt“ des Mitfahrers entfernen.
async fn platz_belegen(
    tx: &mut Transaction<'_, Postgres>,
    f: &FahrtRow,
    mitfahrer: Uuid,
) -> AppResult<()> {
    let ok =
        sqlx::query("update fahrten set belegt = belegt + 1 where id = $1 and belegt < plaetze")
            .bind(f.id)
            .execute(&mut **tx)
            .await?;
    if ok.rows_affected() == 0 {
        return Err(AppError::conflict("Keine Plätze mehr frei."));
    }
    sqlx::query("delete from fahrten where event_id = $1 and user_id = $2 and art = 'gesuch'")
        .bind(f.event_id)
        .bind(mitfahrer)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn anfrage_laden(state: &AppState, id: Uuid) -> AppResult<AnfrageRow> {
    sqlx::query_as::<_, AnfrageRow>("select * from fahrt_anfragen where id = $1")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("Anfrage nicht gefunden"))
}

/// Fahrer entscheidet: Anfrage und Angebot unter Sperre, Termin sichtbar.
async fn entscheiden(
    state: &AppState,
    anfrage: Uuid,
    ich: Uuid,
    zusagen: bool,
) -> AppResult<FahrtenDto> {
    let a = anfrage_laden(state, anfrage).await?;
    let f = fahrt_laden(state, a.fahrt_id).await?;
    let t = termin_offen(state, f.event_id, ich).await?;
    if f.user_id != ich {
        return Err(AppError::forbidden("Nur wer fährt, entscheidet."));
    }
    let mut tx = state.pool.begin().await?;
    let f = fahrt_sperren(&mut tx, f.id).await?;
    let a: AnfrageRow = sqlx::query_as("select * from fahrt_anfragen where id = $1 for update")
        .bind(anfrage)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("Anfrage nicht gefunden"))?;
    let ziel = if zusagen { "bestaetigt" } else { "abgelehnt" };
    if a.status == ziel {
        tx.commit().await?;
        return uebersicht(&state.pool, f.event_id).await;
    }
    if zusagen {
        if a.status != "offen" {
            return Err(AppError::conflict("Die Anfrage ist nicht mehr offen."));
        }
        platz_belegen(&mut tx, &f, a.user_id).await?;
    } else if a.status == "bestaetigt" {
        sqlx::query("update fahrten set belegt = belegt - 1 where id = $1 and belegt > 0")
            .bind(f.id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("update fahrt_anfragen set status = $2 where id = $1")
        .bind(anfrage)
        .bind(ziel)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    melden(state, f.event_id).await;
    let name = anzeigename(&state.pool, ich).await;
    let (text, ohne) = if zusagen {
        (
            format!("{name} nimmt dich mit zu „{}“", t.title),
            "Deine Mitfahrt ist bestätigt",
        )
    } else {
        (
            format!("{name} kann dich nicht mitnehmen zu „{}“", t.title),
            "Deine Mitfahrt wurde abgelehnt",
        )
    };
    mitteilen(
        state,
        None,
        &[a.user_id],
        format!("fahrt:{}", f.event_id),
        link(f.event_id),
        &text,
        ohne,
    )
    .await;
    uebersicht(&state.pool, f.event_id).await
}

async fn bestaetigen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<FahrtenDto>> {
    Ok(Json(entscheiden(&state, id, user.id(), true).await?))
}

async fn ablehnen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<FahrtenDto>> {
    Ok(Json(entscheiden(&state, id, user.id(), false).await?))
}

/// Mitfahrer zieht zurück – oder der Fahrer trägt jemanden aus.
async fn zurueckziehen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let ich = user.id();
    let a = anfrage_laden(&state, id).await?;
    let f = fahrt_laden(&state, a.fahrt_id).await?;
    let t = termin(&state, f.event_id, ich).await?;
    if a.user_id != ich && f.user_id != ich {
        return Err(AppError::forbidden("Nur deine eigene Anfrage."));
    }
    let mut tx = state.pool.begin().await?;
    fahrt_sperren(&mut tx, f.id).await?;
    let weg: Option<String> =
        sqlx::query_scalar("delete from fahrt_anfragen where id = $1 returning status")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    if weg.as_deref() == Some("bestaetigt") {
        sqlx::query("update fahrten set belegt = belegt - 1 where id = $1 and belegt > 0")
            .bind(f.id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    melden(&state, f.event_id).await;
    if weg.is_some_and(|s| s != "abgelehnt") {
        let name = anzeigename(&state.pool, ich).await;
        let (an, text, ohne) = if ich == a.user_id {
            (
                f.user_id,
                format!("{name} fährt doch nicht mit zu „{}“", t.title),
                "Eine Mitfahrt wurde abgesagt",
            )
        } else {
            (
                a.user_id,
                format!("{name} hat dich aus der Fahrt zu „{}“ ausgetragen", t.title),
                "Deine Mitfahrt ist entfallen",
            )
        };
        mitteilen(
            &state,
            None,
            &[an],
            format!("fahrt:{}", f.event_id),
            link(f.event_id),
            &text,
            ohne,
        )
        .await;
    }
    Ok(StatusCode::NO_CONTENT)
}
