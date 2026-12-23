//! Antwortstränge (Threads) in Gruppen.
//!
//! # Das Modell
//!
//! Eine Antwort im Strang ist eine gewöhnliche Nachricht desselben Chats mit
//! `strang_id` (die Wurzel) und – ohne „Auch im Chat senden“ –
//! `im_verlauf = false`. Damit gilt für sie alles, was für Nachrichten gilt,
//! ohne einen zweiten Weg: dieselbe Mitgliedschaft und Verlaufsgrenze, dieselbe
//! Ende-zu-Ende-Verschlüsselung samt Absender-Unterschrift, derselbe
//! Wiederholungsschlüssel (genau einmal), dieselben Bots, Reaktionen,
//! Bearbeitungen und Löschregeln. Der Strang ist nur eine Sicht darauf.
//!
//! Der Hauptverlauf, die Vorschau der Chatliste und der Ungelesen-Zähler des
//! Chats übergehen Antworten, die nur im Strang stehen. Ungelesenes im Strang
//! zählt je Person in `strang_teilnahmen` – aber nur für die, die ihm folgen.
//!
//! # Wer folgt
//!
//! Der Verfasser der Wurzel, wer antwortet und wer darin erwähnt wird. Wer
//! „Nicht mehr folgen“ wählt, bleibt draussen, bis er selbst wieder antwortet
//! oder folgt; eine Erwähnung erreicht ihn trotzdem (wie im Chat: stumm heisst
//! nicht „auch nicht, wenn jemand MICH meint“).

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::dto::{MessageDto, StrangDto};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Wohin eine neue Nachricht im Strang gehört.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StrangZiel {
    pub wurzel: Uuid,
    /// „Auch im Chat senden“: zusätzlich im Hauptverlauf.
    pub auch_im_chat: bool,
}

/// Prüft eine gewünschte Wurzel und gibt die zurück, unter der die Antwort
/// steht.
///
/// Eine Antwort auf eine Antwort landet im selben Strang (keine Stränge im
/// Strang). Die Wurzel muss im Chat liegen, für den Absender sichtbar sein
/// (Verlaufsgrenze) und darf weder gelöscht noch eine Systemzeile sein.
/// Stränge gibt es nur in Gruppen.
pub async fn wurzel_pruefen(
    pool: &PgPool,
    chat: Uuid,
    person: Uuid,
    gewuenscht: Uuid,
) -> AppResult<Uuid> {
    let zeile: Option<(Uuid, Option<Uuid>, String, bool, bool, String)> = sqlx::query_as(
        "select m.id, m.strang_id, m.type, m.deleted_at is not null,
                (cm.sieht_ab is null or m.created_at >= cm.sieht_ab), c.type
           from messages m
           join conversations c on c.id = m.conversation_id
           join conversation_members cm on cm.conversation_id = m.conversation_id
                                       and cm.user_id = $3
          where m.id = $1 and m.conversation_id = $2",
    )
    .bind(gewuenscht)
    .bind(chat)
    .bind(person)
    .fetch_optional(pool)
    .await?;
    let Some((id, strang, typ, geloescht, sichtbar, chat_typ)) = zeile else {
        return Err(AppError::bad_request(
            "Der Strang gehört zu einer unbekannten Nachricht",
        ));
    };
    if !sichtbar {
        return Err(AppError::bad_request(
            "Der Strang gehört zu einer unbekannten Nachricht",
        ));
    }
    if chat_typ != "group" {
        return Err(AppError::bad_request(
            "Antwortstränge gibt es nur in Gruppen",
        ));
    }
    if let Some(wurzel) = strang {
        // Die Antwort einer Antwort: in denselben Strang.
        return Ok(wurzel);
    }
    if geloescht || typ == "system" {
        return Err(AppError::bad_request(
            "Auf diese Nachricht lässt sich kein Strang beginnen",
        ));
    }
    Ok(id)
}

