//! Löschen über die eigene Nachricht hinaus.
//!
//! * **Fremde Nachrichten** löscht in einer Gruppe nur, wer echt darüber
//!   steht (Besitzer > Admin > Mitglied, dieselbe Ordnung wie beim Entfernen
//!   von Mitgliedern). Was danach stehen bleibt, sagt, wer es war:
//!   `metadata.geloeschtVon` und `metadata.geloeschtRolle` – reine Angaben
//!   über den Vorgang, kein Inhalt, also auch im verschlüsselten Chat.
//! * **Dateien einer gelöschten Nachricht** nehmen nur den Chat-Weg zurück.
//!   Liegt dieselbe Zeile noch anderswo (Sammlung, Termin eines anderen
//!   Chats, Sticker, Profilbild, eine weitergegebene Fassung), wird sie von
//!   der Nachricht gelöst statt gelöscht – sonst risse eine Moderation im
//!   Chat ein Loch in die Sammlung eines Dritten (Besitz und Leihe,
//!   `modules::dateischutz`). Was nirgends mehr liegt, geht; die Bytes räumt
//!   der Müll-Auslöser ab (Migration 0013/0020).
//! * **Eine ganze Gruppe** löscht nur ihr Besitzer. Alles, was am Chat hängt
//!   (Nachrichten, Termine, Umfragen, Bots, Aufgaben, Dienstpläne, Kasse,
//!   Dokumente, WhatsApp-Importe, Schlüssel …), geht über die Kaskaden der
//!   Datenbank mit; die Chat-Sammlung über ihren Auslöser (Migration 0074).
//! * **Verwaiste Chats** (niemand mehr Mitglied) räumt der Dienst hier nach
//!   einer Schonfrist ab (`conversations.verwaist_seit`, Migration 0107).

use std::time::Duration as StdDuration;

use serde_json::{json, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::dto::PushPayload;
use crate::error::AppResult;
use crate::realtime::Event;
use crate::services::messages::regeln;
use crate::state::AppState;

/// So lange bleibt ein Chat ohne Mitglieder liegen, bevor er gelöscht wird.
pub const SCHONFRIST_TAGE: i64 = 7;
/// So oft sieht der Dienst nach.
const TAKT: StdDuration = StdDuration::from_secs(3600);
/// Erst nach dem Hochfahren – nicht im Gedränge des Starts.
const ERSTER_DURCHGANG: StdDuration = StdDuration::from_secs(120);
/// So viele verwaiste Chats je Durchgang.
const JE_DURCHGANG: i64 = 20;

/* ---------- Fremde Nachrichten ---------------------------------------------- */

/// Darf `meine_rolle` die Nachricht von `absender` in dieser Gruppe für alle
/// löschen? Liest den heutigen Rang des Absenders (ausgetreten: keiner).
pub async fn darf_fremd_loeschen(
    pool: &sqlx::PgPool,
    chat: Uuid,
    absender: Option<Uuid>,
    meine_rolle: &str,
) -> AppResult<bool> {
    let rolle = match absender {
        None => None,
        Some(person) => Some(
            sqlx::query_scalar::<_, String>(
                "select role from conversation_members where conversation_id = $1 and user_id = $2",
            )
            .bind(chat)
            .bind(person)
            .fetch_optional(pool)
            .await?,
        ),
    };
    Ok(regeln::fremd_loeschen_erlaubt(
        meine_rolle,
        rolle.as_ref().map(|r| r.as_deref()),
    ))
}

/// Was in `metadata` einer von jemand anderem gelöschten Nachricht steht.
pub fn geloescht_metadaten(von: Uuid, rolle: &str) -> Value {
    json!({ "geloeschtVon": von, "geloeschtRolle": rolle })
}

/// Was von einer gelöschten Nachricht ausgeliefert wird: nur, wer sie
/// gelöscht hat – sonst nichts aus den Metadaten.
pub fn geloescht_angabe(metadata: &Value) -> Value {
    let mut aus = serde_json::Map::new();
    for schluessel in ["geloeschtVon", "geloeschtRolle"] {
        if let Some(wert) = metadata.get(schluessel).filter(|w| w.is_string()) {
            aus.insert(schluessel.into(), wert.clone());
        }
    }
    Value::Object(aus)
}

/* ---------- Dateien: nur den Chat-Weg zurücknehmen -------------------------- */

/**
 * Wird die Anhangszeile `a` ausserhalb der wegfallenden Zeilen (`$1`) und
 * des wegfallenden Chats (`$2`, darf leer sein) noch gebraucht?
 *
 * Was mit dem Chat ohnehin per Kaskade geht (sein Termin, seine Kasse, sein
 * Gruppenbild), zählt nicht.
 */
const ANDERSWO: &str = "(
       exists (select 1 from collection_items i where i.attachment_id = a.id)
    or exists (select 1 from event_attachments ea
                 join calendar_events e on e.id = ea.event_id
                where ea.attachment_id = a.id and e.conversation_id is distinct from $2)
    or exists (select 1 from stickers s where s.attachment_id = a.id)
    or exists (select 1 from users u where u.avatar_attachment_id = a.id)
    or exists (select 1 from conversations c
                where c.avatar_attachment_id = a.id and c.id is distinct from $2)
    or exists (select 1 from kasse_buchungen b
                where b.beleg_id = a.id and b.conversation_id is distinct from $2)
    or exists (select 1 from attachments f
                where f.wurzel_id = a.id and f.id <> a.id and not (f.id = any($1))
                  and not exists (select 1 from messages m
                                   where m.id = f.message_id and m.conversation_id = $2))
  )";

