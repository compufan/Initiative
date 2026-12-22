//! Besitz und Leihe – wer etwas hat, wer es sehen darf, und **warum**.
//!
//! # Der Gedanke
//!
//! Jeder Gegenstand in dieser App hat einen Besitzer: den, der ihn angelegt
//! oder hochgeladen hat. Und er kann verliehen werden – an ein Gespräch, an
//! eine Sammlung, an die Eingeladenen eines Termins. Wer ihn sehen darf, ist
//! damit keine Frage der Kenntnis einer Kennung mehr, sondern eine Frage nach
//! einer Leihe.
//!
//! # Abgeleitet, nicht verbucht – und warum
//!
//! Naheliegend wäre eine Tabelle `leihen`: eine Zeile je Ausleihe, Rücknahme
//! heisst löschen. Das wäre gut nachzuschlagen und schlecht zu pflegen.
//! Jeder Beitritt zu einer Gruppe müsste Leihen für **jeden vergangenen**
//! Anhang nachtragen, jeder Austritt sie wieder einsammeln, und jede
//! vergessene Rücknahme wäre ein stiller, offener Zugriff. Doppelt geführter
//! Zustand läuft auseinander, und dieser hier liefe in die gefährliche
//! Richtung auseinander.
//!
//! Deshalb wird die Leihe **abgeleitet**: aus der Mitgliedschaft, die es
//! ohnehin gibt, aus den Rechten an einer Sammlung, aus der Einladung zu
//! einem Termin. Damit gilt sie immer genau jetzt – und der rückwirkende
//! Entzug beim Verlassen eines Gesprächs kostet keine Zeile Pflegearbeit.
//!
//! Was einer Tabelle voraus wäre, ist die Nachvollziehbarkeit. Genau die
//! liefert dieses Modul nach: nicht nur *ob*, sondern *warum* – und über
//! [`wer_sieht_anhang`] auch die Gegenrichtung, also den ganzen Kreis.

use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

/// Woher ein Recht kommt. Die Antwort auf „warum darf ich das sehen?".
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "art", rename_all = "camelCase")]
pub enum Grund {
    /// Selbst hochgeladen.
    Besitz,
    /// Hängt an einer Nachricht in einem Gespräch, in dem die Person ist.
    Gespraech { gespraech: Uuid },
    /// Profilbild – das sieht jede angemeldete Person.
    Profilbild,
    /// Bild einer Gruppe, in der die Person ist.
    Gruppenbild { gespraech: Uuid },
    /// Sticker aus einem öffentlichen Paket.
    StickerOeffentlich,
    /// Sticker aus einem eigenen Paket.
    StickerEigenesPaket,
    /// Sticker, der in einem Gespräch der Person verschickt wurde.
    StickerImGespraech { gespraech: Uuid },
    /// Liegt in einer Sammlung, die die Person sehen darf.
    Sammlung { sammlung: Uuid },
    /// Ausdrückliches Recht an genau dieser einen Datei.
    Einzelrecht,
    /// Dokument an einem Termin, den die Person sehen darf.
    Termin { termin: Uuid },
    /// Beleg im Kassenbuch eines Chats, in dem die Person ist.
    Kasse { gespraech: Uuid },
    /// Kein Recht.
    Keins,
}

impl Grund {
    /// Ein Satz, den man einem Menschen zeigen kann.
    pub fn satz(&self) -> String {
        match self {
            Grund::Besitz => "selbst hochgeladen".into(),
            Grund::Gespraech { .. } => "hängt an einer Nachricht in einem gemeinsamen Chat".into(),
            Grund::Profilbild => "ist ein Profilbild – das sieht jede angemeldete Person".into(),
            Grund::Gruppenbild { .. } => "ist das Bild einer gemeinsamen Gruppe".into(),
            Grund::StickerOeffentlich => "Sticker aus einem öffentlichen Paket".into(),
            Grund::StickerEigenesPaket => "Sticker aus dem eigenen Paket".into(),
            Grund::StickerImGespraech { .. } => "Sticker, der in einem gemeinsamen Chat kam".into(),
            Grund::Sammlung { .. } => "liegt in einer Sammlung mit Zugriff".into(),
            Grund::Einzelrecht => "ausdrücklich für genau diese Datei freigegeben".into(),
            Grund::Termin { .. } => "Dokument an einem Termin mit Zugriff".into(),
            Grund::Kasse { .. } => "Beleg im Kassenbuch eines gemeinsamen Chats".into(),
            Grund::Keins => "kein Zugriff".into(),
        }
    }

    pub fn erlaubt(&self) -> bool {
        !matches!(self, Grund::Keins)
    }
}

/// Was die Abfrage über einen Anhang und eine Person sagt.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Auskunft {
    pub besitzer: Option<Uuid>,
    pub grund: Grund,
}

