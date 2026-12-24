//! Inhaltssuche für Ende-zu-Ende verschlüsselte Dateien: Buchführung für die
//! Geräte (Migration 0123).
//!
//! # Wer was tut
//!
//! Das Gerät entschlüsselt die Datei, liest Text, Bilder und Gesprochenes
//! und lädt je Stück hoch: blinde Such-Token (HMAC mit dem Suchschlüssel der
//! verschlüsselten Sammlung bzw. des Chats, in dem die Datei liegt – derselbe
//! wie für Dateinamen und Nachrichten) und EINEN undurchsichtigen Blob (Text,
//! Stellen, Vektoren; verschlüsselt mit einem Schlüssel aus dem
//! Dateischlüssel). Klartext, Mitschriften und Vektoren kommen hier nie an;
//! die Endpunkte lehnen unbekannte Felder ab.
//!
//! # Was der Server trotzdem sieht
//!
//!   * welche Datei auf welchem Gerät wann erfasst wurde, die Stufen und die
//!     Zahl der Stücke – daraus lässt sich die Art der Datei (Dokument, Foto,
//!     Ton) und grob ihre Länge ableiten,
//!   * die Zahl verschiedener Wörter je Stück und die ungefähre Grösse des
//!     Blobs (auf 1 KiB aufgerundet),
//!   * dass zwei Stücke unter DEMSELBEN Schlüssel ein gleiches Wort, einen
//!     gleichen Wortstamm oder gleiche erste drei Buchstaben haben – nicht
//!     welche. Trigramme (wie bei Namen) gibt es für Inhalte bewusst nicht.
//!
//! # Aufträge
//!
//! Zuständig ist das Gerät, das hochgeladen oder verschlüsselt hat
//! ([`vormerken`]). Ein Anspruch gilt [`LEASE_MIN`] Minuten und wird jede
//! Minute verlängert. Stücke sind Upserts; `anspruch` nennt die vorhandenen,
//! das Gerät macht beim nächsten fehlenden weiter. Nach [`UEBERNAHME_TAGE`]
//! Tagen ohne Fortschritt oder wenn das Gerät abgemeldet ist, darf jedes
//! andere Gerät der Besitzerin übernehmen.

use std::collections::HashSet;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::{STUFE_BILD, STUFE_TEXT, STUFE_TON};
use crate::error::{AppError, AppResult};
use crate::services::verschluesselung::ist_blind_token;
use crate::state::AppState;

/// So lange gilt ein Anspruch ohne Verlängerung.
pub const LEASE_MIN: i32 = 10;
/// Danach darf ein anderes Gerät übernehmen.
pub const UEBERNAHME_TAGE: i32 = 7;
/// Höchstens so viele Stücke je Stufe.
const STUECKE_MAX: i32 = 2000;
/// Höchstens so viele Token je Stück und Ort.
const TOKEN_MAX: usize = 6000;
/// Ein Blob ist höchstens so gross (Bytes).
const BLOB_MAX: usize = 512 * 1024;
/// So viele Familien je Abruf der Blobs.
pub const BLOBS_JE_ABRUF: usize = 50;

pub const STUFEN: [&str; 3] = [STUFE_TEXT, STUFE_BILD, STUFE_TON];

/// Eine auf dem Gerät verschlüsselte Fassung (`a`).
pub(super) const OPAK: &str =
    "(a.mime = 'application/octet-stream' and a.file_name = 'verschluesselt.bin')";

/// Liegt der Anhang `a` irgendwo – und nicht nur zum einmaligen Ansehen?
/// Herrenlose Hilfsdateien (ein Tausch, eine abgebrochene Nachricht) zählen nicht.
const PLATZIERT: &str = "(
    exists (select 1 from collection_items i where i.attachment_id = a.id and i.deleted_at is null)
    or exists (select 1 from messages m where m.id = a.message_id
                and (m.metadata ->> 'einmalAnsehen') is distinct from 'true'))";

/// Stufe aus der Adresse – nur bekannte.
pub fn stufe_pruefen(stufe: &str) -> AppResult<&'static str> {
    STUFEN
        .into_iter()
        .find(|s| *s == stufe)
        .ok_or_else(|| AppError::bad_request("Unbekannte Stufe"))
}

