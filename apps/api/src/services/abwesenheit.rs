//! Abwesenheit: „Im Urlaub bis 3.1.“ am Profil, auf Wunsch mit automatischer
//! Antwort und gesammelten Mitteilungen.
//!
//! # Was wo steht
//!
//! * `users.abwesend_*` (Migration 0075): von/bis, Text, automatische
//!   Antwort, „gesammelt“ mit Takt (1/3/12/24 h). Am Profil (`UserDto`) steht
//!   nur `bis` und der Text – und nur, solange die Abwesenheit läuft
//!   ([`oeffentlich`]). Die Antwort selbst sieht niemand vorab.
//! * **Automatische Antwort** ([`nach_nachricht_starten`]): im Direktchat auf
//!   jede Nachricht, in Gruppen nur auf eine persönliche @Erwähnung – je
//!   Absender höchstens EINMAL je Abwesenheit (`abwesenheit_antworten`,
//!   erkannt an `abwesend_von`). Sie trägt `metadata.abwesenheit` und löst
//!   weder Bots noch eine weitere automatische Antwort aus (keine Schleife
//!   zwischen zwei Abwesenden). Eine Sperre in irgendeiner Richtung und „Nur
//!   Admins senden“ verhindern sie, wie beim Schreiben von Hand.
//! * **Gesammelt** ([`sammeln`]): Statt jeder Mitteilung kommt je Chat
//!   höchstens eine je Takt; was dazwischen auflief, meldet der Dienst nach
//!   Ablauf des Takts als „N neue Nachrichten“. Endet die Abwesenheit, kommt
//!   eine Zusammenfassung über alles.
//! * **Der Dienst** ([`durchgang`], jede Minute): Beginn melden (Profil an
//!   die Kontakte), Gesammeltes nachreichen, am Ende (`bis`) alles
//!   zurücksetzen und zusammenfassen. Mehrere Instanzen dürfen laufen –
//!   beansprucht wird per `update … returning`.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::db::UserRow;
use crate::dto::{AbwesenheitDto, MessageDto, PushPayload};
use crate::error::AppResult;
use crate::realtime::Event;
use crate::state::AppState;

/// Erlaubte Takte für gesammelte Mitteilungen (Stunden).
pub const TAKTE: [i16; 4] = [1, 3, 12, 24];
const TAKT: Duration = Duration::from_secs(60);

/// Läuft die Abwesenheit gerade?
pub fn laeuft(
    von: Option<DateTime<Utc>>,
    bis: Option<DateTime<Utc>>,
    jetzt: DateTime<Utc>,
) -> bool {
    matches!((von, bis), (Some(von), Some(bis)) if von <= jetzt && jetzt < bis)
}

/// Was andere am Profil sehen – nur während der Abwesenheit.
pub fn oeffentlich(row: &UserRow, jetzt: DateTime<Utc>) -> Option<AbwesenheitDto> {
    if !laeuft(row.abwesend_von, row.abwesend_bis, jetzt) {
        return None;
    }
    Some(AbwesenheitDto {
        bis: row.abwesend_bis?,
        text: row.abwesend_text.clone(),
    })
}

/// Löst diese Nachricht eine automatische Antwort aus – und bei wem?
///
/// Rein, damit sich die Regel ohne Datenbank prüfen lässt: Nur Menschen,
/// keine System-, Bot- oder selbst automatischen Nachrichten; im Direktchat
/// jeder, in Gruppen nur, wer persönlich erwähnt ist.
pub fn antwort_ausloesen(message: &MessageDto, ist_gruppe: bool, empfaenger: Uuid) -> bool {
    if message.sender_id.is_none()
        || message.sender_id == Some(empfaenger)
        || message.r#type == "system"
        || ist_automatisch(&message.metadata)
        || message.metadata.get("bot").is_some()
    {
        return false;
    }
    !ist_gruppe || super::notify::persoenlich_erwaehnt(empfaenger, &message.metadata)
}

/// Eine automatische Antwort (sie löst nichts weiter aus).
pub fn ist_automatisch(metadata: &Value) -> bool {
    metadata.get("abwesenheit").is_some()
}

