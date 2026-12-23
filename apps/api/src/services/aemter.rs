//! Ämter in Gruppen: Kassenwart, Schriftführer, Dienstplan-Verwaltung,
//! Inventarwart, Terminverwaltung – oder eigene mit Name und Emoji.
//!
//! # Was ein Amt gewährt
//!
//! Genau die Rechte seiner Bündel ([`Recht`]), und die prüfen die bestehenden
//! Stellen selbst – hier steht nur die Frage „hat diese Person das Bündel?“
//! ([`hat_recht`], in SQL `hat_amtsrecht`):
//!
//! * `kasse` – die Kasse führen wie ein Admin (`services::kasse::zugang`).
//! * `protokoll` – in jeder Sitzung protokollieren, auch Beschlüsse
//!   (`modules::meetings`).
//! * `dienstplan` – Dienstpläne ändern und löschen (`services::dienstplaene`).
//! * `inventar` – Gegenstände der Gruppe verwalten (`services::ausleihe`).
//! * `termine` – Gruppentermine bearbeiten und Abstimmungen bestätigen
//!   (`modules::calendar`), abonnierte Kalender pflegen
//!   (`modules::kalender_abos`).
//!
//! # Was ein Amt nie gewährt
//!
//! Einen **Rang**. Mitglieder entfernen, Admins ernennen, fremde Nachrichten
//! löschen, Gruppeneinstellungen: Das hängt allein an `conversation_members.role`
//! (`services::conversations`, Löschen in `modules::messages`) und schaut nie
//! hierher. Ämter vergeben nur Admins.
//!
//! # Am Mitglied aufgehängt
//!
//! `amt_inhaber` verweist auf die Mitgliedschaft: Wer den Chat verlässt oder
//! entfernt wird, hat danach kein Amt mehr – ohne dass jemand daran denken muss.

use serde::Serialize;
use serde_json::json;
use sqlx::{PgExecutor, PgPool};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::messages::{ausliefern, nachricht_anlegen, NewMessage};
use crate::state::AppState;

/// Höchstens so viele Ämter je Chat.
pub const AEMTER_MAX: i64 = 30;
/// Höchstens so viele Personen je Amt.
pub const INHABER_MAX: i64 = 20;
pub const NAME_MAX: usize = 40;
pub const EMOJI_MAX: usize = 16;

/// Ein Rechte-Bündel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recht {
    Kasse,
    Protokoll,
    Dienstplan,
    Inventar,
    Termine,
}

impl Recht {
    pub const ALLE: [Recht; 5] = [
        Recht::Kasse,
        Recht::Protokoll,
        Recht::Dienstplan,
        Recht::Inventar,
        Recht::Termine,
    ];

    pub fn schluessel(self) -> &'static str {
        match self {
            Recht::Kasse => "kasse",
            Recht::Protokoll => "protokoll",
            Recht::Dienstplan => "dienstplan",
            Recht::Inventar => "inventar",
            Recht::Termine => "termine",
        }
    }

    pub fn aus(text: &str) -> Option<Recht> {
        Recht::ALLE.into_iter().find(|r| r.schluessel() == text)
    }

    pub fn bezeichnung(self) -> &'static str {
        match self {
            Recht::Kasse => "Kasse führen",
            Recht::Protokoll => "Sitzungen protokollieren",
            Recht::Dienstplan => "Dienstpläne verwalten",
            Recht::Inventar => "Inventar der Gruppe verwalten",
            Recht::Termine => "Gruppentermine verwalten",
        }
    }

    pub fn beschreibung(self) -> &'static str {
        match self {
            Recht::Kasse => {
                "Beiträge, Zahlungen und Kassenbuch – wie ein Admin, aber nur die Kasse."
            }
            Recht::Protokoll => "Notizen, Anwesenheit, Beschlüsse und Protokoll in jeder Sitzung.",
            Recht::Dienstplan => "Dienstpläne ändern, Personen einteilen, Pläne löschen.",
            Recht::Inventar => {
                "Gegenstände, die der Gruppe gehören: eintragen, ändern, zurückfordern."
            }
            Recht::Termine => {
                "Gruppentermine bearbeiten, Abstimmungen bestätigen, Kalender abonnieren."
            }
        }
    }
}

