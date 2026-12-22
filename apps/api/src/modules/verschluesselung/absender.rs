//! Signaturschlüssel der Absender eines verschlüsselten Chats (Stufe 6).
//!
//! Jede verschlüsselte Nachricht trägt die Unterschrift ihres Absenders
//! (`e2e.s`). Zum Prüfen brauchen die Geräte dessen öffentlichen
//! Signaturschlüssel – auch frühere (nach einem Neuanfang) und die der Bots.
//!
//! Wer darf was: nur Mitglieder des Chats, und nur für Menschen, die
//! Mitglied sind oder dort geschrieben haben, und Bots, die zum Chat gehören
//! oder dort geschrieben haben. Der Server liefert nur öffentliche Schlüssel;
//! ob einer echt ist, zeigt die Sicherheitsnummer (Fingerabdruck über beide
//! Kontoschlüssel).

use axum::extract::{Path, Query, State};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use super::IdsQuery;
use crate::auth::AuthUser;
use crate::error::AppResult;
use crate::services::conversations::assert_membership;
use crate::services::verschluesselung::bots;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/conversations/{id}/e2e/absender", get(lesen))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct PersonSchluessel {
    user_id: Uuid,
    ecdsa_public: String,
    /// Nur am aktuellen Schlüssel: Damit rechnet das Gerät den Fingerabdruck
    /// selbst und bindet den Signaturschlüssel an die Sicherheitsnummer –
    /// ein untergeschobener fiele als „Schlüssel geändert“ auf.
    ecdh_public: Option<String>,
    fingerabdruck: String,
    /// Bis wann der Schlüssel galt (`None`: der aktuelle).
    bis: Option<DateTime<Utc>>,
    /// Seit wann ein Gerät dieses Kontos unterschreibt (nur am aktuellen).
    signiert_seit: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotSchluessel {
    bot_id: Uuid,
    name: String,
    ersteller_id: Option<Uuid>,
    ecdsa_public: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Absender {
    personen: Vec<PersonSchluessel>,
    bots: Vec<BotSchluessel>,
}

async fn lesen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Query(query): Query<IdsQuery>,
) -> AppResult<Json<Absender>> {
    assert_membership(&state.pool, chat, user.id()).await?;
    let ids: Vec<Uuid> = query
        .ids
        .split(',')
        .filter_map(|s| Uuid::parse_str(s.trim()).ok())
        .take(200)
        .collect();
    let personen = sqlx::query_as::<_, PersonSchluessel>(
        "with wer as (
           select u from unnest($2::uuid[]) as u
            where exists (select 1 from conversation_members cm
                           where cm.conversation_id = $1 and cm.user_id = u)
               or exists (select 1 from messages m
                           where m.conversation_id = $1 and m.sender_id = u)
         )
         select k.user_id, k.ecdsa_public, k.ecdh_public, k.fingerabdruck,
                null::timestamptz as bis, k.signiert_seit
           from e2e_konten k join wer on wer.u = k.user_id
         union all
         select f.user_id, f.ecdsa_public, null, f.fingerabdruck, f.bis, null
           from e2e_konten_frueher f join wer on wer.u = f.user_id
          order by 1, 5 desc nulls first",
    )
    .bind(chat)
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;
    let kandidaten: Vec<(Uuid, String, Option<Uuid>, bool)> = sqlx::query_as(
        "select b.id, b.name, b.created_by, b.conversation_id = $1
           from bots b
          where b.id = any($2)
            and (b.conversation_id = $1
                 or exists (select 1 from messages m
                             where m.conversation_id = $1 and m.bot_id = b.id))",
    )
    .bind(chat)
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;
    let mut liste = Vec::with_capacity(kandidaten.len());
    let mut conn = state.pool.acquire().await?;
    for (bot_id, name, ersteller_id, im_chat) in kandidaten {
        // Bots dieses Chats bekommen ihren Schlüssel notfalls jetzt; von
        // anderswo nur, was schon da ist.
        let ecdsa_public = if im_chat {
            Some(bots::bot_signatur_oeffentlich(&mut conn, bot_id).await?)
        } else {
            sqlx::query_scalar::<_, Option<String>>(
                "select ecdsa_public from e2e_bot_konten where bot_id = $1",
            )
            .bind(bot_id)
            .fetch_optional(&mut *conn)
            .await?
            .flatten()
        };
        if let Some(ecdsa_public) = ecdsa_public {
            liste.push(BotSchluessel {
                bot_id,
                name,
                ersteller_id,
                ecdsa_public,
            });
        }
    }
    Ok(Json(Absender {
        personen,
        bots: liste,
    }))
}
