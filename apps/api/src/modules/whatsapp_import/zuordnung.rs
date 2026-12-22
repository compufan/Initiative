//! Wer im importierten Verlauf wer ist – auch lange nach dem Import.
//!
//! Jeder WhatsApp-Name eines Imports ist offen oder genau einem Mitglied des
//! Chats zugeordnet (`whatsapp_import_namen`, Migration 0092). Ändert sich das,
//! folgen Absender und Dateien:
//!
//! * Die Nachrichten des Namens zeigen die Person (Bild, Name) – mit dem
//!   Hinweis „aus WhatsApp importiert“; offen steht der WhatsApp-Name da,
//!   „nicht zugeordnet“.
//! * Ihre Dateien GEHÖREN der Person, als hätte sie sie hochgeladen: „Meine
//!   Uploads“, die Übersicht „Wo ist diese Datei?“, Sperren, Modus A/B/C.
//!   Offen gehören sie niemandem und liegen nur in der Chat-Sammlung; löschen
//!   dürfen sie dann, wer importiert hat, und die Admins der Gruppe. Kopiert
//!   wird dabei nichts – umgeschrieben wird nur der Besitz der Zeilen
//!   (`whatsapp_besitz_setzen`).
//!
//! Zuordnen dürfen, wer importiert hat, und in Gruppen Besitzer und Admins –
//! nur zu Personen, die JETZT im Chat sind, ein Name höchstens einer Person
//! und eine Person höchstens einem Namen. Die zugeordnete Person bekommt eine
//! Mitteilung und kann ablehnen („Das bin ich nicht“): Dann ist der Name
//! wieder offen, und andere ordnen sie ihm nicht noch einmal zu. Oder sie
//! bestätigt („Ja, das bin ich“, Migration 0100): Dann ändert die Zuordnung
//! niemand mehr ausser ihr selbst – hebt sie sie auf, ist der Name wieder
//! offen, und alles ist wie vor der Bestätigung.
//!
//! Verschlüsselte Chats: Zuordnen ändert nur Kennungen, keinen Inhalt – es
//! geht dort genauso. Importiert wird in sie weiterhin nicht (der Server läse
//! den Verlauf im Klartext ein).

use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use super::zuordnung_fehler;
use crate::auth::AuthUser;
use crate::db::{AttachmentRow, MessageRow};
use crate::dto::{AttachmentDto, PushPayload};
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::attachments::to_attachment_dto;
use crate::services::conversations::{assert_membership, member_ids, require_conversation};
use crate::state::AppState;

