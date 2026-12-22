//! Die Sammlung eines Chats und „Meine Uploads“ – Inhalt beim Lesen abgeleitet.
//!
//! # Warum abgeleitet und nicht als Einträge verbucht
//!
//! Die Chat-Sammlung zeigt, was im Chat geschickt wurde, und zwar genau so,
//! wie es die lesende Person im Verlauf sieht. Lägen dafür Zeilen in
//! `collection_items`, griffe für sie der Sammlungsweg von `anhang_gruende` –
//! und der kennt weder die Verlaufsgrenze (`sieht_ab`) noch den Unterschied
//! zwischen einem vom Besitzer geteilten Bild und einem blossen Verweis. Wer
//! neu in den Chat kommt, sähe dann alte Bilder, und ein fremder Verweis wäre
//! auf einmal für alle offen: beides genau das, was die Regeln verhindern.
//!
//! Abgeleitet gilt dagegen EINE Regel: [`crate::services::anhaenge::SICHTBAR`]
//! für die Auswahl und `darf_anhang_sehen` für die Frage „Bild oder
//! Platzhalter?“. Beitreten, Austreten, Löschen, Leeren – nichts davon muss
//! hier nachgetragen werden, es gilt beim nächsten Lesen von selbst.
//!
//! „Meine Uploads“ ebenso: alles, was der Person gehört (`besitzer_id`) und
//! noch irgendwo liegt. Sichtbar ist es ihr ohnehin über den Besitz.
//!
//! In beiden Fällen kommt jedes Bild einmal vor – je Familie (`wurzel_id`),
//! nicht je Zeile –, und alles zeigt auf dieselben Bytes.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::config::Config;
use crate::db::{AttachmentRow, CollectionRow};
use crate::dto::CollectionItemDto;
use crate::error::{AppError, AppResult};
use crate::services::anhaenge::SICHTBAR;
use crate::services::attachments::{sammlungen_der_bilder, schwaerzen, to_attachment_dto};

/// Mehr zeigt eine abgeleitete Sammlung nicht auf einmal (die neuesten).
pub const ABGELEITET_MAX: i64 = 2000;

pub const ART_NORMAL: &str = "normal";
pub const ART_CHAT: &str = "chat";
pub const ART_EIGENE: &str = "eigene";

/// Satz für alles, was an einer Chat-Sammlung oder „Meine Uploads“ nicht geht.
pub const FEST: &str = "Die Sammlung eines Chats und „Meine Uploads“ entstehen von selbst – \
umbenennen, verschieben, löschen oder teilen geht hier nicht. Leg dafür eine eigene Sammlung an.";

/// Satz, wenn jemand etwas direkt in eine Chat-Sammlung legen will.
pub const CHAT_NUR_UEBER_CHAT: &str = "In die Sammlung eines Chats kommt eine Datei, indem du sie \
im Chat teilst – dann gelten dieselben Regeln wie im Chat.";

/// Satz, wenn jemand Fremdes in „Meine Uploads“ legen will.
pub const EIGENE_NUR_EIGENES: &str = "In „Meine Uploads“ liegen nur Dateien, die du selbst \
hochgeladen hast.";

/// Ist das eine der beiden von selbst entstehenden Sammlungen?
pub fn ist_fest(art: &str) -> bool {
    art == ART_CHAT || art == ART_EIGENE
}

/// Wirft bei Umbenennen, Löschen, Teilen u. ä. einer festen Sammlung.
pub fn nicht_fest(art: &str) -> AppResult<()> {
    if ist_fest(art) {
        return Err(AppError::forbidden(FEST));
    }
    Ok(())
}

/// Die Sammlung dieses Chats – legt sie an, falls sie (warum auch immer) fehlt.
/// Die Mitgliedschaft prüft der Aufrufer.
pub async fn chat_sammlung(pool: &PgPool, conversation_id: Uuid) -> AppResult<Uuid> {
    sqlx::query(
        "insert into collections (id, conversation_id, name, member_level, created_by, art)
         select $2, c.id, coalesce(nullif(c.title, ''), 'Chat'), 'view', null, 'chat'
           from conversations c where c.id = $1
         on conflict (conversation_id) where art = 'chat' and deleted_at is null do nothing",
    )
    .bind(conversation_id)
    .bind(Uuid::now_v7())
    .execute(pool)
    .await?;
    sqlx::query_scalar(
        "select id from collections
          where art = 'chat' and conversation_id = $1 and deleted_at is null",
    )
    .bind(conversation_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("Chat nicht gefunden"))
}

