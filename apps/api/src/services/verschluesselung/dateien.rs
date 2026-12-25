//! Verschlüsselte Dateien und Sammlungen (Stufe 3, Rest): was der Server
//! dazu prüft und ablegt.
//!
//! Der Server verschlüsselt nie selbst – er hat keine Schlüssel. Er merkt
//! sich, WELCHE Familie (`wurzel_id`) verschlüsselt werden soll
//! (`e2e_dateien.zustand = 'ausstehend'`), lässt ein berechtigtes Gerät das
//! Objekt austauschen ([`tauschen`]) und verteilt die verpackten Schlüssel.
//!
//! Austauschen ist EINE Transaktion für die ganze Familie: Alle Fassungen
//! (in Chats, Sammlungen, Terminen …) zeigen danach auf dasselbe
//! verschlüsselte Objekt, das alte Klartext-Objekt wandert in den Müll
//! (`storage_muell`, der Aufräumdienst löscht es samt Miniaturen – auch auf
//! der Storage Box). Es gibt nie zwei Objekte derselben Datei.

use serde::Deserialize;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use super::{ist_blind_token, konflikt};
use crate::error::{AppError, AppResult};

/// Ein Dateipäckchen trägt Schlüssel, Name, Typ, Maße und das Vorschaubild
/// (als Daten-Adresse) – größer als ein Chat-Schlüssel, aber begrenzt.
pub const DATEI_BLOB_MAX: usize = 96 * 1024;
/// Höchstens so viele blinde Token je Dateiname.
pub const NAMENSINDEX_MAX: usize = 400;

pub fn datei_blob_pruefen(wert: &str) -> AppResult<()> {
    if wert.is_empty()
        || wert.len() > DATEI_BLOB_MAX
        || !wert
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(AppError::bad_request("ungültiger Dateischlüssel"));
    }
    Ok(())
}

/// Wer heute Zugriff auf die Sammlung hat und Schlüssel, aber für eine Epoche
/// noch kein Päckchen – neue Leute bekommen ALLE Epochen.
pub async fn sammlung_fehlend(pool: &PgPool, sammlung: Uuid) -> AppResult<Vec<(Uuid, i32)>> {
    Ok(sqlx::query_as(
        "select p, e.epoche
           from wer_sieht_sammlung($1) p
           join e2e_konten k on k.user_id = p
           join e2e_sammlung_epochen e on e.collection_id = $1
          where not exists (select 1 from e2e_sammlung_schluessel s
                             where s.collection_id = $1 and s.epoche = e.epoche and s.user_id = p)
          order by e.epoche desc, p
          limit 500",
    )
    .bind(sammlung)
    .fetch_all(pool)
    .await?)
}

/// Hat jemand aus dem Kreis der aktuellen Epoche keinen Zugriff mehr? Dann
/// braucht die Sammlung eine neue Epoche, bevor neue Dateien dazukommen.
pub async fn sammlung_neu_noetig<'e, E>(db: E, sammlung: Uuid) -> AppResult<bool>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    Ok(sqlx::query_scalar(
        "select exists (
           select unnest(e.kreis)
             from e2e_sammlungen s
             join e2e_sammlung_epochen e on e.collection_id = s.collection_id and e.epoche = s.epoche
            where s.collection_id = $1
           except
           select p from wer_sieht_sammlung($1) p)",
    )
    .bind(sammlung)
    .fetch_one(db)
    .await?)
}

/// Ist die Sammlung gerade verschlüsselt?
pub async fn sammlung_verschluesselt(pool: &PgPool, sammlung: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from e2e_sammlungen where collection_id = $1 and an)",
    )
    .bind(sammlung)
    .fetch_one(pool)
    .await?)
}

