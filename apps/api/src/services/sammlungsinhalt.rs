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
use crate::services::attachments::{sammlungen_der_bilder, schwaerzen, to_attachment_dto};
pub use crate::services::bearbeitung::ART_BEARBEITET;
use crate::services::bearbeitung::{self as bearbeitung, chat_unverteilt};

/// So viele abgeleitete Einträge kommen je Seite, wenn niemand etwas sagt –
/// und höchstens so viele. Weitere Seiten über den Zeiger (`nextCursor`):
/// Eine Grenze für die ganze Sammlung gibt es nicht.
pub const SEITE_VORGABE: i64 = 200;
pub const SEITE_MAX: i64 = 500;

pub const ART_NORMAL: &str = "normal";
pub const ART_CHAT: &str = "chat";
pub const ART_EIGENE: &str = "eigene";
/// Der Tresor (Migration 0116): fest, immer verschlüsselt, nur für die Besitzerin.
pub const ART_TRESOR: &str = "tresor";

/// Satz für alles, was an einer Chat-Sammlung oder „Meine Uploads“ nicht geht.
pub const FEST: &str = "Die Sammlung eines Chats, „Meine Uploads“, „Bearbeitete Dateien“ und der Tresor \
entstehen von selbst und bestehen, solange es den Chat bzw. das Konto gibt – umbenennen, verschieben, löschen oder teilen \
geht hier nicht. Leg dafür eine eigene Sammlung an.";

/// Satz, wenn jemand etwas direkt in eine Chat-Sammlung legen will.
pub const CHAT_NUR_UEBER_CHAT: &str = "In die Sammlung eines Chats kommt eine Datei, indem du sie \
im Chat teilst – dann gelten dieselben Regeln wie im Chat.";

/// Satz, wenn jemand Fremdes in „Meine Uploads“ legen will.
pub const EIGENE_NUR_EIGENES: &str = "In „Meine Uploads“ liegen nur Dateien, die du selbst \
hochgeladen hast.";

/// Ist das eine der von selbst entstehenden Sammlungen (Chat, „Meine
/// Uploads“, „Bearbeitete Dateien“ – Migration 0113, Tresor – 0116)?
pub fn ist_fest(art: &str) -> bool {
    art == ART_CHAT || art == ART_EIGENE || art == ART_BEARBEITET || art == ART_TRESOR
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
    /// Chat-Sammlung: aus einer Nachricht des Chats (`false`: eine bearbeitete
    /// Fassung, die bisher nur bei der Bearbeiterin steht).
    #[sqlx(default)]
    im_chat: bool,
}

/**
 * Was eine Person `{p}` von Nachricht `{m}` im Chat sieht – über ihre
 * Mitgliedschaft `cm` (Verlaufsgrenze). Dieselbe Regel wie
 * [`crate::services::anhaenge::SICHTBAR`], nur für einen frei wählbaren
 * Namen der Nachricht: Die Auswahl „je Datei die beste Fassung“ fragt dieselbe
 * Regel für eine zweite Nachricht.
 */
pub(crate) fn im_chat_sichtbar(m: &str, p: &str) -> String {
    format!(
        "{m}.deleted_at is null
         and ({m}.expires_at is null or {m}.expires_at > now())
         and ({m}.metadata ->> 'einmalAnsehen') is distinct from 'true'
         and (cm.sieht_ab is null or {m}.created_at >= cm.sieht_ab)
         and not exists (select 1 from message_hidden h
                          where h.message_id = {m}.id and h.user_id = {p})"
    )
}

/**
 * Welche Fassung `{a}` überhaupt in die Chat-Sammlung von `{p}` kommt: fertig,
 * kein Sticker, und – ausser für die Besitzerin – weder zurückgezogen noch
 * gesperrt noch für diese Person ausgeschlossen (Migration 0090). Was die
 * Besitzerin genommen hat, steht in der Sammlung nicht einmal als Platzhalter.
 */
pub(crate) fn chat_kandidat(a: &str, p: &str) -> String {
    format!(
        "{a}.status = 'ready' and {a}.kind <> 'sticker'
         and ({a}.besitzer_id = {p}
              or ({a}.zurueckgezogen_at is null
                  and not datei_verwehrt({a}.wurzel_id, {a}.besitzer_id, {p})))"
    )
}

