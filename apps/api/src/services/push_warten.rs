//! Mitteilungen zu Nachrichten, die noch hinausmüssen (Migration 0131).
//!
//! `notify` legt je Person eine Zeile an, dieser Dienst schickt sie. Eine
//! Zeile verschwindet erst, wenn die Mitteilung angenommen, die Nachricht
//! gelesen oder gelöscht oder die Frist um ist:
//!
//! * **Chat gerade offen:** Es wird gewartet statt verworfen. Wer die App eben
//!   schloss, gilt noch bis zu [`notify::CHAT_OFFEN_SEKUNDEN`] als da.
//! * **Der Push-Dienst antwortet nicht:** neuer Versuch, nur bei den Geräten,
//!   bei denen es scheiterte.
//! * **Neustart:** Die Zeilen stehen in der Datenbank.
//!
//! Beansprucht wird mit einer Pacht ([`PACHT_S`]): Bricht der Versand mittendrin
//! ab, ist die Zeile danach wieder fällig. Doppelt gezeigt wird nichts, alle
//! Mitteilungen eines Chats teilen sich auf dem Gerät einen `tag`.

use std::sync::Arc;
use std::time::Duration;

use sqlx::PgPool;
use uuid::Uuid;

use crate::dto::PushPayload;
use crate::error::AppResult;
use crate::push::PushService;
use crate::state::AppState;

const TAKT: Duration = Duration::from_secs(5);
const PACHT_S: i32 = 120;
/// So viele Versuche; danach (rund eine Stunde) ist Schluss.
const VERSUCHE: i16 = 7;
const JE_RUNDE: i64 = 200;

/// Nach dem wievielten Fehlschlag wie lange gewartet wird.
fn pause_s(versuche: i16) -> i32 {
    match versuche {
        ..=1 => 15,
        2 => 60,
        3 => 180,
        4 => 600,
        _ => 1500,
    }
}

