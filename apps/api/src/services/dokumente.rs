//! Gemeinsam bearbeitete Dokumente: Rechte, Ablage, Zusammenfassen, Versionen.
//!
//! Der Server versteht Yjs nicht und muss es auch nicht: Er hebt Änderungen
//! lückenlos nummeriert auf, liefert beim Öffnen „Stand + alles danach“ und
//! ersetzt auf Bitte einen zusammengefassten Stand in EINER Transaktion. Das
//! Zusammenrechnen machen die Clients (siehe `apps/web/src/modules/dokumente`).
//!
//! Zugang – dieselben Regeln wie dort, wo das Dokument liegt:
//!
//! * **im Chat**: Wer im Chat ist, liest. Schreiben darf, wer dort auch
//!   schreiben darf (nicht bei „nur Admins senden“, nicht bei einer Sperre im
//!   Direktchat). Sperren/Löschen: wer es angelegt hat, und Admins.
//! * **in einer Sammlung**: ansehen = lesen, ändern = schreiben,
//!   besitzen (oder angelegt) = sperren/löschen.
//!
//! Ein gesperrtes Dokument kann niemand ändern, bis es wieder entsperrt ist.

use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::services::permissions::{collection_level, Level};

/// Stand + Änderungen zusammen höchstens so gross.
pub const DOK_MAX_BYTES: i64 = 8 * 1024 * 1024;
/// Eine einzelne Änderung höchstens so gross (ein grosser Einfügevorgang).
pub const AENDERUNG_MAX_BYTES: usize = 512 * 1024;
/// Ab so vielen Änderungen seit dem Stand bittet der Server um einen neuen.
pub const KOMPAKT_AB: i64 = 200;
pub const TITEL_MAX: usize = 200;
/// Textauszug für die Suche.
pub const AUSZUG_MAX: usize = 20_000;
/// So viele automatische (tägliche) Versionen bleiben.
pub const AUTO_VERSIONEN_MAX: i64 = 30;
/// So viele Versionen insgesamt je Dokument.
pub const VERSIONEN_MAX: i64 = 200;
pub const VERSION_NAME_MAX: usize = 120;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct DokumentRow {
    pub id: Uuid,
    pub conversation_id: Option<Uuid>,
    pub collection_id: Option<Uuid>,
    pub message_id: Option<Uuid>,
    pub titel: String,
    pub created_by: Option<Uuid>,
    pub gesperrt: bool,
    pub stand_seq: i64,
    pub letzte_seq: i64,
    pub groesse: i64,
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub updated_at: chrono::DateTime<chrono::Utc>,
}

pub const SPALTEN: &str =
    "id, conversation_id, collection_id, message_id, titel, created_by, gesperrt,
     stand_seq, letzte_seq, groesse, created_at, updated_at";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Zugang {
    pub sehen: bool,
    pub schreiben: bool,
    /// Sperren, entsperren, löschen.
    pub verwalten: bool,
}

pub async fn laden(pool: &PgPool, id: Uuid) -> AppResult<Option<DokumentRow>> {
    Ok(sqlx::query_as::<_, DokumentRow>(&format!(
        "select {SPALTEN} from dokumente where id = $1 and deleted_at is null"
    ))
    .bind(id)
    .fetch_optional(pool)
    .await?)
}