/// Eine Zeile aus der Datenbank: der Grund als Text plus der Bezug.
#[derive(Debug, sqlx::FromRow)]
struct GrundZeile {
    art: String,
    bezug: Option<Uuid>,
}

fn zu_grund(zeile: GrundZeile) -> Grund {
    match (zeile.art.as_str(), zeile.bezug) {
        ("besitz", _) => Grund::Besitz,
        ("gespraech", Some(id)) => Grund::Gespraech { gespraech: id },
        ("profilbild", _) => Grund::Profilbild,
        ("gruppenbild" | "gruppenbild_link", Some(id)) => Grund::Gruppenbild { gespraech: id },
        ("sticker_oeffentlich", _) => Grund::StickerOeffentlich,
        ("sticker_eigenes", _) => Grund::StickerEigenesPaket,
        ("sticker_gespraech", Some(id)) => Grund::StickerImGespraech { gespraech: id },
        ("sammlung", Some(id)) => Grund::Sammlung { sammlung: id },
        ("einzelrecht", _) => Grund::Einzelrecht,
        ("termin", Some(id)) => Grund::Termin { termin: id },
        ("kasse", Some(id)) => Grund::Kasse { gespraech: id },
        _ => Grund::Keins,
    }
}

/**
 * Hängt dieser Anhang an einem einmal ansehbaren Foto/Video?
 *
 * Dann gibt es ihn über KEINEN der allgemeinen Wege – weder dem Absender
 * (Besitz) noch dem Chat (Gespräch), noch über Sammlung oder Fernseher. Die
 * einzige Auslieferung ist `/messages/{id}/einmal/{anhang}`, die je Person
 * genau einmal zählt (`modules::messages::einmal`).
 */
pub async fn einmal_gebunden(pool: &PgPool, attachment_id: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from attachments a join messages m on m.id = a.message_id
                         where a.id = $1 and m.metadata ->> 'einmalAnsehen' = 'true')",
    )
    .bind(attachment_id)
    .fetch_one(pool)
    .await?)
}

/**
 * Darf diese Person diesen Anhang sehen – und warum?
 *
 * Eine Abfrage, weil sie vor jedem Bild im Verlauf steht. Die Zweige stehen in
 * der Reihenfolge, in der sie am billigsten und am häufigsten zutreffen; der
 * erste, der greift, gewinnt, und sein Name kommt als Grund zurück.
 *
 * Die Regeln selbst sind Entscheidungen, keine technischen Zwänge, und sie
 * stehen absichtlich an genau dieser einen Stelle:
 *
 * * **Gespräch** meint die HEUTIGE Mitgliedschaft UND die eigene
 *   Verlaufsgrenze: Wer austritt, verliert den Zugriff auch auf das, was er
 *   dort einmal gesehen hat; wer neu dazukommt, bekommt ihn nicht rückwirkend.
 * * **Profilbild** sieht jede angemeldete Person – sonst sässe man in einer
 *   Namensliste vor lauter grauen Kreisen.
 * * **Sticker** sind Medien wie andere und bekommen keinen Freibrief.
 */
pub async fn anhang(pool: &PgPool, attachment_id: Uuid, user_id: Uuid) -> AppResult<Auskunft> {
    // Die Regel steht in SQL (`anhang_gruende`, Migration 0066), damit
    // Listen (Medienübersicht, Export) sie in derselben Abfrage verwenden
    // können, statt eine zweite Fassung zu pflegen.
    let zeile = sqlx::query_as::<_, GrundZeile>(
        "select art, bezug from anhang_gruende($1, $2) order by rang limit 1",
    )
    .bind(attachment_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;

    let besitzer: Option<Uuid> =
        sqlx::query_scalar("select besitzer_id from attachments where id = $1")
            .bind(attachment_id)
            .fetch_optional(pool)
            .await?
            .flatten();

    Ok(Auskunft {
        besitzer,
        grund: zeile.map(zu_grund).unwrap_or(Grund::Keins),
    })
}

/// Wem gehört dieses Bild (über alle Fassungen hinweg)?
pub async fn besitzer(pool: &PgPool, attachment_id: Uuid) -> AppResult<Option<Uuid>> {
    Ok(
        sqlx::query_scalar("select besitzer_id from attachments where id = $1")
            .bind(attachment_id)
            .fetch_optional(pool)
            .await?
            .flatten(),
    )
}

/**
 * Würde das Ablegen in dieser Sammlung den Kreis erweitern?
 *
 * Wahr, wenn mindestens eine Person, die die Sammlung sieht, das Bild heute
 * NICHT sehen darf. Dann darf nur der Besitzer ablegen – sonst gäbe jemand ein
 * fremdes Bild an Leute weiter, denen der Besitzer es nie gezeigt hat.
 */
pub async fn sammlung_erweitert(
    pool: &PgPool,
    attachment_id: Uuid,
    collection_id: Uuid,
) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from wer_sieht_sammlung($2) p
                         where not darf_anhang_sehen($1, p))",
    )
    .bind(attachment_id)
    .bind(collection_id)
    .fetch_one(pool)
    .await?)
}