/// Eine Vorlage: fester Satz Rechte, Name und Emoji zum Ändern.
#[derive(Debug, Clone, Copy)]
pub struct Vorlage {
    pub schluessel: &'static str,
    pub name: &'static str,
    pub emoji: &'static str,
    pub recht: Recht,
}

pub const VORLAGEN: [Vorlage; 5] = [
    Vorlage {
        schluessel: "kassenwart",
        name: "Kassenwart",
        emoji: "💰",
        recht: Recht::Kasse,
    },
    Vorlage {
        schluessel: "schriftfuehrer",
        name: "Schriftführer",
        emoji: "✍️",
        recht: Recht::Protokoll,
    },
    Vorlage {
        schluessel: "dienstplan",
        name: "Dienstplan-Verwaltung",
        emoji: "🔁",
        recht: Recht::Dienstplan,
    },
    Vorlage {
        schluessel: "inventarwart",
        name: "Inventarwart",
        emoji: "📦",
        recht: Recht::Inventar,
    },
    Vorlage {
        schluessel: "termine",
        name: "Terminverwaltung",
        emoji: "📅",
        recht: Recht::Termine,
    },
];

pub fn vorlage(schluessel: &str) -> Option<Vorlage> {
    VORLAGEN.into_iter().find(|v| v.schluessel == schluessel)
}

/// Rechte aus der Eingabe: nur bekannte, jedes einmal, in fester Reihenfolge.
pub fn rechte_pruefen(eingabe: &[String]) -> AppResult<Vec<String>> {
    for r in eingabe {
        if Recht::aus(r).is_none() {
            return Err(AppError::bad_request(format!("Unbekanntes Recht „{r}“")));
        }
    }
    Ok(Recht::ALLE
        .into_iter()
        .map(Recht::schluessel)
        .filter(|s| eingabe.iter().any(|r| r == s))
        .map(str::to_string)
        .collect())
}

/// „💰 Kassenwart“ – so steht ein Amt in Systemzeilen.
pub fn anzeige(emoji: &str, name: &str) -> String {
    format!("{emoji} {name}")
}

/* ---------- Fragen ---------------------------------------------------------- */

/// Gewährt eines der Ämter dieser Person in diesem Chat das Bündel?
pub async fn hat_recht<'e, E: PgExecutor<'e>>(
    ex: E,
    chat: Uuid,
    person: Uuid,
    recht: Recht,
) -> AppResult<bool> {
    Ok(sqlx::query_scalar("select hat_amtsrecht($1, $2, $3)")
        .bind(chat)
        .bind(person)
        .bind(recht.schluessel())
        .fetch_one(ex)
        .await?)
}

/// Wer das Bündel gerade hat (über irgendein Amt).
pub async fn inhaber_mit_recht<'e, E: PgExecutor<'e>>(
    ex: E,
    chat: Uuid,
    recht: Recht,
) -> AppResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "select distinct i.user_id from amt_inhaber i join aemter a on a.id = i.amt_id
          where i.conversation_id = $1 and $2 = any (a.rechte)
          order by i.user_id",
    )
    .bind(chat)
    .bind(recht.schluessel())
    .fetch_all(ex)
    .await?)
}

/// Hat die Person genau dieses Amt?
pub async fn haelt<'e, E: PgExecutor<'e>>(ex: E, amt: Uuid, person: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from amt_inhaber where amt_id = $1 and user_id = $2)",
    )
    .bind(amt)
    .bind(person)
    .fetch_one(ex)
    .await?)
}

/// Wer dieses Amt gerade hat.
pub async fn inhaber_von<'e, E: PgExecutor<'e>>(ex: E, amt: Uuid) -> AppResult<Vec<Uuid>> {
    Ok(
        sqlx::query_scalar("select user_id from amt_inhaber where amt_id = $1 order by user_id")
            .bind(amt)
            .fetch_all(ex)
            .await?,
    )
}

