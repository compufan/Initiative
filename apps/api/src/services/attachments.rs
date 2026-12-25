use std::collections::HashMap;

use sqlx::PgPool;
use uuid::Uuid;

use crate::config::Config;
use crate::db::{json_to_f32_vec, AttachmentRow};
use crate::dto::AttachmentDto;
use crate::error::{AppError, AppResult};

/// Der Inhalt einer Adresse gilt für immer (so legen ihn Browser und Service
/// Worker ab). Wurde die Datei in der App bearbeitet, bekommt sie eine neue.
fn mit_fassung(adresse: String, fassung: i32) -> String {
    if fassung == 0 {
        return adresse;
    }
    let zeichen = if adresse.contains('?') { '&' } else { '?' };
    format!("{adresse}{zeichen}v={fassung}")
}

pub fn to_attachment_dto(row: &AttachmentRow, config: &Config) -> AttachmentDto {
    AttachmentDto {
        id: row.id,
        kind: row.kind.clone(),
        mime: row.mime.clone(),
        size: row.size,
        file_name: row.file_name.clone(),
        width: row.width,
        height: row.height,
        duration_ms: row.duration_ms,
        waveform: row.waveform.as_ref().map(json_to_f32_vec),
        preview_data_url: row.preview_data_url.clone(),
        url: mit_fassung(config.media_url(&row.id), row.fassung),
        status: row.status.clone(),
        prioritaet: row.prioritaet.clone(),
        ablage: row.ablage.clone(),
        created_at: row.created_at,
        verweis: !row.gewaehrt,
        freigabe_fehlt: false,
        sammlung_name: None,
        zurueckgezogen: row.zurueckgezogen_at.is_some(),
        besitzer_id: row.besitzer_id,
        bearbeitet_aus: row.bearbeitet_aus,
        im_chat_geteilt: None,
        bearbeitung_gruppe: None,
        bearbeitung_rolle: None,
    }
}

/**
 * Was jemand ohne Zugriff von einem Verweis sehen darf: die Art, sonst nichts.
 *
 * Keine Vorschau (auch kein Blurhash-artiges Daten-URL), kein Dateiname, keine
 * Masse, keine Wellenform. Dazu der Name EINER Sammlung, in der das Bild liegt –
 * damit der Hinweis sagen kann, wo die Freigabe fehlt.
 */
pub fn schwaerzen(dto: &mut AttachmentDto, sammlung: Option<String>) {
    dto.file_name = None;
    dto.preview_data_url = None;
    dto.width = None;
    dto.height = None;
    dto.duration_ms = None;
    dto.waveform = None;
    dto.size = 0;
    dto.freigabe_fehlt = true;
    dto.sammlung_name = sammlung;
    dto.besitzer_id = None;
    dto.bearbeitet_aus = None;
}

/**
 * Wie [`schwaerzen`], aber für eine Datei, deren Freigabe die Besitzerin
 * zurückgenommen hat (Chat zurückgezogen, gesperrt, Person ausgeschlossen).
 * Der Hinweis nennt dann keine Sammlung – es gibt keinen Weg, um den man
 * bitten könnte.
 */
pub fn zurueckziehen(dto: &mut AttachmentDto) {
    schwaerzen(dto, None);
    dto.zurueckgezogen = true;
}

/// Name einer (nicht gelöschten) Sammlung, in der eine Fassung dieses Bildes liegt.
pub async fn sammlung_des_bildes(pool: &PgPool, attachment_id: Uuid) -> AppResult<Option<String>> {
    Ok(sammlungen_der_bilder(pool, &[attachment_id])
        .await?
        .remove(&attachment_id))
}

/// [`sammlung_des_bildes`] für viele Bilder in EINER Abfrage: je Bild der Name
/// der ältesten Ablage. Bilder ohne Sammlung fehlen in der Antwort.
pub async fn sammlungen_der_bilder(
    pool: &PgPool,
    attachment_ids: &[Uuid],
) -> AppResult<HashMap<Uuid, String>> {
    if attachment_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let zeilen: Vec<(Uuid, String)> = sqlx::query_as(
        "select distinct on (a.id) a.id, c.name from attachments a
           join attachments f on f.wurzel_id = a.wurzel_id
           join collection_items i on i.attachment_id = f.id and i.deleted_at is null
           join collections c on c.id = i.collection_id and c.deleted_at is null
          where a.id = any($1)
          order by a.id, i.created_at asc",
    )
    .bind(attachment_ids)
    .fetch_all(pool)
    .await?;
    Ok(zeilen.into_iter().collect())
}