/// Dateien eines offenen Namens je Seite.
const SEITE: i64 = 120;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/conversations/{id}/whatsapp-importe", get(liste))
        .route(
            "/conversations/{id}/whatsapp-importe/{import_id}/zuordnung",
            put(zuordnen),
        )
        .route(
            "/conversations/{id}/whatsapp-importe/{import_id}/ablehnen",
            post(ablehnen),
        )
        .route(
            "/conversations/{id}/whatsapp-importe/{import_id}/bestaetigen",
            post(bestaetigen),
        )
        .route(
            "/conversations/{id}/whatsapp-importe/{import_id}/dateien",
            get(dateien),
        )
        .route(
            "/conversations/{id}/whatsapp-importe/{import_id}/dateien/{anhang_id}",
            delete(datei_loeschen),
        )
        .route("/media/{id}/whatsapp-herkunft", get(herkunft))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportInfo {
    id: Uuid,
    importer_id: Option<Uuid>,
    importer_name: Option<String>,
    created_at: DateTime<Utc>,
    anzahl: i32,
    /// Darf ICH hier zuordnen (und offene Dateien löschen)?
    darf_zuordnen: bool,
    namen: Vec<NameInfo>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NameInfo {
    name: String,
    user_id: Option<Uuid>,
    zugeordnet_von: Option<Uuid>,
    zugeordnet_von_name: Option<String>,
    zugeordnet_at: Option<DateTime<Utc>>,
    nachrichten: i64,
    dateien: i64,
    /// Wer diese Zuordnung abgelehnt hat.
    abgelehnt_von: Vec<Uuid>,
    /// Die zugeordnete Person hat „Ja, das bin ich“ gesagt – ändern kann es
    /// dann nur noch sie.
    bestaetigt: bool,
}

struct Import {
    importer_id: Option<Uuid>,
}

/// Der Import – nur, wenn er zu diesem Chat gehört.
async fn import_laden(state: &AppState, chat: Uuid, import_id: Uuid) -> AppResult<Import> {
    let zeile: Option<(Uuid, Option<Uuid>)> =
        sqlx::query_as("select conversation_id, importer_id from whatsapp_importe where id = $1")
            .bind(import_id)
            .fetch_optional(&state.pool)
            .await?;
    match zeile {
        Some((gespraech, importer_id)) if gespraech == chat => Ok(Import { importer_id }),
        _ => Err(AppError::not_found("Import nicht gefunden")),
    }
}

/// Zuordnen dürfen, wer importiert hat, und in Gruppen Besitzer und Admins.
async fn darf_zuordnen(
    state: &AppState,
    chat: Uuid,
    importer: Option<Uuid>,
    person: Uuid,
) -> AppResult<bool> {
    let mitglied = assert_membership(&state.pool, chat, person).await?;
    if importer == Some(person) {
        return Ok(true);
    }
    let gespraech = require_conversation(&state.pool, chat).await?;
    Ok(gespraech.r#type == "group" && mitglied.role != "member")
}

async fn liste(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Vec<ImportInfo>>> {
    let mitglied = assert_membership(&state.pool, id, user.id()).await?;
    let gespraech = require_conversation(&state.pool, id).await?;
    let moderiert = gespraech.r#type == "group" && mitglied.role != "member";

    type ImportZeile = (Uuid, Option<Uuid>, Option<String>, DateTime<Utc>, i32);
    let importe: Vec<ImportZeile> = sqlx::query_as(
        "select i.id, i.importer_id, u.display_name, i.created_at, i.anzahl
           from whatsapp_importe i left join users u on u.id = i.importer_id
          where i.conversation_id = $1
          order by i.created_at, i.id",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    if importe.is_empty() {
        return Ok(Json(Vec::new()));
    }

    type NamensZeile = (
        Uuid,
        String,
        Option<Uuid>,
        Option<Uuid>,
        Option<String>,
        Option<DateTime<Utc>>,
        Vec<Uuid>,
        bool,
    );
    let namen: Vec<NamensZeile> = sqlx::query_as(
        "select n.import_id, n.name, n.user_id, n.zugeordnet_von, v.display_name, n.zugeordnet_at,
                coalesce(array(select a.user_id from whatsapp_import_abgelehnt a
                                where a.import_id = n.import_id and a.name = n.name
                                order by a.abgelehnt_at), '{}'),
                n.user_id is not null and n.bestaetigt_at is not null
           from whatsapp_import_namen n
           join whatsapp_importe i on i.id = n.import_id
           left join users v on v.id = n.zugeordnet_von
          where i.conversation_id = $1
          order by n.name",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

    // Je Name: wie viele Nachrichten und Dateien (nur die Wurzeln – eine
    // Weiterleitung ist keine zweite Datei).
    let zahlen: HashMap<(String, String), (i64, i64)> =
        sqlx::query_as::<_, (String, String, i64, i64)>(
            "select m.metadata -> 'importiert' ->> 'id', m.metadata -> 'importiert' ->> 'name',
                    count(distinct m.id)::bigint, count(a.id)::bigint
               from messages m
               left join attachments a on a.message_id = m.id and a.id = a.wurzel_id
              where m.conversation_id = $1 and m.metadata ? 'importiert'
                and m.deleted_at is null and m.type <> 'system'
                and m.metadata -> 'importiert' ? 'name'
              group by 1, 2",
        )
        .bind(id)
        .fetch_all(&state.pool)
        .await?
        .into_iter()
        .map(|(import, name, n, d)| ((import, name), (n, d)))
        .collect();

    let mut je_import: HashMap<Uuid, Vec<NameInfo>> = HashMap::new();
    for (import_id, name, user_id, von, von_name, am, abgelehnt, bestaetigt) in namen {
        let (nachrichten, dateien) = zahlen
            .get(&(import_id.to_string(), name.clone()))
            .copied()
            .unwrap_or((0, 0));
        je_import.entry(import_id).or_default().push(NameInfo {
            name,
            user_id,
            zugeordnet_von: von,
            zugeordnet_von_name: von_name,
            zugeordnet_at: am,
            nachrichten,
            dateien,
            abgelehnt_von: abgelehnt,
            bestaetigt,
        });
    }

    Ok(Json(
        importe
            .into_iter()
            .map(
                |(import_id, importer_id, importer_name, created_at, anzahl)| ImportInfo {
                    id: import_id,
                    importer_id,
                    importer_name,
                    created_at,
                    anzahl,
                    darf_zuordnen: moderiert || importer_id == Some(user.id()),
                    namen: je_import.remove(&import_id).unwrap_or_default(),
                },
            )
            .collect(),
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ZuordnungEingabe {
    name: String,
    /// Wer; ohne = offen („nicht zugeordnet“).
    #[serde(default)]
    user_id: Option<Uuid>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ZuordnungErgebnis {
    name: String,
    user_id: Option<Uuid>,
    nachrichten: usize,
    dateien: usize,
}

async fn zuordnen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, import_id)): Path<(Uuid, Uuid)>,
    Json(eingabe): Json<ZuordnungEingabe>,
) -> AppResult<Json<ZuordnungErgebnis>> {
    let import = import_laden(&state, id, import_id).await?;
    // Die zugeordnete Person darf ihren Namen selbst wieder freigeben – auch
    // ohne Zuordnungsrecht (nach „Ja, das bin ich“ der einzige Weg zurück).
    let selbst_freigeben = eingabe.user_id.is_none()
        && zugeordnet_an(&state, import_id, eingabe.name.trim()).await? == Some(user.id());
    if !selbst_freigeben && !darf_zuordnen(&state, id, import.importer_id, user.id()).await? {
        return Err(AppError::forbidden(
            "Zuordnen dürfen, wer importiert hat, und die Admins der Gruppe",
        ));
    }
    if let Some(person) = eingabe.user_id {
        if !member_ids(&state.pool, id).await?.contains(&person) {
            return Err(AppError::bad_request(
                "Zugeordnet werden kann nur, wer Mitglied dieses Chats ist",
            ));
        }
        // Wer abgelehnt hat, wird nicht wieder zugeordnet – es sei denn, er
        // tut es selbst (vertippt beim Ablehnen).
        let abgelehnt: bool = sqlx::query_scalar(
            "select exists (select 1 from whatsapp_import_abgelehnt
                             where import_id = $1 and name = $2 and user_id = $3)",
        )
        .bind(import_id)
        .bind(eingabe.name.trim())
        .bind(person)
        .fetch_one(&state.pool)
        .await?;
        if abgelehnt && person != user.id() {
            return Err(AppError::conflict(
                "Diese Person hat die Zuordnung zu diesem Namen abgelehnt",
            ));
        }
    }
    let ergebnis = umschreiben(
        &state,
        id,
        import_id,
        eingabe.name.trim(),
        eingabe.user_id,
        user.id(),
    )
    .await?;
    Ok(Json(ergebnis))
}

#[derive(Debug, Deserialize)]
struct NameEingabe {
    name: String,
}

/// Wem der Name gerade zugeordnet ist (niemandem, wenn es ihn nicht gibt).
async fn zugeordnet_an(state: &AppState, import_id: Uuid, name: &str) -> AppResult<Option<Uuid>> {
    let zugeordnet: Option<Option<Uuid>> = sqlx::query_scalar(
        "select user_id from whatsapp_import_namen where import_id = $1 and name = $2",
    )
    .bind(import_id)
    .bind(name)
    .fetch_optional(&state.pool)
    .await?;
    Ok(zugeordnet.flatten())
}

/// „Ja, das bin ich“ – nur die zugeordnete Person selbst. Danach ändert die
/// Zuordnung niemand mehr ausser ihr.
async fn bestaetigen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, import_id)): Path<(Uuid, Uuid)>,
    Json(eingabe): Json<NameEingabe>,
) -> AppResult<StatusCode> {
    import_laden(&state, id, import_id).await?;
    assert_membership(&state.pool, id, user.id()).await?;
    let name = eingabe.name.trim();
    let treffer = sqlx::query(
        "update whatsapp_import_namen set bestaetigt_at = coalesce(bestaetigt_at, now())
          where import_id = $1 and name = $2 and user_id = $3",
    )
    .bind(import_id)
    .bind(name)
    .bind(user.id())
    .execute(&state.pool)
    .await?
    .rows_affected();
    if treffer == 0 {
        return Err(AppError::not_found("Dir ist dieser Name nicht zugeordnet"));
    }
    let mitglieder = member_ids(&state.pool, id).await?;
    state
        .hub
        .publish(
            mitglieder,
            Event::new(
                "whatsapp.zuordnung",
                json!({
                    "conversationId": id,
                    "importId": import_id,
                    "name": name,
                    "userId": user.id(),
                    "vorher": user.id(),
                    "durch": user.id(),
                    "bestaetigt": true,
                }),
            ),
        )
        .await;
    Ok(StatusCode::NO_CONTENT)
}

/// „Das bin ich nicht“ – nur die zugeordnete Person selbst.
async fn ablehnen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, import_id)): Path<(Uuid, Uuid)>,
    Json(eingabe): Json<NameEingabe>,
) -> AppResult<Json<ZuordnungErgebnis>> {
    import_laden(&state, id, import_id).await?;
    let name = eingabe.name.trim();
    if zugeordnet_an(&state, import_id, name).await? != Some(user.id()) {
        return Err(AppError::not_found("Dir ist dieser Name nicht zugeordnet"));
    }
    sqlx::query(
        "insert into whatsapp_import_abgelehnt (import_id, name, user_id) values ($1, $2, $3)
         on conflict do nothing",
    )
    .bind(import_id)
    .bind(name)
    .bind(user.id())
    .execute(&state.pool)
    .await?;
    Ok(Json(
        umschreiben(&state, id, import_id, name, None, user.id()).await?,
    ))
}