/// Diese Anhangszeilen aus ihren Nachrichten nehmen: lösen, was anderswo
/// noch liegt, löschen, was nicht. Gibt zurück, wie viele gelöscht wurden.
pub async fn anhaenge_entfernen(
    conn: &mut PgConnection,
    ids: &[Uuid],
    chat_geht: Option<Uuid>,
) -> AppResult<u64> {
    if ids.is_empty() {
        return Ok(0);
    }
    sqlx::query(&format!(
        "update attachments a set message_id = null
          where a.id = any($1) and a.message_id is not null and {ANDERSWO}"
    ))
    .bind(ids)
    .bind(chat_geht)
    .execute(&mut *conn)
    .await?;
    Ok(
        sqlx::query("delete from attachments where id = any($1) and message_id is not null")
            .bind(ids)
            .execute(&mut *conn)
            .await?
            .rows_affected(),
    )
}

/// Die Anhänge dieser Nachrichten (beim Löschen für alle).
pub async fn anhaenge_der_nachrichten_entfernen(
    conn: &mut PgConnection,
    nachrichten: &[Uuid],
) -> AppResult<u64> {
    let ids: Vec<Uuid> =
        sqlx::query_scalar("select id from attachments where message_id = any($1)")
            .bind(nachrichten)
            .fetch_all(&mut *conn)
            .await?;
    anhaenge_entfernen(conn, &ids, None).await
}

/* ---------- Eine ganze Gruppe ----------------------------------------------- */

/// Was vom gelöschten Chat für die Meldungen übrig bleibt.
pub struct Geloescht {
    pub titel: String,
    pub mitglieder: Vec<Uuid>,
}

/**
 * Löscht ein Gespräch mit allem, was daran hängt – in einer Transaktion.
 *
 * Vorher: Dateien, die anderswo liegen, von ihren Nachrichten lösen, und
 * Umfragekarten in ANDEREN Chats als „Umfrage gelöscht“ kennzeichnen (die
 * Umfrage geht mit ihrem Ursprungschat). Dann `delete from conversations` –
 * den Rest erledigen die Kaskaden. Die Rechte prüft der Aufrufer.
 */