/// Klartext-Dateien einer verschlüsselten Sammlung (alle oder eine Familie)
/// als „soll verschlüsselt werden“ vermerken.
pub async fn sammlung_ausstehend_markieren(
    tx: &mut Transaction<'_, Postgres>,
    sammlung: Uuid,
    wurzel: Option<Uuid>,
) -> AppResult<u64> {
    Ok(sqlx::query(
        "insert into e2e_dateien (wurzel_id, zustand)
         select distinct a.wurzel_id, 'ausstehend'
           from collection_items i
           join attachments a on a.id = i.attachment_id
          where i.collection_id = $1 and i.deleted_at is null
            and a.wurzel_id is not null
            and ($2::uuid is null or a.wurzel_id = $2)
            and exists (select 1 from e2e_sammlungen s where s.collection_id = $1 and s.an)
         on conflict (wurzel_id) do nothing",
    )
    .bind(sammlung)
    .bind(wurzel)
    .execute(&mut **tx)
    .await?
    .rows_affected())
}

/// Nach dem Ablegen einer Datei in einer Sammlung: Ist die Sammlung
/// verschlüsselt, soll die Datei es auch werden (für die ganze Familie –
/// auch dort, wo sie sonst noch liegt).
pub async fn nach_ablage(pool: &PgPool, sammlung: Uuid, anhang: Uuid) -> AppResult<()> {
    if !sammlung_verschluesselt(pool, sammlung).await? {
        return Ok(());
    }
    let wurzel: Option<Uuid> =
        sqlx::query_scalar("select wurzel_id from attachments where id = $1")
            .bind(anhang)
            .fetch_optional(pool)
            .await?
            .flatten();
    let mut tx = pool.begin().await?;
    sammlung_ausstehend_markieren(&mut tx, sammlung, wurzel.or(Some(anhang))).await?;
    tx.commit().await?;
    Ok(())
}

/// Ein Dateischlüssel, verpackt für das Konto einer Person.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirektPaeckchen {
    pub user_id: Uuid,
    pub verpackt: String,
    pub signatur: String,
}

/// Ein Dateischlüssel, verschlüsselt mit dem Schlüssel einer Sammlungs-Epoche,
/// dazu der blinde Index des Dateinamens.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SammlungsPaeckchen {
    pub collection_id: Uuid,
    #[serde(default)]
    pub wurzel_id: Uuid,
    pub epoche: i32,
    pub verpackt: String,
    #[serde(default)]
    pub suchindex: Vec<String>,
}

/// Ein Päckchen für eine Person ablegen. Nur für Leute mit Schlüsseln, die
/// die Datei sehen dürfen – so lässt sich niemandem ein Schlüssel zuspielen,
/// der die Datei gar nicht bekommen darf (das Objekt bekäme er ohnehin nicht).
pub async fn direkt_ablegen(
    tx: &mut Transaction<'_, Postgres>,
    wurzel: Uuid,
    p: &DirektPaeckchen,
    ich: Uuid,
) -> AppResult<()> {
    datei_blob_pruefen(&p.verpackt)?;
    if p.signatur.is_empty()
        || p.signatur.len() > 512
        || !p
            .signatur
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(AppError::bad_request("ungültige Unterschrift"));
    }
    let darf: bool = sqlx::query_scalar(
        "select exists (select 1 from e2e_konten where user_id = $2)
            and exists (select 1 from attachments f
                         where f.wurzel_id = $1 and darf_anhang_sehen(f.id, $2))",
    )
    .bind(wurzel)
    .bind(p.user_id)
    .fetch_one(&mut **tx)
    .await?;
    if !darf {
        return Err(AppError::forbidden(
            "Diese Person darf die Datei nicht sehen",
        ));
    }
    sqlx::query(
        "insert into e2e_datei_schluessel (wurzel_id, user_id, verpackt, von_user_id, signatur)
         values ($1, $2, $3, $4, $5)
         on conflict (wurzel_id, user_id) do nothing",
    )
    .bind(wurzel)
    .bind(p.user_id)
    .bind(&p.verpackt)
    .bind(ich)
    .bind(&p.signatur)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Ein Sammlungspäckchen ablegen: Die Sammlung muss verschlüsselt sein, die