/* ---------- Aufträge anlegen ---------- */

/// Nach dem Hochladen oder Verschlüsseln: Dieses Gerät ist zuständig. Tut
/// nichts, wenn der Anhang keine verschlüsselte Datei ist.
pub async fn vormerken(
    conn: &mut PgConnection,
    anhang: Uuid,
    ich: Uuid,
    sitzung: Option<Uuid>,
) -> AppResult<()> {
    sqlx::query(&format!(
        "insert into inhalt_auftraege (wurzel_id, stufe, besitzer_id, zustand,
                                       geraet_id, geraet_user, fortschritt_at)
         select coalesce(a.wurzel_id, a.id), s, a.besitzer_id, 'geraet', $3, $2, now()
           from attachments a, unnest($4::text[]) as s
          where a.id = $1 and {OPAK} and not a.im_tresor
         on conflict (wurzel_id, stufe) do update
           set zustand = 'geraet', geraet_id = $3, geraet_user = $2, fortschritt_at = now()
         where inhalt_auftraege.erledigt_at is null or inhalt_auftraege.zustand <> 'geraet'"
    ))
    .bind(anhang)
    .bind(ich)
    .bind(sitzung)
    .bind(STUFEN.map(String::from).to_vec())
    .execute(conn)
    .await?;
    Ok(())
}

/// Bestand: verschlüsselte Dateien ohne Auftrag – ohne zuständiges Gerät,
/// also für jedes der Besitzerin.
pub(super) async fn anlegen(pool: &PgPool, alle: bool, hoechstens: u64) -> AppResult<u64> {
    Ok(sqlx::query(&format!(
        "insert into inhalt_auftraege (wurzel_id, stufe, besitzer_id, zustand, angelegt_at)
         select distinct on (w, s) w, s, a.besitzer_id, 'geraet', a.created_at
           from attachments a
           cross join lateral (select coalesce(a.wurzel_id, a.id) as w) f
           cross join unnest($2::text[]) as s
          where a.status = 'ready' and {OPAK} and not a.im_tresor and {PLATZIERT}
            and ($1 or a.created_at > now() - interval '1 hour')
            and not exists (select 1 from inhalt_auftraege j
                             where j.wurzel_id = f.w and j.stufe = s)
          order by w, s, a.created_at
          limit {hoechstens}
         on conflict do nothing"
    ))
    .bind(alle)
    .bind(STUFEN.map(String::from).to_vec())
    .execute(pool)
    .await?
    .rows_affected())
}

/// Aufträge, die noch auf den Server warten, obwohl die Datei verschlüsselt ist.
pub(super) async fn abgleichen(pool: &PgPool) -> AppResult<()> {
    sqlx::query(&format!(
        "update inhalt_auftraege j set zustand = 'geraet', erledigt_at = null, fehler = null
          where j.zustand in ('offen', 'ausgenommen', 'nicht_lesbar') and j.stufe = any($1)
            and exists (select 1 from attachments a
                         where (a.id = j.wurzel_id or a.wurzel_id = j.wurzel_id) and {OPAK}
                           and not a.im_tresor)"
    ))
    .bind(STUFEN.map(String::from).to_vec())
    .execute(pool)
    .await?;
    Ok(())
}

/* ---------- Anspruch ---------- */

/// Die angemeldeten Geräte eines Kontos. Sie stehen in der Heimat-Instanz –
/// immer VOR einer Transaktion fragen (zweite Verbindung).
pub async fn geraete(state: &AppState, ich: Uuid) -> AppResult<Vec<Uuid>> {
    let heimat = state.heimat(ich).await?;
    Ok(sqlx::query_scalar(
        "select distinct coalesce(sitzung_id, id) from refresh_tokens
          where user_id = $1 and revoked_at is null and expires_at > now()",
    )
    .bind(ich)
    .fetch_all(&heimat.pool)
    .await?)
}

