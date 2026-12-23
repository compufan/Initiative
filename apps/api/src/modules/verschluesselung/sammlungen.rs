//! Verschlüsselte Sammlungen: einschalten, Epochen, Schlüssel verteilen.
//!
//! Wie bei Chats (siehe [`super::chats`]), nur dass der Kreis nicht die
//! Mitglieder sind, sondern alle mit Zugriff auf die Sammlung
//! (`wer_sieht_sammlung` – Ersteller, Rechte an ihr oder einem Elternordner,
//! Chat-Mitglieder bei geteilten Ordnern).
//!
//!  * Einschalten/Abschalten: wer die Sammlung besitzt (`Own`). Nur normale
//!    Sammlungen – Chat-Sammlungen und „Meine Uploads“ sind berechnete
//!    Ansichten, ihr Inhalt richtet sich nach Chat und Datei.
//!  * Neue Epoche: jeder mit Zugriff und Schlüsseln. Nötig, sobald jemand aus
//!    dem Kreis der aktuellen Epoche keinen Zugriff mehr hat – neue Dateien
//!    bekommt er dann nicht mehr zu lesen.
//!  * Nachreichen: wer neu Zugriff hat, bekommt ALLE Epochen (er sieht ja
//!    auch alle Dateien der Sammlung) – verpackt von einem Gerät, das sie hat.
//!  * Dateipäckchen: Für jede verschlüsselte Datei in der Sammlung liegt ihr
//!    Schlüssel, verschlüsselt mit dem Schlüssel einer Epoche, beim Server.
//!    Fehlt eines (Datei kam schon verschlüsselt dazu), legt es ein Gerät
//!    nach, das Datei- und Sammlungsschlüssel hat.

