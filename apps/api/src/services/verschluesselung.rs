//! Ende-zu-Ende-Verschlüsselung: was der Server prüft und verwaltet.
//!
//! Der Server rechnet hier nie mit geheimen Schlüsseln. Er prüft Formate
//! (gültige P-256-Schlüssel, Größen), wer welchen verpackten Schlüssel
//! ablegen und abholen darf, und wann ein Chat einen neuen Schlüssel braucht.

use axum::http::StatusCode;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::pkcs8::DecodePublicKey;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::error::{AppError, AppResult};

pub mod bots;
pub mod dateien;

/// Ein öffentlicher P-256-Schlüssel als SPKI (base64url) – sonst Fehler.
pub fn spki_pruefen(text: &str) -> AppResult<Vec<u8>> {
    let falsch = || AppError::bad_request("ungültiger öffentlicher Schlüssel");
    if text.len() > 512 {
        return Err(falsch());
    }
    let der = URL_SAFE_NO_PAD.decode(text).map_err(|_| falsch())?;
    p256::PublicKey::from_public_key_der(&der).map_err(|_| falsch())?;
    Ok(der)
}

/// SHA-256 über beide SPKI, hex – derselbe Wert wie `fingerabdruck()` im Browser.
pub fn fingerabdruck(ecdh: &str, ecdsa: &str) -> AppResult<String> {
    let mut h = Sha256::new();
    h.update(spki_pruefen(ecdh)?);
    h.update(spki_pruefen(ecdsa)?);
    Ok(hex::encode(h.finalize()))
}

/// Jemand hat neue Kontoschlüssel: Seine alten verpackten Chat-Schlüssel
/// passen nicht mehr. Die anderen verpacken neu (`fehlend`).
pub async fn schluessel_gewechselt(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
) -> AppResult<()> {
    sqlx::query("delete from e2e_chat_schluessel where user_id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    // Ebenso Sammlungs- und Dateipäckchen (Stufe 3) – die anderen reichen nach.
    sqlx::query("delete from e2e_sammlung_schluessel where user_id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query("delete from e2e_datei_schluessel where user_id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Stand der Verschlüsselung eines Chats.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ChatStand {
    pub an: bool,
    pub epoche: i32,
    pub neu_noetig: bool,
}

pub async fn chat_stand<'e, E>(db: E, chat: Uuid) -> AppResult<Option<ChatStand>>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    Ok(sqlx::query_as::<_, ChatStand>(
        "select an, epoche, neu_noetig from e2e_chats where conversation_id = $1",
    )
    .bind(chat)
    .fetch_optional(db)
    .await?)
}

/// Ist dieser Chat gerade Ende-zu-Ende-verschlüsselt?
pub async fn chat_verschluesselt(pool: &PgPool, chat: Uuid) -> AppResult<bool> {
    Ok(chat_stand(pool, chat).await?.is_some_and(|s| s.an))
}

/// Höchstlänge des Geheimtextes einer Nachricht (base64url): Text bis 8000
/// Zeichen, Link-Vorschau, Dateischlüssel und -angaben passen bequem hinein.
pub const GEHEIMTEXT_MAX: usize = 96 * 1024;

pub(crate) fn konflikt(code: &'static str, text: &str) -> AppError {
    AppError::Api {
        status: StatusCode::CONFLICT,
        code,
        message: text.to_string(),
        details: None,
    }
}

/// Der verschlüsselte Teil einer Nachricht: `{ "e": Epoche, "c": Geheimtext }`.
///
/// Er wird vor der allgemeinen Prüfung der Zusatzangaben herausgenommen –
/// deren Größengrenze gilt dem Klartext daneben, nicht dem Geheimtext.
pub fn e2e_herausnehmen(metadata: &mut Value) -> AppResult<Option<Value>> {
    let Some(e2e) = metadata.as_object_mut().and_then(|m| m.remove("e2e")) else {
        return Ok(None);
    };
    e2e_pruefen(&e2e)?;
    Ok(Some(e2e))
}