/// `$1` Person, `$2` ihr Gerät, `$3` ihre angemeldeten Geräte: Darf dieses
/// Gerät den Auftrag `j` (mit der Fassung `f`) übernehmen?
fn darf_uebernehmen() -> String {
    format!(
        "(j.geraet_id = $2
          or (coalesce(f.besitzer_id, f.uploader_id) = $1
              and (j.geraet_id is null
                   or coalesce(j.fortschritt_at, j.angelegt_at)
                        < now() - interval '{UEBERNAHME_TAGE} days'
                   or (j.geraet_user = $1 and not (j.geraet_id = any($3))))))"
    )
}

/// Die Fassung der Familie, über die ich sie sehe – und ob ich darf.
fn fassung() -> String {
    format!(
        "join lateral (
            select a.id, a.besitzer_id, a.uploader_id from attachments a
             where (a.wurzel_id = j.wurzel_id or a.id = j.wurzel_id)
               and a.status = 'ready' and {OPAK} and not a.im_tresor and {PLATZIERT}
               and darf_anhang_sehen(a.id, $1)
             order by (a.besitzer_id is not distinct from $1) desc, a.created_at
             limit 1) f on datei_inhalt_durchsuchbar(j.wurzel_id, f.besitzer_id)"
    )
}

/// Ein Ort, mit dessen Schlüssel Token gerechnet werden.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Ort {
    pub ort_id: Uuid,
    /// `sammlung` oder `chat`.
    pub art: String,
    pub epoche: i32,
}

/// Wo diese Familie verschlüsselt liegt und die Person sie sieht.
const ORTE: &str = "
    select sd.wurzel_id, sd.collection_id as ort_id, 'sammlung' as art, sd.epoche
      from e2e_sammlung_dateien sd
      join collections c on c.id = sd.collection_id and c.deleted_at is null and c.art <> 'tresor'
     where sd.collection_id in (select sichtbare_sammlungen($1))
       and exists (select 1 from collection_items i join attachments x on x.id = i.attachment_id
                    where i.collection_id = sd.collection_id and i.deleted_at is null
                      and x.wurzel_id = sd.wurzel_id)
    union
    select x.wurzel_id, m.conversation_id, 'chat', (m.metadata -> 'e2e' ->> 'e')::int
      from attachments x
      join messages m on m.id = x.message_id and m.deleted_at is null
      join conversation_members cm on cm.conversation_id = m.conversation_id and cm.user_id = $1
     where x.mime = 'application/octet-stream' and x.wurzel_id is not null
       and jsonb_typeof(m.metadata -> 'e2e' -> 'e') = 'number'";

