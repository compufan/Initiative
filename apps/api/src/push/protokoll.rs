//! Was aus den Mitteilungen wurde (Migration 0138) – für „Es kam keine an“.
//!
//! Alles hier darf scheitern: Das Protokoll hält nie eine Mitteilung auf.

use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::dto::PushPayload;
use crate::error::AppResult;

const TAGE: i32 = 7;
const ZEILEN: i64 = 50;

/// Ein Versand an ein Gerät: angenommen, oder warum nicht.
pub async fn versand(
    pool: &PgPool,
    bezug: Uuid,
    abo: Uuid,
    payload: &PushPayload,
    grund: Option<&str>,
) {
    let ergebnis = sqlx::query(
        "insert into push_protokoll (bezug, abo_id, person, chat, geraet, art, angenommen, grund)
         select $1, s.id, s.user_id, (select id from conversations where id = $3),
                s.user_agent, $4, $5::text is null, $5
           from push_subscriptions s where s.id = $2
         on conflict (bezug, abo_id) do update
           set angenommen = excluded.angenommen, grund = excluded.grund",
    )
    .bind(bezug)
    .bind(abo)
    .bind(payload.conversation_id)
    .bind(&payload.kind)
    .bind(grund)
    .execute(pool)
    .await;
    if let Err(fehler) = ergebnis {
        tracing::warn!(%fehler, "Mitteilung nicht protokolliert");
    }
}

/// Das Gerät hat sie bekommen und nachgefragt. Kann schneller sein als
/// [`versand`]: Dann legt es die Zeile an.
pub async fn angekommen(
    pool: &PgPool,
    bezug: Uuid,
    abo: Uuid,
    person: Uuid,
    chat: Uuid,
    zeigt: bool,
) {
    let ergebnis = sqlx::query(
        "insert into push_protokoll (bezug, abo_id, person, chat, geraet, art, angekommen_at, gezeigt)
         select $1, s.id, s.user_id, (select id from conversations where id = $4),
                s.user_agent, 'message', now(), $5
           from push_subscriptions s where s.id = $2 and s.user_id = $3
         on conflict (bezug, abo_id) do update
           set angekommen_at = coalesce(push_protokoll.angekommen_at, excluded.angekommen_at),
               gezeigt = coalesce(push_protokoll.gezeigt, excluded.gezeigt)",
    )
    .bind(bezug)
    .bind(abo)
    .bind(person)
    .bind(chat)
    .bind(zeigt)
    .execute(pool)
    .await;
    if let Err(fehler) = ergebnis {
        tracing::warn!(%fehler, "Empfang der Mitteilung nicht protokolliert");
    }
}

pub async fn aufraeumen(pool: &PgPool) -> AppResult<u64> {
    let fort = sqlx::query(
        "delete from push_protokoll where gesendet_at < now() - make_interval(days => $1)",
    )
    .bind(TAGE)
    .execute(pool)
    .await?;
    Ok(fort.rows_affected())
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Eintrag {
    pub chat: Option<Uuid>,
    pub geraet: Option<String>,
    pub art: String,
    pub gesendet_at: DateTime<Utc>,
    pub angenommen: Option<bool>,
    pub grund: Option<String>,
    pub angekommen_at: Option<DateTime<Utc>>,
    pub gezeigt: Option<bool>,
}

pub async fn liste(pool: &PgPool, person: Uuid) -> AppResult<Vec<Eintrag>> {
    Ok(sqlx::query_as(
        "select chat, geraet, art, gesendet_at, angenommen, grund, angekommen_at, gezeigt
           from push_protokoll where person = $1 order by gesendet_at desc limit $2",
    )
    .bind(person)
    .bind(ZEILEN)
    .fetch_all(pool)
    .await?)
}
