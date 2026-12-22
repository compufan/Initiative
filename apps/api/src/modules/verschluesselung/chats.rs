//! Verschlüsselte Chats: einschalten, abschalten, Epochen, Schlüssel verteilen.
//!
//! Wer darf was:
//!  * Einschalten und Abschalten: in Gruppen Admins, im Einzelchat beide.
//!    Abschalten nur mit ausdrücklicher Bestätigung; es gilt nur für neue
//!    Nachrichten.
//!  * Neue Epoche: jedes Mitglied mit Schlüsseln. Sie muss für ALLE Mitglieder
//!    mit Schlüsseln verpackt sein – sonst hätte jemand im Chat einen
//!    Schlüssel, den ein anderer nicht hat.
//!  * Nachreichen: nur, was der Server als `fehlend` meldet – also nur
//!    Epochen, die der Empfänger nach `sieht_ab` sehen darf.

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
use crate::services::conversations::{assert_membership, require_conversation};
use crate::services::messages::{ausliefern, nachricht_anlegen, NewMessage};
use crate::services::verschluesselung::bots;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/conversations/{id}/e2e", get(lesen).put(schalten))
        .route("/conversations/{id}/e2e/epochen", post(epoche_anlegen))
        .route("/conversations/{id}/e2e/schluessel", post(nachreichen))
        .route("/e2e/chat-schluessel", get(alle_eigenen))
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VerpackterSchluessel {
    user_id: Uuid,
    epoche: i32,
    verpackt: String,
    von_user_id: Uuid,
    signatur: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Fehlend {
    user_id: Uuid,
    epoche: i32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatE2e {
    an: bool,
    seit: Option<DateTime<Utc>>,
    epoche: i32,
    neu_noetig: bool,
    schluessel: Vec<VerpackterSchluessel>,
    fehlend: Vec<Fehlend>,
    mitglieder: Vec<KontoDto>,
    ohne_schluessel: Vec<Uuid>,
    bots: Vec<BotDto>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct BotDto {
    id: Uuid,
    name: String,
    ersteller_id: Option<Uuid>,
    /// Öffentlicher Schlüssel des Bots (SPKI, base64url).
    ecdh_public: String,
}

/// Welche (Mitglied, Epoche) noch kein Päckchen haben, obwohl das Mitglied
/// die Epoche sehen darf: Sie beginnt nach seinem `sieht_ab`, oder sie
/// enthält eine verschlüsselte Nachricht ab `sieht_ab`.
const FEHLEND: &str = "
    select cm.user_id, e.epoche
      from conversation_members cm
      join e2e_konten k on k.user_id = cm.user_id
      join e2e_epochen e on e.conversation_id = cm.conversation_id
      left join e2e_epochen n
        on n.conversation_id = e.conversation_id and n.epoche = e.epoche + 1
     where cm.conversation_id = $1
       and not exists (select 1 from e2e_chat_schluessel s
                        where s.conversation_id = e.conversation_id
                          and s.epoche = e.epoche and s.user_id = cm.user_id)
       and (cm.sieht_ab is null
            or e.beginn >= cm.sieht_ab
            or exists (select 1 from messages m
                        where m.conversation_id = e.conversation_id
                          and m.created_at >= cm.sieht_ab
                          and m.created_at >= e.beginn
                          and (n.beginn is null or m.created_at < n.beginn)
                          and m.metadata ? 'e2e'))
     order by e.epoche desc, cm.user_id
     limit 500";

pub async fn fehlend(pool: &sqlx::PgPool, chat: Uuid) -> AppResult<Vec<Fehlend>> {
    Ok(sqlx::query_as::<_, Fehlend>(FEHLEND)
        .bind(chat)
        .fetch_all(pool)
        .await?)
}

async fn stand_laden(state: &AppState, chat: Uuid, ich: Uuid) -> AppResult<ChatE2e> {
    let zeile = sqlx::query_as::<_, (bool, DateTime<Utc>, i32, bool)>(
        "select an, seit, epoche, neu_noetig from e2e_chats where conversation_id = $1",
    )
    .bind(chat)
    .fetch_optional(&state.pool)
    .await?;
    let schluessel = sqlx::query_as::<_, VerpackterSchluessel>(
        "select user_id, epoche, verpackt, von_user_id, signatur
           from e2e_chat_schluessel
          where conversation_id = $1 and user_id = $2
          order by epoche",
    )
    .bind(chat)
    .bind(ich)
    .fetch_all(&state.pool)
    .await?;
    let mitglieder = sqlx::query_as::<_, KontoDto>(
        "select k.user_id, k.ecdh_public, k.ecdsa_public, k.fingerabdruck, k.geaendert_at
           from conversation_members cm
           join e2e_konten k on k.user_id = cm.user_id
          where cm.conversation_id = $1
          order by k.user_id",
    )
    .bind(chat)
    .fetch_all(&state.pool)
    .await?;
    let ohne_schluessel: Vec<Uuid> = sqlx::query_scalar(
        "select cm.user_id from conversation_members cm
          where cm.conversation_id = $1
            and not exists (select 1 from e2e_konten k where k.user_id = cm.user_id)",
    )
    .bind(chat)
    .fetch_all(&state.pool)
    .await?;
    let bots = crate::services::verschluesselung::bots_im_chat(&state.pool, chat).await?;
    // Jeder aktive Bot hat ein Schlüsselpaar (Stufe 5) – die Geräte
    // verpacken neue Epochenschlüssel auch für ihn.
    let mut bot_schluessel = Vec::with_capacity(bots.len());
    {
        let mut conn = state.pool.acquire().await?;
        for (id, _, _) in &bots {
            bot_schluessel.push(bots::bot_oeffentlich(&mut conn, *id).await?);
        }
    }
    let fehlend = if zeile.is_some() {
        fehlend(&state.pool, chat).await?
    } else {
        Vec::new()
    };
    let (an, seit, epoche, neu_noetig) = match zeile {
        Some((an, seit, epoche, neu)) => (an, Some(seit), epoche, neu),
        None => (false, None, 0, false),
    };
    Ok(ChatE2e {
        an,
        seit,
        epoche,
        neu_noetig,
        schluessel,
        fehlend,
        mitglieder,
        ohne_schluessel,
        bots: bots
            .into_iter()
            .zip(bot_schluessel)
            .map(|((id, name, ersteller_id), ecdh_public)| BotDto {
                id,
                name,
                ersteller_id,
                ecdh_public,
            })
            .collect(),
    })
}

async fn lesen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<ChatE2e>> {
    assert_membership(&state.pool, id, user.id()).await?;
    Ok(Json(stand_laden(&state, id, user.id()).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NeueSchluessel {
    user_id: Uuid,
    verpackt: String,
    signatur: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NeueEpoche {
    epoche: i32,
    schluessel: Vec<NeueSchluessel>,
    /// Päckchen für die aktiven Bots des Chats (Stufe 5).
    #[serde(default)]
    bots: Vec<NeuerBotSchluessel>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NeuerBotSchluessel {
    bot_id: Uuid,
    verpackt: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Schalten {
    an: bool,
    epoche: Option<NeueEpoche>,
    #[serde(default)]
    bestaetigt: bool,
}

fn konflikt(code: &'static str, text: &str) -> AppError {
    AppError::Api {
        status: StatusCode::CONFLICT,
        code,
        message: text.to_string(),
        details: None,
    }
}

/// Die Päckchen einer neuen Epoche prüfen und ablegen (in der Transaktion).
async fn epoche_ablegen(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    chat: Uuid,
    ich: Uuid,
    epoche: &NeueEpoche,
) -> AppResult<()> {
    // Wer im Chat Schlüssel hat, muss ein Päckchen bekommen – genau einmal.
    let soll: BTreeSet<Uuid> = sqlx::query_scalar(
        "select cm.user_id from conversation_members cm
           join e2e_konten k on k.user_id = cm.user_id
          where cm.conversation_id = $1",
    )
    .bind(chat)
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    let ist: BTreeSet<Uuid> = epoche.schluessel.iter().map(|s| s.user_id).collect();
    if ist.len() != epoche.schluessel.len() || ist != soll || !soll.contains(&ich) {
        return Err(konflikt(
            "e2e_mitglieder",
            "Die Mitglieder haben sich geändert – bitte neu laden",
        ));
    }
    for s in &epoche.schluessel {
        blob_pruefen("verpackt", &s.verpackt)?;
        blob_pruefen("signatur", &s.signatur)?;
    }
    // Ebenso jeder aktive Bot – sonst läse er nicht mit, obwohl der Chat es
    // anzeigt (oder läse weiter, obwohl er entfernt ist).
    let bots_soll: BTreeSet<Uuid> =
        sqlx::query_scalar("select id from bots where conversation_id = $1 and aktiv")
            .bind(chat)
            .fetch_all(&mut **tx)
            .await?
            .into_iter()
            .collect();
    let bots_ist: BTreeSet<Uuid> = epoche.bots.iter().map(|b| b.bot_id).collect();
    if bots_ist.len() != epoche.bots.len() || bots_ist != bots_soll {
        return Err(konflikt(
            "e2e_mitglieder",
            "Die Bots des Chats haben sich geändert – bitte neu laden",
        ));
    }
    for b in &epoche.bots {
        blob_pruefen("verpackt", &b.verpackt)?;
    }
    sqlx::query(
        "insert into e2e_epochen (conversation_id, epoche, von_user_id) values ($1, $2, $3)",
    )
    .bind(chat)
    .bind(epoche.epoche)
    .bind(ich)
    .execute(&mut **tx)
    .await?;
    for s in &epoche.schluessel {
        sqlx::query(
            "insert into e2e_chat_schluessel
               (conversation_id, epoche, user_id, verpackt, von_user_id, signatur)
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(chat)
        .bind(epoche.epoche)
        .bind(s.user_id)
        .bind(&s.verpackt)
        .bind(ich)
        .bind(&s.signatur)
        .execute(&mut **tx)
        .await?;
    }
    for b in &epoche.bots {
        sqlx::query(
            "insert into e2e_bot_chat_schluessel (conversation_id, epoche, bot_id, verpackt, von_user_id)
             values ($1, $2, $3, $4, $5)",
        )
        .bind(chat)
        .bind(epoche.epoche)
        .bind(b.bot_id)
        .bind(&b.verpackt)
        .bind(ich)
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
) -> AppResult<Json<ChatE2e>> {
    let mitglied = assert_membership(&state.pool, id, user.id()).await?;
    let chat = require_conversation(&state.pool, id).await?;
    if chat.r#type == "group" && mitglied.role == "member" {
        return Err(AppError::forbidden(
            "Nur Admins können die Verschlüsselung umschalten",
        ));
    }
    let mut tx = state.pool.begin().await?;
    let stand = sqlx::query_as::<_, (bool, i32)>(
        "select an, epoche from e2e_chats where conversation_id = $1 for update",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let art = if eingabe.an {
        if stand.is_some_and(|(an, _)| an) {
            return Err(AppError::conflict("Der Chat ist schon verschlüsselt"));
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
            "insert into e2e_chats (conversation_id, an, epoche, neu_noetig, geaendert_von)
             values ($1, true, $2, false, $3)
             on conflict (conversation_id) do update
                set an = true, seit = now(), aus_seit = null, epoche = excluded.epoche,
                    neu_noetig = false, geaendert_von = excluded.geaendert_von",
        )
        .bind(id)
        .bind(naechste)
        .bind(user.id())
        .execute(&mut *tx)
        .await?;
        "e2e_an"
    } else {
        if !eingabe.bestaetigt {
            return Err(AppError::bad_request(
                "Abschalten muss ausdrücklich bestätigt werden",
            ));
        }
        if !stand.is_some_and(|(an, _)| an) {
            return Err(AppError::conflict("Der Chat ist nicht verschlüsselt"));
        }
        sqlx::query(
            "update e2e_chats set an = false, aus_seit = now(), geaendert_von = $2
              where conversation_id = $1",
        )
        .bind(id)
        .bind(user.id())
        .execute(&mut *tx)
        .await?;
        "e2e_aus"
    };
    let angelegt =
        nachricht_anlegen(&mut tx, NewMessage::system(id, user.id(), art, Vec::new())).await?;
    tx.commit().await?;
    ausliefern(&state, angelegt).await?;
    Ok(Json(stand_laden(&state, id, user.id()).await?))
}

async fn epoche_anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<NeueEpoche>,
) -> AppResult<Json<ChatE2e>> {
    assert_membership(&state.pool, id, user.id()).await?;
    let mut tx = state.pool.begin().await?;
    let stand = sqlx::query_as::<_, (bool, i32)>(
        "select an, epoche from e2e_chats where conversation_id = $1 for update",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((true, aktuell)) = stand else {
        return Err(konflikt("e2e_aus", "Der Chat ist nicht verschlüsselt"));
    };
    if eingabe.epoche != aktuell + 1 {
        return Err(konflikt(
            "e2e_epoche",
            "Ein anderes Gerät war schneller – bitte neu laden",
        ));
    }
    epoche_ablegen(&mut tx, id, user.id(), &eingabe).await?;
    sqlx::query("update e2e_chats set epoche = $2, neu_noetig = false where conversation_id = $1")
        .bind(id)
        .bind(eingabe.epoche)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(stand_laden(&state, id, user.id()).await?))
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

/// Päckchen für Mitglieder nachreichen, denen eine Epoche fehlt (neues
/// Konto, freigegebener Verlauf). Nur, was `fehlend` nennt – ein Mitglied
/// kann so niemandem Schlüssel zu Epochen zuspielen, die er nicht sehen darf.
async fn nachreichen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<Nachreichen>,
) -> AppResult<StatusCode> {
    assert_membership(&state.pool, id, user.id()).await?;
    if eingabe.schluessel.len() > 500 {
        return Err(AppError::bad_request("Zu viele Schlüssel auf einmal"));
    }
    // Nur wer die Epoche selbst hat, kann sie weitergeben.
    let eigene: BTreeSet<i32> = sqlx::query_scalar(
        "select epoche from e2e_chat_schluessel where conversation_id = $1 and user_id = $2",
    )
    .bind(id)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .collect();
    let offen: BTreeSet<(Uuid, i32)> = fehlend(&state.pool, id)
        .await?
        .into_iter()
        .map(|f| (f.user_id, f.epoche))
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
            "insert into e2e_chat_schluessel
               (conversation_id, epoche, user_id, verpackt, von_user_id, signatur)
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

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct EigenerSchluessel {
    conversation_id: Uuid,
    epoche: i32,
    verpackt: String,
    von_user_id: Uuid,
    signatur: String,
    /// Signaturschlüssel des Verteilers – zum Prüfen auf dem Gerät.
    von_ecdsa_public: Option<String>,
}

/// Alle eigenen Chat-Schlüssel aus Chats, in denen man (noch) Mitglied ist –
/// für die Suche über alle verschlüsselten Chats.
async fn alle_eigenen(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Vec<EigenerSchluessel>>> {
    Ok(Json(
        sqlx::query_as::<_, EigenerSchluessel>(
            "select s.conversation_id, s.epoche, s.verpackt, s.von_user_id, s.signatur,
                    k.ecdsa_public as von_ecdsa_public
               from e2e_chat_schluessel s
               join conversation_members cm
                 on cm.conversation_id = s.conversation_id and cm.user_id = s.user_id
               left join e2e_konten k on k.user_id = s.von_user_id
              where s.user_id = $1
              order by s.conversation_id, s.epoche
              limit 5000",
        )
        .bind(user.id())
        .fetch_all(&state.pool)
        .await?,
    ))
}