async fn orte(conn: &mut PgConnection, wurzel: Uuid, ich: Uuid) -> AppResult<Vec<Ort>> {
    Ok(sqlx::query_as(&format!(
        "select o.ort_id, o.art, o.epoche from ({ORTE}) o
          where o.wurzel_id = $2 order by o.ort_id, o.epoche limit 100"
    ))
    .bind(ich)
    .bind(wurzel)
    .fetch_all(conn)
    .await?)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Auftrag {
    pub wurzel_id: Uuid,
    pub attachment_id: Uuid,
    pub url: String,
    pub stufe: String,
    /// Schon abgelegte Stücke – weiter geht es beim nächsten fehlenden.
    pub stuecke: Vec<i32>,
    pub orte: Vec<Ort>,
}

/// Den nächsten Auftrag beanspruchen. `ausser`: Familien, die dieses Gerät
/// gerade nicht kann (Schlüssel fehlt noch).
pub async fn beanspruchen(
    state: &AppState,
    ich: Uuid,
    geraet: Uuid,
    stufen: &[String],
    ausser: &[Uuid],
) -> AppResult<Option<Auftrag>> {
    let angemeldet = geraete(state, ich).await?;
    let mut tx = state.pool.begin().await?;
    let gefunden: Option<(Uuid, String, Uuid)> = sqlx::query_as(&format!(
        "select j.wurzel_id, j.stufe, f.id
           from inhalt_auftraege j {}
          where j.zustand = 'geraet' and j.erledigt_at is null
            and j.stufe = any($4) and not (j.wurzel_id = any($5))
            and (j.naechster_at is null or j.naechster_at < now() or j.geraet_id <> $2)
            and (j.lease_bis is null or j.lease_bis < now() or j.geraet_id = $2)
            and {}
          order by (j.geraet_id is not distinct from $2) desc,
                   (j.fortschritt_at is not null and j.lease_bis is not null) desc,
                   array_position(array['text', 'bild', 'ton'], j.stufe), j.angelegt_at desc
          limit 1
          for update of j skip locked",
        fassung(),
        darf_uebernehmen(),
    ))
    .bind(ich)
    .bind(geraet)
    .bind(&angemeldet)
    .bind(stufen)
    .bind(ausser)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((wurzel, stufe, anhang)) = gefunden else {
        return Ok(None);
    };
    sqlx::query(&format!(
        "update inhalt_auftraege
            set lease_bis = now() + interval '{LEASE_MIN} minutes', naechster_at = null,
                fortschritt_at = case when geraet_id is distinct from $3 then now()
                                      else coalesce(fortschritt_at, now()) end,
                geraet_id = $3, geraet_user = $4
          where wurzel_id = $1 and stufe = $2"
    ))
    .bind(wurzel)
    .bind(&stufe)
    .bind(geraet)
    .bind(ich)
    .execute(&mut *tx)
    .await?;
    let stuecke: Vec<i32> = sqlx::query_scalar(
        "select stueck from inhalt_stuecke
          where wurzel_id = $1 and stufe = $2 and e2e_blob is not null order by stueck",
    )
    .bind(wurzel)
    .bind(&stufe)
    .fetch_all(&mut *tx)
    .await?;
    let orte = orte(&mut tx, wurzel, ich).await?;
    let anhang_zeile: crate::db::AttachmentRow =
        sqlx::query_as("select * from attachments where id = $1")
            .bind(anhang)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(Some(Auftrag {
        wurzel_id: wurzel,
        attachment_id: anhang,
        url: crate::services::attachments::to_attachment_dto(&anhang_zeile, &state.config).url,
        stufe,
        stuecke,
        orte,
    }))
}

/// Den eigenen, gültigen Anspruch sperren – oder 409: Das Gerät hört auf.
/// Prüft mit der Sperre auch, ob die Datei noch erfasst werden darf.
async fn anspruch_sperren(
    conn: &mut PgConnection,
    wurzel: Uuid,
    stufe: &str,
    ich: Uuid,
    geraet: Uuid,
) -> AppResult<()> {
    let gesperrt: Option<bool> = sqlx::query_scalar(
        "select coalesce(j.lease_bis > now(), false) from inhalt_auftraege j
          where j.wurzel_id = $1 and j.stufe = $2 and j.zustand = 'geraet'
            and j.erledigt_at is null and j.geraet_id = $3 and j.geraet_user = $4
          for update",
    )
    .bind(wurzel)
    .bind(stufe)
    .bind(geraet)
    .bind(ich)
    .fetch_optional(&mut *conn)
    .await?;
    // Eigene Abfrage NACH der Sperre: Sie sieht, was währenddessen festgeschrieben wurde.
    let erlaubt = gesperrt == Some(true)
        && sqlx::query_scalar::<_, bool>(&format!(
            "select exists (select 1 from inhalt_auftraege j {}
                             where j.wurzel_id = $2 and j.stufe = $3)",
            fassung()
        ))
        .bind(ich)
        .bind(wurzel)
        .bind(stufe)
        .fetch_one(&mut *conn)
        .await?;
    if !erlaubt {
        return Err(AppError::conflict(
            "Dieser Auftrag gehört diesem Gerät nicht mehr",
        ));
    }
    Ok(())
}

pub async fn verlaengern(
    pool: &PgPool,
    wurzel: Uuid,
    stufe: &str,
    ich: Uuid,
    geraet: Uuid,
) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    anspruch_sperren(&mut tx, wurzel, stufe, ich, geraet).await?;
    sqlx::query(&format!(
        "update inhalt_auftraege set lease_bis = now() + interval '{LEASE_MIN} minutes'
          where wurzel_id = $1 and stufe = $2"
    ))
    .bind(wurzel)
    .bind(stufe)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/* ---------- Stücke ---------- */