/**
 * Welche Verweise sind welchen Betrachtern verschlossen? – in EINER Abfrage.
 *
 * Dieselbe Regel wie in [`load_by_message_ids`]: Nur eine Fassung, die ihren
 * Chat nicht ungeprüft öffnet (`gewaehrt = false`: ein Verweis, eine
 * zurückgezogene Fassung oder eine Datei mit Sicht-Schutz, Migration 0090),
 * kann verschlossen sein, und ihr Besitzer sieht sie immer; für alle anderen
 * entscheidet `darf_anhang_sehen`. Eine zurückgezogene Fassung ist allen
 * anderen verschlossen – auch wer die Datei über eine Sammlung sehen darf,
 * sieht in DIESEM Chat nur „Freigabe zurückgezogen“. Früher stand das als
 * Schleife mit einer Abfrage je Anhang und Betrachter – in einer Gruppe mit
 * zweihundert Leuten zweihundert Runden zur Datenbank für ein Foto.
 *
 * Zurück kommen die Paare `(anhang, betrachter, zurückgezogen)`, die NICHT
 * sehen dürfen; `zurückgezogen` heisst: die Besitzerin hat die Freigabe
 * zurückgenommen (statt: sie fehlte von Anfang an).
 */
pub async fn verschlossene_verweise(
    pool: &PgPool,
    attachment_ids: &[Uuid],
    betrachter: &[Uuid],
) -> AppResult<Vec<(Uuid, Uuid, bool)>> {
    if attachment_ids.is_empty() || betrachter.is_empty() {
        return Ok(Vec::new());
    }
    Ok(sqlx::query_as(
        "select a.id, p.id,
                a.zurueckgezogen_at is not null
                  or datei_verwehrt(a.wurzel_id, a.besitzer_id, p.id)
           from attachments a
          cross join unnest($2::uuid[]) as p(id)
          where a.id = any($1)
            and not a.gewaehrt
            and a.besitzer_id is distinct from p.id
            and (a.zurueckgezogen_at is not null or not darf_anhang_sehen(a.id, p.id))",
    )
    .bind(attachment_ids)
    .bind(betrachter)
    .fetch_all(pool)
    .await?)
}

/// Welche dieser Anhänge sind `viewer_id` von der Besitzerin genommen –
/// gesperrt oder die Person ausgeschlossen? Die kommen in Sammlungen und
/// Listen gar nicht erst vor. EINE Abfrage.
///
/// „Im Chat zurückgezogen“ zählt hier NICHT: Das gilt nur für den einen Chat
/// (`verschlossene_verweise`, `chat_kandidat`). Ein Sammlungseintrag zeigt
/// aufs Original – und das ist meist zugleich die Fassung in dem Chat, in dem
/// es zuerst geschickt wurde. Zurückziehen dort nahm es sonst auch aus jeder
/// Sammlung, jedem Termin und der Kasse, obwohl `anhang_gruende` es dort
/// weiter öffnet (Zahl und Liste liefen dann auch auseinander).
pub async fn verwehrte(
    pool: &PgPool,
    attachment_ids: &[Uuid],
    viewer_id: Uuid,
) -> AppResult<std::collections::HashSet<Uuid>> {
    if attachment_ids.is_empty() {
        return Ok(Default::default());
    }
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select a.id from attachments a
          where a.id = any($1)
            and datei_verwehrt(a.wurzel_id, a.besitzer_id, $2)",
    )
    .bind(attachment_ids)
    .bind(viewer_id)
    .fetch_all(pool)
    .await?;
    Ok(ids.into_iter().collect())
}

/// Welche dieser Anhänge gehören zu einer Datei mit Schutzeintrag (Sperre,
/// Ausschluss, Weitergabe-Beschränkung)? Für die gilt keine Abkürzung über
/// `freigegeben` – sie werden je Betrachter geprüft. EINE Abfrage.
pub async fn geschuetzte(
    pool: &PgPool,
    attachment_ids: &[Uuid],
) -> AppResult<std::collections::HashSet<Uuid>> {
    if attachment_ids.is_empty() {
        return Ok(Default::default());
    }
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select a.id from attachments a join datei_schutz s on s.wurzel_id = a.wurzel_id
          where a.id = any($1)",
    )
    .bind(attachment_ids)
    .fetch_all(pool)
    .await?;
    Ok(ids.into_iter().collect())
}