/// Darf diese Person im Chat schreiben – ohne Nebenwirkung (anders als
/// `senden_erlaubt`, das den Platz im langsamen Modus verbraucht).
async fn darf_im_chat_schreiben(
    pool: &PgPool,
    conversation_id: Uuid,
    person: Uuid,
    rolle: &str,
) -> AppResult<bool> {
    let chat = crate::services::conversations::require_conversation(pool, conversation_id).await?;
    if chat.r#type == "direct" {
        let gegenueber: Option<Uuid> = sqlx::query_scalar(
            "select user_id from conversation_members
              where conversation_id = $1 and user_id <> $2 limit 1",
        )
        .bind(conversation_id)
        .bind(person)
        .fetch_optional(pool)
        .await?;
        if let Some(gegenueber) = gegenueber {
            use crate::services::privatsphaere::hat_gesperrt;
            if hat_gesperrt(pool, gegenueber, person).await?
                || hat_gesperrt(pool, person, gegenueber).await?
            {
                return Ok(false);
            }
        }
        return Ok(true);
    }
    let einstellungen = crate::dto::GruppenEinstellungen::aus(&chat.settings);
    Ok(!(einstellungen.nur_admins_senden && rolle == "member"))
}

/// Was am Ort des Dokuments (Chat oder Sammlung) gilt – unabhängig davon,
/// welches Dokument dort liegt. Daraus und aus Sperre/Urheberschaft wird der
/// [`Zugang`] (siehe [`ZugangJeOrt`] für Listen).
#[derive(Debug, Clone, Copy)]
enum Basis {
    Keiner,
    Chat { admin: bool, schreiben: bool },
    Sammlung(Level),
}

async fn basis(pool: &PgPool, dok: &DokumentRow, person: Uuid) -> AppResult<Basis> {
    if let Some(chat) = dok.conversation_id {
        let Some(mitglied) =
            crate::services::conversations::get_membership(pool, chat, person).await?
        else {
            return Ok(Basis::Keiner);
        };
        let schreiben = darf_im_chat_schreiben(pool, chat, person, &mitglied.role).await?;
        return Ok(Basis::Chat {
            admin: mitglied.role != "member",
            schreiben,
        });
    }
    let Some(sammlung) = dok.collection_id else {
        return Ok(Basis::Keiner);
    };
    let lebt: bool = sqlx::query_scalar(
        "select exists (select 1 from collections where id = $1 and deleted_at is null)",
    )
    .bind(sammlung)
    .fetch_one(pool)
    .await?;
    if !lebt {
        return Ok(Basis::Keiner);
    }
    Ok(Basis::Sammlung(
        collection_level(pool, sammlung, person).await?,
    ))
}

fn aus_basis(dok: &DokumentRow, person: Uuid, basis: Basis) -> Zugang {
    let angelegt = dok.created_by == Some(person);
    match basis {
        Basis::Keiner => Zugang::default(),
        Basis::Chat { admin, schreiben } => Zugang {
            sehen: true,
            schreiben: !dok.gesperrt && schreiben,
            verwalten: angelegt || admin,
        },
        Basis::Sammlung(stufe) => Zugang {
            sehen: stufe.allows(Level::View),
            schreiben: !dok.gesperrt && stufe.allows(Level::Edit),
            verwalten: stufe.allows(Level::View) && (angelegt || stufe.allows(Level::Own)),
        },
    }
}

pub async fn zugang(pool: &PgPool, dok: &DokumentRow, person: Uuid) -> AppResult<Zugang> {
    Ok(aus_basis(dok, person, basis(pool, dok, person).await?))
}

/// [`zugang`] für viele Dokumente: Was am Ort gilt, wird je Chat und
/// Sammlung nur EINMAL gefragt – eine Liste mit 500 Dokumenten kostete sonst
/// gut tausend Abfragen.
#[derive(Debug, Default)]
pub struct ZugangJeOrt(std::collections::HashMap<(Option<Uuid>, Option<Uuid>), Basis>);

impl ZugangJeOrt {
    pub async fn zugang(
        &mut self,
        pool: &PgPool,
        dok: &DokumentRow,
        person: Uuid,
    ) -> AppResult<Zugang> {
        let ort = (dok.conversation_id, dok.collection_id);
        let basis = match self.0.get(&ort) {
            Some(basis) => *basis,
            None => {
                let basis = basis(pool, dok, person).await?;
                self.0.insert(ort, basis);
                basis
            }
        };
        Ok(aus_basis(dok, person, basis))
    }
}