/// Blinde Token für einen Ort.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OrtToken {
    pub ort_id: Uuid,
    pub epoche: i32,
    pub token: Vec<String>,
}

fn token_pruefen(liste: &[OrtToken]) -> AppResult<()> {
    let falsch = liste.len() > 100
        || liste
            .iter()
            .any(|o| o.token.len() > TOKEN_MAX || !o.token.iter().all(|t| ist_blind_token(t)));
    if falsch {
        return Err(AppError::bad_request("ungültiger Suchindex"));
    }
    Ok(())
}

/// Token ablegen – nur für Orte, an denen die Datei (noch) liegt.
async fn token_ablegen(
    conn: &mut PgConnection,
    wurzel: Uuid,
    stufe: &str,
    stueck: i32,
    gueltig: &HashSet<(Uuid, i32)>,
    liste: &[OrtToken],
) -> AppResult<()> {
    for o in liste {
        if !gueltig.contains(&(o.ort_id, o.epoche)) {
            continue;
        }
        // Sortiert: Die Reihenfolge der Wörter im Text geht niemanden etwas an.
        let mut token = o.token.clone();
        token.sort();
        token.dedup();
        sqlx::query(
            "insert into e2e_inhalt_token (wurzel_id, stufe, stueck, ort_id, epoche, token)
             values ($1, $2, $3, $4, $5, $6)
             on conflict (wurzel_id, stufe, stueck, ort_id, epoche) do update set token = $6",
        )
        .bind(wurzel)
        .bind(stufe)
        .bind(stueck)
        .bind(o.ort_id)
        .bind(o.epoche)
        .bind(token)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StueckEingabe {
    /// base64url, undurchsichtig.
    pub blob: String,
    pub token: Vec<OrtToken>,
}

/// Ein Stück ablegen (Upsert) und den Anspruch verlängern.
#[allow(clippy::too_many_arguments)]
pub async fn stueck_ablegen(
    pool: &PgPool,
    wurzel: Uuid,
    stufe: &str,
    stueck: i32,
    ich: Uuid,
    geraet: Uuid,
    eingabe: &StueckEingabe,
) -> AppResult<()> {
    if !(0..STUECKE_MAX).contains(&stueck) {
        return Err(AppError::bad_request("ungültiges Stück"));
    }
    token_pruefen(&eingabe.token)?;
    let blob = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(eingabe.blob.as_bytes())
        .ok()
        .filter(|b| b.len() > 28 && b.len() <= BLOB_MAX)
        .ok_or_else(|| AppError::bad_request("ungültiger Inhalt"))?;
    let mut tx = pool.begin().await?;
    anspruch_sperren(&mut tx, wurzel, stufe, ich, geraet).await?;
    sqlx::query(
        "insert into inhalt_stuecke (wurzel_id, stufe, stueck, e2e_blob)
         values ($1, $2, $3, $4)
         on conflict (wurzel_id, stufe, stueck) do update
           set e2e_blob = $4, text = null, vektor = null, von = null, bis = null, modell = null,
               nr = nextval(pg_get_serial_sequence('inhalt_stuecke', 'nr')), erstellt_at = now()",
    )
    .bind(wurzel)
    .bind(stufe)
    .bind(stueck)
    .bind(blob)
    .execute(&mut *tx)
    .await?;
    sqlx::query("delete from e2e_inhalt_token where wurzel_id = $1 and stufe = $2 and stueck = $3")
        .bind(wurzel)
        .bind(stufe)
        .bind(stueck)
        .execute(&mut *tx)
        .await?;
    let gueltig: HashSet<(Uuid, i32)> = orte(&mut tx, wurzel, ich)
        .await?
        .into_iter()
        .map(|o| (o.ort_id, o.epoche))
        .collect();
    token_ablegen(&mut tx, wurzel, stufe, stueck, &gueltig, &eingabe.token).await?;
    sqlx::query(&format!(
        "update inhalt_auftraege
            set fortschritt_at = now(), lease_bis = now() + interval '{LEASE_MIN} minutes'
          where wurzel_id = $1 and stufe = $2"
    ))
    .bind(wurzel)
    .bind(stufe)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Fertig: Alle Stücke 0..gesamt müssen da sein – sonst kommen die fehlenden
/// zurück. `ohne`: Stufen, die es für diese Datei nicht gibt (ein PDF hat
/// keinen Ton); sie sind damit auch erledigt.
#[allow(clippy::too_many_arguments)]
pub async fn fertig(
    pool: &PgPool,
    wurzel: Uuid,
    stufe: &str,
    ich: Uuid,
    geraet: Uuid,
    gesamt: i32,
    ohne: &[String],
    fehler: Option<&str>,
) -> AppResult<Vec<i32>> {
    if !(0..=STUECKE_MAX).contains(&gesamt) {
        return Err(AppError::bad_request("ungültige Zahl"));
    }
    let mut tx = pool.begin().await?;
    anspruch_sperren(&mut tx, wurzel, stufe, ich, geraet).await?;
    let fehlend: Vec<i32> = sqlx::query_scalar(
        "select n from generate_series(0, $3 - 1) n
          where not exists (select 1 from inhalt_stuecke s
                             where s.wurzel_id = $1 and s.stufe = $2 and s.stueck = n
                               and s.e2e_blob is not null)",
    )
    .bind(wurzel)
    .bind(stufe)
    .bind(gesamt)
    .fetch_all(&mut *tx)
    .await?;
    if !fehlend.is_empty() {
        return Ok(fehlend);
    }
    // Reste eines Laufs mit mehr Stücken.
    sqlx::query("delete from inhalt_stuecke where wurzel_id = $1 and stufe = $2 and stueck >= $3")
        .bind(wurzel)
        .bind(stufe)
        .bind(gesamt)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "update inhalt_auftraege
            set erledigt_at = now(), fortschritt_at = now(), lease_bis = null,
                stuecke_gesamt = case when stufe = $2 then $3 else 0 end,
                fehler = case when stufe = $2 then $5 end
          where wurzel_id = $1 and zustand = 'geraet' and erledigt_at is null
            and (stufe = $2 or (stufe = any($4)
                                 and (lease_bis is null or lease_bis < now() or geraet_id = $6)))",
    )
    .bind(wurzel)
    .bind(stufe)
    .bind(gesamt)
    .bind(ohne)
    .bind(fehler)
    .bind(geraet)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Vec::new())
}

/// Den Anspruch zurückgeben (Pause, Schlüssel fehlt). `spaeter`: dieses
/// Gerät versucht es erst in einer Stunde wieder.
pub async fn freigeben(
    pool: &PgPool,
    wurzel: Uuid,
    stufe: &str,
    ich: Uuid,
    geraet: Uuid,
    spaeter: bool,
) -> AppResult<()> {
    sqlx::query(
        "update inhalt_auftraege
            set lease_bis = null,
                naechster_at = case when $5 then now() + interval '1 hour' end
          where wurzel_id = $1 and stufe = $2 and geraet_id = $3 and geraet_user = $4
            and zustand = 'geraet' and erledigt_at is null",
    )
    .bind(wurzel)
    .bind(stufe)
    .bind(geraet)
    .bind(ich)
    .bind(spaeter)
    .execute(pool)
    .await?;
    Ok(())
}

/// Eigene, schon erfasste Dateien noch einmal: Stücke weg, Auftrag offen.
pub async fn neu(pool: &PgPool, ich: Uuid, stufen: &[String]) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    // Erst die Aufträge sperren (feste Reihenfolge), dann die Stücke löschen.
    let wurzeln: Vec<(Uuid, String)> = sqlx::query_as(
        "select wurzel_id, stufe from inhalt_auftraege
          where zustand = 'geraet' and besitzer_id = $1 and stufe = any($2)
            and erledigt_at is not null
          order by wurzel_id, stufe for update",
    )
    .bind(ich)
    .bind(stufen)
    .fetch_all(&mut *tx)
    .await?;
    let (w, s): (Vec<Uuid>, Vec<String>) = wurzeln.into_iter().unzip();
    sqlx::query(
        "delete from inhalt_stuecke x using unnest($1::uuid[], $2::text[]) as j(w, s)
          where x.wurzel_id = j.w and x.stufe = j.s and x.e2e_blob is not null",
    )
    .bind(&w)
    .bind(&s)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "update inhalt_auftraege x
            set erledigt_at = null, stuecke_gesamt = null, fehler = null, lease_bis = null
           from unnest($1::uuid[], $2::text[]) as j(w, s)
          where x.wurzel_id = j.w and x.stufe = j.s",
    )
    .bind(&w)
    .bind(&s)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/* ---------- Stand ---------- */

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct GeraeteStand {
    /// Eigene verschlüsselte Dateien, die erfasst werden dürfen.
    pub gesamt: i64,
    pub fertig: i64,
    /// Davon offen und jetzt von diesem Gerät zu machen.
    pub hier: i64,
}