/// „Meine Uploads“: Fassung `{a}` (mit ihrer Nachricht `{m}`, links
/// verbunden) liegt noch irgendwo – in einer Nachricht, einer Sammlung, an
/// einem Termin – oder ist eine bearbeitete Fassung (die liegt immer in
/// „Bearbeitete Dateien“, Migration 0113). Nie, was im Tresor liegt (0116).
pub(crate) fn eigene_platziert(a: &str, m: &str) -> String {
    format!(
        "{a}.status = 'ready' and {a}.kind <> 'sticker' and not {a}.im_tresor
         and ({m}.id is not null
              or exists (select 1 from collection_items i
                           join collections c on c.id = i.collection_id
                          where i.attachment_id = {a}.id and i.deleted_at is null
                            and c.deleted_at is null)
              or exists (select 1 from event_attachments ea where ea.attachment_id = {a}.id)
              or exists (select 1 from datei_bearbeitung bb where bb.wurzel_id = {a}.wurzel_id))"
    )
}

pub(crate) fn eigene_nachricht(a: &str, m: &str) -> String {
    format!(
        "left join messages {m}
           on {m}.id = {a}.message_id and {m}.deleted_at is null
          and ({m}.expires_at is null or {m}.expires_at > now())
          and ({m}.metadata ->> 'einmalAnsehen') is distinct from 'true'"
    )
}

/// Der Zeiger einer Seite: Zeitpunkt und Kennung des letzten Eintrags.
fn zeiger_lesen(zeiger: Option<&str>) -> AppResult<(Option<DateTime<Utc>>, Option<Uuid>)> {
    let Some(zeiger) = zeiger.filter(|z| !z.is_empty()) else {
        return Ok((None, None));
    };
    let falsch = || AppError::bad_request("Ungültiger Zeiger");
    let (zeit, id) = zeiger.split_once('_').ok_or_else(falsch)?;
    let zeit = DateTime::parse_from_rfc3339(zeit)
        .map_err(|_| falsch())?
        .with_timezone(&Utc);
    Ok((Some(zeit), Some(Uuid::parse_str(id).map_err(|_| falsch())?)))
}

fn zeiger_schreiben(zeile: &Zeile) -> String {
    format!(
        "{}_{}",
        zeile
            .seit
            .to_rfc3339_opts(chrono::SecondsFormat::Micros, true),
        zeile.anhang.id
    )
}

/// Was in der Chat-Sammlung bzw. in „Meine Uploads“ liegt – für `betrachter`,
/// die erste Seite (siehe [`abgeleitet_seite`]).
pub async fn abgeleitet(
    pool: &PgPool,
    config: &Config,
    sammlung: &CollectionRow,
    betrachter: Uuid,
    ausser: &[Uuid],
) -> AppResult<Vec<CollectionItemDto>> {
    Ok(
        abgeleitet_seite(pool, config, sammlung, betrachter, ausser, None, SEITE_MAX)
            .await?
            .0,
    )
}

/**
 * Eine Seite der Chat-Sammlung bzw. von „Meine Uploads“ – für `betrachter`,
 * neueste zuerst, dazu der Zeiger auf die nächste Seite (oder `None`).
 *
 * Seitenweise über einen Zeiger (`seit`, Kennung) statt mit Versatz: Kommt
 * oben etwas dazu, verrutscht nichts. Je Datei (Familie) EINE Fassung – die
 * beste: die der Besitzerin vor einem Verweis, dann die neueste (im Chat)
 * bzw. das Original, dann die älteste („Meine Uploads“). Die Auswahl steht als
 * `not exists (bessere Fassung)` in der Abfrage selbst und nicht als
 * `distinct on` über alles – sonst rechnete jede Seite die ganze Sammlung.
 *
 * EINE Abfrage für den Inhalt, dazu höchstens eine für die Namen der
 * Platzhalter. `ausser`: Anhänge, die schon als echter Eintrag kommen – ihre
 * Familie wird hier nicht noch einmal gezeigt.
 */