pub fn e2e_pruefen(e2e: &Value) -> AppResult<()> {
    let falsch = || AppError::bad_request("ungültiger verschlüsselter Inhalt");
    let felder = e2e.as_object().ok_or_else(falsch)?;
    if felder.keys().any(|k| k != "e" && k != "c") {
        return Err(falsch());
    }
    let epoche = felder.get("e").and_then(Value::as_i64).ok_or_else(falsch)?;
    let c = felder.get("c").and_then(Value::as_str).ok_or_else(falsch)?;
    if epoche < 1
        || c.is_empty()
        || c.len() > GEHEIMTEXT_MAX
        || !c
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(falsch());
    }
    Ok(())
}

/**
 * Passt eine neue Nachricht zum Stand des Chats?
 *
 *  * Verschlüsselter Chat: Text und Bildunterschrift nur verschlüsselt, und
 *    nur in der aktuellen Epoche – ist eine neue nötig (jemand kam oder
 *    ging), muss das sendende Gerät sie zuerst anlegen (`409 e2e_epoche`).
 *  * Unverschlüsselter Chat: kein Geheimtext (`409 e2e_aus`) – das Gerät
 *    schickt die Nachricht dann im Klartext neu.
 *
 * Gibt die Zusatzangaben samt `e2e` zurück.
 */
pub async fn senden_pruefen(
    pool: &PgPool,
    chat: Uuid,
    body: Option<&str>,
    anhaenge: &[Uuid],
    metadata: &mut Value,
    e2e: Option<Value>,
) -> AppResult<()> {
    let stand = chat_stand(pool, chat).await?.filter(|s| s.an);
    if stand.is_some() && !anhaenge.is_empty() {
        // Nur undurchsichtige Dateien: kein erkennbarer Typ, keine Vorschau.
        // Was sie wirklich sind, steht im Geheimtext der Nachricht.
        let klar: i64 = sqlx::query_scalar(
            "select count(*) from attachments
              where id = any($1)
                and (mime <> 'application/octet-stream' or preview_data_url is not null
                     or width is not null or duration_ms is not null)",
        )
        .bind(anhaenge)
        .fetch_one(pool)
        .await?;
        if klar > 0 || e2e.is_none() {
            return Err(konflikt(
                "e2e_anhang",
                "In verschlüsselten Chats gehen Dateien nur verschlüsselt",
            ));
        }
    }
    match (stand, e2e) {
        (Some(stand), Some(e2e)) => {
            if body.is_some() {
                return Err(AppError::bad_request(
                    "Verschlüsselte Nachrichten tragen keinen Klartext",
                ));
            }
            if e2e["e"].as_i64() != Some(i64::from(stand.epoche)) || stand.neu_noetig {
                return Err(konflikt(
                    "e2e_epoche",
                    "Der Chat braucht einen neuen Schlüssel",
                ));
            }
            metadata["e2e"] = e2e;
        }
        (Some(_), None) => {
            if body.is_some() {
                return Err(konflikt(
                    "e2e_an",
                    "Dieser Chat ist Ende-zu-Ende-verschlüsselt",
                ));
            }
        }
        (None, Some(_)) => {
            return Err(konflikt(
                "e2e_aus",
                "Dieser Chat ist nicht (mehr) verschlüsselt",
            ));
        }
        (None, None) => {}
    }
    Ok(())
}

/// Text der Mitteilung für eine verschlüsselte Nachricht: der Geheimtext
/// selbst, den der Service Worker mit dem Chat-Schlüssel des Geräts öffnet.
/// Zu lang für eine Mitteilung (gut 3 KB) → nur „Neue Nachricht“.
pub fn push_vorschau(metadata: &Value, sender: Option<Uuid>) -> Option<String> {
    let e2e = metadata.get("e2e")?;
    let epoche = e2e.get("e")?.as_i64()?;
    let c = e2e.get("c")?.as_str()?;
    let sender = sender.map(|s| s.to_string()).unwrap_or_default();
    let text = format!("e2e1:{epoche}:{sender}:{c}");
    Some(if text.len() <= 3000 {
        text
    } else {
        "🔒 Neue Nachricht".to_string()
    })
}