pub async fn stand(
    state: &AppState,
    ich: Uuid,
    geraet: Uuid,
    stufen: &[String],
) -> AppResult<GeraeteStand> {
    let angemeldet = geraete(state, ich).await?;
    Ok(sqlx::query_as(&format!(
        "select count(*) as gesamt,
                count(*) filter (where offen = 0) as fertig,
                count(*) filter (where hier > 0) as hier
           from (select j.wurzel_id, count(*) filter (where j.erledigt_at is null) as offen,
                        count(*) filter (where j.erledigt_at is null and {}) as hier
                   from inhalt_auftraege j {}
                  where j.zustand = 'geraet' and j.stufe = any($4)
                    and (coalesce(f.besitzer_id, f.uploader_id) = $1 or j.geraet_id = $2)
                  group by j.wurzel_id) x",
        darf_uebernehmen(),
        fassung(),
    ))
    .bind(ich)
    .bind(geraet)
    .bind(&angemeldet)
    .bind(stufen)
    .fetch_one(&state.pool)
    .await?)
}

/* ---------- Token nachreichen ---------- */

/// Ein Stück, dem Token für einen Ort fehlen: Die Datei kam nach dem
/// Erfassen in eine weitere verschlüsselte Sammlung oder einen weiteren Chat.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Nachtrag {
    pub wurzel_id: Uuid,
    pub attachment_id: Uuid,
    pub stufe: String,
    pub stueck: i32,
    /// Fassung des Stücks – hat es sich inzwischen geändert, gilt der Nachtrag nicht.
    pub nr: i64,
    pub blob: String,
    pub ort: Ort,
}