///
/// `nur_verwaist`: nur, wenn (unter der Sperre) niemand mehr Mitglied ist –
/// für den Aufräumdienst. Wer gerade hinzukommt, wartet an derselben Sperre
/// (der Fremdschlüssel der Mitgliedschaft liest die Zeile des Gesprächs).
pub async fn gespraech_loeschen(
    state: &AppState,
    chat: Uuid,
    nur_verwaist: bool,
) -> AppResult<Option<Geloescht>> {
    let mut tx = state.pool.begin().await?;
    let Some(titel) = sqlx::query_scalar::<_, Option<String>>(
        "select title from conversations where id = $1 for update",
    )
    .bind(chat)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(None);
    };
    let mitglieder: Vec<Uuid> =
        sqlx::query_scalar("select user_id from conversation_members where conversation_id = $1")
            .bind(chat)
            .fetch_all(&mut *tx)
            .await?;
    if nur_verwaist && !mitglieder.is_empty() {
        return Ok(None);
    }
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select a.id from attachments a join messages m on m.id = a.message_id
          where m.conversation_id = $1",
    )
    .bind(chat)
    .fetch_all(&mut *tx)
    .await?;
    // Nur lösen; gelöscht wird gleich mit der Kaskade.
    sqlx::query(&format!(
        "update attachments a set message_id = null
          where a.id = any($1) and {ANDERSWO}"
    ))
    .bind(&ids)
    .bind(Some(chat))
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "update messages m set metadata = m.metadata || '{\"umfrageGeloescht\": true}'::jsonb
           from poll_placements p join polls q on q.id = p.poll_id
          where q.conversation_id = $1 and p.message_id = m.id and m.conversation_id <> $1",
    )
    .bind(chat)
    .execute(&mut *tx)
    .await?;
    sqlx::query("delete from conversations where id = $1")
        .bind(chat)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Some(Geloescht {
        titel: titel
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| "Gruppe".into()),
        mitglieder,
    }))
}

/// Nach dem Löschen durch den Besitzer: Ereignis an alle, kurze Mitteilung
/// an alle ausser ihm.
pub async fn gruppe_geloescht_melden(
    state: &AppState,
    chat: Uuid,
    geloescht: &Geloescht,
    durch: Uuid,
) {
    state
        .hub
        .publish(
            geloescht.mitglieder.clone(),
            Event::conversation_removed(chat),
        )
        .await;
    let andere: Vec<Uuid> = geloescht
        .mitglieder
        .iter()
        .copied()
        .filter(|p| *p != durch)
        .collect();
    if andere.is_empty() {
        return;
    }
    let name = crate::services::aufgaben::anzeigename(&state.pool, durch).await;
    let payload = PushPayload {
        title: "Gruppe gelöscht".into(),
        body: format!("Gruppe „{}“ wurde von {name} gelöscht", geloescht.titel),
        tag: Some(format!("gruppe-geloescht-{chat}")),
        url: "/chats".into(),
        conversation_id: None,
        message_id: None,
        kind: "gruppe.geloescht".into(),
    };
    crate::services::notify::notify_users(state, &andere, &payload).await;
}

/* ---------- Verwaiste Chats ------------------------------------------------- */

/// Löscht Chats, in denen seit `schonfrist_tage` niemand mehr Mitglied ist.
/// Gibt zurück, wie viele es waren.
pub async fn verwaiste_aufraeumen(state: &AppState, schonfrist_tage: i64) -> AppResult<usize> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select c.id from conversations c
          where c.verwaist_seit is not null
            and c.verwaist_seit < now() - make_interval(days => $1::int)
            and not exists (select 1 from conversation_members m where m.conversation_id = c.id)
          order by c.verwaist_seit asc
          limit $2",
    )
    .bind(schonfrist_tage as i32)
    .bind(JE_DURCHGANG)
    .fetch_all(&state.pool)
    .await?;
    let mut anzahl = 0;
    for id in ids {
        if gespraech_loeschen(state, id, true).await?.is_some() {
            anzahl += 1;
        }
    }
    Ok(anzahl)
}

/// Der Aufräumdienst für verwaiste Chats. Mehrere Instanzen stören einander
/// nicht: Ein zweites Löschen desselben Chats trifft nichts mehr.
pub fn starten(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        tokio::time::sleep(ERSTER_DURCHGANG).await;
        loop {
            // Instanz angehalten oder gelöscht (`instanzen::Instanzen::anhalten`).
            if state.pool.is_closed() {
                break;
            }
            match verwaiste_aufraeumen(&state, SCHONFRIST_TAGE).await {
                Ok(0) => {}
                Ok(n) => tracing::info!(n, "Verwaiste Chats gelöscht"),
                Err(fehler) => tracing::warn!(%fehler, "Verwaiste Chats: Durchgang gescheitert"),
            }
            tokio::time::sleep(TAKT).await;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nur_der_loeschende_kommt_mit() {
        let von = Uuid::from_u128(7);
        let voll = json!({ "geloeschtVon": von, "geloeschtRolle": "admin", "e2e": { "c": "x" } });
        assert_eq!(
            geloescht_angabe(&voll),
            json!({ "geloeschtVon": von, "geloeschtRolle": "admin" })
        );
        assert_eq!(geloescht_angabe(&json!({ "body": "geheim" })), json!({}));
    }
}