/// Nach dem Ausliefern einer Nachricht: automatische Antworten, im Hintergrund.
pub fn nach_nachricht_starten(state: &AppState, message: &MessageDto) {
    if message.sender_id.is_none()
        || message.r#type == "system"
        || ist_automatisch(&message.metadata)
    {
        return;
    }
    let state = state.clone();
    let message = message.clone();
    tokio::spawn(async move {
        if let Err(fehler) = antworten(&state, &message).await {
            tracing::warn!(%fehler, message_id = %message.id, "Abwesenheit: Antwort gescheitert");
        }
    });
}

#[derive(sqlx::FromRow)]
struct Abwesender {
    id: Uuid,
    abwesend_von: DateTime<Utc>,
    antwort: String,
    role: String,
}

/// Die automatischen Antworten auf eine Nachricht schicken. Öffentlich für
/// Tests (dort ohne den Umweg über `tokio::spawn`).
pub async fn antworten(state: &AppState, message: &MessageDto) -> AppResult<usize> {
    let Some(absender) = message.sender_id else {
        return Ok(0);
    };
    let chat: Option<(String, Value)> =
        sqlx::query_as("select type, settings from conversations where id = $1")
            .bind(message.conversation_id)
            .fetch_optional(&state.pool)
            .await?;
    let Some((art, settings)) = chat else {
        return Ok(0);
    };
    let ist_gruppe = art != "direct";
    let nur_admins = crate::dto::GruppenEinstellungen::aus(&settings).nur_admins_senden;
    let kandidaten = sqlx::query_as::<_, Abwesender>(
        "select u.id, u.abwesend_von, btrim(u.abwesend_antwort) as antwort, cm.role
           from conversation_members cm
           join users u on u.id = cm.user_id
          where cm.conversation_id = $1 and cm.user_id <> $2
            and u.abwesend_von <= now() and u.abwesend_bis > now()
            and coalesce(btrim(u.abwesend_antwort), '') <> ''
            and not exists (
              select 1 from user_blocks b
               where (b.blocker_id = u.id and b.blocked_id = $2)
                  or (b.blocker_id = $2 and b.blocked_id = u.id))",
    )
    .bind(message.conversation_id)
    .bind(absender)
    .fetch_all(&state.pool)
    .await?;

    let mut geschickt = 0;
    for k in kandidaten {
        if !antwort_ausloesen(message, ist_gruppe, k.id) {
            continue;
        }
        if ist_gruppe && nur_admins && k.role == "member" {
            continue;
        }
        // Einmal je Absender und Abwesenheit – die Datenbank entscheidet.
        let neu = sqlx::query(
            "insert into abwesenheit_antworten (user_id, absender_id, abwesend_von)
             values ($1, $2, $3) on conflict do nothing",
        )
        .bind(k.id)
        .bind(absender)
        .bind(k.abwesend_von)
        .execute(&state.pool)
        .await?
        .rows_affected()
            == 1;
        if !neu {
            continue;
        }
        // Verschlüsselter Chat: Der Server kann die Antwort nicht
        // verschlüsseln – das Gerät der abwesenden Person schickt sie, wenn
        // es online ist (Migration 0089). Bis dahin steht nichts im Chat.
        if super::verschluesselung::chat_verschluesselt(&state.pool, message.conversation_id)
            .await?
        {
            sqlx::query(
                "insert into abwesenheit_e2e_offen (id, user_id, conversation_id, message_id, absender_id)
                 values ($1, $2, $3, $4, $5)",
            )
            .bind(Uuid::now_v7())
            .bind(k.id)
            .bind(message.conversation_id)
            .bind(message.id)
            .bind(absender)
            .execute(&state.pool)
            .await?;
            continue;
        }
        let mut antwort =
            super::messages::NewMessage::text(message.conversation_id, k.id, k.antwort);
        antwort.reply_to_id = Some(message.id);
        antwort.metadata = json!({ "abwesenheit": true });
        super::messages::create_message(state, antwort).await?;
        geschickt += 1;
    }
    Ok(geschickt)
}

/* ---------- Gesammelte Mitteilungen ---------------------------------------- */