/**
 * Einen Namen neu zuordnen: Tabelle, Absender der Nachrichten, Besitz ihrer
 * Dateien – in EINER Transaktion. Danach erfahren es alle im Chat (die
 * Blasen ändern sich), und wer neu zugeordnet wurde, bekommt eine Mitteilung.
 *
 * Hat die Person die Zuordnung bestätigt, darf nur sie selbst sie ändern –
 * geprüft hier, unter der Zeilensperre, damit kein gleichzeitiges
 * Bestätigen dazwischenrutscht. Jede Änderung nimmt die Bestätigung weg.
 */
async fn umschreiben(
    state: &AppState,
    chat: Uuid,
    import_id: Uuid,
    name: &str,
    neu: Option<Uuid>,
    durch: Uuid,
) -> AppResult<ZuordnungErgebnis> {
    let mut tx = state.pool.begin().await?;
    let zeile: Option<(Option<Uuid>, bool)> = sqlx::query_as(
        "select user_id, bestaetigt_at is not null from whatsapp_import_namen
          where import_id = $1 and name = $2 for update",
    )
    .bind(import_id)
    .bind(name)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((vorher, bestaetigt)) = zeile else {
        return Err(AppError::not_found(
            "Diesen Namen gibt es in diesem Import nicht",
        ));
    };
    if vorher == neu {
        tx.rollback().await?;
        return Ok(ZuordnungErgebnis {
            name: name.to_string(),
            user_id: neu,
            nachrichten: 0,
            dateien: 0,
        });
    }
    if bestaetigt && vorher.is_some_and(|p| p != durch) {
        tx.rollback().await?;
        return Err(AppError::forbidden(
            "Diese Person hat bestätigt, dass sie das ist – ändern oder aufheben kann die Zuordnung nur sie selbst",
        ));
    }
    sqlx::query(
        "update whatsapp_import_namen
            set user_id = $3,
                zugeordnet_von = case when $3::uuid is null then null else $4::uuid end,
                zugeordnet_at = case when $3::uuid is null then null else now() end,
                bestaetigt_at = null
          where import_id = $1 and name = $2",
    )
    .bind(import_id)
    .bind(name)
    .bind(neu)
    .bind(durch)
    .execute(&mut *tx)
    .await
    .map_err(zuordnung_fehler)?;
    let nachrichten: Vec<Uuid> = sqlx::query_scalar(
        "update messages
            set sender_id = $4::uuid,
                metadata = case when $4::uuid is null
                                then jsonb_set(metadata, '{importiert,gast}', 'true'::jsonb)
                                else metadata #- '{importiert,gast}' end
          where conversation_id = $1 and metadata ? 'importiert'
            and metadata -> 'importiert' ->> 'id' = $2
            and metadata -> 'importiert' ->> 'name' = $3
            and type <> 'system'
          returning id",
    )
    .bind(chat)
    .bind(import_id.to_string())
    .bind(name)
    .bind(neu)
    .fetch_all(&mut *tx)
    .await?;
    let dateien = sqlx::query(
        "select whatsapp_besitz_setzen(a.id, $2::uuid)
           from attachments a
          where a.message_id = any($1) and a.id = a.wurzel_id",
    )
    .bind(&nachrichten)
    .bind(neu)
    .execute(&mut *tx)
    .await?
    .rows_affected() as usize;
    tx.commit().await?;

    let mitglieder = member_ids(&state.pool, chat).await?;
    state
        .hub
        .publish(
            mitglieder,
            Event::new(
                "whatsapp.zuordnung",
                json!({
                    "conversationId": chat,
                    "importId": import_id,
                    "name": name,
                    "userId": neu,
                    "vorher": vorher,
                    "durch": durch,
                    "bestaetigt": false,
                }),
            ),
        )
        .await;

    if let Some(person) = neu.filter(|p| *p != durch) {
        let anzahl = nachrichten.len();
        let payload = PushPayload {
            title: "Dir wurde ein WhatsApp-Verlauf zugeordnet".to_string(),
            body: mitteilung_text(name, anzahl, dateien),
            tag: Some(format!("whatsapp-{import_id}")),
            url: format!("/chats/{chat}"),
            conversation_id: Some(chat),
            message_id: None,
            kind: "whatsapp.zuordnung".to_string(),
        };
        crate::services::notify::notify_users(state, &[person], &payload).await;
    }

    Ok(ZuordnungErgebnis {
        name: name.to_string(),
        user_id: neu,
        nachrichten: nachrichten.len(),
        dateien,
    })
}