use std::collections::BTreeSet;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{blob_pruefen, KontoDto};
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::services::permissions::{require_collection, Level};
use crate::services::verschluesselung::dateien as dienst;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/collections/{id}/e2e", get(lesen).put(schalten))
        .route("/collections/{id}/e2e/epochen", post(epoche_anlegen))
        .route("/collections/{id}/e2e/schluessel", post(nachreichen))
        .route("/collections/{id}/e2e/dateien", post(dateien_nachreichen))
        .route("/e2e/sammlung-schluessel", get(alle_eigenen))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct VerpackterSchluessel {
    user_id: Uuid,
    epoche: i32,
    verpackt: String,
    von_user_id: Uuid,
    signatur: String,
    von_ecdsa_public: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Fehlend {
    user_id: Uuid,
    epoche: i32,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct OhnePaeckchen {
    attachment_id: Uuid,
    wurzel_id: Uuid,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SammlungE2e {
    an: bool,
    seit: Option<DateTime<Utc>>,
    epoche: i32,
    neu_noetig: bool,
    darf_schalten: bool,
    schluessel: Vec<VerpackterSchluessel>,
    fehlend: Vec<Fehlend>,
    mitglieder: Vec<KontoDto>,
    ohne_schluessel: Vec<Uuid>,
    /// Dateien der Sammlung, die noch im Klartext liegen und verschlüsselt werden sollen.
    ausstehend: i64,
    /// Verschlüsselte Dateien der Sammlung ohne Päckchen für sie.
    ohne_paeckchen: Vec<OhnePaeckchen>,
}

fn konflikt(code: &'static str, text: &str) -> AppError {
    AppError::Api {
        status: StatusCode::CONFLICT,
        code,
        message: text.to_string(),
        details: None,
    }
}

/// Wer verschlüsseln darf, muss eine normale Sammlung haben.
async fn art_pruefen(state: &AppState, id: Uuid) -> AppResult<()> {
    let art: Option<String> =
        sqlx::query_scalar("select art from collections where id = $1 and deleted_at is null")
            .bind(id)
            .fetch_optional(&state.pool)
            .await?;
    match art.as_deref() {
        Some("normal") => Ok(()),
        Some(_) => Err(AppError::bad_request(
            "Chat-Sammlungen und „Meine Uploads“ richten sich nach Chat und Datei",
        )),
        None => Err(AppError::not_found("Sammlung nicht gefunden")),
    }
}

async fn stand_laden(
    state: &AppState,
    id: Uuid,
    ich: Uuid,
    stufe: Level,
) -> AppResult<SammlungE2e> {
    let pool = &state.pool;
    let zeile = sqlx::query_as::<_, (bool, DateTime<Utc>, i32)>(
        "select an, seit, epoche from e2e_sammlungen where collection_id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    let schluessel = sqlx::query_as::<_, VerpackterSchluessel>(
        "select s.user_id, s.epoche, s.verpackt, s.von_user_id, s.signatur,
                k.ecdsa_public as von_ecdsa_public
           from e2e_sammlung_schluessel s
           left join e2e_konten k on k.user_id = s.von_user_id
          where s.collection_id = $1 and s.user_id = $2
          order by s.epoche",
    )
    .bind(id)
    .bind(ich)
    .fetch_all(pool)
    .await?;
    let mitglieder = sqlx::query_as::<_, KontoDto>(
        "select k.user_id, k.ecdh_public, k.ecdsa_public, k.fingerabdruck, k.geaendert_at
           from wer_sieht_sammlung($1) p join e2e_konten k on k.user_id = p
          order by k.user_id",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    let ohne_schluessel: Vec<Uuid> = sqlx::query_scalar(
        "select p from wer_sieht_sammlung($1) p
          where not exists (select 1 from e2e_konten k where k.user_id = p)",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    let (fehlend, ohne_paeckchen, ausstehend, neu_noetig) = if zeile.is_some() {
        (
            dienst::sammlung_fehlend(pool, id)
                .await?
                .into_iter()
                .map(|(user_id, epoche)| Fehlend { user_id, epoche })
                .collect(),
            sqlx::query_as::<_, OhnePaeckchen>(
                "select distinct on (a.wurzel_id) a.id as attachment_id, a.wurzel_id
                   from collection_items i
                   join attachments a on a.id = i.attachment_id
                   join e2e_dateien d on d.wurzel_id = a.wurzel_id and d.zustand = 'verschluesselt'
                  where i.collection_id = $1 and i.deleted_at is null
                    and not exists (select 1 from e2e_sammlung_dateien sd
                                     where sd.collection_id = $1 and sd.wurzel_id = a.wurzel_id)
                  limit 200",
            )
            .bind(id)
            .fetch_all(pool)
            .await?,
            sqlx::query_scalar::<_, i64>(
                "select count(distinct a.wurzel_id)
                   from collection_items i
                   join attachments a on a.id = i.attachment_id
                   join e2e_dateien d on d.wurzel_id = a.wurzel_id and d.zustand = 'ausstehend'
                  where i.collection_id = $1 and i.deleted_at is null",
            )
            .bind(id)
            .fetch_one(pool)
            .await?,
            dienst::sammlung_neu_noetig(pool, id).await?,
        )
    } else {
        (Vec::new(), Vec::new(), 0, false)
    };
    let (an, seit, epoche) = match zeile {
        Some((an, seit, epoche)) => (an, Some(seit), epoche),
        None => (false, None, 0),
    };
    Ok(SammlungE2e {
        an,
        seit,
        epoche,
        neu_noetig: an && neu_noetig,
        darf_schalten: stufe >= Level::Own,
        schluessel,
        fehlend,
        mitglieder,
        ohne_schluessel,
        ausstehend,
        ohne_paeckchen,
    })
}

async fn lesen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<SammlungE2e>> {
    let stufe = require_collection(&state.pool, id, user.id(), Level::View).await?;
    Ok(Json(stand_laden(&state, id, user.id(), stufe).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NeuerSchluessel {
    user_id: Uuid,
    verpackt: String,
    signatur: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NeueEpoche {
    epoche: i32,
    schluessel: Vec<NeuerSchluessel>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Schalten {
    an: bool,
    epoche: Option<NeueEpoche>,
    #[serde(default)]
    bestaetigt: bool,
}

/// Die Päckchen einer neuen Epoche prüfen und ablegen: genau für alle mit
/// Zugriff und Schlüsseln. Der Kreis (alle mit Zugriff) wird festgehalten.
async fn epoche_ablegen(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    id: Uuid,
    ich: Uuid,
    epoche: &NeueEpoche,
) -> AppResult<()> {
    let kreis: Vec<Uuid> = sqlx::query_scalar("select p from wer_sieht_sammlung($1) p")
        .bind(id)
        .fetch_all(&mut **tx)
        .await?;
    let soll: BTreeSet<Uuid> =
        sqlx::query_scalar("select k.user_id from e2e_konten k where k.user_id = any($1)")
            .bind(&kreis)
            .fetch_all(&mut **tx)
            .await?
            .into_iter()
            .collect();
    let ist: BTreeSet<Uuid> = epoche.schluessel.iter().map(|s| s.user_id).collect();
    if ist.len() != epoche.schluessel.len() || ist != soll || !soll.contains(&ich) {
        return Err(konflikt(
            "e2e_mitglieder",
            "Wer Zugriff hat, hat sich geändert – bitte neu laden",
        ));
    }
    for s in &epoche.schluessel {
        blob_pruefen("verpackt", &s.verpackt)?;
        blob_pruefen("signatur", &s.signatur)?;
    }
    sqlx::query(
        "insert into e2e_sammlung_epochen (collection_id, epoche, von_user_id, kreis)
         values ($1, $2, $3, $4)",
    )
    .bind(id)
    .bind(epoche.epoche)
    .bind(ich)
    .bind(&kreis)
    .execute(&mut **tx)
    .await?;
    for s in &epoche.schluessel {
        sqlx::query(
            "insert into e2e_sammlung_schluessel
               (collection_id, epoche, user_id, verpackt, von_user_id, signatur)
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(id)
        .bind(epoche.epoche)
        .bind(s.user_id)
        .bind(&s.verpackt)
        .bind(ich)
        .bind(&s.signatur)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

async fn schalten(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<Schalten>,
) -> AppResult<Json<SammlungE2e>> {
    let stufe = require_collection(&state.pool, id, user.id(), Level::Own).await?;
    art_pruefen(&state, id).await?;
    let mut tx = state.pool.begin().await?;
    let stand = sqlx::query_as::<_, (bool, i32)>(
        "select an, epoche from e2e_sammlungen where collection_id = $1 for update",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    if eingabe.an {
        if stand.is_some_and(|(an, _)| an) {
            return Err(AppError::conflict("Die Sammlung ist schon verschlüsselt"));
        }
        let Some(epoche) = eingabe.epoche.as_ref() else {
            return Err(AppError::bad_request("Der erste Schlüssel fehlt"));
        };
        let naechste = stand.map(|(_, e)| e + 1).unwrap_or(1);
        if epoche.epoche != naechste {
            return Err(konflikt("e2e_epoche", "Falsche Epoche – bitte neu laden"));
        }
        epoche_ablegen(&mut tx, id, user.id(), epoche).await?;
        sqlx::query(
            "insert into e2e_sammlungen (collection_id, an, epoche, geaendert_von)
             values ($1, true, $2, $3)
             on conflict (collection_id) do update
                set an = true, seit = now(), aus_seit = null, epoche = excluded.epoche,
                    geaendert_von = excluded.geaendert_von",
        )
        .bind(id)
        .bind(naechste)
        .bind(user.id())
        .execute(&mut *tx)
        .await?;
        // Alles, was schon drinliegt, soll verschlüsselt werden.
        dienst::sammlung_ausstehend_markieren(&mut tx, id, None).await?;
    } else {
        if !eingabe.bestaetigt {
            return Err(AppError::bad_request(
                "Abschalten muss ausdrücklich bestätigt werden",
            ));
        }
        if !stand.is_some_and(|(an, _)| an) {
            return Err(AppError::conflict("Die Sammlung ist nicht verschlüsselt"));
        }
        // Was verschlüsselt ist, bleibt es; nur Neues kommt wieder im Klartext.
        sqlx::query(
            "update e2e_sammlungen set an = false, aus_seit = now(), geaendert_von = $2
              where collection_id = $1",
        )
        .bind(id)
        .bind(user.id())
        .execute(&mut *tx)
        .await?;
        // Noch nicht Verschlüsseltes muss es dann auch nicht mehr werden –
        // es sei denn, es liegt noch in einer anderen verschlüsselten Sammlung
        // oder wurde einzeln angefordert.
        sqlx::query(
            "delete from e2e_dateien d
              where d.zustand = 'ausstehend' and d.angefordert_von is null
                and not exists (
                  select 1 from attachments f
                    join collection_items i on i.attachment_id = f.id and i.deleted_at is null
                    join e2e_sammlungen s on s.collection_id = i.collection_id and s.an
                   where f.wurzel_id = d.wurzel_id)",
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(stand_laden(&state, id, user.id(), stufe).await?))
}

async fn epoche_anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<NeueEpoche>,
) -> AppResult<Json<SammlungE2e>> {
    let stufe = require_collection(&state.pool, id, user.id(), Level::View).await?;
    let mut tx = state.pool.begin().await?;
    let stand = sqlx::query_as::<_, (bool, i32)>(
        "select an, epoche from e2e_sammlungen where collection_id = $1 for update",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((true, aktuell)) = stand else {
        return Err(konflikt("e2e_aus", "Die Sammlung ist nicht verschlüsselt"));
    };
    if eingabe.epoche != aktuell + 1 {
        return Err(konflikt(
            "e2e_epoche",
            "Ein anderes Gerät war schneller – bitte neu laden",
        ));
    }
    epoche_ablegen(&mut tx, id, user.id(), &eingabe).await?;
    sqlx::query("update e2e_sammlungen set epoche = $2 where collection_id = $1")
        .bind(id)
        .bind(eingabe.epoche)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(stand_laden(&state, id, user.id(), stufe).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Nachreichen {
    schluessel: Vec<NachgereichterSchluessel>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NachgereichterSchluessel {
    user_id: Uuid,
    epoche: i32,
    verpackt: String,
    signatur: String,
}

/// Päckchen für Leute mit neuem Zugriff nachreichen – nur, was `fehlend`
/// nennt, und nur Epochen, die der Verteiler selbst hat.
async fn nachreichen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<Nachreichen>,
) -> AppResult<StatusCode> {
    require_collection(&state.pool, id, user.id(), Level::View).await?;
    if eingabe.schluessel.len() > 500 {
        return Err(AppError::bad_request("Zu viele Schlüssel auf einmal"));
    }
    let eigene: BTreeSet<i32> = sqlx::query_scalar(
        "select epoche from e2e_sammlung_schluessel where collection_id = $1 and user_id = $2",
    )
    .bind(id)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .collect();
    let offen: BTreeSet<(Uuid, i32)> = dienst::sammlung_fehlend(&state.pool, id)
        .await?
        .into_iter()
        .collect();
    let mut tx = state.pool.begin().await?;
    for s in &eingabe.schluessel {
        if !offen.contains(&(s.user_id, s.epoche)) || !eigene.contains(&s.epoche) {
            return Err(AppError::forbidden(
                "Dieser Schlüssel darf nicht weitergegeben werden",
            ));
        }
        blob_pruefen("verpackt", &s.verpackt)?;
        blob_pruefen("signatur", &s.signatur)?;
        sqlx::query(
            "insert into e2e_sammlung_schluessel
               (collection_id, epoche, user_id, verpackt, von_user_id, signatur)
             values ($1, $2, $3, $4, $5, $6)
             on conflict do nothing",
        )
        .bind(id)
        .bind(s.epoche)
        .bind(s.user_id)
        .bind(&s.verpackt)
        .bind(user.id())
        .bind(&s.signatur)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DateienNachreichen {
    dateien: Vec<dienst::SammlungsPaeckchen>,
}

/// Päckchen für verschlüsselte Dateien, die ohne eines in der Sammlung liegen.
async fn dateien_nachreichen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<DateienNachreichen>,
) -> AppResult<StatusCode> {
    require_collection(&state.pool, id, user.id(), Level::View).await?;
    if eingabe.dateien.len() > 200 {
        return Err(AppError::bad_request("Zu viele Dateien auf einmal"));
    }
    let mut tx = state.pool.begin().await?;
    for p in &eingabe.dateien {
        if p.collection_id != id {
            return Err(AppError::bad_request("Falsche Sammlung"));
        }
        // Nur Dateien, die man selbst sehen darf – und die in der Sammlung liegen.
        let darf: bool = sqlx::query_scalar(
            "select exists (
               select 1 from attachments f
                 join collection_items i on i.attachment_id = f.id and i.deleted_at is null
                 join e2e_dateien d on d.wurzel_id = f.wurzel_id and d.zustand = 'verschluesselt'
                where f.wurzel_id = $1 and i.collection_id = $2
                  and darf_anhang_sehen(f.id, $3))",
        )
        .bind(p.wurzel_id)
        .bind(id)
        .bind(user.id())
        .fetch_one(&mut *tx)
        .await?;
        if !darf {
            return Err(AppError::forbidden(
                "Diese Datei liegt nicht in der Sammlung",
            ));
        }
        dienst::sammlungs_paeckchen_ablegen(&mut tx, p.wurzel_id, p, user.id()).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct EigenerSchluessel {
    collection_id: Uuid,
    epoche: i32,
    verpackt: String,
    von_user_id: Uuid,
    signatur: String,
    von_ecdsa_public: Option<String>,
}

/// Alle eigenen Sammlungs-Schlüssel (für die Suche über Dateinamen).
async fn alle_eigenen(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Vec<EigenerSchluessel>>> {
    Ok(Json(
        sqlx::query_as::<_, EigenerSchluessel>(
            "select s.collection_id, s.epoche, s.verpackt, s.von_user_id, s.signatur,
                    k.ecdsa_public as von_ecdsa_public
               from e2e_sammlung_schluessel s
               left join e2e_konten k on k.user_id = s.von_user_id
              where s.user_id = $1
                and s.collection_id in (select sichtbare_sammlungen($1))
                -- Der Tresor wird nie durchsucht (Migration 0116).
                and not exists (select 1 from collections c
                                 where c.id = s.collection_id and c.art = 'tresor')
              order by s.collection_id, s.epoche
              limit 5000",
        )
        .bind(user.id())
        .fetch_all(&state.pool)
        .await?,
    ))
}