pub async fn nachtraege(pool: &PgPool, ich: Uuid) -> AppResult<Vec<Nachtrag>> {
    #[derive(sqlx::FromRow)]
    struct Zeile {
        wurzel_id: Uuid,
        id: Uuid,
        stufe: String,
        stueck: i32,
        nr: i64,
        e2e_blob: Vec<u8>,
        #[sqlx(flatten)]
        ort: Ort,
    }
    let zeilen: Vec<Zeile> = sqlx::query_as(&format!(
        "with meine as materialized (
           select j.wurzel_id, j.stufe, f.id
             from inhalt_auftraege j {}
            where j.zustand = 'geraet' and j.erledigt_at is not null and j.stuecke_gesamt > 0
              and coalesce(f.besitzer_id, f.uploader_id) = $1)
         select s.wurzel_id, me.id, s.stufe, s.stueck, s.nr, s.e2e_blob,
                o.ort_id, o.art, o.epoche
           from meine me
           join ({ORTE}) o on o.wurzel_id = me.wurzel_id
           join inhalt_stuecke s on s.wurzel_id = me.wurzel_id and s.stufe = me.stufe
                                and s.e2e_blob is not null
          where not exists (select 1 from e2e_inhalt_token t
                             where t.wurzel_id = s.wurzel_id and t.stufe = s.stufe
                               and t.stueck = s.stueck and t.ort_id = o.ort_id
                               and t.epoche = o.epoche)
          limit 25",
        fassung(),
    ))
    .bind(ich)
    .fetch_all(pool)
    .await?;
    Ok(zeilen
        .into_iter()
        .map(|z| Nachtrag {
            wurzel_id: z.wurzel_id,
            attachment_id: z.id,
            stufe: z.stufe,
            stueck: z.stueck,
            nr: z.nr,
            blob: base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(z.e2e_blob),
            ort: z.ort,
        })
        .collect())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NachtragEingabe {
    pub wurzel_id: Uuid,
    pub stufe: String,
    pub stueck: i32,
    pub nr: i64,
    pub token: OrtToken,
}