/**
 * Wer darf meine Bilder in Sammlungen legen? `settings.privacy.bilderInSammlungen`
 * des BESITZERS (Migration 0068 erklärt die Folgen für den Zugriff).
 */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SammelModus {
    /// Nur der Besitzer selbst (Vorgabe).
    NurIch,
    /// Andere, solange die Sammlung den Kreis nicht erweitert; später
    /// Hinzugekommene sehen solche Einträge erst nach Freigabe.
    OhneErweitern,
    /// Jeder mit Zugriff, und die Sammlung erweitert den Kreis.
    Frei,
}

pub async fn sammel_modus(pool: &PgPool, besitzer: Option<Uuid>) -> AppResult<SammelModus> {
    let Some(besitzer) = besitzer else {
        // Konto gelöscht: niemand kann mehr erweitern, ablegen ohne zu
        // erweitern bleibt möglich – wie vor der Einstellung.
        return Ok(SammelModus::OhneErweitern);
    };
    let wert: Option<String> = sqlx::query_scalar(
        "select settings -> 'privacy' ->> 'bilderInSammlungen' from users where id = $1",
    )
    .bind(besitzer)
    .fetch_optional(pool)
    .await?
    .flatten();
    Ok(match wert.as_deref() {
        Some("frei") => SammelModus::Frei,
        Some("ohneErweitern") => SammelModus::OhneErweitern,
        _ => SammelModus::NurIch,
    })
}

/**
 * Wer sieht die Sammlung und darf das Bild heute schon sehen? Das ist der
 * Kreis, für den ein nicht freigegebener Eintrag gilt (`collection_item_zugang`).
 * VOR dem Ändern des Eintrags rechnen: beim Verschieben zählt der alte Stand.
 */
pub async fn heutiger_kreis(
    pool: &PgPool,
    attachment_id: Uuid,
    collection_id: Uuid,
) -> AppResult<Vec<Uuid>> {
    Ok(
        sqlx::query_scalar("select p from wer_sieht_sammlung($2) p where darf_anhang_sehen($1, p)")
            .bind(attachment_id)
            .bind(collection_id)
            .fetch_all(pool)
            .await?,
    )
}

/// Hält den Kreis eines nicht freigegebenen Eintrags fest (ersetzt den alten).
pub async fn kreis_festhalten(pool: &PgPool, item_id: Uuid, personen: &[Uuid]) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("delete from collection_item_zugang where item_id = $1")
        .bind(item_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "insert into collection_item_zugang (item_id, user_id)
         select $1, unnest($2::uuid[]) on conflict do nothing",
    )
    .bind(item_id)
    .bind(personen)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Eine Person im Kreis derer, die etwas sehen dürfen.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Leihe {
    pub person: Uuid,
    pub grund: Grund,
    /// Derselbe Grund in einem Satz – damit die Oberfläche nichts übersetzen muss.
    pub satz: String,
}

/// Der ganze Kreis um einen Anhang.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Kreis {
    pub besitzer: Option<Uuid>,
    /// Wahr, wenn der Anhang für JEDE angemeldete Person sichtbar ist
    /// (Profilbild, öffentliches Sticker-Paket). Dann ist `leihen`
    /// unvollständig – eine Liste aller Konten wäre weder nützlich noch klug.
    pub alle_angemeldeten: bool,
    pub leihen: Vec<Leihe>,
}

/**
 * Die Gegenrichtung: Wer sieht diesen Anhang?
 *
 * Das ist der Teil, der einer Leihtabelle voraus wäre – und der Grund, warum
 * das Ableiten nichts kostet: Die Antwort wird gerechnet, wenn jemand fragt,
 * statt bei jeder Mitgliedsänderung nachgetragen zu werden.
 *
 * Bewusst keine heisse Route: Diese Abfrage darf teuer sein, sie läuft nur,
 * wenn ein Mensch wissen will, wer etwas sehen kann.
 */