/// Das Dokument samt Zugang; 404, wenn diese Person es nicht sehen darf
/// (wer keinen Zugang hat, soll auch nicht erfahren, dass es das gibt).
pub async fn erfordern(pool: &PgPool, id: Uuid, person: Uuid) -> AppResult<(DokumentRow, Zugang)> {
    let dok = laden(pool, id)
        .await?
        .ok_or_else(|| AppError::not_found("Dokument nicht gefunden"))?;
    let zugang = zugang(pool, &dok, person).await?;
    if !zugang.sehen {
        return Err(AppError::not_found("Dokument nicht gefunden"));
    }
    Ok((dok, zugang))
}

/// Ergebnis von [`anhaengen`].
#[derive(Debug, Clone, Copy)]
pub struct Angehaengt {
    pub seq: i64,
    /// Zeit für einen zusammengefassten Stand.
    pub kompaktieren: bool,
}

/// Verpackt Teile als Folge von `[Länge u32 BE][Bytes]`.
pub fn packen(teile: &[Vec<u8>]) -> Vec<u8> {
    let mut aus = Vec::with_capacity(teile.iter().map(|t| t.len() + 4).sum());
    for teil in teile {
        aus.extend_from_slice(&(teil.len() as u32).to_be_bytes());
        aus.extend_from_slice(teil);
    }
    aus
}

/// Die Umkehrung von [`packen`]; `None` bei kaputten Daten.
pub fn entpacken(mut daten: &[u8]) -> Option<Vec<Vec<u8>>> {
    let mut teile = Vec::new();
    while !daten.is_empty() {
        if daten.len() < 4 {
            return None;
        }
        let laenge = u32::from_be_bytes([daten[0], daten[1], daten[2], daten[3]]) as usize;
        daten = &daten[4..];
        if daten.len() < laenge {
            return None;
        }
        teile.push(daten[..laenge].to_vec());
        daten = &daten[laenge..];
    }
    Some(teile)
}

/// Stand und Änderungen, wie sie in der Transaktion zu sehen sind.
async fn teile_in(tx: &mut Transaction<'_, Postgres>, id: Uuid) -> AppResult<(Vec<Vec<u8>>, i64)> {
    let (stand, stand_seq, letzte_seq): (Option<Vec<u8>>, i64, i64) =
        sqlx::query_as("select stand, stand_seq, letzte_seq from dokumente where id = $1")
            .bind(id)
            .fetch_one(&mut **tx)
            .await?;
    let aenderungen: Vec<Vec<u8>> = sqlx::query_scalar(
        "select daten from dokument_aenderungen
          where dokument_id = $1 and seq > $2 order by seq",
    )
    .bind(id)
    .bind(stand_seq)
    .fetch_all(&mut **tx)
    .await?;
    let mut teile = Vec::with_capacity(aenderungen.len() + 1);
    if let Some(stand) = stand {
        teile.push(stand);
    }
    teile.extend(aenderungen);
    Ok((teile, letzte_seq))
}

/// Alles, was ein Client zum Öffnen braucht: Stand + Änderungen in Reihenfolge
/// und die Nummer der letzten. Ein einheitlicher Blick (wiederholbares Lesen):
/// Ein gleichzeitiges Zusammenfassen kann nichts doppelt oder gar nicht liefern.
pub async fn stand_laden(pool: &PgPool, id: Uuid) -> AppResult<(Vec<Vec<u8>>, i64)> {
    let mut tx = pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read")
        .execute(&mut *tx)
        .await?;
    let ergebnis = teile_in(&mut tx, id).await?;
    tx.commit().await?;
    Ok(ergebnis)
}