/// Welche dieser Anhänge darf `viewer_id` NICHT sehen? Eine Abfrage für alle,
/// statt [`darf_anhang_sehen`] je Anhang.
pub async fn unsichtbare(
    pool: &PgPool,
    attachment_ids: &[Uuid],
    viewer_id: Uuid,
) -> AppResult<std::collections::HashSet<Uuid>> {
    if attachment_ids.is_empty() {
        return Ok(Default::default());
    }
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select x.id from unnest($1::uuid[]) as x(id) where not darf_anhang_sehen(x.id, $2)",
    )
    .bind(attachment_ids)
    .bind(viewer_id)
    .fetch_all(pool)
    .await?;
    Ok(ids.into_iter().collect())
}

pub async fn load_by_message_ids(
    pool: &PgPool,
    message_ids: &[Uuid],
    config: &Config,
    viewer_id: Uuid,
) -> AppResult<HashMap<Uuid, Vec<AttachmentDto>>> {
    let mut grouped: HashMap<Uuid, Vec<AttachmentDto>> = HashMap::new();
    if message_ids.is_empty() {
        return Ok(grouped);
    }
    let rows = sqlx::query_as::<_, AttachmentRow>(
        "select * from attachments where message_id = any($1) order by created_at asc",
    )
    .bind(message_ids)
    .fetch_all(pool)
    .await?;

    // Nur ein Verweis kann jemandem im Chat verschlossen sein: Eine Fassung
    // des Besitzers öffnet den Chat (`anhang_gruende`). Gefragt wird für alle
    // Kandidaten auf einmal, nicht je Zeile.
    let kandidaten: Vec<Uuid> = rows
        .iter()
        .filter(|row| !row.gewaehrt && row.besitzer_id != Some(viewer_id))
        .map(|row| row.id)
        .collect();
    let paare = verschlossene_verweise(pool, &kandidaten, &[viewer_id]).await?;
    let verschlossen: std::collections::HashSet<Uuid> =
        paare.iter().map(|(anhang, _, _)| *anhang).collect();
    let zurueck: std::collections::HashSet<Uuid> = paare
        .iter()
        .filter(|(_, _, zurueck)| *zurueck)
        .map(|(anhang, _, _)| *anhang)
        .collect();
    let namen = if verschlossen.is_empty() {
        HashMap::new()
    } else {
        sammlungen_der_bilder(pool, &verschlossen.iter().copied().collect::<Vec<_>>()).await?
    };

    for row in rows {
        if let Some(message_id) = row.message_id {
            let mut dto = to_attachment_dto(&row, config);
            if zurueck.contains(&row.id) {
                zurueckziehen(&mut dto);
            } else if verschlossen.contains(&row.id) {
                schwaerzen(&mut dto, namen.get(&row.id).cloned());
            }
            grouped.entry(message_id).or_default().push(dto);
        }
    }
    Ok(grouped)
}

