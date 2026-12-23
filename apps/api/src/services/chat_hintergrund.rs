//! Der Hintergrund eines Chats – für alle im Chat gleich (Migration 0111).
//!
//! Drei Zustände: **Standard** (das Hintergrundbild der Verwaltung, also
//! nichts am Chat), eine **Vorlage** aus `HINTERGRUENDE` oder ein **eigenes
//! Bild**. Ändern darf ihn, wer die Gruppeninfo ändern darf; im Direktchat
//! beide. Wer nur Admin der Instanz ist, aber nicht im Chat, darf nichts –
//! die Mitgliedschaft prüft der Aufrufer vorher.
//!
//! Das eigene Bild ist ein gewöhnlicher Anhang. Den alten räumt beim
//! Ersetzen der Auslöser `chat_hintergrund_aufraeumen` weg – und nur, wenn
//! ihn nichts anderes mehr braucht. Hier wird nur entschieden, was gilt.

use serde::Deserialize;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::conversations::HINTERGRUENDE;
use crate::db::{ConversationMemberRow, ConversationRow};
use crate::dto::GruppenEinstellungen;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Höchstens so stark abgedunkelt – darüber wäre vom Bild nichts mehr übrig.
pub const ABDUNKELN_MAX: i16 = 80;

/// Bildarten, die jeder Browser als Hintergrund zeichnet. Kein SVG: Das wäre
/// ein Dokument, kein Bild.
const BILD_MIME: &[&str] = &["image/jpeg", "image/png", "image/webp"];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BildEingabe {
    pub anhang_id: Uuid,
    #[serde(default)]
    pub abdunkeln: i16,
}

/// Was die Anfrage will.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Wunsch {
    Standard,
    Vorlage(String),
    Bild { anhang: Uuid, abdunkeln: i16 },
}

/**
 * Aus den beiden Feldern der Anfrage einen Wunsch machen.
 *
 * `hintergrund` ist das alte Feld (nur Vorlagen) und bleibt, damit ein Gerät
 * mit einer älteren Fassung der App weiter wählen kann – es gilt jetzt nur
 * eben für alle. `null` in einem der beiden heisst „Standard“.
 */
pub fn wunsch_aus(
    vorlage: Option<Option<String>>,
    bild: Option<Option<BildEingabe>>,
) -> AppResult<Option<Wunsch>> {
    let wunsch = match (vorlage, bild) {
        (None, None) => return Ok(None),
        (Some(Some(_)), Some(Some(_))) => {
            return Err(AppError::bad_request(
                "Entweder eine Vorlage oder ein eigenes Bild – nicht beides",
            ))
        }
        (_, Some(Some(bild))) => {
            if !(0..=ABDUNKELN_MAX).contains(&bild.abdunkeln) {
                return Err(AppError::bad_request(format!(
                    "Abdunkeln geht von 0 bis {ABDUNKELN_MAX} Prozent"
                )));
            }
            Wunsch::Bild {
                anhang: bild.anhang_id,
                abdunkeln: bild.abdunkeln,
            }
        }
        (Some(Some(vorlage)), _) => {
            if !HINTERGRUENDE.contains(&vorlage.as_str()) {
                return Err(AppError::bad_request("Unbekannter Hintergrund"));
            }
            Wunsch::Vorlage(vorlage)
        }
        _ => Wunsch::Standard,
    };
    Ok(Some(wunsch))
}

/// Darf diese Person den Hintergrund ändern? Dieselbe Regel wie für Name,
/// Bild und Beschreibung einer Gruppe; im Direktchat beide.
pub fn darf_aendern(chat: &ConversationRow, mitgliedschaft: &ConversationMemberRow) -> bool {
    chat.r#type != "group"
        || mitgliedschaft.role != "member"
        || !GruppenEinstellungen::aus(&chat.settings).nur_admins_info
}

/// Prüft Recht und Verschlüsselung, bevor die Transaktion beginnt.
pub async fn pruefen(
    state: &AppState,
    chat: &ConversationRow,
    mitgliedschaft: &ConversationMemberRow,
    wunsch: &Wunsch,
) -> AppResult<()> {
    if !darf_aendern(chat, mitgliedschaft) {
        return Err(AppError::forbidden(
            "In dieser Gruppe dürfen nur Admins den Hintergrund ändern",
        ));
    }
    if let Wunsch::Bild { anhang, .. } = wunsch {
        let bisher: Option<Uuid> =
            sqlx::query_scalar("select hintergrund_anhang from conversations where id = $1")
                .bind(chat.id)
                .fetch_one(&state.pool)
                .await?;
        // Dasselbe Bild, nur anders abgedunkelt: nichts Neues beim Server.
        if bisher != Some(*anhang)
            && super::verschluesselung::chat_verschluesselt(&state.pool, chat.id).await?
        {
            return Err(super::verschluesselung::konflikt(
                "e2e_an",
                "In einem Ende-zu-Ende-verschlüsselten Chat geht als Hintergrund nur eine \
                 Vorlage – ein eigenes Bild läge sonst lesbar beim Server.",
            ));
        }
    }
    Ok(())
}

/**
 * Den Wunsch eintragen. Gibt die Art der Systemzeile zurück – oder `None`,
 * wenn sich nichts geändert hat.
 *
 * Das Bild wird hier unter der Sperre geprüft, nicht vorher: Sonst könnte es
 * zwischen Prüfen und Eintragen gelöscht oder an eine Nachricht gebunden
 * werden.
 */