async fn version_in(
    tx: &mut Transaction<'_, Postgres>,
    id: Uuid,
    person: Option<Uuid>,
    name: &str,
    automatisch: bool,
) -> AppResult<Uuid> {
    let (teile, _) = teile_in(tx, id).await?;
    let daten = packen(&teile);
    let version = Uuid::now_v7();
    sqlx::query(
        "insert into dokument_versionen (id, dokument_id, name, automatisch, daten, groesse, created_by)
         values ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(version)
    .bind(id)
    .bind(name)
    .bind(automatisch)
    .bind(&daten)
    .bind(daten.len() as i64)
    .bind(person)
    .execute(&mut **tx)
    .await?;
    // Aufräumen: die ältesten automatischen, dann alles über der Obergrenze.
    sqlx::query(
        "delete from dokument_versionen where id in (
           select id from dokument_versionen where dokument_id = $1 and automatisch
            order by created_at desc offset $2)",
    )
    .bind(id)
    .bind(AUTO_VERSIONEN_MAX)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "delete from dokument_versionen where id in (
           select id from dokument_versionen where dokument_id = $1
            order by created_at desc offset $2)",
    )
    .bind(id)
    .bind(VERSIONEN_MAX)
    .execute(&mut **tx)
    .await?;
    Ok(version)
}

/// „Version speichern“: der jetzige Stand unter einem Namen.
pub async fn version_anlegen(pool: &PgPool, id: Uuid, person: Uuid, name: &str) -> AppResult<Uuid> {
    let mut tx = pool.begin().await?;
    sqlx::query("select 1 from dokumente where id = $1 for update")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let version = version_in(&mut tx, id, Some(person), name, false).await?;
    tx.commit().await?;
    Ok(version)
}

/// Eine Änderung anhängen. Die Zeile des Dokuments wird gesperrt: So bekommen
/// Änderungen lückenlose Nummern, auch über mehrere Server hinweg.
///
/// Ist die letzte automatische Version älter als einen Tag, wird VOR der
/// Änderung der bisherige Stand gesichert – die „tägliche“ Version entsteht so
/// am ersten Bearbeiten eines Tages, ohne eigenen Zeitplan.
pub async fn anhaengen(
    pool: &PgPool,
    id: Uuid,
    person: Uuid,
    daten: &[u8],
) -> AppResult<Angehaengt> {
    if daten.is_empty() {
        return Err(AppError::bad_request("Leere Änderung"));
    }
    if daten.len() > AENDERUNG_MAX_BYTES {
        return Err(AppError::too_large("Änderung zu gross"));
    }
    let mut tx = pool.begin().await?;
    let zeile: Option<(i64, i64, bool)> = sqlx::query_as(
        "select groesse, letzte_seq,
                letzte_seq > 0 and (auto_version_at is null or auto_version_at < now() - interval '1 day')
           from dokumente where id = $1 and deleted_at is null for update",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((groesse, _, auto_faellig)) = zeile else {
        return Err(AppError::gone("Dokument gelöscht"));
    };
    if groesse + daten.len() as i64 > DOK_MAX_BYTES {
        return Err(AppError::too_large("Das Dokument ist zu gross"));
    }
    if auto_faellig {
        let name = format!("Automatisch {}", chrono::Utc::now().format("%d.%m.%Y"));
        version_in(&mut tx, id, None, &name, true).await?;
        sqlx::query("update dokumente set auto_version_at = now() where id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    let (seq, stand_seq, groesse): (i64, i64, i64) = sqlx::query_as(
        "update dokumente set letzte_seq = letzte_seq + 1, groesse = groesse + $2, updated_at = now()
          where id = $1 returning letzte_seq, stand_seq, groesse",
    )
    .bind(id)
    .bind(daten.len() as i64)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "insert into dokument_aenderungen (dokument_id, seq, daten, von) values ($1, $2, $3, $4)",
    )
    .bind(id)
    .bind(seq)
    .bind(daten)
    .bind(person)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Angehaengt {
        seq,
        kompaktieren: seq - stand_seq > KOMPAKT_AB || groesse > DOK_MAX_BYTES * 3 / 4,
    })
}

