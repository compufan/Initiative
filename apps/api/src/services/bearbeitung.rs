//! Bearbeitete Fassungen – woher eine bearbeitete Datei stammt, wer sie
//! bearbeiten darf und „Bearbeitete Dateien“ (Migration 0113).
//!
//! # Herkunft
//!
//! Der Foto- und der Video-Editor schicken beim Hochladen mit, aus welcher
//! Datei das Ergebnis entstand (`bearbeitetAus`, dazu `bearbeitetIm`, wenn der
//! Editor in einem Chat aufging). [`pruefen`] entscheidet, ob das geht:
//!
//! * Die Person muss die Ausgangsdatei sehen dürfen (`darf_anhang_sehen`).
//! * Hat die Besitzerin ihr das Weitergeben verboten, geht es NICHT – eine
//!   bearbeitete Fassung gehört der Person, die bearbeitet hat, und liesse
//!   sich danach frei weitergeben: der Weg an der Sperre vorbei.
//!
//! Sperrt die Besitzerin ihre Datei später überall (oder löscht sie überall),
//! sind die bearbeiteten Fassungen anderer mitgesperrt – das steht in SQL
//! (`datei_fremd_gesperrt`), damit jeder Weg es kennt.
//!
//! # Wo die Fassung liegt
//!
//! Sie gehört der Person, die bearbeitet hat: Sie steht in „Meine Uploads“
//! und in „Bearbeitete Dateien“. Ging der Editor in einer Sammlung auf, legt
//! die App sie dort ab (wenn sie dort ablegen darf). Ging er in einem Chat
//! oder dessen Sammlung auf, wird NICHT gesendet: Die Fassung steht in der
//! Sammlung des Chats nur bei der Bearbeiterin („Nicht im Chat geteilt“), bis
//! sie sie dort teilt. Andere sehen eine ungeteilte Fassung nie.
//!
//! # „Bearbeitete Dateien“
//!
//! Je Person eine feste Sammlung, abgeleitet wie „Meine Uploads“: je
//! Ausgangsdatei (Anfang der Kette) eine Gruppe – die Ausgangsdatei, dann alle
//! Fassungen, die DIESE Person daraus gemacht hat. Neueste Gruppe zuerst,
//! Seiten immer aus ganzen Gruppen. Sieht die Person die Ausgangsdatei nicht
//! mehr, steht dort ein 🔒 ohne Namen und ohne Vorschau.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::config::Config;
use crate::db::{AttachmentRow, CollectionRow};
use crate::dto::CollectionItemDto;
use crate::error::{AppError, AppResult};
use crate::services::attachments::{schwaerzen, to_attachment_dto, zurueckziehen};

pub const ART_BEARBEITET: &str = "bearbeitet";
pub const SAMMLUNG_NAME: &str = "Bearbeitete Dateien";

/// Satz, wenn jemand etwas von Hand in „Bearbeitete Dateien“ legen will.
pub const NUR_VON_SELBST: &str = "In „Bearbeitete Dateien“ kommen nur bearbeitete Fassungen – \
von selbst, sobald du im Editor speicherst.";

/// Satz, wenn die Besitzerin das Weitergeben verboten hat.
pub const WEITERGABE_GESPERRT: &str = "Die Person, der diese Datei gehört, hat das Weitergeben \
gesperrt – eine bearbeitete Fassung wäre ein Weg daran vorbei. Bearbeiten geht deshalb nicht.";

/// So lang wird eine Kette höchstens (danach zählt nur noch der Anfang).
const KETTE_MAX: usize = 64;

/// Woher eine neue bearbeitete Fassung stammt – geprüft.
#[derive(Debug, Clone)]
pub struct Herkunft {
    pub aus_anhang: Uuid,
    pub aus_wurzel: Uuid,
    pub stamm: Uuid,
    pub kette: Vec<Uuid>,
}

/**
 * Darf `wer` aus `quelle` eine bearbeitete Fassung machen? Gibt die Herkunft
 * zurück. Wer die Datei nicht sehen darf, bekommt 404 (ob es sie gibt, geht
 * ihn nichts an); wem das Weitergeben verboten ist, 403.
 */