pub async fn setzen(
    tx: &mut Transaction<'_, Postgres>,
    chat: Uuid,
    wer: Uuid,
    wunsch: &Wunsch,
) -> AppResult<Option<&'static str>> {
    let (vorlage_alt, bild_alt, abdunkeln_alt): (Option<String>, Option<Uuid>, i16) =
        sqlx::query_as(
            "select hintergrund, hintergrund_anhang, hintergrund_abdunkeln
               from conversations where id = $1 for update",
        )
        .bind(chat)
        .fetch_one(&mut **tx)
        .await?;
    let (vorlage, bild, abdunkeln) = match wunsch {
        Wunsch::Standard => (None, None, 0),
        Wunsch::Vorlage(name) => (Some(name.clone()), None, 0),
        Wunsch::Bild { anhang, abdunkeln } => (None, Some(*anhang), *abdunkeln),
    };
    if (vorlage.as_deref(), bild, abdunkeln) == (vorlage_alt.as_deref(), bild_alt, abdunkeln_alt) {
        return Ok(None);
    }
    if let Some(anhang) = bild.filter(|neu| Some(*neu) != bild_alt) {
        bild_pruefen(tx, anhang, wer).await?;
    }
    sqlx::query(
        "update conversations
            set hintergrund = $2, hintergrund_anhang = $3, hintergrund_abdunkeln = $4,
                updated_at = now()
          where id = $1",
    )
    .bind(chat)
    .bind(&vorlage)
    .bind(bild)
    .bind(abdunkeln)
    .execute(&mut **tx)
    .await?;
    Ok(Some(if *wunsch == Wunsch::Standard {
        "conversation.hintergrund.standard"
    } else {
        "conversation.hintergrund"
    }))
}

#[derive(sqlx::FromRow)]
struct BildZeile {
    besitzer_id: Option<Uuid>,
    kind: String,
    mime: String,
    status: String,
    message_id: Option<Uuid>,
}

/**
 * Taugt dieser Anhang als Hintergrund?
 *
 * Nur ein **eigenes** Bild: Der Chat zeigt es allen Mitgliedern, und ein
 * fremdes Bild dorthin zu holen, wäre eine Weitergabe, über die der Besitzer
 * nicht entschieden hat. Und nur eines, das an **keiner Nachricht** hängt –
 * ein einmal ansehbares Foto bliebe sonst nicht einmal, und eines aus einem
 * anderen Chat käme auf einem Umweg zu Leuten, die es dort nicht sehen.
 */
async fn bild_pruefen(
    tx: &mut Transaction<'_, Postgres>,
    anhang: Uuid,
    wer: Uuid,
) -> AppResult<()> {
    let Some(zeile) = sqlx::query_as::<_, BildZeile>(
        "select besitzer_id, kind, mime, status, message_id
           from attachments where id = $1 for share",
    )
    .bind(anhang)
    .fetch_optional(&mut **tx)
    .await?
    else {
        return Err(AppError::not_found("Bild nicht gefunden"));
    };
    let BildZeile {
        besitzer_id: besitzer,
        kind: art,
        mime,
        status,
        message_id: nachricht,
    } = zeile;
    if besitzer != Some(wer) {
        return Err(AppError::forbidden(
            "Als Hintergrund geht nur ein eigenes Bild",
        ));
    }
    let mime = mime.split(';').next().unwrap_or("").trim().to_lowercase();
    if art != "image" || !BILD_MIME.contains(&mime.as_str()) {
        return Err(AppError::unsupported_media(
            "Als Hintergrund geht nur ein Foto (JPEG, PNG oder WebP)",
        ));
    }
    if status != "ready" {
        return Err(AppError::conflict(
            "Das Bild ist noch nicht ganz hochgeladen",
        ));
    }
    if nachricht.is_some() {
        return Err(AppError::bad_request(
            "Dieses Bild hängt an einer Nachricht – bitte als neues Bild hochladen",
        ));
    }
    // Ein Hintergrund wird bei jedem Öffnen des Chats gezeigt: nicht als
    // Erstes in die ferne Ablage (Migration 0018).
    sqlx::query("update attachments set prioritaet = 'hoch' where id = $1")
        .bind(anhang)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bild(abdunkeln: i16) -> Option<Option<BildEingabe>> {
        Some(Some(BildEingabe {
            anhang_id: Uuid::nil(),
            abdunkeln,
        }))
    }

    #[test]
    fn felder_zu_wunsch() {
        assert_eq!(wunsch_aus(None, None).unwrap(), None);
        assert_eq!(
            wunsch_aus(Some(None), None).unwrap(),
            Some(Wunsch::Standard)
        );
        assert_eq!(
            wunsch_aus(None, Some(None)).unwrap(),
            Some(Wunsch::Standard)
        );
        assert_eq!(
            wunsch_aus(Some(Some("salbei".into())), Some(None)).unwrap(),
            Some(Wunsch::Vorlage("salbei".into()))
        );
        assert_eq!(
            wunsch_aus(Some(None), bild(30)).unwrap(),
            Some(Wunsch::Bild {
                anhang: Uuid::nil(),
                abdunkeln: 30
            })
        );
        assert!(wunsch_aus(Some(Some("url(evil)".into())), None).is_err());
        assert!(wunsch_aus(Some(Some("sand".into())), bild(0)).is_err());
        assert!(wunsch_aus(None, bild(81)).is_err());
        assert!(wunsch_aus(None, bild(-1)).is_err());
    }
}