/// Ein Amt als Ziel (Protokollführung, Dienstplan-Verwaltung) muss zum Chat
/// gehören – sonst 400.
pub async fn ziel_pruefen(pool: &PgPool, chat: Uuid, amt: Uuid) -> AppResult<()> {
    let da: bool = sqlx::query_scalar(
        "select exists (select 1 from aemter where id = $1 and conversation_id = $2)",
    )
    .bind(amt)
    .bind(chat)
    .fetch_one(pool)
    .await?;
    if da {
        Ok(())
    } else {
        Err(AppError::bad_request(
            "Dieses Amt gibt es in diesem Chat nicht",
        ))
    }
}

/* ---------- Ämter und Inhaber ------------------------------------------------ */

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct AmtRow {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub vorlage: Option<String>,
    pub name: String,
    pub emoji: String,
    pub rechte: Vec<String>,
}

pub async fn amt_laden(pool: &PgPool, chat: Uuid, amt: Uuid) -> AppResult<AmtRow> {
    sqlx::query_as::<_, AmtRow>(
        "select id, conversation_id, vorlage, name, emoji, rechte from aemter
          where id = $1 and conversation_id = $2",
    )
    .bind(amt)
    .bind(chat)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("Amt nicht gefunden"))
}

/// Das Amt einer Vorlage – angelegt, falls es im Chat noch keins gibt.
pub async fn vorlage_sichern(
    pool: &PgPool,
    chat: Uuid,
    v: Vorlage,
    von: Uuid,
) -> AppResult<AmtRow> {
    // Zwei gleichzeitige Anfragen legen höchstens eins an (eindeutiger Index).
    sqlx::query(
        "insert into aemter (id, conversation_id, vorlage, name, emoji, rechte, created_by)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict do nothing",
    )
    .bind(Uuid::now_v7())
    .bind(chat)
    .bind(v.schluessel)
    .bind(v.name)
    .bind(v.emoji)
    .bind(vec![v.recht.schluessel().to_string()])
    .bind(von)
    .execute(pool)
    .await?;
    sqlx::query_as::<_, AmtRow>(
        "select id, conversation_id, vorlage, name, emoji, rechte from aemter
          where conversation_id = $1 and vorlage = $2",
    )
    .bind(chat)
    .bind(v.schluessel)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::conflict("Ein Amt mit diesem Namen gibt es schon"))
}

/// Vergibt ein Amt. `false`, wenn die Person es schon hatte – dann gibt es
/// auch keine Systemzeile.
pub async fn vergeben(state: &AppState, amt: &AmtRow, person: Uuid, von: Uuid) -> AppResult<bool> {
    let chat = amt.conversation_id;
    let mitglied: bool = sqlx::query_scalar(
        "select exists (select 1 from conversation_members
                         where conversation_id = $1 and user_id = $2)",
    )
    .bind(chat)
    .bind(person)
    .fetch_one(&state.pool)
    .await?;
    if !mitglied {
        return Err(AppError::bad_request("Diese Person ist nicht im Chat"));
    }
    let mut tx = state.pool.begin().await?;
    // Die Zeile des Amts sperren: Zwei gleichzeitige Vergaben zählen nicht
    // beide unter der Grenze durch.
    sqlx::query("select 1 from aemter where id = $1 for update")
        .bind(amt.id)
        .execute(&mut *tx)
        .await?;
    let schon: i64 = sqlx::query_scalar("select count(*) from amt_inhaber where amt_id = $1")
        .bind(amt.id)
        .fetch_one(&mut *tx)
        .await?;
    if schon >= INHABER_MAX {
        return Err(AppError::conflict(format!(
            "Ein Amt haben höchstens {INHABER_MAX} Personen"
        )));
    }
    let neu = sqlx::query(
        "insert into amt_inhaber (amt_id, conversation_id, user_id, vergeben_von)
         values ($1, $2, $3, $4) on conflict do nothing",
    )
    .bind(amt.id)
    .bind(chat)
    .bind(person)
    .bind(von)
    .execute(&mut *tx)
    .await?
    .rows_affected()
        > 0;
    let zeile = if neu {
        Some(
            nachricht_anlegen(
                &mut tx,
                systemzeile(chat, von, "amt.vergeben", vec![person], amt),
            )
            .await?,
        )
    } else {
        None
    };
    tx.commit().await?;
    if let Some(zeile) = zeile {
        ausliefern(state, zeile).await?;
        melden(state, chat, &amt.rechte).await;
    }
    Ok(neu)
}

