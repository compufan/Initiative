//! Ämter in Gruppen – die Endpunkte. Was ein Amt gewährt und was nie, steht in
//! `services::aemter`.
//!
//! * **Lesen**: jedes Mitglied (die Abzeichen sieht jeder im Chat).
//! * **Anlegen, ändern, auflösen, vergeben, entziehen**: Admins des Chats.
//! * **Abgeben**: wer das Amt hat, für sich selbst.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::services::aemter::{self, AmtRow, Recht, AEMTER_MAX, EMOJI_MAX, NAME_MAX, VORLAGEN};
use crate::services::conversations::assert_membership;
use crate::services::messages::{ausliefern, nachricht_anlegen};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/conversations/{id}/aemter", get(liste).post(anlegen))
        .route(
            "/conversations/{id}/aemter/{amt}",
            patch(aendern).delete(aufloesen),
        )
        .route(
            "/conversations/{id}/aemter/{amt}/inhaber/{user}",
            put(vergeben).delete(entziehen),
        )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AmtDto {
    #[serde(flatten)]
    amt: AmtRow,
    inhaber: Vec<Uuid>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VorlageDto {
    schluessel: &'static str,
    name: &'static str,
    emoji: &'static str,
    rechte: Vec<&'static str>,
    /// Gibt es das Amt im Chat schon?
    angelegt: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RechtDto {
    schluessel: &'static str,
    bezeichnung: &'static str,
    beschreibung: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AemterDto {
    conversation_id: Uuid,
    /// Admin des Chats: darf Ämter anlegen und vergeben.
    darf_verwalten: bool,
    aemter: Vec<AmtDto>,
    vorlagen: Vec<VorlageDto>,
    rechte: Vec<RechtDto>,
}

/// Mitglied eines Gruppenchats – sonst 403 bzw. 400. Liefert, ob Admin.
async fn gruppe(state: &AppState, chat: Uuid, ich: Uuid) -> AppResult<bool> {
    let mitglied = assert_membership(&state.pool, chat, ich).await?;
    let art: String = sqlx::query_scalar("select type from conversations where id = $1")
        .bind(chat)
        .fetch_one(&state.pool)
        .await?;
    if art != "group" {
        return Err(AppError::bad_request("Ämter gibt es nur in Gruppenchats"));
    }
    Ok(mitglied.role != "member")
}

async fn admin(state: &AppState, chat: Uuid, ich: Uuid) -> AppResult<()> {
    if !gruppe(state, chat, ich).await? {
        return Err(AppError::forbidden("Ämter vergeben nur Admins des Chats"));
    }
    Ok(())
}

async fn laden(state: &AppState, chat: Uuid, ich: Uuid) -> AppResult<AemterDto> {
    let darf_verwalten = gruppe(state, chat, ich).await?;
    let zeilen = sqlx::query_as::<_, AmtRow>(
        "select id, conversation_id, vorlage, name, emoji, rechte from aemter
          where conversation_id = $1 order by vorlage is null, created_at, id",
    )
    .bind(chat)
    .fetch_all(&state.pool)
    .await?;
    let inhaber: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "select amt_id, user_id from amt_inhaber where conversation_id = $1
          order by created_at, user_id",
    )
    .bind(chat)
    .fetch_all(&state.pool)
    .await?;
    let vorlagen = VORLAGEN
        .iter()
        .map(|v| VorlageDto {
            schluessel: v.schluessel,
            name: v.name,
            emoji: v.emoji,
            rechte: vec![v.recht.schluessel()],
            angelegt: zeilen
                .iter()
                .any(|a| a.vorlage.as_deref() == Some(v.schluessel)),
        })
        .collect();
    let aemter = zeilen
        .into_iter()
        .map(|amt| AmtDto {
            inhaber: inhaber
                .iter()
                .filter(|(a, _)| *a == amt.id)
                .map(|(_, u)| *u)
                .collect(),
            amt,
        })
        .collect();
    Ok(AemterDto {
        conversation_id: chat,
        darf_verwalten,
        aemter,
        vorlagen,
        rechte: Recht::ALLE
            .into_iter()
            .map(|r| RechtDto {
                schluessel: r.schluessel(),
                bezeichnung: r.bezeichnung(),
                beschreibung: r.beschreibung(),
            })
            .collect(),
    })
}

async fn liste(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
) -> AppResult<Json<AemterDto>> {
    Ok(Json(laden(&state, chat, user.id()).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Eingabe {
    vorlage: Option<String>,
    name: Option<String>,
    emoji: Option<String>,
    rechte: Option<Vec<String>>,
}

fn name_pruefen(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > NAME_MAX {
        return Err(AppError::bad_request(format!(
            "Der Name braucht 1 bis {NAME_MAX} Zeichen"
        )));
    }
    Ok(name.to_string())
}

fn emoji_pruefen(emoji: &str) -> AppResult<String> {
    let emoji = emoji.trim();
    // Ein Abzeichen, kein Text: kurz und ohne Buchstaben oder Ziffern.
    if emoji.is_empty()
        || emoji.chars().count() > EMOJI_MAX
        || emoji
            .chars()
            .any(|c| c.is_alphanumeric() || c.is_whitespace())
    {
        return Err(AppError::bad_request(
            "Wähle ein Emoji als Zeichen des Amts",
        ));
    }
    Ok(emoji.to_string())
}

/// Ein doppelter Name verletzt den eindeutigen Index – als 409 statt 500.
fn doppelt(fehler: sqlx::Error) -> AppError {
    match &fehler {
        sqlx::Error::Database(db) if db.is_unique_violation() => {
            AppError::conflict("Ein Amt mit diesem Namen gibt es schon")
        }
        _ => fehler.into(),
    }
}

async fn anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Json(e): Json<Eingabe>,
) -> AppResult<(StatusCode, Json<AemterDto>)> {
    let ich = user.id();
    admin(&state, chat, ich).await?;
    let anzahl: i64 = sqlx::query_scalar("select count(*) from aemter where conversation_id = $1")
        .bind(chat)
        .fetch_one(&state.pool)
        .await?;
    if anzahl >= AEMTER_MAX {
        return Err(AppError::conflict(format!(
            "Ein Chat hat höchstens {AEMTER_MAX} Ämter"
        )));
    }
    let (vorlage, name, emoji, rechte) = match e.vorlage.as_deref() {
        Some(schluessel) => {
            let v = aemter::vorlage(schluessel)
                .ok_or_else(|| AppError::bad_request("Unbekannte Vorlage"))?;
            // Die Rechte einer Vorlage stehen fest; Name und Emoji nicht.
            (
                Some(v.schluessel),
                name_pruefen(e.name.as_deref().unwrap_or(v.name))?,
                emoji_pruefen(e.emoji.as_deref().unwrap_or(v.emoji))?,
                vec![v.recht.schluessel().to_string()],
            )
        }
        None => (
            None,
            name_pruefen(e.name.as_deref().unwrap_or(""))?,
            emoji_pruefen(e.emoji.as_deref().unwrap_or(""))?,
            aemter::rechte_pruefen(e.rechte.as_deref().unwrap_or(&[]))?,
        ),
    };
    sqlx::query(
        "insert into aemter (id, conversation_id, vorlage, name, emoji, rechte, created_by)
         values ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Uuid::now_v7())
    .bind(chat)
    .bind(vorlage)
    .bind(&name)
    .bind(&emoji)
    .bind(&rechte)
    .bind(ich)
    .execute(&state.pool)
    .await
    .map_err(|fehler| match &fehler {
        sqlx::Error::Database(db) if db.is_unique_violation() && vorlage.is_some() => {
            AppError::conflict("Dieses Amt gibt es im Chat schon")
        }
        _ => doppelt(fehler),
    })?;
    aemter::melden(&state, chat, &[]).await;
    Ok((StatusCode::CREATED, Json(laden(&state, chat, ich).await?)))
}

async fn aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, amt_id)): Path<(Uuid, Uuid)>,
    Json(e): Json<Eingabe>,
) -> AppResult<Json<AemterDto>> {
    let ich = user.id();
    admin(&state, chat, ich).await?;
    let amt = aemter::amt_laden(&state.pool, chat, amt_id).await?;
    let name = e.name.as_deref().map(name_pruefen).transpose()?;
    let emoji = e.emoji.as_deref().map(emoji_pruefen).transpose()?;
    let rechte = match e.rechte.as_deref() {
        Some(_) if amt.vorlage.is_some() => {
            return Err(AppError::bad_request(
                "Die Rechte einer Vorlage stehen fest – leg dafür ein eigenes Amt an",
            ));
        }
        Some(r) => Some(aemter::rechte_pruefen(r)?),
        None => None,
    };
    let mut tx = state.pool.begin().await?;
    let neu = sqlx::query_as::<_, AmtRow>(
        "update aemter set name = coalesce($3, name), emoji = coalesce($4, emoji),
                rechte = coalesce($5, rechte), updated_at = now()
          where id = $1 and conversation_id = $2
          returning id, conversation_id, vorlage, name, emoji, rechte",
    )
    .bind(amt.id)
    .bind(chat)
    .bind(&name)
    .bind(&emoji)
    .bind(&rechte)
    .fetch_one(&mut *tx)
    .await
    .map_err(doppelt)?;
    // Andere Rechte sind eine Änderung daran, wer was darf – das steht im Chat.
    let zeile = if neu.rechte != amt.rechte {
        Some(
            nachricht_anlegen(
                &mut tx,
                aemter::systemzeile(chat, ich, "amt.rechte", Vec::new(), &neu),
            )
            .await?,
        )
    } else {
        None
    };
    tx.commit().await?;
    if let Some(zeile) = zeile {
        ausliefern(&state, zeile).await?;
    }
    let mut betroffen = amt.rechte.clone();
    betroffen.extend(neu.rechte.iter().cloned());
    aemter::melden(&state, chat, &betroffen).await;
    Ok(Json(laden(&state, chat, ich).await?))
}

async fn aufloesen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, amt_id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let ich = user.id();
    admin(&state, chat, ich).await?;
    let amt = aemter::amt_laden(&state.pool, chat, amt_id).await?;
    let mut tx = state.pool.begin().await?;
    let inhaber: Vec<Uuid> =
        sqlx::query_scalar("select user_id from amt_inhaber where amt_id = $1 order by user_id")
            .bind(amt.id)
            .fetch_all(&mut *tx)
            .await?;
    sqlx::query("delete from aemter where id = $1")
        .bind(amt.id)
        .execute(&mut *tx)
        .await?;
    // Nur wenn jemand das Amt hatte, ändert sich, wer was darf.
    let zeile = if inhaber.is_empty() {
        None
    } else {
        Some(
            nachricht_anlegen(
                &mut tx,
                aemter::systemzeile(chat, ich, "amt.aufgeloest", inhaber, &amt),
            )
            .await?,
        )
    };
    tx.commit().await?;
    if let Some(zeile) = zeile {
        ausliefern(&state, zeile).await?;
    }
    aemter::melden(&state, chat, &amt.rechte).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn vergeben(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, amt_id, person)): Path<(Uuid, Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let ich = user.id();
    admin(&state, chat, ich).await?;
    let amt = aemter::amt_laden(&state.pool, chat, amt_id).await?;
    aemter::vergeben(&state, &amt, person, ich).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn entziehen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, amt_id, person)): Path<(Uuid, Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let ich = user.id();
    // Abgeben darf jeder für sich selbst; entziehen nur Admins.
    if person == ich {
        gruppe(&state, chat, ich).await?;
    } else {
        admin(&state, chat, ich).await?;
    }
    let amt = aemter::amt_laden(&state.pool, chat, amt_id).await?;
    aemter::entziehen(&state, &amt, person, ich).await?;
    Ok(StatusCode::NO_CONTENT)
}