pub async fn vormerken(
    pool: &PgPool,
    nachricht: Uuid,
    chat: Uuid,
    ziele: &[(Vec<Uuid>, PushPayload)],
    frist: Duration,
) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    for (personen, payload) in ziele {
        sqlx::query(
            "insert into push_warten (nachricht_id, person, chat, payload, faellig_at)
             select $1, p, $2, $4, now() + make_interval(secs => $5)
               from unnest($3::uuid[]) p
             on conflict (nachricht_id, person) do nothing",
        )
        .bind(nachricht)
        .bind(chat)
        .bind(personen)
        .bind(serde_json::to_value(payload).unwrap_or_default())
        .bind(frist.as_secs_f64())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Zeile {
    nachricht_id: Uuid,
    person: Uuid,
    payload: serde_json::Value,
    geraete: Option<Vec<Uuid>>,
    versuche: i16,
}

/// Schickt, was fällig ist; mit `nur` allein die Mitteilungen zu dieser
/// Nachricht. Gibt zurück, wie viele Zeilen in Arbeit waren.
pub async fn versenden(
    pool: &PgPool,
    push: &Arc<PushService>,
    nur: Option<Uuid>,
) -> AppResult<usize> {
    if !push.enabled() {
        return Ok(0);
    }
    // Gelesen, ausgetreten oder zu alt: erledigt.
    sqlx::query(
        "delete from push_warten w
          where w.faellig_at <= now() and ($1::uuid is null or w.nachricht_id = $1)
            and (w.erstellt_at < now() - make_interval(secs => $2)
                 or not exists (
                   select 1 from conversation_members cm
                    where cm.conversation_id = w.chat and cm.user_id = w.person
                      and (cm.last_read_message_id is null
                           or cm.last_read_message_id < w.nachricht_id))
                 or exists (
                   select 1 from messages m
                     join strang_teilnahmen t on t.strang_id = m.strang_id
                    where m.id = w.nachricht_id and t.user_id = w.person
                      and t.gelesen_bis >= m.id)
                 or exists (
                   select 1 from messages m
                    where m.id = w.nachricht_id and m.deleted_at is not null))",
    )
    .bind(nur)
    .bind(f64::from(crate::push::TTL))
    .execute(pool)
    .await?;
    // Der Chat ist gerade offen: noch einmal nachsehen, sobald die Meldung
    // darüber abgelaufen wäre.
    sqlx::query(
        "update push_warten w set faellig_at = o.bis + interval '1 second'
           from (select user_id, conversation_id, max(bis) as bis from chat_offen
                  where bis > now() group by 1, 2) o
          where w.faellig_at <= now() and ($1::uuid is null or w.nachricht_id = $1)
            and o.user_id = w.person and o.conversation_id = w.chat",
    )
    .bind(nur)
    .execute(pool)
    .await?;
    let zeilen: Vec<Zeile> = sqlx::query_as(
        "update push_warten w
            set faellig_at = now() + make_interval(secs => $2), versuche = w.versuche + 1
           from (select nachricht_id, person from push_warten
                  where faellig_at <= now() and ($1::uuid is null or nachricht_id = $1)
                  order by faellig_at limit $3 for update skip locked) f
          where w.nachricht_id = f.nachricht_id and w.person = f.person
          returning w.nachricht_id, w.person, w.payload, w.geraete, w.versuche",
    )
    .bind(nur)
    .bind(f64::from(PACHT_S))
    .bind(JE_RUNDE)
    .fetch_all(pool)
    .await?;
    let anzahl = zeilen.len();

    // Dieselbe Mitteilung an viele: ein Versand.
    let mut gruppen: Vec<Vec<Zeile>> = Vec::new();
    for zeile in zeilen {
        let passt = gruppen.iter_mut().find(|g| {
            zeile.geraete.is_none()
                && g[0].geraete.is_none()
                && g[0].nachricht_id == zeile.nachricht_id
                && g[0].payload == zeile.payload
        });
        match passt {
            Some(gruppe) => gruppe.push(zeile),
            None => gruppen.push(vec![zeile]),
        }
    }
    for gruppe in gruppen {
        let erste = &gruppe[0];
        let nachricht = erste.nachricht_id;
        let personen: Vec<Uuid> = gruppe.iter().map(|z| z.person).collect();
        let gescheitert = match serde_json::from_value::<PushPayload>(erste.payload.clone()) {
            Ok(payload) => {
                push.senden_an(pool, &personen, &payload, erste.geraete.as_deref())
                    .await
                    .gescheitert
            }
            Err(fehler) => {
                tracing::warn!(%fehler, "Vorgemerkte Mitteilung nicht lesbar");
                Vec::new()
            }
        };
        let mut fertig: Vec<Uuid> = Vec::new();
        for zeile in &gruppe {
            let geraete: Vec<Uuid> = gescheitert
                .iter()
                .filter(|(person, _)| *person == zeile.person)
                .map(|(_, geraet)| *geraet)
                .collect();
            if geraete.is_empty() || zeile.versuche >= VERSUCHE {
                fertig.push(zeile.person);
                continue;
            }
            sqlx::query(
                "update push_warten
                    set geraete = $3, faellig_at = now() + make_interval(secs => $4)
                  where nachricht_id = $1 and person = $2",
            )
            .bind(nachricht)
            .bind(zeile.person)
            .bind(&geraete)
            .bind(f64::from(pause_s(zeile.versuche)))
            .execute(pool)
            .await?;
        }
        sqlx::query("delete from push_warten where nachricht_id = $1 and person = any($2)")
            .bind(nachricht)
            .bind(&fertig)
            .execute(pool)
            .await?;
    }
    Ok(anzahl)
}

/// Etwa stündlich räumt der Dienst das Protokoll auf.
const AUFRAEUMEN_ALLE: u32 = 720;

pub fn starten(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        for runde in (0..AUFRAEUMEN_ALLE).cycle() {
            tokio::time::sleep(TAKT).await;
            // Instanz angehalten oder gelöscht (`instanzen::Instanzen::anhalten`).
            if state.pool.is_closed() {
                break;
            }
            if runde == 0 {
                if let Err(fehler) = crate::push::protokoll::aufraeumen(&state.pool).await {
                    tracing::warn!(%fehler, "Mitteilungs-Protokoll nicht aufgeräumt");
                }
            }
            let fuer = state.clone();
            match tokio::spawn(async move { versenden(&fuer.pool, &fuer.push, None).await }).await {
                Ok(Ok(_)) => {}
                Ok(Err(fehler)) => tracing::warn!(%fehler, "Vorgemerkte Mitteilungen gescheitert"),
                Err(fehler) => tracing::error!(%fehler, "Vorgemerkte Mitteilungen abgebrochen"),
            }
        }
    })
}