/// Wer nach dem Schreiben folgt: der Absender (gelesen bis zur eigenen
/// Antwort), der Verfasser der Wurzel und die Erwähnten. In der Transaktion
/// des Schreibens.
pub async fn teilnahme_nach_schreiben(
    conn: &mut sqlx::PgConnection,
    wurzel: Uuid,
    absender: Option<Uuid>,
    antwort: Uuid,
    metadata: &Value,
) -> AppResult<()> {
    // Die eigene Antwort: Wer schreibt, folgt (wieder) und hat bis hier gelesen.
    if let Some(absender) = absender {
        sqlx::query(
            "insert into strang_teilnahmen (strang_id, user_id, folgt, gelesen_bis)
             values ($1, $2, true, $3)
             on conflict (strang_id, user_id) do update
               set folgt = true,
                   gelesen_bis = greatest(coalesce(strang_teilnahmen.gelesen_bis, excluded.gelesen_bis),
                                          excluded.gelesen_bis),
                   geaendert_at = now()",
        )
        .bind(wurzel)
        .bind(absender)
        .bind(antwort)
        .execute(&mut *conn)
        .await?;
    }
    // Der Verfasser der Wurzel folgt seinem Strang – ausser er hat es
    // ausdrücklich abgewählt (dann steht seine Zeile schon da).
    sqlx::query(
        "insert into strang_teilnahmen (strang_id, user_id)
         select m.id, m.sender_id from messages m
          where m.id = $1 and m.sender_id is not null
         on conflict do nothing",
    )
    .bind(wurzel)
    .execute(&mut *conn)
    .await?;
    let erwaehnt = erwaehnte(metadata);
    if !erwaehnt.is_empty() {
        // Nur Mitglieder (die Erwähnungen prüft `metadaten_im_chat` schon,
        // hier noch einmal in SQL: Ein Bot oder Dienst ruft ohne diese Prüfung).
        sqlx::query(
            "insert into strang_teilnahmen (strang_id, user_id)
             select $1, cm.user_id
               from messages m
               join conversation_members cm on cm.conversation_id = m.conversation_id
              where m.id = $1 and cm.user_id = any($2)
             on conflict do nothing",
        )
        .bind(wurzel)
        .bind(&erwaehnt)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Die persönlich Erwähnten einer Nachricht.
pub fn erwaehnte(metadata: &Value) -> Vec<Uuid> {
    metadata
        .get("mentions")
        .and_then(Value::as_array)
        .map(|liste| {
            liste
                .iter()
                .filter_map(|v| v.as_str().and_then(|t| Uuid::parse_str(t).ok()))
                .collect()
        })
        .unwrap_or_default()
}

/// Die Zusammenfassung je Wurzel: Antworten (ohne gelöschte), letzte Antwort,
/// die zuletzt Antwortenden. Eine Abfrage für alle Wurzeln einer Seite.
pub async fn zusammenfassungen(
    pool: &PgPool,
    wurzeln: &[Uuid],
) -> AppResult<HashMap<Uuid, StrangDto>> {
    if wurzeln.is_empty() {
        return Ok(HashMap::new());
    }
    /// Wurzel, Antworten, letzte Antwort, zuletzt Antwortende.
    type Zeile = (Uuid, i64, Option<chrono::DateTime<chrono::Utc>>, Vec<Uuid>);
    let zeilen: Vec<Zeile> = sqlx::query_as(
        "select a.strang_id, count(*)::bigint, max(a.created_at),
                    coalesce((
                      select array_agg(t.sender_id order by t.zuletzt desc)
                        from (select b.sender_id, max(b.created_at) as zuletzt
                                from messages b
                               where b.strang_id = a.strang_id and b.deleted_at is null
                                 and b.sender_id is not null
                               group by b.sender_id
                               order by zuletzt desc
                               limit 3) t
                    ), '{}')
               from messages a
              where a.strang_id = any($1) and a.deleted_at is null
              group by a.strang_id",
    )
    .bind(wurzeln)
    .fetch_all(pool)
    .await?;
    Ok(zeilen
        .into_iter()
        .map(|(wurzel, antworten, zuletzt_at, teilnehmer)| {
            (
                wurzel,
                StrangDto {
                    antworten,
                    zuletzt_at,
                    teilnehmer,
                },
            )
        })
        .collect())
}

/// Wer eine Mitteilung zu einer Antwort bekommt, die NUR im Strang steht:
/// wer dem Strang folgt, wer persönlich erwähnt ist und – bei „@alle“ – alle,
/// die die Nachricht sehen dürfen. Stummschaltung, Stufe und Einstellungen
/// prüft danach `notify` wie bei jeder Nachricht.
pub async fn mitteilung_an(
    pool: &PgPool,
    nachricht: &MessageDto,
    sehen_duerfen: &[Uuid],
) -> AppResult<Vec<Uuid>> {
    let Some(wurzel) = nachricht.strang_id else {
        return Ok(Vec::new());
    };
    let kreis: HashSet<Uuid> = sehen_duerfen.iter().copied().collect();
    if nachricht
        .metadata
        .get("mentionsAlle")
        .and_then(Value::as_bool)
        == Some(true)
    {
        return Ok(sehen_duerfen.to_vec());
    }
    let mut ziele: Vec<Uuid> =
        sqlx::query_scalar("select user_id from strang_teilnahmen where strang_id = $1 and folgt")
            .bind(wurzel)
            .fetch_all(pool)
            .await?;
    ziele.extend(erwaehnte(&nachricht.metadata));
    ziele.retain(|id| kreis.contains(id) && Some(*id) != nachricht.sender_id);
    ziele.sort();
    ziele.dedup();
    Ok(ziele)
}

/// Bis hierhin im Strang gelesen. Nur vorwärts, und nur mit einer Antwort,
/// die in diesem Strang steht und die die Person sehen darf. Wer liest, folgt
/// dadurch nicht.
pub async fn gelesen(pool: &PgPool, wurzel: Uuid, person: Uuid, bis: Uuid) -> AppResult<()> {
    let passt: bool = sqlx::query_scalar(
        "select exists (
           select 1 from messages m
             join conversation_members cm on cm.conversation_id = m.conversation_id
            where m.id = $1 and m.strang_id = $2 and cm.user_id = $3
              and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab))",
    )
    .bind(bis)
    .bind(wurzel)
    .bind(person)
    .fetch_one(pool)
    .await?;
    if !passt {
        return Err(AppError::forbidden("Diese Antwort kennst du nicht"));
    }
    sqlx::query(
        "insert into strang_teilnahmen (strang_id, user_id, folgt, gelesen_bis)
         values ($1, $2, false, $3)
         on conflict (strang_id, user_id) do update
           set gelesen_bis = greatest(coalesce(strang_teilnahmen.gelesen_bis, excluded.gelesen_bis),
                                      excluded.gelesen_bis),
               geaendert_at = now()",
    )
    .bind(wurzel)
    .bind(person)
    .bind(bis)
    .execute(pool)
    .await?;
    Ok(())
}