pub async fn pruefen(pool: &PgPool, quelle: Uuid, wer: Uuid) -> AppResult<Herkunft> {
    let nicht_da = || AppError::not_found("Die Ausgangsdatei gibt es nicht (mehr)");
    let zeile = sqlx::query_as::<_, AttachmentRow>("select * from attachments where id = $1")
        .bind(quelle)
        .fetch_optional(pool)
        .await?
        .ok_or_else(nicht_da)?;
    if !crate::services::attachments::darf_anhang_sehen(pool, quelle, wer).await? {
        return Err(nicht_da());
    }
    if zeile.status != "ready" || zeile.kind == "sticker" {
        return Err(AppError::bad_request(
            "Aus dieser Datei lässt sich keine bearbeitete Fassung machen",
        ));
    }
    let (wurzel, verboten): (Uuid, bool) = sqlx::query_as(
        "select a.wurzel_id, datei_weitergabe_verboten(a.wurzel_id, a.besitzer_id, $2)
           from attachments a where a.id = $1",
    )
    .bind(quelle)
    .bind(wer)
    .fetch_one(pool)
    .await?;
    if verboten {
        return Err(AppError::forbidden(WEITERGABE_GESPERRT));
    }
    let vorher: Option<(Uuid, Vec<Uuid>)> =
        sqlx::query_as("select stamm, kette from datei_bearbeitung where wurzel_id = $1")
            .bind(wurzel)
            .fetch_optional(pool)
            .await?;
    let (stamm, mut kette) = match vorher {
        Some((stamm, kette)) => (stamm, kette),
        None => (wurzel, Vec::new()),
    };
    kette.retain(|w| *w != wurzel);
    kette.insert(0, wurzel);
    if kette.len() > KETTE_MAX {
        // Der Anfang zählt immer (er ist die Gruppe), dazu die nächsten Vorfahren.
        kette.truncate(KETTE_MAX - 1);
        kette.push(stamm);
    }
    Ok(Herkunft {
        aus_anhang: quelle,
        aus_wurzel: wurzel,
        stamm,
        kette,
    })
}

/**
 * Für das Hochladen: Kommt eine Herkunft mit, wird sie geprüft (und der Chat,
 * in dem der Editor aufging – nur, wenn `wer` dort Mitglied ist). Ein Chat
 * ohne Herkunft wird abgewiesen: Er hätte nichts zu bedeuten.
 */
pub async fn vorab(
    pool: &PgPool,
    aus: Option<Uuid>,
    im: Option<Uuid>,
    wer: Uuid,
) -> AppResult<Option<(Herkunft, Option<Uuid>)>> {
    let Some(aus) = aus else {
        if im.is_some() {
            return Err(AppError::bad_request(
                "„bearbeitetIm“ nur zusammen mit „bearbeitetAus“",
            ));
        }
        return Ok(None);
    };
    let herkunft = pruefen(pool, aus, wer).await?;
    if let Some(chat) = im {
        crate::services::conversations::assert_membership(pool, chat, wer).await?;
    }
    Ok(Some((herkunft, im)))
}

/**
 * Die Herkunft an eine eben angelegte, eigene Fassung schreiben (`anhang` ist
 * zugleich ihre Familie: eine frisch hochgeladene Datei). Legt
 * „Bearbeitete Dateien“ an, falls es sie noch nicht gibt.
 */
pub async fn eintragen(
    pool: &PgPool,
    anhang: Uuid,
    wer: Uuid,
    herkunft: &Herkunft,
    chat: Option<Uuid>,
) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("update attachments set bearbeitet_aus = $2 where id = $1 and uploader_id = $3")
        .bind(anhang)
        .bind(herkunft.aus_anhang)
        .bind(wer)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "insert into datei_bearbeitung
           (wurzel_id, aus_anhang, aus_wurzel, stamm, kette, bearbeiter, chat_id)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (wurzel_id) do nothing",
    )
    .bind(anhang)
    .bind(herkunft.aus_anhang)
    .bind(herkunft.aus_wurzel)
    .bind(herkunft.stamm)
    .bind(&herkunft.kette)
    .bind(wer)
    .bind(chat)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    sammlung(pool, wer).await?;
    Ok(())
}