/// „Meine Uploads“ dieser Person – legt sie an, falls sie fehlt.
pub async fn eigene_sammlung(pool: &PgPool, user_id: Uuid) -> AppResult<Uuid> {
    sqlx::query(
        "insert into collections (id, name, member_level, created_by, art)
         values ($2, 'Meine Uploads', 'none', $1, 'eigene')
         on conflict (created_by) where art = 'eigene' and deleted_at is null do nothing",
    )
    .bind(user_id)
    .bind(Uuid::now_v7())
    .execute(pool)
    .await?;
    Ok(sqlx::query_scalar(
        "select id from collections where art = 'eigene' and created_by = $1 and deleted_at is null",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?)
}

#[derive(sqlx::FromRow)]
struct Zeile {
    #[sqlx(flatten)]
    anhang: AttachmentRow,
    nachricht_id: Option<Uuid>,
    von: Option<Uuid>,
    seit: DateTime<Utc>,
    verschlossen: bool,
}

/// Was in der Chat-Sammlung bzw. in „Meine Uploads“ liegt – für `betrachter`.
///
/// EINE Abfrage für den Inhalt, dazu höchstens eine für die Namen der
/// Platzhalter. `ausser`: Anhänge, die schon als echter Eintrag kommen – ihre
/// Familie wird hier nicht noch einmal gezeigt.
pub async fn abgeleitet(
    pool: &PgPool,
    config: &Config,
    sammlung: &CollectionRow,
    betrachter: Uuid,
    ausser: &[Uuid],
) -> AppResult<Vec<CollectionItemDto>> {
    let (zeilen, herkunft, stufe) = match sammlung.art.as_str() {
        ART_CHAT => {
            let Some(chat) = sammlung.conversation_id else {
                return Ok(Vec::new());
            };
            // `$1` Chat, `$2` Person: so erwartet es SICHTBAR.
            let zeilen = sqlx::query_as::<_, Zeile>(&format!(
                "select * from (
                   select distinct on (a.wurzel_id)
                          a.*, m.id as nachricht_id, m.sender_id as von, m.created_at as seit,
                          case when a.gewaehrt or a.besitzer_id = $2 then false
                               else not darf_anhang_sehen(a.id, $2) end as verschlossen
                     from messages m
                     join attachments a on a.message_id = m.id
                    where {SICHTBAR}
                      and a.status = 'ready' and a.kind <> 'sticker'
                      and a.wurzel_id not in (select f.wurzel_id from attachments f
                                               where f.id = any($3) and f.wurzel_id is not null)
                    order by a.wurzel_id, a.gewaehrt desc, m.created_at desc
                 ) x
                 order by seit desc, id desc
                 limit $4"
            ))
            .bind(chat)
            .bind(betrachter)
            .bind(ausser)
            .bind(ABGELEITET_MAX)
            .fetch_all(pool)
            .await?;
            (zeilen, ART_CHAT, "view")
        }
        ART_EIGENE => {
            // Nur die Besitzerin selbst; jeder andere bekäme ohnehin nichts.
            if sammlung.created_by != Some(betrachter) {
                return Ok(Vec::new());
            }
            let zeilen = sqlx::query_as::<_, Zeile>(
                "select * from (
                   select distinct on (a.wurzel_id)
                          a.*, m.id as nachricht_id, a.uploader_id as von, a.created_at as seit,
                          false as verschlossen
                     from attachments a
                     left join messages m
                       on m.id = a.message_id and m.deleted_at is null
                      and (m.expires_at is null or m.expires_at > now())
                      and (m.metadata ->> 'einmalAnsehen') is distinct from 'true'
                    where a.besitzer_id = $1
                      and a.status = 'ready' and a.kind <> 'sticker'
                      and a.wurzel_id not in (select f.wurzel_id from attachments f
                                               where f.id = any($2) and f.wurzel_id is not null)
                      and (
                        m.id is not null
                        or exists (select 1 from collection_items i
                                     join collections c on c.id = i.collection_id
                                    where i.attachment_id = a.id and i.deleted_at is null
                                      and c.deleted_at is null)
                        or exists (select 1 from event_attachments ea where ea.attachment_id = a.id)
                      )
                    order by a.wurzel_id, (a.quelle_id is null) desc, a.created_at asc
                 ) x
                 order by seit desc, id desc
                 limit $3",
            )
            .bind(betrachter)
            .bind(ausser)
            .bind(ABGELEITET_MAX)
            .fetch_all(pool)
            .await?;
            (zeilen, ART_EIGENE, "own")
        }
        _ => return Ok(Vec::new()),
    };

    let verschlossen: Vec<Uuid> = zeilen
        .iter()
        .filter(|z| z.verschlossen)
        .map(|z| z.anhang.id)
        .collect();
    let mut wo = sammlungen_der_bilder(pool, &verschlossen).await?;

    Ok(zeilen
        .into_iter()
        .map(|z| {
            let mut dto = to_attachment_dto(&z.anhang, config);
            if z.verschlossen {
                schwaerzen(&mut dto, wo.remove(&z.anhang.id));
            }
            CollectionItemDto {
                id: z.anhang.id,
                collection_id: sammlung.id,
                added_by: z.von,
                title: None,
                note: None,
                message_id: z.nachricht_id,
                sort_key: 0,
                my_level: stufe.to_string(),
                attachment: dto,
                freigegeben: true,
                besitzer_id: z.anhang.besitzer_id,
                herkunft,
                created_at: z.seit,
                updated_at: z.seit,
            }
        })
        .collect())
}