/// „Strang folgen“ / „Nicht mehr folgen“.
pub async fn folgen(pool: &PgPool, wurzel: Uuid, person: Uuid, folgt: bool) -> AppResult<()> {
    sqlx::query(
        "insert into strang_teilnahmen (strang_id, user_id, folgt) values ($1, $2, $3)
         on conflict (strang_id, user_id) do update set folgt = excluded.folgt, geaendert_at = now()",
    )
    .bind(wurzel)
    .bind(person)
    .bind(folgt)
    .execute(pool)
    .await?;
    Ok(())
}

/// Mein Stand in einem Strang.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct StrangStand {
    pub wurzel_id: Uuid,
    pub folgt: bool,
    /// Ungelesene fremde Antworten – nur, wenn ich folge (sonst 0).
    pub ungelesen: i64,
    pub zuletzt_at: Option<chrono::DateTime<chrono::Utc>>,
}

/// Meine Stränge in einem Chat (oder einer: `nur`) – die, in denen ich eine
/// Zeile habe. Ungelesen zählt nur, was ich sehen darf, nicht selbst schrieb
/// und nicht gelöscht ist.
pub async fn meine(
    pool: &PgPool,
    chat: Uuid,
    person: Uuid,
    nur: Option<Uuid>,
) -> AppResult<Vec<StrangStand>> {
    Ok(sqlx::query_as::<_, StrangStand>(
        "select t.strang_id as wurzel_id, t.folgt,
                case when t.folgt then (
                  select count(*) from messages a
                   where a.strang_id = t.strang_id
                     and a.deleted_at is null
                     and (a.sender_id is null or a.sender_id <> t.user_id)
                     and a.id > coalesce(t.gelesen_bis, '00000000-0000-0000-0000-000000000000'::uuid)
                     and (cm.sieht_ab is null or a.created_at >= cm.sieht_ab)
                ) else 0 end::bigint as ungelesen,
                (select max(a.created_at) from messages a
                  where a.strang_id = t.strang_id and a.deleted_at is null) as zuletzt_at
           from strang_teilnahmen t
           join messages w on w.id = t.strang_id
           join conversation_members cm on cm.conversation_id = w.conversation_id
                                       and cm.user_id = t.user_id
          where t.user_id = $2 and w.conversation_id = $1
            and ($3::uuid is null or t.strang_id = $3)
          order by zuletzt_at desc nulls last",
    )
    .bind(chat)
    .bind(person)
    .bind(nur)
    .fetch_all(pool)
    .await?)
}

/// Die Zusammenfassung an der Wurzel hat sich geändert (neue, bearbeitete
/// oder gelöschte Antwort): die Wurzel allen neu ausspielen, die sie sehen
/// dürfen. Ein Fehler hier hält niemanden auf – die Antwort steht.
pub async fn wurzel_melden(state: &AppState, wurzel: Uuid) {
    let absender: Option<Uuid> =
        sqlx::query_scalar::<_, Option<Uuid>>("select sender_id from messages where id = $1")
            .bind(wurzel)
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten()
            .flatten();
    if let Err(fehler) =
        super::republish_message(state, Some(wurzel), absender.unwrap_or_else(Uuid::nil)).await
    {
        tracing::warn!(%fehler, %wurzel, "Strang: Wurzel nicht neu ausgespielt");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn erwaehnte_sind_nur_gueltige_kennungen() {
        let a = Uuid::from_u128(1);
        let metadata = json!({ "mentions": [a.to_string(), "kaputt", 3] });
        assert_eq!(erwaehnte(&metadata), vec![a]);
        assert!(erwaehnte(&json!({})).is_empty());
    }
}