pub async fn abgeleitet_seite(
    pool: &PgPool,
    config: &Config,
    sammlung: &CollectionRow,
    betrachter: Uuid,
    ausser: &[Uuid],
    nach: Option<&str>,
    anzahl: i64,
) -> AppResult<(Vec<CollectionItemDto>, Option<String>)> {
    let anzahl = anzahl.clamp(1, SEITE_MAX);
    let (nach_zeit, nach_id) = zeiger_lesen(nach)?;
    let (mut zeilen, herkunft, stufe) = match sammlung.art.as_str() {
        ART_CHAT => {
            let Some(chat) = sammlung.conversation_id else {
                return Ok((Vec::new(), None));
            };
            let sicht_m = im_chat_sichtbar("m", "$2");
            let sicht_n = im_chat_sichtbar("n", "$2");
            let kandidat_a = chat_kandidat("a", "$2");
            let kandidat_b = chat_kandidat("b", "$2");
            let unverteilt = chat_unverteilt("a", "b", "$1", "$2");
            // Dazu, nur für die Bearbeiterin: bearbeitete Fassungen, deren
            // Editor in diesem Chat aufging und die sie (noch) nicht geteilt
            // hat. Jeder Zweig sortiert und begrenzt für sich, der Zeiger gilt
            // für beide.
            let zeilen = sqlx::query_as::<_, Zeile>(&format!(
                "(select a.*, m.id as nachricht_id, m.sender_id as von, m.created_at as seit,
                        case when a.gewaehrt or a.besitzer_id = $2 then false
                             else not darf_anhang_sehen(a.id, $2) end as verschlossen,
                        true as im_chat
                   from conversation_members cm
                   join messages m on m.conversation_id = cm.conversation_id
                   join attachments a on a.message_id = m.id
                  where cm.conversation_id = $1 and cm.user_id = $2
                    and {sicht_m}
                    and {kandidat_a}
                    and a.wurzel_id not in (select f.wurzel_id from attachments f
                                             where f.id = any($3) and f.wurzel_id is not null)
                    and not exists (
                      select 1 from attachments b join messages n on n.id = b.message_id
                       where b.wurzel_id = a.wurzel_id and b.id <> a.id
                         and n.conversation_id = $1
                         and {sicht_n}
                         and {kandidat_b}
                         and (b.gewaehrt, n.created_at, b.id) > (a.gewaehrt, m.created_at, a.id))
                    and ($4::timestamptz is null or (m.created_at, a.id) < ($4, $5))
                  order by m.created_at desc, a.id desc
                  limit $6)
                 union all
                 (select a.*, null::uuid as nachricht_id, a.uploader_id as von,
                         a.created_at as seit, false as verschlossen, false as im_chat
                    from datei_bearbeitung b
                    join attachments a on a.id = b.wurzel_id
                    join conversation_members cm on cm.conversation_id = $1 and cm.user_id = $2
                   where {unverteilt}
                     and a.wurzel_id not in (select f.wurzel_id from attachments f
                                              where f.id = any($3) and f.wurzel_id is not null)
                     and ($4::timestamptz is null or (a.created_at, a.id) < ($4, $5))
                   order by a.created_at desc, a.id desc
                   limit $6)
                 order by seit desc, id desc
                 limit $6"
            ))
            .bind(chat)
            .bind(betrachter)
            .bind(ausser)
            .bind(nach_zeit)
            .bind(nach_id)
            .bind(anzahl + 1)
            .fetch_all(pool)
            .await?;
            (zeilen, ART_CHAT, "view")
        }
        ART_EIGENE => {
            // Nur die Besitzerin selbst; jeder andere bekäme ohnehin nichts.
            if sammlung.created_by != Some(betrachter) {
                return Ok((Vec::new(), None));
            }
            let nachricht_m = eigene_nachricht("a", "m");
            let nachricht_n = eigene_nachricht("b", "n");
            let platziert_a = eigene_platziert("a", "m");
            let platziert_b = eigene_platziert("b", "n");
            let zeilen = sqlx::query_as::<_, Zeile>(&format!(
                "select a.*, m.id as nachricht_id, a.uploader_id as von, a.created_at as seit,
                        false as verschlossen
                   from attachments a
                   {nachricht_m}
                  where a.besitzer_id = $1
                    and {platziert_a}
                    and a.wurzel_id not in (select f.wurzel_id from attachments f
                                             where f.id = any($2) and f.wurzel_id is not null)
                    and not exists (
                      select 1 from attachments b
                      {nachricht_n}
                       where b.wurzel_id = a.wurzel_id and b.id <> a.id
                         and b.besitzer_id = $1
                         and {platziert_b}
                         and ((b.quelle_id is null and a.quelle_id is not null)
                              or ((b.quelle_id is null) = (a.quelle_id is null)
                                  and (b.created_at, b.id) < (a.created_at, a.id))))
                    and ($3::timestamptz is null or (a.created_at, a.id) < ($3, $4))
                  order by a.created_at desc, a.id desc
                  limit $5"
            ))
            .bind(betrachter)
            .bind(ausser)
            .bind(nach_zeit)
            .bind(nach_id)
            .bind(anzahl + 1)
            .fetch_all(pool)
            .await?;
            (zeilen, ART_EIGENE, "own")
        }
        ART_BEARBEITET => {
            return bearbeitung::sammlung_seite(pool, config, sammlung, betrachter, nach, anzahl)
                .await
        }
        _ => return Ok((Vec::new(), None)),
    };
    let weiter = if zeilen.len() as i64 > anzahl {
        zeilen.truncate(anzahl as usize);
        zeilen.last().map(zeiger_schreiben)
    } else {
        None
    };

    let verschlossen: Vec<Uuid> = zeilen
        .iter()
        .filter(|z| z.verschlossen)
        .map(|z| z.anhang.id)
        .collect();
    let mut wo = sammlungen_der_bilder(pool, &verschlossen).await?;

    let eintraege = zeilen
        .into_iter()
        .map(|z| {
            let mut dto = to_attachment_dto(&z.anhang, config);
            if z.verschlossen {
                schwaerzen(&mut dto, wo.remove(&z.anhang.id));
            } else if herkunft == ART_CHAT && dto.bearbeitet_aus.is_some() {
                dto.im_chat_geteilt = Some(z.im_chat);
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
        .collect();
    Ok((eintraege, weiter))
}

/**
 * Wie viele Dateien in diesen festen Sammlungen liegen – EINE Abfrage je Art,
 * und GENAU so viele, wie die Sammlung für `betrachter` zeigt: je Datei
 * einmal, ab der eigenen Verlaufsgrenze, ohne „für mich gelöscht“, ohne
 * Zurückgezogenes, Gesperrtes und Dateien, von denen die Person ausgeschlossen
 * ist – Platzhalter („Freigabe fehlt“) zählen mit, sie stehen ja da.
 *
 * Dieselben Bausteine wie [`abgeleitet_seite`]; dort wählt `not exists` je
 * Datei eine Fassung, hier zählt `count(distinct wurzel_id)` dieselbe Menge.
 */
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
        let sicht_m = im_chat_sichtbar("m", "$2");
        let kandidat_a = chat_kandidat("a", "$2");
        let unverteilt = chat_unverteilt("a", "b", "c.conversation_id", "$2");
        let zeilen: Vec<(Uuid, i64)> = sqlx::query_as(&format!(
            "select x.id, count(distinct x.wurzel_id) from (
               select c.id, a.wurzel_id
                 from collections c
                 join conversation_members cm
                   on cm.conversation_id = c.conversation_id and cm.user_id = $2
                 join messages m on m.conversation_id = c.conversation_id
                 join attachments a on a.message_id = m.id
                where c.art = 'chat' and c.deleted_at is null and c.conversation_id = any($1)
                  and {sicht_m}
                  and {kandidat_a}
               union all
               select c.id, a.wurzel_id
                 from collections c
                 join conversation_members cm
                   on cm.conversation_id = c.conversation_id and cm.user_id = $2
                 join datei_bearbeitung b on b.chat_id = c.conversation_id
                 join attachments a on a.id = b.wurzel_id
                where c.art = 'chat' and c.deleted_at is null and c.conversation_id = any($1)
                  and {unverteilt}
             ) x
             group by x.id"
        ))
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
        let nachricht_m = eigene_nachricht("a", "m");
        let platziert_a = eigene_platziert("a", "m");
        let anzahl: i64 = sqlx::query_scalar(&format!(
            "select count(distinct a.wurzel_id)
               from attachments a
               {nachricht_m}
              where a.besitzer_id = $1 and {platziert_a}"
        ))
        .bind(betrachter)
        .fetch_one(pool)
        .await?;
        raus.insert(eigene.id, anzahl);
    }
    if let Some(bearbeitet) = sammlungen
        .iter()
        .find(|s| s.art == ART_BEARBEITET && s.created_by == Some(betrachter))
    {
        raus.insert(bearbeitet.id, bearbeitung::zaehlen(pool, betrachter).await?);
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