/// Epoche die aktuelle (und keine neue nötig), und der Ablegende muss diese
/// Epoche selbst haben.
pub async fn sammlungs_paeckchen_ablegen(
    tx: &mut Transaction<'_, Postgres>,
    wurzel: Uuid,
    p: &SammlungsPaeckchen,
    ich: Uuid,
) -> AppResult<()> {
    datei_blob_pruefen(&p.verpackt)?;
    if p.suchindex.len() > NAMENSINDEX_MAX || !p.suchindex.iter().all(|t| ist_blind_token(t)) {
        return Err(AppError::bad_request("ungültiger Suchindex"));
    }
    let stand: Option<(bool, i32)> =
        sqlx::query_as("select an, epoche from e2e_sammlungen where collection_id = $1")
            .bind(p.collection_id)
            .fetch_optional(&mut **tx)
            .await?;
    let Some((true, aktuell)) = stand else {
        return Err(konflikt("e2e_aus", "Die Sammlung ist nicht verschlüsselt"));
    };
    if p.epoche != aktuell || sammlung_neu_noetig(&mut **tx, p.collection_id).await? {
        return Err(konflikt(
            "e2e_epoche",
            "Die Sammlung braucht einen neuen Schlüssel",
        ));
    }
    let hat: bool = sqlx::query_scalar(
        "select exists (select 1 from e2e_sammlung_schluessel
                         where collection_id = $1 and epoche = $2 and user_id = $3)
             -- Tresor mit Schloss (0116): Der Schlüssel liegt nur in Hüllen.
             or exists (select 1 from tresor_sammlungen
                         where collection_id = $1 and user_id = $3 and $2 = 1)",
    )
    .bind(p.collection_id)
    .bind(p.epoche)
    .bind(ich)
    .fetch_one(&mut **tx)
    .await?;
    if !hat {
        return Err(AppError::forbidden(
            "Für diese Sammlung fehlt dir der Schlüssel",
        ));
    }
    sqlx::query(
        "insert into e2e_sammlung_dateien (collection_id, wurzel_id, epoche, verpackt, von_user_id)
         values ($1, $2, $3, $4, $5)
         on conflict (collection_id, wurzel_id) do nothing",
    )
    .bind(p.collection_id)
    .bind(wurzel)
    .bind(p.epoche)
    .bind(&p.verpackt)
    .bind(ich)
    .execute(&mut **tx)
    .await?;
    if !p.suchindex.is_empty() {
        sqlx::query(
            "insert into e2e_datei_suchindex (collection_id, wurzel_id, token)
             select $1, $2, t from unnest($3::text[]) as t
             on conflict do nothing",
        )
        .bind(p.collection_id)
        .bind(wurzel)
        .bind(&p.suchindex)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

/// Ein fehlendes Päckchen: Wer die Datei sehen darf und Schlüssel hat, aber
/// keinen Weg zum Dateischlüssel (kein eigenes Päckchen, keine Sammlung mit
/// Päckchen, deren Epoche er hat).
#[derive(Debug, serde::Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct FehlendesPaeckchen {
    pub attachment_id: Uuid,
    pub wurzel_id: Uuid,
    pub user_id: Uuid,
    pub ecdh_public: String,
}