/// „„Bodo WA“: 120 Nachrichten und 4 Dateien stehen jetzt unter deinem Namen …“
pub fn mitteilung_text(name: &str, nachrichten: usize, dateien: usize) -> String {
    let n = if nachrichten == 1 {
        "1 Nachricht".to_string()
    } else {
        format!("{nachrichten} Nachrichten")
    };
    let d = match dateien {
        0 => String::new(),
        1 => " und 1 Datei".to_string(),
        d => format!(" und {d} Dateien"),
    };
    let verb = if nachrichten == 1 && dateien == 0 {
        "steht"
    } else {
        "stehen"
    };
    format!(
        "„{name}“: {n}{d} {verb} jetzt unter deinem Namen. In der Chat-Info unter „WhatsApp-Import“: „Ja, das bin ich“ bestätigen oder „Das bin ich nicht“."
    )
}

#[derive(Debug, Deserialize)]
struct DateienQuery {
    name: String,
    /// Zeiger: die Nachricht, nach der die nächste Seite beginnt.
    #[serde(default)]
    vor: Option<Uuid>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OffeneDatei {
    nachricht_id: Uuid,
    anhang: AttachmentDto,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OffeneDateien {
    items: Vec<OffeneDatei>,
    next_cursor: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
struct DateiZeile {
    nachricht_id: Uuid,
    #[sqlx(flatten)]
    anhang: AttachmentRow,
}

/// Die Dateien eines offenen Namens – für die, die sie löschen dürfen. Nur,
/// was die fragende Person im Verlauf auch sieht (ihre Grenze `sieht_ab`).
async fn dateien(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, import_id)): Path<(Uuid, Uuid)>,
    Query(query): Query<DateienQuery>,
) -> AppResult<Json<OffeneDateien>> {
    let import = import_laden(&state, id, import_id).await?;
    if !darf_zuordnen(&state, id, import.importer_id, user.id()).await? {
        return Err(AppError::forbidden(
            "Offene Dateien sehen hier, wer importiert hat, und die Admins der Gruppe",
        ));
    }
    let zeilen: Vec<DateiZeile> = sqlx::query_as(
        "select m.id as nachricht_id, a.*
           from messages m
           join attachments a on a.message_id = m.id and a.id = a.wurzel_id
           join conversation_members cm on cm.conversation_id = m.conversation_id
                                       and cm.user_id = $4
          where m.conversation_id = $1 and m.metadata ? 'importiert'
            and m.metadata -> 'importiert' ->> 'id' = $2
            and m.metadata -> 'importiert' ->> 'name' = $3
            and m.deleted_at is null and m.sender_id is null and a.besitzer_id is null
            and a.status = 'ready'
            and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
            and ($5::uuid is null or m.id < $5)
          order by m.id desc
          limit $6",
    )
    .bind(id)
    .bind(import_id.to_string())
    .bind(query.name.trim())
    .bind(user.id())
    .bind(query.vor)
    .bind(SEITE + 1)
    .fetch_all(&state.pool)
    .await?;
    let mehr = zeilen.len() as i64 > SEITE;
    let items: Vec<OffeneDatei> = zeilen
        .into_iter()
        .take(SEITE as usize)
        .map(|z| OffeneDatei {
            nachricht_id: z.nachricht_id,
            anhang: to_attachment_dto(&z.anhang, &state.config),
        })
        .collect();
    let next_cursor = if mehr {
        items.last().map(|d| d.nachricht_id)
    } else {
        None
    };
    Ok(Json(OffeneDateien { items, next_cursor }))
}

/// Eine offene (niemandem gehörende) importierte Datei überall löschen.
async fn datei_loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, import_id, anhang_id)): Path<(Uuid, Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let import = import_laden(&state, id, import_id).await?;
    if !darf_zuordnen(&state, id, import.importer_id, user.id()).await? {
        return Err(AppError::forbidden(
            "Offene Dateien löschen dürfen, wer importiert hat, und die Admins der Gruppe",
        ));
    }
    let treffer: Option<Uuid> = sqlx::query_scalar(
        "select a.id
           from attachments a
           join messages m on m.id = a.message_id
           join conversation_members cm on cm.conversation_id = m.conversation_id
                                       and cm.user_id = $4
          where a.id = $3 and a.id = a.wurzel_id and a.besitzer_id is null
            and m.conversation_id = $1 and m.metadata ? 'importiert'
            and m.metadata -> 'importiert' ->> 'id' = $2
            and m.deleted_at is null
            and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)",
    )
    .bind(id)
    .bind(import_id.to_string())
    .bind(anhang_id)
    .bind(user.id())
    .fetch_optional(&state.pool)
    .await?;
    let Some(wurzel) = treffer else {
        return Err(AppError::not_found(
            "Datei nicht gefunden – oder sie ist inzwischen jemandem zugeordnet",
        ));
    };

    let nachrichten: Vec<Uuid> = sqlx::query_scalar(
        "select distinct m.id
           from attachments f join messages m on m.id = f.message_id
          where f.wurzel_id = $1 and m.deleted_at is null",
    )
    .bind(wurzel)
    .fetch_all(&state.pool)
    .await?;
    let empfaenger =
        crate::services::verlauf::empfaenger_fuer_nachrichten(&state.pool, &nachrichten).await?;

    let mut tx = state.pool.begin().await?;
    // Alle Fassungen (Weiterleitungen, Sammlungen, Termine hängen mit
    // `on delete cascade` daran). Die Bytes räumt der Müll-Auslöser ab.
    sqlx::query("delete from attachments where wurzel_id = $1")
        .bind(wurzel)
        .execute(&mut *tx)
        .await?;
    sqlx::query("delete from datei_schutz where wurzel_id = $1")
        .bind(wurzel)
        .execute(&mut *tx)
        .await?;
    // Eine Nachricht, die nur aus der Datei bestand, gilt als gelöscht.
    let leer: Vec<Uuid> = sqlx::query_scalar(
        "update messages m set deleted_at = now(), body = null, metadata = '{}'::jsonb
          where m.id = any($1) and m.deleted_at is null
            and coalesce(btrim(m.body), '') = ''
            and not (m.metadata ? 'e2e')
            and not exists (select 1 from attachments a where a.message_id = m.id)
          returning m.id",
    )
    .bind(&nachrichten)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    for (nachricht, gespraech, an) in empfaenger {
        if leer.contains(&nachricht) {
            state
                .hub
                .publish(an, Event::message_deleted(gespraech, nachricht))
                .await;
            continue;
        }
        // Mit Text bleibt sie stehen – ohne die Datei, neu an alle.
        let Some(zeile) = sqlx::query_as::<_, MessageRow>("select * from messages where id = $1")
            .bind(nachricht)
            .fetch_optional(&state.pool)
            .await?
        else {
            continue;
        };
        let sicht = zeile.sender_id.unwrap_or(user.id());
        if let Some(dto) = crate::services::messages::hydrate_messages(&state, vec![zeile], sicht)
            .await?
            .into_iter()
            .next()
        {
            crate::services::messages::publish_message_update(&state, &dto).await?;
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Herkunft {
    import_id: Uuid,
    importiert_von: Option<Uuid>,
    importiert_von_name: Option<String>,
    importiert_am: DateTime<Utc>,
    /// Der Name des Absenders im Export.
    name: Option<String>,
    zugeordnet: Option<Uuid>,
    zugeordnet_name: Option<String>,
}

/// „Importiert aus WhatsApp von Anna am 12.03.2025“ – für alle, die die
/// Datei sehen dürfen. 404, wenn sie nicht aus einem Import stammt.
async fn herkunft(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Herkunft>> {
    if !crate::services::attachments::darf_anhang_sehen(&state.pool, id, user.id()).await? {
        return Err(AppError::not_found("Datei nicht gefunden"));
    }
    type Zeile = (
        Uuid,
        Option<Uuid>,
        Option<String>,
        DateTime<Utc>,
        Option<String>,
        Option<Uuid>,
        Option<String>,
    );
    let zeile: Option<Zeile> = sqlx::query_as(
        "select i.id, i.importer_id, iu.display_name, i.created_at,
                m.metadata -> 'importiert' ->> 'name', w.besitzer_id, bu.display_name
           from attachments f
           join attachments w on w.id = f.wurzel_id
           join messages m on m.id = w.message_id and m.metadata ? 'importiert'
           join whatsapp_importe i on i.id::text = m.metadata -> 'importiert' ->> 'id'
                                  and i.conversation_id = m.conversation_id
           left join users iu on iu.id = i.importer_id
           left join users bu on bu.id = w.besitzer_id
          where f.id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((import_id, von, von_name, am, name, besitzer, besitzer_name)) = zeile else {
        return Err(AppError::not_found("Nicht aus einem WhatsApp-Import"));
    };
    Ok(Json(Herkunft {
        import_id,
        importiert_von: von,
        importiert_von_name: von_name,
        importiert_am: am,
        name,
        zugeordnet: besitzer,
        zugeordnet_name: besitzer_name,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mitteilung_zaehlt_richtig() {
        assert!(mitteilung_text("Bodo", 1, 0).starts_with("„Bodo“: 1 Nachricht steht"));
        assert!(mitteilung_text("Bodo", 3, 1).contains("3 Nachrichten und 1 Datei stehen"));
        assert!(mitteilung_text("Bodo", 3, 2).contains("und 2 Dateien"));
    }
}