/// „Bearbeitete Dateien“ dieser Person – legt sie an, falls sie fehlt.
pub async fn sammlung(pool: &PgPool, user_id: Uuid) -> AppResult<Uuid> {
    sqlx::query(
        "insert into collections (id, name, member_level, created_by, art)
         values ($2, $3, 'none', $1, 'bearbeitet')
         on conflict (created_by) where art = 'bearbeitet' and deleted_at is null do nothing",
    )
    .bind(user_id)
    .bind(Uuid::now_v7())
    .bind(SAMMLUNG_NAME)
    .execute(pool)
    .await?;
    Ok(sqlx::query_scalar(
        "select id from collections
          where art = 'bearbeitet' and created_by = $1 and deleted_at is null",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?)
}

/**
 * Eine ungeteilte bearbeitete Fassung `{a}` (die Zeile des Hochladens, über
 * `datei_bearbeitung {b}`), die in der Sammlung des Chats `{chat}` bei der
 * Bearbeiterin `{p}` steht: Der Editor ging dort auf, und im Chat liegt
 * (noch) keine Fassung davon. Liste und Zahl fragen dieselbe Bedingung.
 */
pub(crate) fn chat_unverteilt(a: &str, b: &str, chat: &str, p: &str) -> String {
    format!(
        "{b}.chat_id = {chat} and {b}.bearbeiter = {p}
         and {a}.id = {b}.wurzel_id and {a}.besitzer_id = {p}
         and {a}.status = 'ready' and {a}.kind <> 'sticker'
         and not exists (select 1 from attachments f join messages n on n.id = f.message_id
                          where f.wurzel_id = {a}.wurzel_id and n.conversation_id = {chat}
                            and n.deleted_at is null
                            and (n.expires_at is null or n.expires_at > now()))"
    )
}

/* ---------- „Bearbeitete Dateien“ ------------------------------------------ */

/// Je Familie einer eigenen bearbeiteten Fassung EINE Zeile – das Original
/// des Hochladens vor einer geteilten Fassung, dann die älteste.
const VERSIONEN: &str = "select distinct on (b.wurzel_id) b.stamm, a.*
       from datei_bearbeitung b
       join attachments a on a.wurzel_id = b.wurzel_id
      where b.bearbeiter = $1 and a.besitzer_id = $1
        and a.status = 'ready' and a.kind <> 'sticker'
      order by b.wurzel_id, (a.quelle_id is null) desc, a.created_at, a.id";

#[derive(sqlx::FromRow)]
struct Version {
    stamm: Uuid,
    #[sqlx(flatten)]
    anhang: AttachmentRow,
}

/// Eine Zeile samt ihrer Familie (`AttachmentRow` führt `wurzel_id` nicht).
#[derive(sqlx::FromRow)]
struct MitFamilie {
    familie: Uuid,
    #[sqlx(flatten)]
    anhang: AttachmentRow,
}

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

/**
 * Eine Seite von „Bearbeitete Dateien“ – nur für die Person, der die
 * Sammlung gehört. Höchstens `anzahl` Einträge, aber nie eine halbe Gruppe
 * (mindestens eine ganze). Drei Abfragen je Seite: Gruppen, Fassungen,
 * Ausgangsdateien.
 */
pub async fn sammlung_seite(
    pool: &PgPool,
    config: &Config,
    sammlung: &CollectionRow,
    betrachter: Uuid,
    nach: Option<&str>,
    anzahl: i64,
) -> AppResult<(Vec<CollectionItemDto>, Option<String>)> {
    if sammlung.created_by != Some(betrachter) {
        return Ok((Vec::new(), None));
    }
    let anzahl = anzahl.max(2);
    let (nach_zeit, nach_stamm) = zeiger_lesen(nach)?;
    let gruppen: Vec<(Uuid, DateTime<Utc>, i64)> = sqlx::query_as(&format!(
        "with v as ({VERSIONEN})
         select stamm, max(created_at) as zeit, count(*)
           from v group by stamm
         having ($2::timestamptz is null or (max(created_at), stamm) < ($2, $3))
          order by zeit desc, stamm desc
          limit $4"
    ))
    .bind(betrachter)
    .bind(nach_zeit)
    .bind(nach_stamm)
    .bind(anzahl + 1)
    .fetch_all(pool)
    .await?;

    // Ganze Gruppen, bis die Seite voll ist – mindestens eine.
    let mut genommen: Vec<(Uuid, DateTime<Utc>)> = Vec::new();
    let mut belegt = 0i64;
    for (stamm, zeit, versionen) in &gruppen {
        let groesse = versionen + 1;
        if !genommen.is_empty() && belegt + groesse > anzahl {
            break;
        }
        genommen.push((*stamm, *zeit));
        belegt += groesse;
    }
    let weiter = if genommen.len() < gruppen.len() {
        genommen.last().map(|(stamm, zeit)| {
            format!(
                "{}_{stamm}",
                zeit.to_rfc3339_opts(chrono::SecondsFormat::Micros, true)
            )
        })
    } else {
        None
    };
    let staemme: Vec<Uuid> = genommen.iter().map(|(s, _)| *s).collect();
    if staemme.is_empty() {
        return Ok((Vec::new(), None));
    }

    let versionen = sqlx::query_as::<_, Version>(&format!(
        "select * from ({VERSIONEN}) v where v.stamm = any($2)
          order by v.created_at asc, v.id asc"
    ))
    .bind(betrachter)
    .bind(&staemme)
    .fetch_all(pool)
    .await?;

    // Die Ausgangsdatei je Gruppe: eine Fassung, die die Person sehen darf
    // (eigene zuerst, dann das Original) – sonst ein Platzhalter.
    let sichtbar: HashMap<Uuid, AttachmentRow> = sqlx::query_as::<_, MitFamilie>(
        "select distinct on (f.wurzel_id) f.wurzel_id as familie, f.*
           from attachments f
          where f.wurzel_id = any($1) and f.status = 'ready'
            and (f.besitzer_id = $2 or darf_anhang_sehen(f.id, $2))
          order by f.wurzel_id, (f.besitzer_id is not distinct from $2) desc,
                   (f.quelle_id is null) desc, f.created_at, f.id",
    )
    .bind(&staemme)
    .bind(betrachter)
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|z| (z.familie, z.anhang))
    .collect();
    let fehlend: Vec<Uuid> = staemme
        .iter()
        .filter(|s| !sichtbar.contains_key(s))
        .copied()
        .collect();
    // Für den Platzhalter: Art und ob die Besitzerin gesperrt hat (bzw. die
    // Datei überall gelöscht ist).
    let verborgen: HashMap<Uuid, (Option<AttachmentRow>, bool)> = if fehlend.is_empty() {
        HashMap::new()
    } else {
        let zeilen: Vec<MitFamilie> = sqlx::query_as(
            "select distinct on (f.wurzel_id) f.wurzel_id as familie, f.* from attachments f
              where f.wurzel_id = any($1)
              order by f.wurzel_id, (f.quelle_id is null) desc, f.created_at, f.id",
        )
        .bind(&fehlend)
        .fetch_all(pool)
        .await?;
        let gesperrt: Vec<Uuid> = sqlx::query_scalar(
            "select wurzel_id from datei_schutz where wurzel_id = any($1) and gesperrt",
        )
        .bind(&fehlend)
        .fetch_all(pool)
        .await?;
        let mut je: HashMap<Uuid, AttachmentRow> =
            zeilen.into_iter().map(|z| (z.familie, z.anhang)).collect();
        fehlend
            .iter()
            .map(|s| {
                let zeile = je.remove(s);
                let zu = zeile.is_none() || gesperrt.contains(s);
                (*s, (zeile, zu))
            })
            .collect()
    };

    let mut je_gruppe: HashMap<Uuid, Vec<AttachmentRow>> = HashMap::new();
    for v in versionen {
        je_gruppe.entry(v.stamm).or_default().push(v.anhang);
    }
    let mut eintraege = Vec::new();
    for (stamm, _) in &genommen {
        let Some(fassungen) = je_gruppe.remove(stamm) else {
            continue;
        };
        let quelle = match sichtbar.get(stamm) {
            Some(zeile) => to_attachment_dto(zeile, config),
            None => {
                let (zeile, zu) = verborgen.get(stamm).cloned().unwrap_or((None, true));
                let mut dto = match &zeile {
                    Some(z) => to_attachment_dto(z, config),
                    // Überall gelöscht: Es bleibt nur die Stelle in der Gruppe.
                    None => {
                        let mut dto = to_attachment_dto(&fassungen[0], config);
                        dto.id = *stamm;
                        dto.url = config.media_url(stamm);
                        dto
                    }
                };
                dto.id = *stamm;
                if zu {
                    zurueckziehen(&mut dto);
                } else {
                    schwaerzen(&mut dto, None);
                }
                dto
            }
        };
        let seit = fassungen
            .iter()
            .map(|f| f.created_at)
            .max()
            .unwrap_or_else(Utc::now);
        eintraege.push(eintrag(sammlung, quelle, *stamm, "quelle", None, seit, 0));
        for (stelle, fassung) in fassungen.iter().enumerate() {
            let dto = to_attachment_dto(fassung, config);
            eintraege.push(eintrag(
                sammlung,
                dto,
                *stamm,
                "version",
                Some(betrachter),
                fassung.created_at,
                stelle as i32 + 1,
            ));
        }
    }
    Ok((eintraege, weiter))
}

fn eintrag(
    sammlung: &CollectionRow,
    mut dto: crate::dto::AttachmentDto,
    gruppe: Uuid,
    rolle: &'static str,
    von: Option<Uuid>,
    seit: DateTime<Utc>,
    stelle: i32,
) -> CollectionItemDto {
    dto.bearbeitung_gruppe = Some(gruppe);
    dto.bearbeitung_rolle = Some(rolle);
    CollectionItemDto {
        id: dto.id,
        collection_id: sammlung.id,
        added_by: von,
        title: None,
        note: None,
        message_id: None,
        sort_key: stelle,
        // Herausnehmen geht nicht – die Gruppe folgt den Dateien.
        my_level: "view".to_string(),
        besitzer_id: dto.besitzer_id,
        attachment: dto,
        freigegeben: true,
        herkunft: ART_BEARBEITET,
        created_at: seit,
        updated_at: seit,
    }
}

/// Wie viele Kacheln „Bearbeitete Dateien“ zeigt: je Gruppe die
/// Ausgangsdatei (auch als 🔒) und jede eigene Fassung. EINE Abfrage.
pub async fn zaehlen(pool: &PgPool, betrachter: Uuid) -> AppResult<i64> {
    Ok(sqlx::query_scalar(&format!(
        "with v as ({VERSIONEN})
         select (select count(*) from v) + (select count(distinct stamm) from v)"
    ))
    .bind(betrachter)
    .fetch_one(pool)
    .await?)
}

/* ---------- Für die Besitzerin der Ausgangsdatei ---------------------------- */

/// Die Familien bearbeiteter Fassungen ANDERER, die aus `wurzel` entstanden
/// (direkt oder über weitere Bearbeitungen) – genau die, die eine Sperre der
/// Besitzerin `besitzer` mitsperrt.
pub async fn fremde_fassungen(pool: &PgPool, wurzel: Uuid, besitzer: Uuid) -> AppResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "select b.wurzel_id from datei_bearbeitung b
          where b.kette @> array[$1] and b.bearbeiter is distinct from $2",
    )
    .bind(wurzel)
    .bind(besitzer)
    .fetch_all(pool)
    .await?)
}

/**
 * Nach „überall löschen“: Gibt es bearbeitete Fassungen anderer, bleibt ein
 * Sperreintrag für die (nun leere) Familie stehen – sie enthalten das Bild
 * der Besitzerin, und die Mitsperre (`datei_fremd_gesperrt`) braucht ihn.
 */
pub async fn nach_loeschen_sperren(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    wurzel: Uuid,
    besitzer: Uuid,
) -> AppResult<()> {
    sqlx::query(
        "insert into datei_schutz (wurzel_id, besitzer_id, gesperrt)
         select $1, $2, true
          where exists (select 1 from datei_bearbeitung b
                         where b.kette @> array[$1] and b.bearbeiter is distinct from $2)
         on conflict (wurzel_id) do update set gesperrt = true, geaendert_at = now()",
    )
    .bind(wurzel)
    .bind(besitzer)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