/// Darf jetzt eine Mitteilung für diesen Chat raus (Takt abgelaufen)?
pub fn takt_um(letzter: Option<DateTime<Utc>>, jetzt: DateTime<Utc>, takt_stunden: i16) -> bool {
    letzter.is_none_or(|letzter| jetzt - letzter >= chrono::Duration::hours(takt_stunden.into()))
}

/// Mitteilungen für Abwesende mit „gesammelt“ zählen. Gibt zurück, wer
/// davon JETZT trotzdem eine bekommt (die erste je Chat und Takt); alle
/// übrigen warten auf [`durchgang`].
pub async fn sammeln(
    state: &AppState,
    conversation_id: Uuid,
    personen: &[(Uuid, i16)],
) -> HashSet<Uuid> {
    if personen.is_empty() {
        return HashSet::new();
    }
    let ids: Vec<Uuid> = personen.iter().map(|(id, _)| *id).collect();
    let takte: Vec<i16> = personen.iter().map(|(_, t)| *t).collect();
    let ergebnis = sqlx::query_as::<_, (Uuid, bool)>(
        "with neu as (select * from unnest($2::uuid[], $3::int2[]) as t(user_id, takt))
         insert into abwesenheit_sammlung as s (user_id, conversation_id, letzter_push_at, offen, gesamt)
         select user_id, $1, now(), 0, 1 from neu
         on conflict (user_id, conversation_id) do update set
           gesamt = s.gesamt + 1,
           offen = case when s.letzter_push_at is null
                          or s.letzter_push_at <= now() - make_interval(hours =>
                               (select takt from neu where neu.user_id = s.user_id))
                        then 0 else s.offen + 1 end,
           letzter_push_at = case when s.letzter_push_at is null
                          or s.letzter_push_at <= now() - make_interval(hours =>
                               (select takt from neu where neu.user_id = s.user_id))
                        then now() else s.letzter_push_at end
         returning user_id, letzter_push_at = now()",
    )
    .bind(conversation_id)
    .bind(&ids)
    .bind(&takte)
    .fetch_all(&state.pool)
    .await;
    match ergebnis {
        Ok(zeilen) => zeilen
            .into_iter()
            .filter(|(_, jetzt)| *jetzt)
            .map(|(id, _)| id)
            .collect(),
        Err(fehler) => {
            // Lieber eine Mitteilung zu viel als eine verschluckte.
            tracing::warn!(%fehler, "Abwesenheit: Sammeln gescheitert");
            ids.into_iter().collect()
        }
    }
}

/* ---------- Dienst --------------------------------------------------------- */

/// Was ein Durchgang getan hat (für Tests und das Protokoll).
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Durchgang {
    pub begonnen: usize,
    pub beendet: usize,
    pub nachgereicht: usize,
}

pub fn starten(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(TAKT).await;
            // Instanz angehalten oder gelöscht (`instanzen::Instanzen::anhalten`).
            if state.pool.is_closed() {
                break;
            }
            let fuer = state.clone();
            match tokio::spawn(async move { durchgang(&fuer).await }).await {
                Ok(Ok(d)) if d == Durchgang::default() => {}
                Ok(Ok(d)) => tracing::info!(?d, "Abwesenheit: Durchgang"),
                Ok(Err(fehler)) => tracing::warn!(%fehler, "Abwesenheit: Durchgang gescheitert"),
                Err(fehler) => tracing::error!(%fehler, "Abwesenheit: Durchgang abgebrochen"),
            }
        }
    })
}

pub async fn durchgang(state: &AppState) -> AppResult<Durchgang> {
    let mut d = Durchgang::default();
    // Beginn: das Profil zeigt ab jetzt die Abwesenheit.
    let begonnen: Vec<Uuid> = sqlx::query_scalar(
        "update users set abwesend_aktiv = true
          where not abwesend_aktiv and abwesend_von <= now() and abwesend_bis > now()
          returning id",
    )
    .fetch_all(&state.pool)
    .await?;
    for id in &begonnen {
        profil_melden(state, *id).await;
    }
    d.begonnen = begonnen.len();

    // Ende: zurücksetzen und zusammenfassen.
    let beendet: Vec<Uuid> = sqlx::query_scalar(
        "select id from users where abwesend_bis is not null and abwesend_bis <= now()",
    )
    .fetch_all(&state.pool)
    .await?;
    d.beendet = beenden(state, &beendet).await?;

    d.nachgereicht = nachreichen(state).await?;
    Ok(d)
}