/// Die aktiven Bots eines Chats: (Kennung, Name, Ersteller).
pub async fn bots_im_chat(
    pool: &PgPool,
    chat: Uuid,
) -> AppResult<Vec<(Uuid, String, Option<Uuid>)>> {
    Ok(sqlx::query_as(
        "select id, name, created_by from bots
          where conversation_id = $1 and aktiv
          order by created_at",
    )
    .bind(chat)
    .fetch_all(pool)
    .await?)
}

/// Blinder Suchindex einer verschlüsselten Nachricht (Stufe 4): je Such-Token
/// ein HMAC (32 Hex-Zeichen), den nur Geräte mit dem Chat-Schlüssel rechnen
/// können. Ersetzt den bisherigen Index der Nachricht.
pub async fn suchindex_setzen(
    tx: &mut Transaction<'_, Postgres>,
    message_id: Uuid,
    token: &[String],
) -> AppResult<()> {
    suchindex_pruefen(token)?;
    sqlx::query("delete from e2e_suchindex where message_id = $1")
        .bind(message_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "insert into e2e_suchindex (message_id, token)
         select $1, t from unnest($2::text[]) as t
         on conflict do nothing",
    )
    .bind(message_id)
    .bind(token)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Höchstens so viele Token je Nachricht (der Anfang eines sehr langen Textes).
pub const SUCHINDEX_MAX: usize = 5000;

pub fn ist_blind_token(t: &str) -> bool {
    t.len() == 32 && t.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn suchindex_pruefen(token: &[String]) -> AppResult<()> {
    if token.len() > SUCHINDEX_MAX || !token.iter().all(|t| ist_blind_token(t)) {
        return Err(AppError::bad_request("ungültiger Suchindex"));
    }
    Ok(())
}

/// Nach dem Senden: den Index einer verschlüsselten Nachricht ablegen.
/// Nur für eigene, verschlüsselte Nachrichten – Klartext indexiert der
/// Server selbst.
pub async fn suchindex_nach_senden(
    pool: &PgPool,
    message: &crate::dto::MessageDto,
    token: &[String],
) -> AppResult<()> {
    if message.metadata.get("e2e").is_none() || token.is_empty() {
        return Ok(());
    }
    // Hat ein Wortfilter-Bot den Text umgeschrieben, steht schon der Index
    // des neuen Texts da (`bots::wortfilter_verschluesselt`).
    if message.metadata.get("botFilter").is_some() {
        return Ok(());
    }
    let mut tx = pool.begin().await?;
    suchindex_setzen(&mut tx, message.id, token).await?;
    tx.commit().await?;
    Ok(())
}

/// Verschlüsseltes lässt sich nicht vom Server weiterleiten – er kann es
/// weder lesen noch für den Ziel-Chat neu verschlüsseln. Das Gerät schickt
/// stattdessen eine neue Nachricht. Ebenso in einen verschlüsselten Chat.
pub async fn weiterleiten_pruefen(
    pool: &PgPool,
    original: &crate::db::MessageRow,
    ziele: &[Uuid],
) -> AppResult<()> {
    let inhalt = original.body.is_some() || original.metadata.get("e2e").is_some();
    let mut ziel_verschluesselt = false;
    for ziel in ziele {
        ziel_verschluesselt |= chat_verschluesselt(pool, *ziel).await?;
    }
    if original.metadata.get("e2e").is_some() || (ziel_verschluesselt && inhalt) {
        return Err(konflikt(
            "e2e_weiterleiten",
            "Verschlüsseltes leitet dein Gerät selbst weiter",
        ));
    }
    Ok(())
}
