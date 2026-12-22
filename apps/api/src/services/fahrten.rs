//! Mitfahrgelegenheiten zu Terminen: „Ich fahre, 3 Plätze frei“ und „Suche
//! Mitfahrt“.
//!
//! # Die Regeln
//!
//! * **Sehen und mitmachen** darf, wer zum Termin eingeladen ist (wie Notizen
//!   und Unterlagen, `events::is_attendee`). Ein Chat allein verleiht keinen
//!   Zugang zum Termin – also auch nicht zu seinen Fahrten.
//! * **Plätze**: `belegt` zählt die bestätigten Mitfahrer und wird nur unter
//!   der Zeilensperre des Angebots (`for update`) geändert; die Datenbank prüft
//!   zusätzlich `0 ≤ belegt ≤ plaetze`. Gleichzeitige Anfragen können so nie
//!   mehr Plätze vergeben, als es gibt.
//! * **Eine Mitfahrt je Termin**: Wer schon eine offene oder bestätigte Anfrage
//!   hat, fragt nicht parallel ein zweites Auto an (Sperre je Termin und Person).
//! * **Bestätigt** jemand eine Mitfahrt, verschwindet sein „Suche Mitfahrt“.
//! * **Absagen/Löschen des Termins** räumt alle Fahrten weg; wer ausgeladen
//!   wird, verliert seine eigenen Angebote und Anfragen.

use serde::Serialize;
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use chrono::{DateTime, Utc};

use crate::error::AppResult;
use crate::realtime::Event;
use crate::state::AppState;

pub const ORT_MAX: usize = 200;
pub const PLAETZE_MAX: i16 = 50;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct FahrtRow {
    pub id: Uuid,
    pub event_id: Uuid,
    pub user_id: Uuid,
    pub art: String,
    pub ort: Option<String>,
    pub abfahrt: Option<DateTime<Utc>>,
    pub plaetze: i16,
    pub belegt: i16,
    pub auto_bestaetigen: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct AnfrageRow {
    pub id: Uuid,
    pub fahrt_id: Uuid,
    pub user_id: Uuid,
    pub status: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnfrageDto {
    pub id: Uuid,
    pub user_id: Uuid,
    pub status: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AngebotDto {
    pub id: Uuid,
    pub user_id: Uuid,
    pub ort: Option<String>,
    pub abfahrt: Option<DateTime<Utc>>,
    pub plaetze: i16,
    pub belegt: i16,
    pub frei: i16,
    pub auto_bestaetigen: bool,
    pub anfragen: Vec<AnfrageDto>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GesuchDto {
    pub id: Uuid,
    pub user_id: Uuid,
    pub ort: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FahrtenDto {
    pub event_id: Uuid,
    pub angebote: Vec<AngebotDto>,
    pub gesuche: Vec<GesuchDto>,
}

pub async fn uebersicht(pool: &PgPool, termin: Uuid) -> AppResult<FahrtenDto> {
    let fahrten = sqlx::query_as::<_, FahrtRow>(
        "select * from fahrten where event_id = $1 order by created_at, id",
    )
    .bind(termin)
    .fetch_all(pool)
    .await?;
    let anfragen = sqlx::query_as::<_, AnfrageRow>(
        "select a.* from fahrt_anfragen a join fahrten f on f.id = a.fahrt_id
          where f.event_id = $1 and a.status <> 'abgelehnt'
          order by a.created_at, a.id",
    )
    .bind(termin)
    .fetch_all(pool)
    .await?;
    let mut angebote = Vec::new();
    let mut gesuche = Vec::new();
    for f in fahrten {
        if f.art == "angebot" {
            angebote.push(AngebotDto {
                id: f.id,
                user_id: f.user_id,
                ort: f.ort,
                abfahrt: f.abfahrt,
                plaetze: f.plaetze,
                belegt: f.belegt,
                frei: (f.plaetze - f.belegt).max(0),
                auto_bestaetigen: f.auto_bestaetigen,
                anfragen: anfragen
                    .iter()
                    .filter(|a| a.fahrt_id == f.id)
                    .map(|a| AnfrageDto {
                        id: a.id,
                        user_id: a.user_id,
                        status: a.status.clone(),
                        created_at: a.created_at,
                    })
                    .collect(),
                created_at: f.created_at,
            });
        } else {
            gesuche.push(GesuchDto {
                id: f.id,
                user_id: f.user_id,
                ort: f.ort,
                created_at: f.created_at,
            });
        }
    }
    Ok(FahrtenDto {
        event_id: termin,
        angebote,
        gesuche,
    })
}

/// Alle, die den Termin sehen: Ersteller und Eingeladene.
pub async fn publikum(pool: &PgPool, termin: Uuid) -> AppResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "select user_id from event_attendees where event_id = $1
         union
         select created_by from calendar_events where id = $1 and created_by is not null",
    )
    .bind(termin)
    .fetch_all(pool)
    .await?)
}

/// „Die Fahrten haben sich geändert“ – die App lädt sie neu.
pub async fn melden(state: &AppState, termin: Uuid) {
    match publikum(&state.pool, termin).await {
        Ok(an) => {
            state
                .hub
                .publish(
                    an,
                    Event::new("fahrten.updated", json!({ "eventId": termin })),
                )
                .await
        }
        Err(fehler) => tracing::warn!(%fehler, "Fahrten: Publikum nicht geladen"),
    }
}

/// Absage oder Löschen des Termins: alle Fahrten weg (Anfragen per Kaskade).
pub async fn termin_entfaellt(conn: &mut PgConnection, termin: Uuid) -> AppResult<()> {
    sqlx::query("delete from fahrten where event_id = $1")
        .bind(termin)
        .execute(conn)
        .await?;
    Ok(())
}

/// Ausgeladene: ihre Angebote, Gesuche und Anfragen verschwinden; bestätigte
/// Plätze werden wieder frei.
pub async fn personen_entfernen(
    conn: &mut PgConnection,
    termin: Uuid,
    personen: &[Uuid],
) -> AppResult<()> {
    if personen.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "with weg as (
           delete from fahrt_anfragen a using fahrten f
            where a.fahrt_id = f.id and f.event_id = $1 and a.user_id = any($2)
            returning a.fahrt_id, a.status)
         update fahrten f set belegt = f.belegt - x.n
           from (select fahrt_id, count(*)::smallint as n from weg
                  where status = 'bestaetigt' group by fahrt_id) x
          where f.id = x.fahrt_id",
    )
    .bind(termin)
    .bind(personen)
    .execute(&mut *conn)
    .await?;
    sqlx::query("delete from fahrten where event_id = $1 and user_id = any($2)")
        .bind(termin)
        .bind(personen)
        .execute(&mut *conn)
        .await?;
    Ok(())
}