/// Eine Abwesenheit beenden (abgelaufen oder von Hand): Felder leeren, die
/// Zusammenfassung schicken, das Profil melden. Gibt zurück, wie viele es
/// wirklich betraf (eine andere Instanz kann schneller gewesen sein).
pub async fn beenden(state: &AppState, personen: &[Uuid]) -> AppResult<usize> {
    if personen.is_empty() {
        return Ok(0);
    }
    let mut tx = state.pool.begin().await?;
    let betroffen: Vec<Uuid> = sqlx::query_scalar(
        "update users set abwesend_von = null, abwesend_bis = null, abwesend_text = null,
                abwesend_antwort = null, abwesend_aktiv = false
          where id = any($1) and (abwesend_bis is not null or abwesend_aktiv)
          returning id",
    )
    .bind(personen)
    .fetch_all(&mut *tx)
    .await?;
    let gesammelt: Vec<(Uuid, i64, i64)> = sqlx::query_as(
        "with weg as (delete from abwesenheit_sammlung where user_id = any($1) returning *)
         select user_id, sum(gesamt)::int8, count(*) filter (where gesamt > 0)::int8
           from weg group by user_id",
    )
    .bind(&betroffen)
    .fetch_all(&mut *tx)
    .await?;
    sqlx::query("delete from abwesenheit_antworten where user_id = any($1)")
        .bind(&betroffen)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    for (person, nachrichten, chats) in gesammelt {
        if nachrichten <= 0 {
            continue;
        }
        let payload = PushPayload {
            title: "Willkommen zurück".to_string(),
            body: zusammenfassung_text(nachrichten, chats),
            tag: Some("abwesenheit".to_string()),
            url: "/chats".to_string(),
            conversation_id: None,
            message_id: None,
            kind: "abwesenheit".to_string(),
        };
        super::notify::notify_users(state, &[person], &payload).await;
    }
    for id in &betroffen {
        profil_melden(state, *id).await;
    }
    Ok(betroffen.len())
}

/// „Während deiner Abwesenheit: 12 Nachrichten in 3 Chats“.
pub fn zusammenfassung_text(nachrichten: i64, chats: i64) -> String {
    let n = if nachrichten == 1 {
        "1 Nachricht".to_string()
    } else {
        format!("{nachrichten} Nachrichten")
    };
    let c = if chats == 1 {
        "1 Chat".to_string()
    } else {
        format!("{chats} Chats")
    };
    format!("Während deiner Abwesenheit: {n} in {c}")
}

/// Was seit der letzten Mitteilung je Chat auflief und deren Takt um ist:
/// eine Mitteilung „N neue Nachrichten“.
async fn nachreichen(state: &AppState) -> AppResult<usize> {
    let faellig: Vec<(Uuid, Uuid, i32, Option<String>, String)> = sqlx::query_as(
        "with alt as (
           select s.user_id, s.conversation_id, s.offen
             from abwesenheit_sammlung s
             join users u on u.id = s.user_id
             -- Wer den Chat inzwischen verlassen hat, erfährt nichts mehr
             -- über ihn (Titel, Zahl neuer Nachrichten).
             join conversation_members cm
               on cm.user_id = s.user_id and cm.conversation_id = s.conversation_id
            where s.offen > 0
              and s.letzter_push_at <= now() - make_interval(hours => u.abwesend_takt_stunden)
              for update of s skip locked)
         update abwesenheit_sammlung s set offen = 0, letzter_push_at = now()
           from alt, conversations c
          where s.user_id = alt.user_id and s.conversation_id = alt.conversation_id
            and c.id = s.conversation_id
          returning s.user_id, s.conversation_id, alt.offen, c.title, c.type",
    )
    .fetch_all(&state.pool)
    .await?;
    let mut namen: HashMap<Uuid, String> = HashMap::new();
    for (person, chat, offen, titel, art) in &faellig {
        let titel = match (titel, art.as_str()) {
            (Some(t), "group") => t.clone(),
            _ => {
                if let Some(n) = namen.get(chat) {
                    n.clone()
                } else {
                    let n: Option<String> = sqlx::query_scalar(
                        "select u.display_name from conversation_members cm
                           join users u on u.id = cm.user_id
                          where cm.conversation_id = $1 and cm.user_id <> $2 limit 1",
                    )
                    .bind(chat)
                    .bind(person)
                    .fetch_optional(&state.pool)
                    .await?;
                    let n = n.unwrap_or_else(|| crate::push::APP_TITEL.to_string());
                    namen.insert(*chat, n.clone());
                    n
                }
            }
        };
        let payload = PushPayload {
            title: titel,
            body: if *offen == 1 {
                "1 neue Nachricht (gesammelt)".to_string()
            } else {
                format!("{offen} neue Nachrichten (gesammelt)")
            },
            tag: Some(format!("conversation:{chat}")),
            url: format!("/chats/{chat}"),
            conversation_id: Some(*chat),
            message_id: None,
            kind: "message".to_string(),
        };
        super::notify::notify_users(state, &[*person], &payload).await;
    }
    Ok(faellig.len())
}