/// Nachgereichte Token – nur zu eigenen Dateien, unter der Sperre des Auftrags.
pub async fn nachtragen(pool: &PgPool, ich: Uuid, e: &NachtragEingabe) -> AppResult<()> {
    token_pruefen(std::slice::from_ref(&e.token))?;
    let mut tx = pool.begin().await?;
    let da = sqlx::query_scalar::<_, i32>(
        "select 1 from inhalt_auftraege
          where wurzel_id = $1 and stufe = $2 and zustand = 'geraet' and erledigt_at is not null
          for update",
    )
    .bind(e.wurzel_id)
    .bind(&e.stufe)
    .fetch_optional(&mut *tx)
    .await?;
    let erlaubt = da.is_some()
        && sqlx::query_scalar::<_, bool>(&format!(
            "select exists (select 1 from inhalt_auftraege j {}
                              join inhalt_stuecke s on s.wurzel_id = j.wurzel_id
                               and s.stufe = j.stufe and s.stueck = $4 and s.nr = $5
                             where j.wurzel_id = $2 and j.stufe = $3
                               and coalesce(f.besitzer_id, f.uploader_id) = $1)",
            fassung()
        ))
        .bind(ich)
        .bind(e.wurzel_id)
        .bind(&e.stufe)
        .bind(e.stueck)
        .bind(e.nr)
        .fetch_one(&mut *tx)
        .await?;
    if !erlaubt {
        return Ok(());
    }
    let gueltig: HashSet<(Uuid, i32)> = orte(&mut tx, e.wurzel_id, ich)
        .await?
        .into_iter()
        .map(|o| (o.ort_id, o.epoche))
        .collect();
    token_ablegen(
        &mut tx,
        e.wurzel_id,
        &e.stufe,
        e.stueck,
        &gueltig,
        std::slice::from_ref(&e.token),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/* ---------- Für die Suche ---------- */

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Blob {
    pub wurzel_id: Uuid,
    pub stufe: String,
    pub stueck: i32,
    pub blob: String,
}

/// Die undurchsichtigen Stücke dieser Familien. Der Aufrufer hat sie schon
/// durch die Dateisuche geschickt – hier kommt nur an, was die Person
/// öffnen darf.
pub async fn blobs(pool: &PgPool, wurzeln: &[Uuid]) -> AppResult<Vec<Blob>> {
    let zeilen: Vec<(Uuid, String, i32, Vec<u8>)> = sqlx::query_as(
        "select wurzel_id, stufe, stueck, e2e_blob from inhalt_stuecke
          where wurzel_id = any($1) and e2e_blob is not null
          order by wurzel_id, stufe, stueck",
    )
    .bind(wurzeln)
    .fetch_all(pool)
    .await?;
    Ok(zeilen
        .into_iter()
        .map(|(wurzel_id, stufe, stueck, b)| Blob {
            wurzel_id,
            stufe,
            stueck,
            blob: base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b),
        })
        .collect())
}

/// Der Stand der Stücke je Familie: ändert sich mit jedem Stück, das
/// dazukommt, neu geschrieben wird oder verschwindet.
pub async fn fassungen(
    pool: &PgPool,
    wurzeln: &[Uuid],
) -> AppResult<std::collections::HashMap<Uuid, String>> {
    let zeilen: Vec<(Uuid, i64, i64)> = sqlx::query_as(
        "select wurzel_id, count(*), max(nr) from inhalt_stuecke
          where wurzel_id = any($1) and e2e_blob is not null group by wurzel_id",
    )
    .bind(wurzeln)
    .fetch_all(pool)
    .await?;
    Ok(zeilen
        .into_iter()
        .map(|(w, n, nr)| (w, format!("{n}.{nr}")))
        .collect())
}
