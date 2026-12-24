use serde_json::{json, Value};
use sqlx::PgPool;
use std::collections::HashMap;
use uuid::Uuid;

use crate::config::Config;
use crate::constants::accent_for;
use crate::db::UserRow;
use crate::dto::{SelfUserDto, UserDto};
use crate::error::{AppError, AppResult};

pub fn to_user_dto(row: &UserRow, config: &Config) -> UserDto {
    UserDto {
        id: row.id,
        username: row.username.clone(),
        display_name: row.display_name.clone(),
        avatar_url: row.avatar_attachment_id.map(|id| config.media_url(&id)),
        bio: row.bio.clone(),
        accent: accent_for(&row.id.to_string()).to_string(),
        last_seen_at: row.last_seen_at,
        created_at: row.created_at,
        geburtstag: row.geburtstag.clone(),
        spitzname: row.spitzname.clone(),
        abwesenheit: super::abwesenheit::oeffentlich(row, chrono::Utc::now()),
    }
}

/// Fills in defaults for settings the client has never written.
pub fn merge_settings(stored: &Value) -> Value {
    let defaults = json!({
        "theme": "system",
        // Wie deutlich das Zeichen der Gruppe im Hintergrund steht. Gehoert
        // zum Konto, damit ein zweites Geraet nicht wieder bei „dezent"
        // anfaengt – genau wie `theme` daneben.
        "marke": "dezent",
        "locale": "de",
        "notifications": { "push": true, "sound": true, "previews": true },
        // Link-Vorschauen holt der Server nur auf Wunsch (Datenschutz): Die
        // fremde Seite erfährt sonst, dass jemand ihren Link teilt.
        "linkVorschauen": false,
        // Nachrichten von Bots tragen einen Hinweis („🤖 Bot: …“) an der Blase
        // und in der Mitteilung. Nur die eigene Anzeige; abschaltbar.
        "botHinweis": true,
        "modules": {},
        // Welche Mails ausser Sicherheitshinweisen kommen (Einstellungen →
        // E-Mails). Alles Abschaltbare beginnt aus – ausser der Verwaltung,
        // die nur Admins betrifft und dort gewollt ist. Sicherheitshinweise
        // stehen bewusst nicht hier: Sie lassen sich nicht abschalten.
        "mail": {
            "termine": "aus",
            "erinnerungen": false,
            "zusammenfassung": false,
            "zusammenfassungTag": 1,
            "zusammenfassungStunde": 18,
            "zusammenfassungNurAnzahl": false,
            "ausgaben": false,
            // Mitgliedsbeiträge (Kasse): nur, wenn der Chat Mails eingeschaltet hat.
            "beitraege": true,
            "verwaltung": true,
            // Bot-Aktion „E-Mail senden“: an, weil der Chat sie bewusst
            // eingerichtet hat; abschaltbar in Einstellungen → E-Mails.
            "bots": true,
            // Rundmails der Gruppen (Admins an die Mitglieder): an – je Chat
            // und hier für alle abbestellbar.
            "rundmails": true,
            "zeitzone": crate::mail::arten::ZEITZONE_VORGABE
        },
        // Wer was von mir sieht. Voreinstellung: alles offen wie bisher – wer
        // nie etwas eingestellt hat, soll nicht ploetzlich unsichtbar werden.
        "privacy": {
            "lastSeen": "alle",
            "online": "alle",
            "readReceipts": true,
            "typing": true,
            "bio": "alle",
            "spitzname": "alle",
            "geburtstag": "kontakte",
            // Wer meine Bilder in Sammlungen legen darf (services::zugriff::SammelModus).
            "bilderInSammlungen": "nurIch"
        }
    });
    let mut merged = defaults;
    if let (Some(target), Some(source)) = (merged.as_object_mut(), stored.as_object()) {
        for (key, value) in source {
            if key == "notifications" || key == "privacy" || key == "mail" {
                if let (Some(existing), Some(incoming)) = (
                    target.get_mut(key.as_str()).and_then(Value::as_object_mut),
                    value.as_object(),
                ) {
                    for (inner_key, inner_value) in incoming {
                        existing.insert(inner_key.clone(), inner_value.clone());
                    }
                    continue;
                }
            }
            target.insert(key.clone(), value.clone());
        }
    }
    merged
}

pub fn to_self_user_dto(row: &UserRow, config: &Config) -> SelfUserDto {
    SelfUserDto {
        user: to_user_dto(row, config),
        calendar_token: row.calendar_token.clone(),
        settings: merge_settings(&row.settings),
        sprache: row.sprache.clone(),
        sprache_geraet: row.sprache_geraet.clone(),
        email: row.email.clone(),
        email_bestaetigt: row.email.is_some() && row.email_bestaetigt_at.is_some(),
        email_neu: row.email_neu.clone(),
        email_erinnern_ab: row.email_erinnern_ab,
        email_nachfragen: config.mail.pflicht
            && row.email.is_none()
            && row
                .email_erinnern_ab
                .is_none_or(|ab| ab <= chrono::Utc::now()),
    }
}

pub async fn load_user(pool: &PgPool, id: Uuid) -> AppResult<UserRow> {
    sqlx::query_as::<_, UserRow>("select * from users where id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("Benutzer nicht gefunden"))
}

pub async fn load_users_by_ids(
    pool: &PgPool,
    ids: &[Uuid],
    config: &Config,
) -> AppResult<HashMap<Uuid, UserDto>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query_as::<_, UserRow>("select * from users where id = any($1)")
        .bind(ids)
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| (row.id, to_user_dto(&row, config)))
        .collect())
}

pub async fn touch_last_seen(pool: &PgPool, user_id: Uuid) {
    let _ = sqlx::query("update users set last_seen_at = now() where id = $1")
        .bind(user_id)
        .execute(pool)
        .await;
}

/// Everyone who shares at least one conversation with this user.
pub async fn contacts_of(pool: &PgPool, user_id: Uuid) -> AppResult<Vec<Uuid>> {
    let rows: Vec<(Uuid,)> = sqlx::query_as(
        "select distinct other.user_id
         from conversation_members mine
         join conversation_members other on other.conversation_id = mine.conversation_id
         where mine.user_id = $1 and other.user_id <> $1",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|(id,)| id).collect())
}