/// Das Profil an alle Kontakte (und die eigenen Geräte) melden – jeder in
/// der Fassung, die ihm zusteht (wie `PATCH /users/me`).
pub async fn profil_melden(state: &AppState, person: Uuid) {
    if let Err(fehler) = profil_melden_innen(state, person).await {
        tracing::warn!(%fehler, %person, "Abwesenheit: Profil melden gescheitert");
    }
}

async fn profil_melden_innen(state: &AppState, person: Uuid) -> AppResult<()> {
    let row = sqlx::query_as::<_, UserRow>("select * from users where id = $1")
        .bind(person)
        .fetch_one(&state.pool)
        .await?;
    let kontakte = super::users::contacts_of(&state.pool, person).await?;
    let sperren = super::privatsphaere::sperren_von(&state.pool, person, &kontakte).await?;
    let einstellungen = super::privatsphaere::Privatsphaere::aus_einstellungen(
        &super::users::merge_settings(&row.settings),
    );
    let (gesperrt, offen): (Vec<Uuid>, Vec<Uuid>) = kontakte
        .into_iter()
        .partition(|id| sperren.von_mir.contains(id));
    let dto = super::users::to_user_dto(&row, &state.config);
    state
        .hub
        .publish(vec![person], Event::user_updated(&dto))
        .await;
    for (empfaenger, sperrt) in [(offen, false), (gesperrt, true)] {
        if empfaenger.is_empty() {
            continue;
        }
        let mut sicht = dto.clone();
        super::privatsphaere::maskieren(&mut sicht, &einstellungen, true, sperrt);
        state
            .hub
            .publish(empfaenger, Event::user_updated(&sicht))
            .await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn laeuft_nur_zwischen_von_und_bis() {
        let jetzt = Utc::now();
        let h = chrono::Duration::hours(1);
        assert!(laeuft(Some(jetzt - h), Some(jetzt + h), jetzt));
        assert!(!laeuft(Some(jetzt + h), Some(jetzt + h + h), jetzt));
        assert!(!laeuft(Some(jetzt - h - h), Some(jetzt - h), jetzt));
        assert!(
            !laeuft(Some(jetzt - h), Some(jetzt), jetzt),
            "bis ist ausschliesslich"
        );
        assert!(!laeuft(None, Some(jetzt + h), jetzt));
    }

    #[test]
    fn takt() {
        let jetzt = Utc::now();
        assert!(takt_um(None, jetzt, 3));
        assert!(!takt_um(
            Some(jetzt - chrono::Duration::minutes(170)),
            jetzt,
            3
        ));
        assert!(takt_um(Some(jetzt - chrono::Duration::hours(3)), jetzt, 3));
    }

    #[test]
    fn zusammenfassung() {
        assert_eq!(
            zusammenfassung_text(1, 1),
            "Während deiner Abwesenheit: 1 Nachricht in 1 Chat"
        );
        assert_eq!(
            zusammenfassung_text(12, 3),
            "Während deiner Abwesenheit: 12 Nachrichten in 3 Chats"
        );
    }
}