/// Nimmt ein Amt (oder gibt es selbst ab, wenn `von == person`). `false`,
/// wenn die Person es gar nicht hatte.
pub async fn entziehen(state: &AppState, amt: &AmtRow, person: Uuid, von: Uuid) -> AppResult<bool> {
    let chat = amt.conversation_id;
    let mut tx = state.pool.begin().await?;
    let weg = sqlx::query("delete from amt_inhaber where amt_id = $1 and user_id = $2")
        .bind(amt.id)
        .bind(person)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        > 0;
    let zeile = if weg {
        let (art, ziele) = if von == person {
            ("amt.abgegeben", Vec::new())
        } else {
            ("amt.entzogen", vec![person])
        };
        Some(nachricht_anlegen(&mut tx, systemzeile(chat, von, art, ziele, amt)).await?)
    } else {
        None
    };
    tx.commit().await?;
    if let Some(zeile) = zeile {
        ausliefern(state, zeile).await?;
        melden(state, chat, &amt.rechte).await;
    }
    Ok(weg)
}

/// Die Systemzeile: Wer handelt, wen es trifft, und das Amt als Text im Rumpf –
/// so liest sich die Zeile auch dann noch richtig, wenn das Amt später
/// umbenannt oder aufgelöst wird.
pub fn systemzeile(chat: Uuid, von: Uuid, art: &str, ziele: Vec<Uuid>, amt: &AmtRow) -> NewMessage {
    let mut zeile = NewMessage::system(chat, von, art, ziele);
    zeile.body = Some(anzeige(&amt.emoji, &amt.name));
    zeile
}

/// „Die Ämter haben sich geändert“ – an alle Mitglieder. Betrifft es die
/// Kasse, lädt auch deren Ansicht nach (wer verwaltet, hat sich geändert).
pub async fn melden(state: &AppState, chat: Uuid, rechte: &[String]) {
    let Ok(mitglieder) = crate::services::conversations::member_ids(&state.pool, chat).await else {
        return;
    };
    state
        .hub
        .publish(
            mitglieder.clone(),
            Event::new("aemter.updated", json!({ "conversationId": chat })),
        )
        .await;
    if rechte.iter().any(|r| r == Recht::Kasse.schluessel()) {
        state
            .hub
            .publish(
                mitglieder,
                Event::new("kasse.updated", json!({ "conversationId": chat })),
            )
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rechte_nur_bekannte_einmal_in_fester_reihenfolge() {
        let r = rechte_pruefen(&["termine".into(), "kasse".into(), "termine".into()]).unwrap();
        assert_eq!(r, vec!["kasse".to_string(), "termine".to_string()]);
        assert!(rechte_pruefen(&["admin".into()]).is_err());
        assert!(rechte_pruefen(&[]).unwrap().is_empty());
    }

    #[test]
    fn jede_vorlage_hat_ein_eigenes_buendel() {
        for v in VORLAGEN {
            assert!(Recht::aus(v.recht.schluessel()).is_some());
            assert!(v.name.chars().count() <= NAME_MAX);
            assert_eq!(VORLAGEN.iter().filter(|w| w.recht == v.recht).count(), 1);
        }
        assert_eq!(vorlage("kassenwart").unwrap().recht, Recht::Kasse);
        assert!(vorlage("vorsitz").is_none());
    }
}