/// Wie viele Dateien in diesen festen Sammlungen liegen – EINE Abfrage je Art.
///
/// Für Chats grob (ohne „für mich gelöscht“ und ohne Unterschied zwischen Bild
/// und Platzhalter): Es ist die Zahl neben dem Namen, keine Zugriffsfrage.
pub async fn zaehlen(
    pool: &PgPool,
    sammlungen: &[&CollectionRow],
    betrachter: Uuid,
) -> AppResult<HashMap<Uuid, i64>> {
    let mut raus = HashMap::new();
    let chats: Vec<Uuid> = sammlungen
        .iter()
        .filter(|s| s.art == ART_CHAT)
        .filter_map(|s| s.conversation_id)
        .collect();
    if !chats.is_empty() {
        let zeilen: Vec<(Uuid, i64)> = sqlx::query_as(
            "select c.id, count(distinct a.wurzel_id)
               from collections c
               join conversation_members cm
                 on cm.conversation_id = c.conversation_id and cm.user_id = $2
               join messages m on m.conversation_id = c.conversation_id
               join attachments a on a.message_id = m.id
              where c.art = 'chat' and c.deleted_at is null and c.conversation_id = any($1)
                and m.deleted_at is null
                and (m.expires_at is null or m.expires_at > now())
                and (m.metadata ->> 'einmalAnsehen') is distinct from 'true'
                and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
                and a.status = 'ready' and a.kind <> 'sticker'
              group by c.id",
        )
        .bind(&chats)
        .bind(betrachter)
        .fetch_all(pool)
        .await?;
        raus.extend(zeilen);
    }
    if let Some(eigene) = sammlungen
        .iter()
        .find(|s| s.art == ART_EIGENE && s.created_by == Some(betrachter))
    {
        let anzahl: i64 = sqlx::query_scalar(
            "select count(distinct a.wurzel_id)
               from attachments a
               left join messages m
                 on m.id = a.message_id and m.deleted_at is null
                and (m.expires_at is null or m.expires_at > now())
                and (m.metadata ->> 'einmalAnsehen') is distinct from 'true'
              where a.besitzer_id = $1 and a.status = 'ready' and a.kind <> 'sticker'
                and (
                  m.id is not null
                  or exists (select 1 from collection_items i
                               join collections c on c.id = i.collection_id
                              where i.attachment_id = a.id and i.deleted_at is null
                                and c.deleted_at is null)
                  or exists (select 1 from event_attachments ea where ea.attachment_id = a.id)
                )",
        )
        .bind(betrachter)
        .fetch_one(pool)
        .await?;
        raus.insert(eigene.id, anzahl);
    }
    Ok(raus)
}

/// Der Name einer Chat-Sammlung ist der des Chats – im Direktchat also der
/// der anderen Person, und damit je Betrachter verschieden. EINE Abfrage.
pub async fn chat_namen(
    pool: &PgPool,
    sammlungen: &[Uuid],
    betrachter: Uuid,
) -> AppResult<HashMap<Uuid, String>> {
    if sammlungen.is_empty() {
        return Ok(HashMap::new());
    }
    let zeilen: Vec<(Uuid, String)> = sqlx::query_as(
        "select s.id,
                coalesce(nullif(k.title, ''),
                         (select u.display_name from conversation_members cm
                            join users u on u.id = cm.user_id
                           where cm.conversation_id = k.id and cm.user_id <> $2
                           order by cm.joined_at limit 1),
                         'Chat')
           from collections s join conversations k on k.id = s.conversation_id
          where s.id = any($1) and s.art = 'chat'",
    )
    .bind(sammlungen)
    .bind(betrachter)
    .fetch_all(pool)
    .await?;
    Ok(zeilen.into_iter().collect())
}
