//! `GET /media/{id}/bearbeitung` – woher eine bearbeitete Fassung stammt und
//! welche Fassungen aus einer Datei entstanden (Migration 0113).
//!
//! Für den Betrachter („Bearbeitete Version von … ›“, „3 bearbeitete
//! Versionen“) und für „Wo ist diese Datei?“. Wer die Datei nicht sehen darf,
//! bekommt 404. Genannt wird nur, was der Fragende auch beim Blättern sähe:
//! die Ausgangsdatei nur, wenn er sie sehen darf (sonst bloss „gibt es“),
//! Fassungen nur, die er sehen darf. Wie viele weitere es gibt, erfährt allein
//! die Besitzerin – es ist ihr Bild, und ihre Sperre gilt für sie mit.

use axum::extract::{Path, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::db::AttachmentRow;
use crate::dto::AttachmentDto;
use crate::error::{AppError, AppResult};
use crate::services::attachments::{darf_anhang_sehen, to_attachment_dto};
use crate::services::bearbeitung::WEITERGABE_GESPERRT;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/media/{id}/bearbeitung", get(auskunft))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Quelle {
    /// Darf der Fragende die Ausgangsdatei sehen? Sonst kein Name, nichts.
    sichtbar: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    anhang: Option<AttachmentDto>,
    /// Nur für die Bearbeiterin: Die Besitzerin der Ausgangsdatei hat sie
    /// gesperrt (oder überall gelöscht) – diese Fassung sieht nur noch sie.
    mitgesperrt: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Version {
    anhang: AttachmentDto,
    von: Option<Uuid>,
    von_name: Option<String>,
    eigen: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Auskunft {
    /// Diese Datei ist eine bearbeitete Fassung – von dieser Datei.
    quelle: Option<Quelle>,
    /// Bearbeitete Fassungen, die aus dieser Datei entstanden (auch über
    /// weitere Bearbeitungen) und die der Fragende sehen darf – älteste zuerst.
    versionen: Vec<Version>,
    /// Nur für die Besitzerin: wie viele weitere es gibt, die sie nicht sieht.
    weitere: i64,
    /// Lässt sich daraus eine bearbeitete Fassung machen?
    darf_bearbeiten: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    grund: Option<String>,
}

#[derive(sqlx::FromRow)]
struct VersionZeile {
    bearbeiter: Option<Uuid>,
    #[sqlx(flatten)]
    anhang: AttachmentRow,
}

async fn auskunft(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Auskunft>> {
    let ich = user.id();
    let pool = &state.pool;
    if !darf_anhang_sehen(pool, id, ich).await? {
        return Err(AppError::not_found("Datei nicht gefunden"));
    }
    let (wurzel, besitzer, kind, verboten, mitgesperrt): (Uuid, Option<Uuid>, String, bool, bool) =
        sqlx::query_as(
            "select a.wurzel_id, a.besitzer_id, a.kind,
                    datei_weitergabe_verboten(a.wurzel_id, a.besitzer_id, $2),
                    datei_fremd_gesperrt(a.wurzel_id)
               from attachments a where a.id = $1",
        )
        .bind(id)
        .bind(ich)
        .fetch_one(pool)
        .await?;
    let eigen = besitzer == Some(ich);

    // Die Ausgangsdatei: die Fassung, die im Editor aufging, wenn man sie
    // sieht – sonst eine andere derselben Familie, die man sieht.
    let herkunft: Option<(Uuid, Uuid)> =
        sqlx::query_as("select aus_anhang, aus_wurzel from datei_bearbeitung where wurzel_id = $1")
            .bind(wurzel)
            .fetch_optional(pool)
            .await?;
    let quelle = match herkunft {
        None => None,
        Some((aus_anhang, aus_wurzel)) => {
            let zeile: Option<AttachmentRow> = sqlx::query_as(
                "select f.* from attachments f
                  where f.wurzel_id = $1 and f.status = 'ready'
                    and (f.besitzer_id = $2 or darf_anhang_sehen(f.id, $2))
                  order by (f.id = $3) desc, (f.besitzer_id is not distinct from $2) desc,
                           (f.quelle_id is null) desc, f.created_at, f.id
                  limit 1",
            )
            .bind(aus_wurzel)
            .bind(ich)
            .bind(aus_anhang)
            .fetch_optional(pool)
            .await?;
            Some(Quelle {
                sichtbar: zeile.is_some(),
                anhang: zeile.map(|z| to_attachment_dto(&z, &state.config)),
                mitgesperrt: mitgesperrt && eigen,
            })
        }
    };

    let mut zeilen = sqlx::query_as::<_, VersionZeile>(
        "select distinct on (f.wurzel_id) b.bearbeiter, f.*
           from datei_bearbeitung b
           join attachments f on f.wurzel_id = b.wurzel_id
          where b.kette @> array[$1] and f.status = 'ready'
            and (f.besitzer_id = $2 or darf_anhang_sehen(f.id, $2))
          order by f.wurzel_id, (f.besitzer_id is not distinct from $2) desc,
                   (f.quelle_id is null) desc, f.created_at, f.id",
    )
    .bind(wurzel)
    .bind(ich)
    .fetch_all(pool)
    .await?;
    zeilen.sort_by_key(|z| (z.anhang.created_at, z.anhang.id));
    let weitere = if eigen {
        let alle: i64 = sqlx::query_scalar(
            "select count(*) from datei_bearbeitung b
              where b.kette @> array[$1]
                and exists (select 1 from attachments f
                             where f.wurzel_id = b.wurzel_id and f.status = 'ready')",
        )
        .bind(wurzel)
        .fetch_one(pool)
        .await?;
        (alle - zeilen.len() as i64).max(0)
    } else {
        0
    };
    let personen: Vec<Uuid> = zeilen.iter().filter_map(|z| z.bearbeiter).collect();
    let namen: std::collections::HashMap<Uuid, String> = sqlx::query_as::<_, (Uuid, String)>(
        "select id, display_name from users where id = any($1)",
    )
    .bind(&personen)
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect();
    let versionen = zeilen
        .into_iter()
        .map(|z| Version {
            anhang: to_attachment_dto(&z.anhang, &state.config),
            von: z.bearbeiter,
            von_name: z.bearbeiter.and_then(|p| namen.get(&p).cloned()),
            eigen: z.bearbeiter == Some(ich),
        })
        .collect();

    // Die Art zählt hier nicht: Eine verschlüsselte Datei ist für den Server
    // immer `file` – ob sie ein Foto ist, weiss nur das Gerät.
    let grund = if verboten {
        Some(WEITERGABE_GESPERRT.to_string())
    } else if kind == "sticker" {
        Some("Aus einem Sticker lässt sich keine bearbeitete Fassung machen".to_string())
    } else {
        None
    };
    Ok(Json(Auskunft {
        quelle,
        versionen,
        weitere,
        darf_bearbeiten: grund.is_none(),
        grund,
    }))
}