/// Wem fehlen Schlüssel zu Dateien, deren Schlüssel `ich` habe? Kandidaten
/// sind die Mitglieder unverschlüsselter Chats, in denen eine Fassung liegt,
/// alle mit Zugriff auf Sammlungen mit einer Fassung und der Besitzer; am
/// Ende entscheidet `darf_anhang_sehen`.
pub async fn datei_fehlend(pool: &PgPool, ich: Uuid) -> AppResult<Vec<FehlendesPaeckchen>> {
    Ok(sqlx::query_as::<_, FehlendesPaeckchen>(
        "with meine as (
           select d.wurzel_id from e2e_datei_schluessel d where d.user_id = $1
           union
           select sd.wurzel_id from e2e_sammlung_dateien sd
             join e2e_sammlung_schluessel ss
               on ss.collection_id = sd.collection_id and ss.epoche = sd.epoche and ss.user_id = $1
         ),
         kandidat as (
           select f.wurzel_id, f.id as attachment_id, cm.user_id
             from meine w
             join attachments f on f.wurzel_id = w.wurzel_id
             join messages m on m.id = f.message_id
             join conversation_members cm on cm.conversation_id = m.conversation_id
            where not (m.metadata ? 'e2e')
           union
           select f.wurzel_id, f.id, p
             from meine w
             join attachments f on f.wurzel_id = w.wurzel_id
             join collection_items i on i.attachment_id = f.id and i.deleted_at is null,
                  lateral wer_sieht_sammlung(i.collection_id) as p
           union
           select f.wurzel_id, f.id, f.besitzer_id
             from meine w join attachments f on f.wurzel_id = w.wurzel_id
            where f.besitzer_id is not null
         )
         select distinct on (k.wurzel_id, k.user_id)
                k.attachment_id, k.wurzel_id, k.user_id, ko.ecdh_public
           from kandidat k
           join e2e_konten ko on ko.user_id = k.user_id
           join e2e_dateien d on d.wurzel_id = k.wurzel_id and d.zustand = 'verschluesselt'
          where k.user_id <> $1
            and not exists (select 1 from e2e_datei_schluessel s
                             where s.wurzel_id = k.wurzel_id and s.user_id = k.user_id)
            and not exists (select 1 from e2e_sammlung_dateien sd
                              join e2e_sammlung_schluessel ss
                                on ss.collection_id = sd.collection_id and ss.epoche = sd.epoche
                             where sd.wurzel_id = k.wurzel_id and ss.user_id = k.user_id)
            and darf_anhang_sehen(k.attachment_id, k.user_id)
          order by k.wurzel_id, k.user_id
          limit 200",
    )
    .bind(ich)
    .fetch_all(pool)
    .await?)
}

/// Zustand einer Familie: `None` (Klartext), `ausstehend`, `verschluesselt`.
pub async fn zustand<'e, E>(db: E, wurzel: Uuid) -> AppResult<Option<String>>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    Ok(
        sqlx::query_scalar("select zustand from e2e_dateien where wurzel_id = $1")
            .bind(wurzel)
            .fetch_optional(db)
            .await?,
    )
}

/// Die Daten des neuen, verschlüsselten Objekts.
#[derive(Debug, sqlx::FromRow)]
struct NeuesObjekt {
    storage_key: String,
    ablage: String,
    size: i64,
    sha256: Option<String>,
    ausgelagert_at: Option<chrono::DateTime<chrono::Utc>>,
}

/**
 * Das Objekt einer Familie gegen ein verschlüsseltes tauschen – atomar.
 *
 * `neu` ist ein frisch hochgeladener, undurchsichtiger Anhang des Tauschenden
 * (`application/octet-stream`, `verschluesselt.bin`, ohne Nachricht, ohne
 * Sammlung, eigene Familie). Alle Fassungen der Familie bekommen sein Objekt
 * und verlieren alles, was den Inhalt verrät (Typ, Name, Maße, Vorschau,
 * Suchname, Prüfsumme des Klartexts). Die Zeile `neu` verschwindet, das alte
 * Objekt kommt in den Müll. Gibt die alten Speicherschlüssel zurück.
 */