pub async fn load_attachment(pool: &PgPool, id: Uuid) -> AppResult<AttachmentRow> {
    sqlx::query_as::<_, AttachmentRow>("select * from attachments where id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("Datei nicht gefunden"))
}

/// Ein Bild, das man als *eigenes* ausgibt, muss auch das eigene sein.
///
/// # Warum das nötig ist
///
/// Die Anhangskennung ist in dieser API bewusst der Schlüssel zur Datei
/// (`media.rs`: „capability URL"). Wer sie kennt, darf lesen. Genau deshalb
/// darf sie nicht zugleich ein Mittel sein, Rechte zu VERGEBEN.
///
/// Ohne diese Prüfung liess sich eine fremde Anhangskennung als eigenes
/// Profilbild oder als Bild einer Gruppe eintragen. Aus „wer die Kennung
/// kennt, sieht die Datei" wäre damit „jeder in dieser Gruppe sieht die
/// Datei" geworden – die Weitergabe eines fremden Bildes an einen ganzen
/// Kreis, mit einem PATCH und einer geratenen Kennung.
///
/// Für ein Profil- oder Gruppenbild ist die strenge Regel auch die richtige:
/// Der Client lädt es unmittelbar davor selbst hoch. Es gibt keinen
/// rechtmässigen Weg, hier auf eine fremde Datei zu zeigen. `collections.rs`
/// kennt für das Ablegen in einer Sammlung eine mildere Fassung
/// (`assert_may_use_attachment`) – dort ist das Weiterreichen ja der Zweck.
///
/// „Eigen“ heisst: die Person BESITZT die Datei (`besitzer_id`), nicht bloss
/// „hat diese Zeile angelegt“. Eine weitergeleitete oder geteilte Fassung
/// trägt den Weiterleitenden als `uploader_id`, gehört aber weiter der
/// Besitzerin (Migration 0066) – als Profilbild öffnete sie die fremde Datei
/// sonst für alle Angemeldeten, an Sperre und Weitergabe-Sperre vorbei.
/// Ebenso eine importierte Datei, die inzwischen jemand anderem zugeordnet
/// ist (Migration 0092).
pub async fn require_eigener_anhang(
    pool: &PgPool,
    attachment_id: Uuid,
    user_id: Uuid,
) -> AppResult<()> {
    let anhang = load_attachment(pool, attachment_id).await?;
    if anhang.uploader_id == Some(user_id) && anhang.besitzer_id == Some(user_id) {
        return Ok(());
    }
    // Bewusst „nicht gefunden" statt „verboten": Ob es eine Datei mit dieser
    // Kennung gibt, geht den Fragenden nichts an.
    Err(AppError::not_found("Datei nicht gefunden"))
}

/**
 * Darf diese Person diesen Anhang sehen?
 *
 * Die Regel selbst steht in [`crate::services::zugriff`] – dort zusammen mit
 * dem GRUND, aus dem sie greift, und mit der Gegenrichtung („wer sieht das
 * hier?"). Hier bleibt nur der Name, unter dem die Medienroute fragt: Sie will
 * ja bloss ja oder nein wissen.
 */
pub async fn darf_anhang_sehen(
    pool: &PgPool,
    attachment_id: Uuid,
    user_id: Uuid,
) -> AppResult<bool> {
    Ok(
        crate::services::zugriff::anhang(pool, attachment_id, user_id)
            .await?
            .grund
            .erlaubt(),
    )
}

/**
 * Darf diese Person an dieser Datei etwas ÄNDERN?
 *
 * Sehen und ändern sind zwei Fragen. Wer ein Foto in einem Chat sieht, darf es
 * ansehen, weitergeben, auf den Fernseher werfen – aber nicht bestimmen, wo es
 * gespeichert wird. Sonst stellte ein Gruppenmitglied die Urlaubsbilder eines
 * anderen auf „niedrig", und sie wanderten auf den langsamen Speicher.
 *
 * Zwei Wege führen zu einem Ja:
 *
 * **Selbst hochgeladen.** Dann gehört die Datei einem, überall.
 *
 * **Änderungsrecht auf einem Sammlungseintrag, der sie enthält.** Das ist der
 * Weg, den der Anwender meint, wenn er sagt, man solle „in einer Sammlung"
 * Prioritäten vergeben können: Wer den Ordner pflegen darf, darf auch
 * entscheiden, was davon schnell erreichbar bleiben muss.
 *
 * Eine weitergegebene Kopie zählt wie ihr Original (`coalesce(quelle_id, id)`),
 * denn es sind dieselben Bytes: Was man an der Kopie einstellt, gilt für beide,
 * also muss man beides dürfen.
 *
 * Die Stufe selbst kommt aus [`crate::services::permissions::item_level`] und
 * wird hier NICHT noch einmal in SQL formuliert. Es gab schon einmal drei
 * Fassungen dieser Regel in dieser Codebasis, und sie waren unterschiedlich
 * falsch.
 */
pub async fn darf_anhang_verwalten(
    pool: &PgPool,
    attachment_id: Uuid,
    user_id: Uuid,
) -> AppResult<bool> {
    let wurzel: Option<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "select coalesce(quelle_id, id), besitzer_id from attachments where id = $1",
    )
    .bind(attachment_id)
    .fetch_optional(pool)
    .await?;
    let Some((wurzel, besitzer)) = wurzel else {
        return Ok(false);
    };
    if besitzer == Some(user_id) {
        return Ok(true);
    }

    /*
     * Die Obergrenze ist keine Sparmassnahme, sondern eine Schranke: Eine
     * Datei kann in beliebig vielen Sammlungen liegen, und jede Stufe kostet
     * zwei Abfragen. Wer in den ersten fünfzig Einträgen kein Änderungsrecht
     * hat, hat auch im einundfünfzigsten keines, das anders zustande käme.
     */
    let eintraege: Vec<(Uuid,)> = sqlx::query_as(
        "select id from collection_items
          where attachment_id = $1 and deleted_at is null
          order by created_at asc
          limit 50",
    )
    .bind(wurzel)
    .fetch_all(pool)
    .await?;
    // Verwalten setzt Sehen voraus – ein nicht freigegebener Sammlungseintrag
    // gibt Bearbeitern der Sammlung sonst Rechte an einem Bild, das sie nicht sehen.
    if !eintraege.is_empty() && !darf_anhang_sehen(pool, attachment_id, user_id).await? {
        return Ok(false);
    }
    for (item_id,) in eintraege {
        let stufe = crate::services::permissions::item_level(pool, item_id, user_id).await?;
        if stufe.allows(crate::services::permissions::Level::Edit) {
            return Ok(true);
        }
    }
    Ok(false)
}
