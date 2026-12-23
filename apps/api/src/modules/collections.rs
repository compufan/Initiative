//! Dateien & Sammlungen: Ordner, Inhalte und Rechte.
//!
//! Eine Sammlung ist ein Ordner. Ordner dürfen ineinander liegen, und in
//! jedem liegen Dateien – dieselben Anhänge, die auch im Chat verschickt
//! werden. Eine Datei landet in einer Sammlung, ohne noch einmal hochgeladen
//! zu werden; sie bekommt dort nur einen zweiten Platz.
//!
//! Wer was darf, entscheidet [`crate::services::permissions`]. Die Regeln
//! stehen dort einmal und werden hier nur noch angewandt.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::constants::{
    COLLECTION_DEPTH_MAX, COLLECTION_DESCRIPTION_MAX, COLLECTION_ITEM_NOTE_MAX,
    COLLECTION_ITEM_TITLE_MAX, COLLECTION_LEVELS, COLLECTION_MEMBER_LEVELS, COLLECTION_NAME_MAX,
};
use crate::db::{AttachmentRow, CollectionGrantRow, CollectionItemRow, CollectionRow};
use crate::dto::{CollectionDto, CollectionGrantDto, CollectionItemDto, ListResult};
use crate::error::{AppError, AppResult};
use crate::modules::double_option;
use crate::services::attachments::to_attachment_dto;
use crate::services::conversations::assert_membership;
use crate::services::permissions::{
    collection_levels, eigene_item_levels, require_collection, require_item,
    visible_collection_ids, Level,
};
use crate::services::sammlungsinhalt::{
    self as inhalt, ist_fest, nicht_fest, ART_CHAT, ART_EIGENE,
};
use crate::state::AppState;
use crate::validate::{clean, Validator};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/collections", get(list).post(create))
        .route("/collections/{id}", get(by_id).patch(update).delete(remove))
        .route("/collections/{id}/items", get(items).post(add_item))
        .route(
            "/collections/{id}/items/{item_id}",
            axum::routing::patch(update_item).delete(remove_item),
        )
        .route(
            "/collections/{id}/items/{item_id}/freigeben",
            axum::routing::post(freigeben),
        )
        .route("/collections/{id}/grants", get(grants).post(grant))
        .route("/collections/{id}/grants/{grant_id}", delete(revoke))
        .route("/collections/items/{item_id}/grants", post(grant_item))
        .route("/conversations/{id}/sammlung", get(chat_sammlung))
}

/* ---------- Umwandeln ---------- */