pub async fn wer_sieht_anhang(pool: &PgPool, attachment_id: Uuid) -> AppResult<Kreis> {
    let besitzer: Option<Uuid> =
        sqlx::query_scalar("select besitzer_id from attachments where id = $1")
            .bind(attachment_id)
            .fetch_optional(pool)
            .await?
            .flatten();

    let alle_angemeldeten: bool = sqlx::query_scalar(
        "select exists (select 1 from users where avatar_attachment_id = $1)
             or exists (select 1 from stickers s join sticker_packs p on p.id = s.pack_id
                         where $1 in (s.attachment_id, s.ton_attachment_id) and p.is_public)
             or exists (select 1 from conversations c
                          join conversation_invites i on i.conversation_id = c.id
                         where c.avatar_attachment_id = $1 and i.revoked_at is null
                           and (i.expires_at is null or i.expires_at > now())
                           and (i.max_uses is null or i.uses < i.max_uses))",
    )
    .bind(attachment_id)
    .fetch_one(pool)
    .await?;

    let zeilen = sqlx::query_as::<_, (Uuid, String, Option<Uuid>)>(
        r#"
with familie as (
  select f.id, f.message_id,
         (f.gewaehrt or exists (select 1 from users u
                                 where u.id = f.besitzer_id
                                   and u.settings -> 'privacy' ->> 'bilderInSammlungen' = 'frei')) as gewaehrt
    from attachments f
   where f.wurzel_id = (select wurzel_id from attachments where id = $1)
)
select person, art, bezug from (
  select a.besitzer_id as person, 'besitz' as art, null::uuid as bezug, 0 as rang
    from attachments a where a.id = $1 and a.besitzer_id is not null
  union all
  select cm.user_id, 'gespraech', m.conversation_id, 1
    from familie f
    join messages m on m.id = f.message_id
    join conversation_members cm on cm.conversation_id = m.conversation_id
   where f.gewaehrt
     and (m.metadata ->> 'einmalAnsehen') is distinct from 'true'
     and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
  union all
  select cm.user_id, 'gruppenbild', c.id, 3
    from conversations c
    join conversation_members cm on cm.conversation_id = c.id
   where c.avatar_attachment_id = $1
  union all
  select p.owner_id, 'sticker_eigenes', null::uuid, 5
    from stickers s join sticker_packs p on p.id = s.pack_id
   where $1 in (s.attachment_id, s.ton_attachment_id) and p.owner_id is not null
  union all
  select cm.user_id, 'sticker_gespraech', m.conversation_id, 6
    from stickers s
    join messages m on m.metadata ->> 'stickerId' = s.id::text
    join conversation_members cm on cm.conversation_id = m.conversation_id
   where $1 in (s.attachment_id, s.ton_attachment_id)
     and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
  union all
  select p, 'sammlung', i.collection_id, 7
    from familie f join collection_items i on i.attachment_id = f.id,
         lateral wer_sieht_sammlung(i.collection_id) as p
   where i.deleted_at is null and sammlungseintrag_offen(i.id, p)
  union all
  select g.user_id, 'einzelrecht', null::uuid, 8
    from familie f join collection_items i on i.attachment_id = f.id
    join collection_grants g on g.item_id = i.id
   where i.deleted_at is null and g.user_id is not null
  union all
  select m.user_id, 'einzelrecht', null::uuid, 8
    from familie f join collection_items i on i.attachment_id = f.id
    join collection_grants g on g.item_id = i.id
    join conversation_members m on m.conversation_id = g.conversation_id
   where i.deleted_at is null and g.conversation_id is not null
  union all
  select e.created_by, 'termin', e.id, 9
    from event_attachments ea join calendar_events e on e.id = ea.event_id
   where ea.attachment_id = $1 and e.created_by is not null
  union all
  select t.user_id, 'termin', e.id, 9
    from event_attachments ea join calendar_events e on e.id = ea.event_id
    join event_attendees t on t.event_id = e.id
   where ea.attachment_id = $1
  union all
  select cm.user_id, 'kasse', b.conversation_id, 10
    from kasse_buchungen b
    join conversation_members cm on cm.conversation_id = b.conversation_id
   where b.beleg_id = $1
     and (cm.role <> 'member'
          or exists (select 1 from kasse_kassenwarte k
                      where k.conversation_id = b.conversation_id and k.user_id = cm.user_id)
          or coalesce((select e.kassenbuch_fuer_mitglieder from kasse_einstellungen e
                        where e.conversation_id = b.conversation_id), true))
) as kreis
order by person, rang
"#,
    )
    .bind(attachment_id)
    .fetch_all(pool)
    .await?;

    // Je Person nur der stärkste Grund – die Reihenfolge oben sortiert ihn
    // nach vorn.
    let mut gesehen: Vec<Uuid> = Vec::new();
    let mut leihen = Vec::new();
    for (person, art, bezug) in zeilen {
        if gesehen.contains(&person) {
            continue;
        }
        gesehen.push(person);
        let grund = zu_grund(GrundZeile { art, bezug });
        leihen.push(Leihe {
            person,
            satz: grund.satz(),
            grund,
        });
    }

    Ok(Kreis {
        besitzer,
        alle_angemeldeten,
        leihen,
    })
}