pub async fn tauschen(
    tx: &mut Transaction<'_, Postgres>,
    wurzel: Uuid,
    neu: Uuid,
    ich: Uuid,
) -> AppResult<Vec<String>> {
    // Die ganze Familie sperren – kein Weiterleiten oder Auslagern dazwischen.
    let familie: Vec<(Uuid, String, String)> = sqlx::query_as(
        "select id, storage_key, ablage from attachments where wurzel_id = $1 for update",
    )
    .bind(wurzel)
    .fetch_all(&mut **tx)
    .await?;
    if familie.is_empty() {
        return Err(AppError::not_found("Datei nicht gefunden"));
    }
    if familie.iter().any(|(_, _, ablage)| ablage == "wandert") {
        return Err(konflikt(
            "e2e_wandert",
            "Die Datei wird gerade ausgelagert – bitte gleich noch einmal",
        ));
    }
    let objekt = sqlx::query_as::<_, NeuesObjekt>(
        "select storage_key, ablage, size, sha256, ausgelagert_at from attachments a
          where a.id = $1 and a.uploader_id = $2 and a.status = 'ready'
            and a.message_id is null and a.wurzel_id = a.id
            and a.mime = 'application/octet-stream' and a.file_name = 'verschluesselt.bin'
            and a.preview_data_url is null and a.ablage <> 'wandert'
            and not exists (select 1 from collection_items i where i.attachment_id = a.id)
            and not exists (select 1 from event_attachments e where e.attachment_id = a.id)
            and not exists (select 1 from attachments f where f.quelle_id = a.id or (f.wurzel_id = a.id and f.id <> a.id))
          for update",
    )
    .bind(neu)
    .bind(ich)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| AppError::bad_request("Die verschlüsselte Datei passt nicht"))?;

    let mut alte: Vec<(String, String)> = familie
        .iter()
        .map(|(_, k, a)| (k.clone(), a.clone()))
        .filter(|(k, _)| *k != objekt.storage_key)
        .collect();
    alte.sort();
    alte.dedup_by(|a, b| a.0 == b.0);

    sqlx::query(
        "update attachments
            set storage_key = $2, ablage = $3, size = $4, sha256 = $5, ausgelagert_at = $6,
                kind = 'file', mime = 'application/octet-stream', file_name = 'verschluesselt.bin',
                width = null, height = null, duration_ms = null, waveform = null,
                preview_data_url = null,
                zurueckgeholt_at = null, wandert_seit = null, empfang_seit = null
          where wurzel_id = $1",
    )
    .bind(wurzel)
    .bind(&objekt.storage_key)
    .bind(&objekt.ablage)
    .bind(objekt.size)
    .bind(objekt.sha256.as_deref())
    .bind(objekt.ausgelagert_at)
    .execute(&mut **tx)
    .await?;
    // Die Hilfszeile des Uploads geht; das Objekt trägt jetzt die Familie
    // (der Müll-Auslöser sieht das und lässt es liegen).
    sqlx::query("delete from attachments where id = $1")
        .bind(neu)
        .execute(&mut **tx)
        .await?;
    for (schluessel, ablage) in &alte {
        sqlx::query(
            "insert into storage_muell (storage_key, ablage) values ($1, $2)
             on conflict (storage_key) do nothing",
        )
        .bind(schluessel)
        .bind(ablage)
        .execute(&mut **tx)
        .await?;
    }
    sqlx::query(
        "insert into e2e_dateien (wurzel_id, zustand) values ($1, 'verschluesselt')
         on conflict (wurzel_id) do update set zustand = 'verschluesselt', seit = now()",
    )
    .bind(wurzel)
    .execute(&mut **tx)
    .await?;
    // Frühere Stände aus dem Office-Editor liegen im Klartext: fort damit.
    sqlx::query("delete from office_fassungen where wurzel_id = $1")
        .bind(wurzel)
        .execute(&mut **tx)
        .await?;
    // Was die Inhaltssuche aus dem Klartext gelesen hat, geht mit ihm.
    crate::services::inhalt::verschluesselt(&mut *tx, &[wurzel]).await?;
    Ok(alte.into_iter().map(|(k, _)| k).collect())
}