/// Ersetzt Stand + Änderungen bis `bis` durch einen zusammengefassten Stand.
///
/// Atomar: Stand setzen und alte Änderungen löschen in einer Transaktion, die
/// Zeile ist gesperrt. `bis` muss zwischen dem alten Stand und der letzten
/// Änderung liegen – sonst ist der Vorschlag veraltet (`Ok(false)`).
pub async fn kompaktieren(pool: &PgPool, id: Uuid, bis: i64, stand: &[u8]) -> AppResult<bool> {
    if stand.len() as i64 > DOK_MAX_BYTES {
        return Err(AppError::too_large("Das Dokument ist zu gross"));
    }
    let mut tx = pool.begin().await?;
    let zeile: Option<(i64, i64)> = sqlx::query_as(
        "select stand_seq, letzte_seq from dokumente where id = $1 and deleted_at is null for update",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((stand_seq, letzte_seq)) = zeile else {
        return Err(AppError::gone("Dokument gelöscht"));
    };
    if bis <= stand_seq || bis > letzte_seq {
        return Ok(false);
    }
    sqlx::query("delete from dokument_aenderungen where dokument_id = $1 and seq <= $2")
        .bind(id)
        .bind(bis)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "update dokumente set stand = $2, stand_seq = $3,
                groesse = $4 + coalesce((select sum(length(daten)) from dokument_aenderungen
                                          where dokument_id = $1), 0)
          where id = $1",
    )
    .bind(id)
    .bind(stand)
    .bind(bis)
    .bind(stand.len() as i64)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

/// Text der Karte im Chat: Titel und Auszug – davon lebt die Suche.
pub fn kartentext(titel: &str, auszug: Option<&str>) -> String {
    let mut text = titel.to_string();
    if let Some(auszug) = auszug.map(str::trim).filter(|a| !a.is_empty()) {
        text.push_str("\n\n");
        text.push_str(auszug);
    }
    crate::constants::truncate(&text, crate::constants::MESSAGE_BODY_MAX)
}

/// Neuer Textauszug (vom Client, aus dem Dokument gerechnet).
pub async fn auszug_setzen(pool: &PgPool, id: Uuid, auszug: &str) -> AppResult<()> {
    let auszug = crate::constants::truncate(auszug.trim(), AUSZUG_MAX);
    // Dokument und Karte im Chat ändern sich zusammen: Die Suche fände sonst
    // das eine schon und das andere noch nicht (oder nie).
    let mut tx = pool.begin().await?;
    let zeile: Option<(String, Option<Uuid>)> = sqlx::query_as(
        "update dokumente set text_auszug = $2 where id = $1 and deleted_at is null
          returning titel, message_id",
    )
    .bind(id)
    .bind(&auszug)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((titel, Some(karte))) = zeile {
        karte_beschriften(&mut tx, karte, &titel, Some(&auszug)).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn karte_beschriften(
    conn: &mut sqlx::PgConnection,
    karte: Uuid,
    titel: &str,
    auszug: Option<&str>,
) -> AppResult<()> {
    sqlx::query("update messages set body = $2 where id = $1 and deleted_at is null")
        .bind(karte)
        .bind(kartentext(titel, auszug))
        .execute(conn)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packen_und_entpacken() {
        let teile = vec![vec![1, 2, 3], vec![], vec![9; 300]];
        assert_eq!(entpacken(&packen(&teile)).unwrap(), teile);
        assert!(entpacken(&[0, 0, 0, 5, 1]).is_none());
        assert_eq!(entpacken(&[]).unwrap(), Vec::<Vec<u8>>::new());
    }

    #[test]
    fn kartentext_mit_auszug() {
        assert_eq!(kartentext("Plan", None), "Plan");
        assert_eq!(kartentext("Plan", Some("  ")), "Plan");
        assert_eq!(kartentext("Plan", Some("Hallo")), "Plan\n\nHallo");
    }
}