fn to_collection_dto(row: CollectionRow, my_level: Level, item_count: i64) -> CollectionDto {
    CollectionDto {
        id: row.id,
        parent_id: row.parent_id,
        conversation_id: row.conversation_id,
        name: row.name,
        description: row.description,
        color: row.color,
        member_level: row.member_level,
        created_by: row.created_by,
        my_level: my_level.as_str().to_string(),
        item_count,
        art: row.art,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

fn to_grant_dto(row: CollectionGrantRow) -> CollectionGrantDto {
    CollectionGrantDto {
        id: row.id,
        collection_id: row.collection_id,
        item_id: row.item_id,
        user_id: row.user_id,
        conversation_id: row.conversation_id,
        level: row.level,
        granted_by: row.granted_by,
        created_at: row.created_at,
    }
}

async fn load_collection(state: &AppState, id: Uuid) -> AppResult<CollectionRow> {
    sqlx::query_as::<_, CollectionRow>(
        "select * from collections where id = $1 and deleted_at is null",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("Sammlung nicht gefunden"))
}

/* ---------- Sammlungen ---------- */

/// Alle Sammlungen, die diese Person mindestens ansehen darf – als flache
/// Liste. Den Baum baut die App daraus selbst; so kommt jede Sammlung genau
/// einmal über die Leitung, auch wenn sie an mehreren Stellen sichtbar ist.
async fn list(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<ListResult<CollectionDto>>> {
    // „Meine Uploads“ gibt es für jede Person – auch für ein Konto, das vor
    // Migration 0074 entstand und dem der Eintrag fehlen sollte.
    inhalt::eigene_sammlung(&state.pool, user.id()).await?;
    crate::services::bearbeitung::sammlung(&state.pool, user.id()).await?;
    super::tresor_sammlung::sammlung(&state.pool, user.id()).await?;
    let ids = visible_collection_ids(&state.pool, user.id()).await?;
    if ids.is_empty() {
        return Ok(Json(ListResult::new(Vec::new())));
    }

    let rows = sqlx::query_as::<_, CollectionRow>(
        "select * from collections
          where id = any($1) and deleted_at is null
          order by name asc",
    )
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;

    // Die Zählung in einer Abfrage statt einer je Ordner.
    // Gezählt wird, was die Person in der Sammlung sieht: ohne Dateien, die
    // ihr die Besitzerin genommen hat (Sperre, Ausschluss – Migration 0090).
    let counts: Vec<(Uuid, i64)> = sqlx::query_as(
        "select i.collection_id, count(*)
           from collection_items i join attachments a on a.id = i.attachment_id
          where i.collection_id = any($1) and i.deleted_at is null
            and not datei_verwehrt(a.wurzel_id, a.besitzer_id, $2)
          group by i.collection_id",
    )
    .bind(&ids)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;

    // Auch die Stufen in einer Abfrage statt einer je Ordner.
    let levels = collection_levels(&state.pool, &ids, user.id()).await?;
    let mut counts: std::collections::HashMap<Uuid, i64> = counts.into_iter().collect();
    // Chat-Sammlungen und „Meine Uploads“ zählen, was sie ableiten (je Art
    // eine Abfrage), und Chat-Sammlungen heissen wie ihr Chat.
    let feste: Vec<&CollectionRow> = rows.iter().filter(|row| ist_fest(&row.art)).collect();
    counts.extend(inhalt::zaehlen(&state.pool, &feste, user.id()).await?);
    let chat_ids: Vec<Uuid> = feste
        .iter()
        .filter(|row| row.art == ART_CHAT)
        .map(|row| row.id)
        .collect();
    let mut namen = inhalt::chat_namen(&state.pool, &chat_ids, user.id()).await?;

    let mut items = Vec::with_capacity(rows.len());
    for mut row in rows {
        let level = levels.get(&row.id).copied().unwrap_or(Level::None);
        let count = counts.get(&row.id).copied().unwrap_or(0);
        if let Some(name) = namen.remove(&row.id) {
            row.name = name;
        }
        items.push(to_collection_dto(row, level, count));
    }
    Ok(Json(ListResult::new(items)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateInput {
    name: String,
    parent_id: Option<Uuid>,
    conversation_id: Option<Uuid>,
    description: Option<String>,
    color: Option<String>,
    member_level: Option<String>,
}

async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<CreateInput>,
) -> AppResult<(StatusCode, Json<CollectionDto>)> {
    let name = input.name.trim().to_string();
    let member_level = input.member_level.unwrap_or_else(|| "edit".to_string());
    Validator::new()
        .length("name", &name, 1, COLLECTION_NAME_MAX)
        .one_of("memberLevel", &member_level, COLLECTION_MEMBER_LEVELS)
        .finish()?;
    if let Some(description) = input.description.as_deref() {
        Validator::new()
            .length("description", description, 0, COLLECTION_DESCRIPTION_MAX)
            .finish()?;
    }

    // Wer einen Unterordner anlegt, muss im Elternordner ändern dürfen –
    // sonst könnte man sich über einen Unterordner in fremde Sammlungen
    // einnisten.
    if let Some(parent_id) = input.parent_id {
        require_collection(&state.pool, parent_id, user.id(), Level::Edit).await?;
        // Unter einer festen Sammlung erbte ein Unterordner deren Kreis
        // (z. B. alle im Chat) – das bleibt der normalen Sammlung vorbehalten.
        nicht_fest(&load_collection(&state, parent_id).await?.art)?;
        if depth_of(&state, parent_id).await? + 1 > COLLECTION_DEPTH_MAX {
            return Err(AppError::bad_request(format!(
                "Mehr als {COLLECTION_DEPTH_MAX} Ebenen sind nicht vorgesehen"
            )));
        }
    }
    if let Some(conversation_id) = input.conversation_id {
        assert_membership(&state.pool, conversation_id, user.id()).await?;
    }

    let id = Uuid::now_v7();
    let row = sqlx::query_as::<_, CollectionRow>(
        "insert into collections
           (id, parent_id, conversation_id, name, description, color, member_level, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         returning *",
    )
    .bind(id)
    .bind(input.parent_id)
    .bind(input.conversation_id)
    .bind(&name)
    .bind(clean(input.description))
    .bind(clean(input.color))
    .bind(&member_level)
    .bind(user.id())
    .fetch_one(&state.pool)
    .await?;

    Ok((
        StatusCode::CREATED,
        Json(to_collection_dto(row, Level::Own, 0)),
    ))
}

async fn by_id(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<CollectionDto>> {
    let level = require_collection(&state.pool, id, user.id(), Level::View).await?;
    let mut row = load_collection(&state, id).await?;
    let mut count: i64 = sqlx::query_scalar(
        "select count(*) from collection_items i join attachments a on a.id = i.attachment_id
          where i.collection_id = $1 and i.deleted_at is null
            and not datei_verwehrt(a.wurzel_id, a.besitzer_id, $2)",
    )
    .bind(id)
    .bind(user.id())
    .fetch_one(&state.pool)
    .await?;
    if ist_fest(&row.art) {
        count += inhalt::zaehlen(&state.pool, &[&row], user.id())
            .await?
            .get(&id)
            .copied()
            .unwrap_or(0);
        if let Some(name) = inhalt::chat_namen(&state.pool, &[id], user.id())
            .await?
            .remove(&id)
        {
            row.name = name;
        }
    }
    Ok(Json(to_collection_dto(row, level, count)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInput {
    name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    description: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    color: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    parent_id: Option<Option<Uuid>>,
    member_level: Option<String>,
}

async fn update(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<UpdateInput>,
) -> AppResult<Json<CollectionDto>> {
    let level = require_collection(&state.pool, id, user.id(), Level::Edit).await?;
    nicht_fest(&load_collection(&state, id).await?.art)?;
    if let Some(Some(parent_id)) = input.parent_id {
        nicht_fest(&load_collection(&state, parent_id).await?.art)?;
    }

    if let Some(name) = input.name.as_deref() {
        Validator::new()
            .length("name", name.trim(), 1, COLLECTION_NAME_MAX)
            .finish()?;
    }
    // Dieselbe Grenze wie beim Anlegen – sonst wäre das Ändern der Weg daran
    // vorbei.
    if let Some(Some(description)) = input.description.as_ref() {
        Validator::new()
            .length("description", description, 0, COLLECTION_DESCRIPTION_MAX)
            .finish()?;
    }
    // Wer nur ändern darf, darf nicht die Grundregel für alle im Chat kippen.
    if input.member_level.is_some() && !level.allows(Level::Own) {
        return Err(AppError::forbidden(
            "Die Rechte für alle im Chat darf nur ändern, wem die Sammlung gehört",
        ));
    }
    if let Some(member_level) = input.member_level.as_deref() {
        Validator::new()
            .one_of("memberLevel", member_level, COLLECTION_MEMBER_LEVELS)
            .finish()?;
    }

    /*
     * Umhängen unter einer Sperre.
     *
     * Die Prüfungen unten (kein Kreis, nicht zu tief) lesen den Baum und
     * schreiben danach. Zwei gleichzeitige Umzüge – A unter B und B unter A –
     * sahen beide noch keinen Kreis und schrieben beide: ein Zweig, der an
     * sich selbst hängt und von nirgends mehr erreichbar ist. Die Sperre gilt
     * bis zum Commit dieser Transaktion; die Prüfungen danach sehen jeden
     * vorher festgeschriebenen Umzug.
     */
    let mut tx = state.pool.begin().await?;
    if matches!(input.parent_id, Some(Some(_))) {
        sqlx::query("select pg_advisory_xact_lock(hashtextextended('sammlungen:umzug', 0))")
            .execute(&mut *tx)
            .await?;
    }

    if let Some(parent) = input.parent_id {
        match parent {
            Some(parent_id) => {
                if parent_id == id {
                    return Err(AppError::bad_request(
                        "Eine Sammlung kann nicht in sich selbst liegen",
                    ));
                }
                require_collection(&state.pool, parent_id, user.id(), Level::Edit).await?;
                // Sonst könnte ein Ordner unter einen eigenen Nachfahren
                // rutschen – der Zweig wäre danach von nirgends mehr
                // erreichbar und die Rechte-Abfrage liefe im Kreis.
                if is_descendant(&state, parent_id, id).await? {
                    return Err(AppError::bad_request(
                        "Eine Sammlung kann nicht in einen ihrer eigenen Unterordner",
                    ));
                }
                // Der ganze Zweig zieht mit um: Hängt er drei Ebenen tief und
                // kommt unter Ebene 7, läge sein Ende auf Ebene 10. Nur den
                // Ordner selbst zu zählen umginge die Grenze, die das Anlegen
                // einhält.
                if depth_of(&state, parent_id).await? + height_of(&state, id).await?
                    > COLLECTION_DEPTH_MAX
                {
                    return Err(AppError::bad_request(format!(
                        "Mehr als {COLLECTION_DEPTH_MAX} Ebenen sind nicht vorgesehen"
                    )));
                }
            }
            None => {
                // Nach ganz oben schieben heisst, sie aus der geerbten
                // Zuständigkeit zu lösen – das ist eine Besitzerfrage.
                if !level.allows(Level::Own) {
                    return Err(AppError::forbidden(
                        "Nach ganz oben verschieben darf nur, wem die Sammlung gehört",
                    ));
                }
            }
        }
    }

    let row = sqlx::query_as::<_, CollectionRow>(
        "update collections set
           name         = coalesce($2, name),
           description  = case when $3 then $4 else description end,
           color        = case when $5 then $6 else color end,
           parent_id    = case when $7 then $8 else parent_id end,
           member_level = coalesce($9, member_level),
           -- Wer umhängt oder für den Chat öffnet, eröffnet einen Zugang –
           -- für Dateien mit Weitergabe-Sperre zählt, wer das war
           -- (`datei_sammlungsweg_erlaubt`, Migration 0098).
           umgehaengt_von = case when $7 then $10 else umgehaengt_von end,
           chatrecht_von  = case when member_level = 'none' and coalesce($9, 'none') <> 'none'
                                 then $10 else chatrecht_von end,
           updated_at   = now()
         where id = $1 and deleted_at is null
         returning *",
    )
    .bind(id)
    .bind(input.name.map(|value| value.trim().to_string()))
    .bind(input.description.is_some())
    .bind(input.description.flatten())
    .bind(input.color.is_some())
    .bind(input.color.flatten())
    .bind(input.parent_id.is_some())
    .bind(input.parent_id.flatten())
    .bind(input.member_level)
    .bind(user.id())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("Sammlung nicht gefunden"))?;
    tx.commit().await?;

    let count: i64 = sqlx::query_scalar(
        "select count(*) from collection_items where collection_id = $1 and deleted_at is null",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(to_collection_dto(row, level, count)))
}

async fn remove(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    require_collection(&state.pool, id, user.id(), Level::Own).await?;
    nicht_fest(&load_collection(&state, id).await?.art)?;
    // Nur markieren, nicht wegwerfen: die Dateien selbst liegen weiterhin im
    // Chat, und ein versehentliches Löschen soll nicht den Anhang mitreissen.
    sqlx::query("update collections set deleted_at = now(), updated_at = now() where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Wie viele Ebenen über dieser Sammlung liegen.
async fn depth_of(state: &AppState, id: Uuid) -> AppResult<i32> {
    let depth: i32 = sqlx::query_scalar(
        "
with recursive kette as (
  select id, parent_id, 1 as tiefe from collections where id = $1 and deleted_at is null
  union all
  select c.id, c.parent_id, k.tiefe + 1
    from collections c join kette k on c.id = k.parent_id
   where c.deleted_at is null
)
select coalesce(max(tiefe), 0)::int from kette",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;
    Ok(depth)
}

/// Wie viele Ebenen der Zweig ab dieser Sammlung hat (sie selbst zählt als 1).
async fn height_of(state: &AppState, id: Uuid) -> AppResult<i32> {
    let hoehe: i32 = sqlx::query_scalar(
        "
with recursive zweig as (
  select id, 1 as hoehe from collections where id = $1 and deleted_at is null
  union all
  select c.id, z.hoehe + 1
    from collections c join zweig z on c.parent_id = z.id
   where c.deleted_at is null and z.hoehe < 64
)
select coalesce(max(hoehe), 0)::int from zweig",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;
    Ok(hoehe)
}

/// Liegt `candidate` irgendwo unterhalb von `ancestor`?
async fn is_descendant(state: &AppState, candidate: Uuid, ancestor: Uuid) -> AppResult<bool> {
    let found: bool = sqlx::query_scalar(
        "
with recursive kette as (
  select id, parent_id from collections where id = $1 and deleted_at is null
  union all
  select c.id, c.parent_id
    from collections c join kette k on c.id = k.parent_id
   where c.deleted_at is null
)
select exists (select 1 from kette where id = $2)",
    )
    .bind(candidate)
    .bind(ancestor)
    .fetch_one(&state.pool)
    .await?;
    Ok(found)
}

/* ---------- Dateien in einer Sammlung ---------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeiteFrage {
    /// `nextCursor` der vorigen Seite: dann nur noch weitere abgeleitete
    /// Einträge (Chat-Sammlung, „Meine Uploads“).
    nach: Option<String>,
    anzahl: Option<i64>,
}

async fn items(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Query(seite): Query<SeiteFrage>,
) -> AppResult<Json<ListResult<CollectionItemDto>>> {
    let level = require_collection(&state.pool, id, user.id(), Level::View).await?;
    let sammlung = load_collection(&state, id).await?;
    let name = sammlung.name.clone();
    let anzahl = seite.anzahl.unwrap_or(inhalt::SEITE_VORGABE);
    /*
     * Weitere Seiten gibt es nur für das Abgeleitete. Echte Einträge kommen
     * vollständig mit der ersten Seite – sie sind von Hand abgelegt und damit
     * überschaubar; ein Zeiger über zwei verschieden sortierte Mengen wäre
     * die teurere und fehleranfälligere Lösung.
     */
    if let Some(nach) = seite.nach.as_deref().filter(|z| !z.is_empty()) {
        if !ist_fest(&sammlung.art) {
            return Ok(Json(ListResult::paged(Vec::new(), None)));
        }
        let schon: Vec<Uuid> = sqlx::query_scalar(
            "select attachment_id from collection_items where collection_id = $1 and deleted_at is null",
        )
        .bind(id)
        .fetch_all(&state.pool)
        .await?;
        let (eintraege, weiter) = inhalt::abgeleitet_seite(
            &state.pool,
            &state.config,
            &sammlung,
            user.id(),
            &schon,
            Some(nach),
            anzahl,
        )
        .await?;
        return Ok(Json(ListResult::paged(eintraege, weiter)));
    }

    let rows = sqlx::query_as::<_, CollectionItemRow>(
        "select * from collection_items
          where collection_id = $1 and deleted_at is null
          order by sort_key asc, created_at asc",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

    // Die Anhaenge in einer zweiten Abfrage statt einer je Datei.
    let attachment_ids: Vec<Uuid> = rows.iter().map(|row| row.attachment_id).collect();
    let attachments: std::collections::HashMap<Uuid, AttachmentRow> =
        sqlx::query_as::<_, AttachmentRow>("select * from attachments where id = any($1)")
            .bind(&attachment_ids)
            .fetch_all(&state.pool)
            .await?
            .into_iter()
            .map(|a| (a.id, a))
            .collect();

    // Eine einzelne Datei kann mehr erlauben als der Ordner – etwa weil sie
    // jemandem gehört, der ihn selbst nur ansehen darf. Wer den Ordner
    // besitzt, hat schon die höchste Stufe – dann braucht es die Abfrage
    // nicht. Sonst EINE Abfrage für alle Dateien, nicht drei je Datei.
    let eigene = if level.allows(Level::Own) {
        std::collections::HashMap::new()
    } else {
        let item_ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
        eigene_item_levels(&state.pool, &item_ids, user.id()).await?
    };
    /*
     * Was die Besitzerin der Person genommen hat (gesperrt, ausgeschlossen),
     * steht hier gar nicht – auch nicht als Platzhalter (Migration 0090).
     *
     * Ein nicht freigegebener Eintrag gilt nicht für jeden in der Sammlung –
     * wer ihn nicht sehen darf, bekommt ihn geschwärzt. Dasselbe für jede
     * Datei mit Schutzeintrag: Ein eingefrorener Eintrag (Weitergabe
     * gesperrt) gilt nur für die, die ihn damals sahen, auch wenn er
     * freigegeben ist. Alles in je einer Abfrage für alle Kandidaten.
     */
    let fremde: Vec<Uuid> = attachments
        .values()
        .filter(|a| a.besitzer_id != Some(user.id()))
        .map(|a| a.id)
        .collect();
    let verwehrt = crate::services::attachments::verwehrte(&state.pool, &fremde, user.id()).await?;
    let geschuetzt = crate::services::attachments::geschuetzte(&state.pool, &fremde).await?;
    let kandidaten: Vec<Uuid> = rows
        .iter()
        .filter_map(|item| {
            attachments
                .get(&item.attachment_id)
                .filter(|a| !item.freigegeben || geschuetzt.contains(&a.id))
        })
        .filter(|a| a.besitzer_id != Some(user.id()) && !verwehrt.contains(&a.id))
        .map(|a| a.id)
        .collect();
    let unsichtbar =
        crate::services::attachments::unsichtbare(&state.pool, &kandidaten, user.id()).await?;

    let mut items = Vec::with_capacity(rows.len());
    for item in rows {
        let Some(attachment) = attachments.get(&item.attachment_id) else {
            // Der Anhang wurde geloescht, die Zeile haengt in der Luft.
            continue;
        };
        if verwehrt.contains(&attachment.id) {
            continue;
        }
        let my_level = match eigene.get(&item.id) {
            Some(eigen) if eigen.rank() > level.rank() => *eigen,
            _ => level,
        };
        let mut dto = to_attachment_dto(attachment, &state.config);
        if unsichtbar.contains(&attachment.id) {
            crate::services::attachments::schwaerzen(&mut dto, Some(name.clone()));
        }
        items.push(CollectionItemDto {
            id: item.id,
            collection_id: item.collection_id,
            added_by: item.added_by,
            title: item.title,
            note: item.note,
            message_id: item.message_id,
            sort_key: item.sort_key,
            my_level: my_level.as_str().to_string(),
            attachment: dto,
            freigegeben: item.freigegeben,
            besitzer_id: attachment.besitzer_id,
            herkunft: "eintrag",
            created_at: item.created_at,
            updated_at: item.updated_at,
        });
    }
    // Chat-Sammlung und „Meine Uploads“: dazu, was sich ableitet – ohne die
    // Bilder, die schon als Eintrag kamen. Seitenweise, ohne feste Grenze.
    if ist_fest(&sammlung.art) {
        let schon: Vec<Uuid> = items.iter().map(|item| item.attachment.id).collect();
        let (eintraege, weiter) = inhalt::abgeleitet_seite(
            &state.pool,
            &state.config,
            &sammlung,
            user.id(),
            &schon,
            None,
            anzahl,
        )
        .await?;
        items.extend(eintraege);
        return Ok(Json(ListResult::paged(items, weiter)));
    }
    Ok(Json(ListResult::new(items)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddItemInput {
    attachment_id: Uuid,
    title: Option<String>,
    note: Option<String>,
    /// Aus welcher Nachricht die Datei stammt – für den Rücksprung in den Chat.
    message_id: Option<Uuid>,
}

async fn add_item(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<AddItemInput>,
) -> AppResult<(StatusCode, Json<CollectionItemDto>)> {
    require_collection(&state.pool, id, user.id(), Level::Edit).await?;

    if let Some(title) = input.title.as_deref() {
        Validator::new()
            .length("title", title, 0, COLLECTION_ITEM_TITLE_MAX)
            .finish()?;
    }
    if let Some(note) = input.note.as_deref() {
        Validator::new()
            .length("note", note, 0, COLLECTION_ITEM_NOTE_MAX)
            .finish()?;
    }

    let attachment = sqlx::query_as::<_, AttachmentRow>(
        "select * from attachments where id = $1 and status = 'ready'",
    )
    .bind(input.attachment_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("Datei nicht gefunden oder noch nicht fertig"))?;

    // Man darf nur ablegen, was man auch sehen darf: entweder selbst
    // hochgeladen oder in einem Chat, in dem man ist.
    assert_may_use_attachment(&state, &attachment, user.id()).await?;

    // Abgelegt wird das Bild selbst, nicht die Fassung aus einem Chat: Der
    // Eintrag zeigt aufs Original, solange es das gibt.
    let attachment = match sqlx::query_as::<_, AttachmentRow>(
        "select r.* from attachments a join attachments r on r.id = a.wurzel_id
          where a.id = $1 and r.status = 'ready'",
    )
    .bind(attachment.id)
    .fetch_optional(&state.pool)
    .await?
    {
        Some(wurzel) => wurzel,
        None => attachment,
    };
    feste_ablage_pruefen(&state, attachment.id, id, user.id()).await?;
    let freigegeben = ablage_pruefen(&state, attachment.id, id, user.id()).await?;
    // Nicht freigegeben: gilt nur für die, die das Bild heute schon sehen.
    let kreis = if freigegeben {
        Vec::new()
    } else {
        crate::services::zugriff::heutiger_kreis(&state.pool, attachment.id, id).await?
    };

    let next_sort: i32 = sqlx::query_scalar(
        "select coalesce(max(sort_key), 0) + 1 from collection_items where collection_id = $1",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let item_id = Uuid::now_v7();
    // Dieselbe Datei zweimal abzulegen ist kein Fehler, sondern ein Versehen –
    // die vorhandene Zeile wird wiederbelebt statt eine zweite anzulegen.
    let item = sqlx::query_as::<_, CollectionItemRow>(
        "insert into collection_items
           (id, collection_id, attachment_id, added_by, title, note, message_id, sort_key,
            freigegeben)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         on conflict (collection_id, attachment_id) where deleted_at is null
         do update set deleted_at = null,
                       freigegeben = collection_items.freigegeben or excluded.freigegeben,
                       title      = coalesce(excluded.title, collection_items.title),
                       note       = coalesce(excluded.note, collection_items.note),
                       updated_at = now()
         returning *",
    )
    .bind(item_id)
    .bind(id)
    // Das Original (siehe oben), nicht die übergebene Fassung: Hier stand
    // `input.attachment_id` – der Eintrag zeigte auf die Kopie aus dem Chat,
    // verschwand mit deren Nachricht und erkannte dasselbe Bild aus einem
    // anderen Chat nicht als schon abgelegt.
    .bind(attachment.id)
    .bind(user.id())
    .bind(clean(input.title))
    .bind(clean(input.note))
    .bind(input.message_id)
    .bind(next_sort)
    .bind(freigegeben)
    .fetch_one(&state.pool)
    .await?;
    // Verschlüsselte Sammlung: Die Datei soll es auch werden (Stufe 3).
    crate::services::verschluesselung::dateien::nach_ablage(&state.pool, id, attachment.id).await?;
    if !item.freigegeben {
        // Ergänzen, nicht ersetzen: Ein schon liegender Eintrag behält seinen Kreis.
        sqlx::query(
            "insert into collection_item_zugang (item_id, user_id)
             select $1, unnest($2::uuid[]) on conflict do nothing",
        )
        .bind(item.id)
        .bind(&kreis)
        .execute(&state.pool)
        .await?;
    }

    Ok((
        StatusCode::CREATED,
        Json(CollectionItemDto {
            id: item.id,
            collection_id: item.collection_id,
            added_by: item.added_by,
            title: item.title,
            note: item.note,
            message_id: item.message_id,
            sort_key: item.sort_key,
            // Wer sie hinzugefuegt hat, darf sie auch wieder entfernen.
            my_level: Level::Own.as_str().to_string(),
            attachment: to_attachment_dto(&attachment, &state.config),
            freigegeben: item.freigegeben,
            besitzer_id: attachment.besitzer_id,
            herkunft: "eintrag",
            created_at: item.created_at,
            updated_at: item.updated_at,
        }),
    ))
}

/**
 * Was in eine feste Sammlung darf.
 *
 * * Chat-Sammlung: nichts direkt. Ihr Inhalt IST der Chat; wer etwas
 *   hineinhaben will, teilt es im Chat – dann gelten genau die Regeln des
 *   Chats (Besitzer gibt frei, alle anderen setzen einen Verweis, „frei“
 *   öffnet). Ein zweiter Weg daneben hätte eigene, abweichende Regeln.
 * * „Meine Uploads“: nur, was der Person selbst gehört (etwa eine direkt
 *   hochgeladene Datei, die sonst nirgends liegt).
 */
async fn feste_ablage_pruefen(
    state: &AppState,
    attachment_id: Uuid,
    collection_id: Uuid,
    user_id: Uuid,
) -> AppResult<()> {
    let art: String = sqlx::query_scalar("select art from collections where id = $1")
        .bind(collection_id)
        .fetch_one(&state.pool)
        .await?;
    match art.as_str() {
        ART_CHAT => Err(AppError::forbidden(inhalt::CHAT_NUR_UEBER_CHAT)),
        inhalt::ART_BEARBEITET => Err(AppError::forbidden(
            crate::services::bearbeitung::NUR_VON_SELBST,
        )),
        ART_EIGENE => {
            if crate::services::zugriff::besitzer(&state.pool, attachment_id).await?
                != Some(user_id)
            {
                return Err(AppError::forbidden(inhalt::EIGENE_NUR_EIGENES));
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

/// `GET /conversations/{id}/sammlung` – die Sammlung dieses Chats (für den
/// Sprung aus der Chat-Info nach „Dateien“).
async fn chat_sammlung(
    State(state): State<AppState>,
    user: AuthUser,
    Path(conversation_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    assert_membership(&state.pool, conversation_id, user.id()).await?;
    let id = inhalt::chat_sammlung(&state.pool, conversation_id).await?;
    Ok(Json(json!({ "id": id })))
}

/// Satz für jeden Versuch, den Kreis eines fremden Bildes zu erweitern.
pub const NUR_BESITZER_ERWEITERT: &str =
    "Nur die Person, die das Bild hochgeladen hat, kann den Zugriff erweitern.";

/// Satz, wenn der Besitzer das Ablegen seiner Bilder sich selbst vorbehält.
pub const NUR_BESITZER_LEGT_AB: &str =
    "Nur die Person, die das Bild hochgeladen hat, kann es in Sammlungen legen.";

/**
 * Darf `user_id` das Bild in `collection_id` legen – und gilt der Eintrag dann
 * für alle in der Sammlung (`true`) oder nur für die, die es heute schon sehen?
 *
 * Es entscheidet die Einstellung des BESITZERS („Meine Bilder in Sammlungen“):
 * Der Besitzer selbst darf immer, und sein Eintrag erweitert den Kreis.
 * - `NurIch`: sonst niemand.
 * - `OhneErweitern`: nur wenn jede Person mit Zugriff auf die Sammlung das Bild
 *   schon heute sehen darf; wer später dazukommt, sieht es erst nach Freigabe.
 * - `Frei`: jeder, und die Sammlung erweitert den Kreis.
 */
async fn ablage_pruefen(
    state: &AppState,
    attachment_id: Uuid,
    collection_id: Uuid,
    user_id: Uuid,
) -> AppResult<bool> {
    use crate::services::zugriff::{self, SammelModus};
    let besitzer = zugriff::besitzer(&state.pool, attachment_id).await?;
    if besitzer == Some(user_id) {
        return Ok(true);
    }
    // Die Besitzerin hat das Weitergeben gesperrt (für alle oder diese
    // Person): Ablegen ist Weitergeben (Migration 0090).
    if zugriff::weitergabe_verboten(&state.pool, attachment_id, user_id).await? {
        return Err(AppError::forbidden(zugriff::WEITERGABE_GESPERRT));
    }
    match zugriff::sammel_modus(&state.pool, besitzer).await? {
        SammelModus::NurIch => Err(AppError::forbidden(NUR_BESITZER_LEGT_AB)),
        SammelModus::Frei => Ok(true),
        SammelModus::OhneErweitern => {
            if zugriff::sammlung_erweitert(&state.pool, attachment_id, collection_id).await? {
                return Err(AppError::forbidden(NUR_BESITZER_ERWEITERT));
            }
            Ok(false)
        }
    }
}

/**
 * „Für alle in dieser Sammlung freigeben“: Nur der Besitzer des Bildes.
 */
async fn freigeben(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, item_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<serde_json::Value>> {
    // Keine Sammlungsprüfung: Es ist das eigene Bild, und Freigeben erweitert
    // nur dessen Kreis – auch in einer Sammlung, die der Besitzer nicht sieht.
    let besitzer: Option<Option<Uuid>> = sqlx::query_scalar(
        "select a.besitzer_id from collection_items i join attachments a on a.id = i.attachment_id
          where i.id = $1 and i.collection_id = $2 and i.deleted_at is null",
    )
    .bind(item_id)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some(besitzer) = besitzer else {
        return Err(AppError::not_found("Eintrag nicht gefunden"));
    };
    if besitzer != Some(user.id()) {
        return Err(AppError::forbidden(NUR_BESITZER_ERWEITERT));
    }
    sqlx::query("update collection_items set freigegeben = true, updated_at = now() where id = $1")
        .bind(item_id)
        .execute(&state.pool)
        .await?;
    sqlx::query("delete from collection_item_zugang where item_id = $1")
        .bind(item_id)
        .execute(&state.pool)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

/**
 * Darf diese Person den Eintrag aus seiner Sammlung nehmen (entfernen oder
 * verschieben)?
 *
 * Herausnehmen schränkt ein, und einschränken darf der Besitzer des Bildes.
 * Daneben: wer den Eintrag selbst angelegt hat (er durfte es nur, weil alle
 * ohnehin Zugriff hatten – das Herausnehmen stellt genau diesen Stand wieder
 * her) und wer die Sammlung besitzt (er kann ihren Kreis ohnehin jederzeit
 * verkleinern).
 */
async fn darf_herausnehmen(state: &AppState, item_id: Uuid, user_id: Uuid) -> AppResult<()> {
    let zeile: Option<(Uuid, Option<Uuid>, Option<Uuid>)> = sqlx::query_as(
        "select i.collection_id, i.added_by, a.besitzer_id
           from collection_items i join attachments a on a.id = i.attachment_id
          where i.id = $1",
    )
    .bind(item_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((sammlung, added_by, besitzer)) = zeile else {
        return Err(AppError::not_found("Eintrag nicht gefunden"));
    };
    if besitzer == Some(user_id) || added_by == Some(user_id) {
        return Ok(());
    }
    let stufe =
        crate::services::permissions::collection_level(&state.pool, sammlung, user_id).await?;
    if stufe.allows(Level::Own) {
        return Ok(());
    }
    Err(AppError::forbidden(
        "Nur die Person, die das Bild hochgeladen hat, kann es aus der Sammlung nehmen.",
    ))
}

/// Darf diese Person diesen Anhang überhaupt verwenden?
///
/// Ohne diese Prüfung könnte jemand mit einer geratenen Kennung fremde
/// Dateien in die eigene Sammlung holen und darüber ansehen.
async fn assert_may_use_attachment(
    state: &AppState,
    attachment: &AttachmentRow,
    user_id: Uuid,
) -> AppResult<()> {
    if attachment.uploader_id == Some(user_id) {
        return Ok(());
    }
    /*
     * Hier stand dieselbe Abfrage noch einmal von Hand – ohne die
     * Verlaufsgrenze. Eine Datei aus einer Nachricht von vor dem eigenen
     * Beitritt liess sich damit in die eigene Sammlung holen und dort ansehen:
     * Die Nachricht blieb unsichtbar, ihr Anhang nicht.
     *
     * `services::zugriff` beantwortet genau diese Frage und kennt die Grenze.
     * Eine zweite Kopie daneben geht früher oder später auseinander, und zwar
     * in die öffnende Richtung – wie diese hier.
     */
    if crate::services::zugriff::anhang(&state.pool, attachment.id, user_id)
        .await?
        .grund
        .erlaubt()
    {
        return Ok(());
    }
    // Schon irgendwo abgelegt, wo die Person hindarf – dann auch hier.
    let sichtbar = visible_collection_ids(&state.pool, user_id).await?;
    if !sichtbar.is_empty() {
        let erlaubt: bool = sqlx::query_scalar(
            "select exists (
               select 1 from collection_items
                where attachment_id = $1 and collection_id = any($2) and deleted_at is null
             )",
        )
        .bind(attachment.id)
        .bind(&sichtbar)
        .fetch_one(&state.pool)
        .await?;
        if erlaubt {
            return Ok(());
        }
    }

    /*
     * Ein Recht an der EINZELNEN Datei zählt auch.
     *
     * `visible_collection_ids` kennt nur Rechte an einer Sammlung. Wer
     * ausdrücklich nur eine Datei freigegeben bekommen hat – der Weg, den
     * `collection_grants.item_id` und `item_level` eigens vorsehen –, fiel
     * hier durch: Er sah die Datei im Ordner, durfte sie aber nicht in die
     * eigene Sammlung legen. Zwei Antworten auf dieselbe Frage, und die
     * strengere kam ausgerechnet für den Fall, den jemand bewusst erlaubt hat.
     */
    let einzeln: bool = sqlx::query_scalar(
        "select exists (
           select 1
             from collection_items i
             join collection_grants g on g.item_id = i.id
            where i.attachment_id = $1
              and i.deleted_at is null
              and (
                g.user_id = $2
                or (
                  g.conversation_id is not null
                  and exists (
                    select 1 from conversation_members m
                     where m.conversation_id = g.conversation_id and m.user_id = $2
                  )
                )
              )
         )",
    )
    .bind(attachment.id)
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;
    if einzeln {
        return Ok(());
    }

    Err(AppError::forbidden(
        "Auf diese Datei hast du keinen Zugriff",
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateItemInput {
    #[serde(default, deserialize_with = "double_option")]
    title: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    note: Option<Option<String>>,
    sort_key: Option<i32>,
    /// In einen anderen Ordner verschieben.
    collection_id: Option<Uuid>,
}

async fn update_item(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, item_id)): Path<(Uuid, Uuid)>,
    Json(input): Json<UpdateItemInput>,
) -> AppResult<Json<serde_json::Value>> {
    require_collection(&state.pool, id, user.id(), Level::View).await?;
    require_item(&state.pool, item_id, user.id(), Level::Edit).await?;
    // Der Eintrag muss in DIESER Sammlung liegen. Das Schreiben unten prüft
    // es ohnehin – aber erst nach dem Verschieben-Zweig, der sonst Freigabe
    // und Kreis eines Eintrags aus einer anderen Sammlung neu setzte.
    let hier: bool = sqlx::query_scalar(
        "select exists (select 1 from collection_items
                         where id = $1 and collection_id = $2 and deleted_at is null)",
    )
    .bind(item_id)
    .bind(id)
    .fetch_one(&state.pool)
    .await?;
    if !hier {
        return Err(AppError::not_found("Eintrag nicht gefunden"));
    }
    if let Some(ziel) = input.collection_id {
        require_collection(&state.pool, ziel, user.id(), Level::Edit).await?;
        if ziel != id {
            // Verschieben = hier herausnehmen und dort ablegen: beide Regeln.
            darf_herausnehmen(&state, item_id, user.id()).await?;
            let anhang: Uuid =
                sqlx::query_scalar("select attachment_id from collection_items where id = $1")
                    .bind(item_id)
                    .fetch_one(&state.pool)
                    .await?;
            feste_ablage_pruefen(&state, anhang, ziel, user.id()).await?;
            let freigegeben = ablage_pruefen(&state, anhang, ziel, user.id()).await?;
            // Freigabe gilt je Sammlung: am neuen Ort neu bestimmt, der Kreis
            // aus dem alten Stand (vor dem Verschieben) gerechnet.
            let kreis = if freigegeben {
                Vec::new()
            } else {
                crate::services::zugriff::heutiger_kreis(&state.pool, anhang, ziel).await?
            };
            sqlx::query("update collection_items set freigegeben = $2 where id = $1")
                .bind(item_id)
                .bind(freigegeben)
                .execute(&state.pool)
                .await?;
            crate::services::zugriff::kreis_festhalten(&state.pool, item_id, &kreis).await?;
        }
    }

    sqlx::query(
        "update collection_items set
           title         = case when $3 then $4 else title end,
           note          = case when $5 then $6 else note end,
           sort_key      = coalesce($7, sort_key),
           collection_id = coalesce($8, collection_id),
           updated_at    = now()
         where id = $1 and collection_id = $2 and deleted_at is null",
    )
    .bind(item_id)
    .bind(id)
    .bind(input.title.is_some())
    .bind(input.title.flatten())
    .bind(input.note.is_some())
    .bind(input.note.flatten())
    .bind(input.sort_key)
    .bind(input.collection_id)
    .execute(&state.pool)
    .await?;

    Ok(Json(json!({ "ok": true })))
}

async fn remove_item(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, item_id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    require_item(&state.pool, item_id, user.id(), Level::Edit).await?;
    darf_herausnehmen(&state, item_id, user.id()).await?;
    // Aus dem Tresor genommen, liegt die Datei nirgends mehr: ganz weg.
    super::tresor_sammlung::nach_entfernen(&state.pool, item_id).await?;
    sqlx::query(
        "update collection_items set deleted_at = now(), updated_at = now()
          where id = $1 and collection_id = $2",
    )
    .bind(item_id)
    .bind(id)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Rechte ---------- */

async fn grants(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<ListResult<CollectionGrantDto>>> {
    require_collection(&state.pool, id, user.id(), Level::View).await?;
    let rows = sqlx::query_as::<_, CollectionGrantRow>(
        "select g.* from collection_grants g
          left join collection_items i on i.id = g.item_id
          where g.collection_id = $1 or i.collection_id = $1
          order by g.created_at asc",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult::new(
        rows.into_iter().map(to_grant_dto).collect(),
    )))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrantInput {
    user_id: Option<Uuid>,
    conversation_id: Option<Uuid>,
    level: String,
}

async fn grant(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<GrantInput>,
) -> AppResult<(StatusCode, Json<CollectionGrantDto>)> {
    require_collection(&state.pool, id, user.id(), Level::Own).await?;
    // „Meine Uploads“ zu teilen hiesse: auch alles, was ich künftig hochlade.
    // Eine Chat-Sammlung zu teilen hiesse: den Chat an Fremde. Beides nicht.
    nicht_fest(&load_collection(&state, id).await?.art)?;
    let row = write_grant(&state, Some(id), None, input, user.id()).await?;
    Ok((StatusCode::CREATED, Json(to_grant_dto(row))))
}

async fn grant_item(
    State(state): State<AppState>,
    user: AuthUser,
    Path(item_id): Path<Uuid>,
    Json(input): Json<GrantInput>,
) -> AppResult<(StatusCode, Json<CollectionGrantDto>)> {
    require_item(&state.pool, item_id, user.id(), Level::Own).await?;
    // Ein Einzelrecht erweitert den Kreis des Bildes – das darf nur sein Besitzer.
    let besitzer: Option<Uuid> = sqlx::query_scalar(
        "select a.besitzer_id from collection_items i join attachments a on a.id = i.attachment_id
          where i.id = $1",
    )
    .bind(item_id)
    .fetch_optional(&state.pool)
    .await?
    .flatten();
    if besitzer != Some(user.id()) {
        return Err(AppError::forbidden(NUR_BESITZER_ERWEITERT));
    }
    let row = write_grant(&state, None, Some(item_id), input, user.id()).await?;
    Ok((StatusCode::CREATED, Json(to_grant_dto(row))))
}

async fn write_grant(
    state: &AppState,
    collection_id: Option<Uuid>,
    item_id: Option<Uuid>,
    input: GrantInput,
    granted_by: Uuid,
) -> AppResult<CollectionGrantRow> {
    Validator::new()
        .one_of("level", &input.level, COLLECTION_LEVELS)
        .require(
            "userId",
            input.user_id.is_some() != input.conversation_id.is_some(),
            "Entweder eine Person oder ein Chat – nicht beides",
        )
        .finish()?;

    // Eine Kennung, die es nicht gibt, scheiterte sonst erst am Fremdschlüssel
    // der Datenbank und kam als „Interner Serverfehler“ zurück.
    if let Some(user_id) = input.user_id {
        let vorhanden: bool =
            sqlx::query_scalar("select exists (select 1 from users where id = $1)")
                .bind(user_id)
                .fetch_one(&state.pool)
                .await?;
        if !vorhanden {
            return Err(AppError::not_found("Person nicht gefunden"));
        }
    }

    // Rechte an einen Chat vergeben darf nur, wer selbst darin ist. Sonst
    // liesse sich eine fremde Gruppe unbemerkt mit Dateien versorgen.
    if let Some(conversation_id) = input.conversation_id {
        assert_membership(&state.pool, conversation_id, granted_by).await?;
    }

    // Vier eindeutige Indizes, vier Konfliktziele.
    //
    // Hier standen nur die beiden für Personen. Ein zweites Freigeben an
    // DENSELBEN Chat lief deshalb nicht in `do update`, sondern in
    // `collection_grants_unique_collection_conv_idx` – und der Anwender bekam
    // „Interner Serverfehler“, obwohl er nur die Stufe anheben wollte.
    // Migration 0004 legt alle vier an; benannt werden mussten sie bloss.
    let sql = match (collection_id.is_some(), input.conversation_id.is_some()) {
        (true, false) => {
            "insert into collection_grants (id, collection_id, user_id, conversation_id, level, granted_by)
             values ($1, $2, $3, $4, $5, $6)
             on conflict (collection_id, user_id) where collection_id is not null and user_id is not null
             do update set level = excluded.level, granted_by = excluded.granted_by
             returning *"
        }
        (true, true) => {
            "insert into collection_grants (id, collection_id, user_id, conversation_id, level, granted_by)
             values ($1, $2, $3, $4, $5, $6)
             on conflict (collection_id, conversation_id)
               where collection_id is not null and conversation_id is not null
             do update set level = excluded.level, granted_by = excluded.granted_by
             returning *"
        }
        (false, false) => {
            "insert into collection_grants (id, item_id, user_id, conversation_id, level, granted_by)
             values ($1, $2, $3, $4, $5, $6)
             on conflict (item_id, user_id) where item_id is not null and user_id is not null
             do update set level = excluded.level, granted_by = excluded.granted_by
             returning *"
        }
        (false, true) => {
            "insert into collection_grants (id, item_id, user_id, conversation_id, level, granted_by)
             values ($1, $2, $3, $4, $5, $6)
             on conflict (item_id, conversation_id)
               where item_id is not null and conversation_id is not null
             do update set level = excluded.level, granted_by = excluded.granted_by
             returning *"
        }
    };

    let row = sqlx::query_as::<_, CollectionGrantRow>(sql)
        .bind(Uuid::now_v7())
        .bind(collection_id.or(item_id))
        .bind(input.user_id)
        .bind(input.conversation_id)
        .bind(&input.level)
        .bind(granted_by)
        .fetch_one(&state.pool)
        .await?;
    Ok(row)
}

async fn revoke(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, grant_id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    require_collection(&state.pool, id, user.id(), Level::Own).await?;
    // Feste Sammlungen haben keine Rechte, die man zurücknehmen könnte – und
    // sollen auch über diesen Weg nicht verändert werden.
    nicht_fest(&load_collection(&state, id).await?.art)?;
    sqlx::query(
        "delete from collection_grants g
          using collection_items i
          where g.id = $1
            and (g.collection_id = $2 or (g.item_id = i.id and i.collection_id = $2))",
    )
    .bind(grant_id)
    .bind(id)
    .execute(&state.pool)
    .await?;
    // Rechte an der Sammlung selbst haben keinen Eintrag in collection_items,
    // deshalb noch der einfache Fall.
    sqlx::query("delete from collection_grants where id = $1 and collection_id = $2")
        .bind(grant_id)
        .bind(id)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
