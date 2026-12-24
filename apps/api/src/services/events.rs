//! Notizen und Dokumente an einem Termin.
//!
//! Der interessante Teil sind die Notizen. Jede bestimmt selbst, wer sie
//! ändern darf – daran unterscheidet sich die Einkaufsliste, an der alle
//! mitschreiben, von der Ansprache, an der niemand herumbessert.

use sqlx::PgPool;
use uuid::Uuid;

use crate::db::{CalendarEventRow, EventNoteRow};
use crate::dto::EventNoteDto;
use crate::error::{AppError, AppResult};

/// Wer eine Notiz ändern darf.
pub const NOTE_SCOPES: &[&str] = &["author", "members", "listed"];

/// Beim Abhaken gibt es eine Stufe mehr: `nobody` fuer eine Liste, die nur
/// gelesen wird.
pub const CHECK_SCOPES: &[&str] = &["nobody", "author", "members", "listed"];

/// Ist diese Person zum Termin eingeladen?
///
/// Auch der Ersteller zählt dazu, selbst wenn er sich selbst nie als
/// Teilnehmer eingetragen hat.
///
/// Mehr gibt es nicht: Die Teilnehmerzeile ist die **einzige** Quelle. Früher
/// gehörte ein Termin an einem Chat auch allen, die darin saßen – damit konnte
/// niemand aus einer Gruppe „nicht eingeladen“ sein, und wer abgewählt wurde,
/// sah Notizen und Unterlagen weiter. Ein Chat ist jetzt nur ein Ort, an dem
/// eine Karte steht, und verleiht keinen Zugang (`migrations/0023_einladen.sql`).
pub async fn is_attendee(
    pool: impl sqlx::PgExecutor<'_>,
    event: &CalendarEventRow,
    user_id: Uuid,
) -> AppResult<bool> {
    if event.created_by == Some(user_id) {
        return Ok(true);
    }
    let dabei: bool = sqlx::query_scalar(
        "select exists (select 1 from event_attendees where event_id = $1 and user_id = $2)",
    )
    .bind(event.id)
    .bind(user_id)
    .fetch_one(pool)
    .await?;
    Ok(dabei)
}

/// Wirft, wenn die Person mit dem Termin nichts zu tun hat.
///
/// 404 statt 403: Ein Termin, zu dem man nicht eingeladen ist, geht einen
/// nichts an – auch nicht seine Existenz.
pub async fn assert_attendee(
    pool: &PgPool,
    event: &CalendarEventRow,
    user_id: Uuid,
) -> AppResult<()> {
    if is_attendee(pool, event, user_id).await? {
        return Ok(());
    }
    Err(AppError::not_found("Termin nicht gefunden"))
}

/// Darf diese Person diese Notiz ändern?
pub async fn may_edit_note(
    pool: &PgPool,
    event: &CalendarEventRow,
    note: &EventNoteRow,
    user_id: Uuid,
) -> AppResult<bool> {
    // Wer sie geschrieben hat, darf sie immer ändern – sonst könnte man sich
    // mit „nur die Genannten“ selbst aussperren.
    if note.author_id == Some(user_id) {
        return Ok(true);
    }
    // Nur wer für „ändern“ benannt ist – nicht, wer bloss abhaken oder
    // hinzufügen darf. Früher zählte hier jede Rolle: Wer an einer Liste nur
    // abhaken sollte, konnte ihren Text umschreiben.
    erlaubt(pool, event, note, user_id, &note.edit_scope, "edit").await
}

/// Die namentlich Benannten für ein Recht: `edit`, `add` oder `check`.
pub async fn note_editor_ids(pool: &PgPool, note_id: Uuid, rolle: &str) -> AppResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "select user_id from event_note_editors where note_id = $1 and role = $2",
    )
    .bind(note_id)
    .bind(rolle)
    .fetch_all(pool)
    .await?)
}

/// Darf diese Person das, was `scope` beschreibt?
///
/// Drei Rechte, eine Regel – geschrieben statt dreimal abgeschrieben. Bei
/// einer Liste fallen „ändern“, „hinzufügen“ und „abhaken“ auseinander: An
/// einer Packliste dürfen alle abhaken, aber nur der Verfasser Punkte
/// ergänzen, sonst steht am Abreisetag eine Liste da, die niemand mehr
/// überblickt.
async fn erlaubt(
    pool: &PgPool,
    event: &CalendarEventRow,
    note: &EventNoteRow,
    user_id: Uuid,
    scope: &str,
    rolle: &str,
) -> AppResult<bool> {
    // Der Verfasser darf alles an seiner Notiz – sonst könnte er sich mit
    // „nur die Genannten“ selbst aussperren.
    if note.author_id == Some(user_id) {
        return Ok(true);
    }
    match scope {
        "members" => is_attendee(pool, event, user_id).await,
        "listed" => Ok(sqlx::query_scalar::<_, bool>(
            "select exists (
               select 1 from event_note_editors
                where note_id = $1 and user_id = $2 and role = $3
             )",
        )
        .bind(note.id)
        .bind(user_id)
        .bind(rolle)
        .fetch_one(pool)
        .await?),
        // "author", "nobody" – und alles Unbekannte, das wäre ein Datenfehler
        // und darf nicht versehentlich Rechte geben.
        _ => Ok(false),
    }
}

pub async fn may_add_item(
    pool: &PgPool,
    event: &CalendarEventRow,
    note: &EventNoteRow,
    user_id: Uuid,
) -> AppResult<bool> {
    erlaubt(pool, event, note, user_id, &note.add_scope, "add").await
}

pub async fn may_check_item(
    pool: &PgPool,
    event: &CalendarEventRow,
    note: &EventNoteRow,
    user_id: Uuid,
) -> AppResult<bool> {
    // `nobody` gilt auch für den Verfasser: Eine Liste zum Nachlesen soll
    // niemand versehentlich abhaken – auch er nicht.
    if note.check_scope == "nobody" {
        return Ok(false);
    }
    erlaubt(pool, event, note, user_id, &note.check_scope, "check").await
}

/// Wie viele Leute sind eingeladen? Das ist die Zahl hinter „alle“.
///
/// Bewusst jedes Mal frisch gezählt und nicht am Punkt festgeschrieben:
/// „Alle“ soll mitwachsen. Wer morgen eingeladen wird, muss ebenfalls abhaken.
///
/// Gezählt wird die Teilnehmerliste und nichts sonst. Der Rückfall auf die
/// Mitglieder des Chats ist entfallen, seit der Chat niemanden mehr einlädt;
/// ein Termin ohne Zeile hat mindestens den, der ihn angelegt hat.
pub async fn attendee_count(pool: &PgPool, event: &CalendarEventRow) -> AppResult<i64> {
    let am_termin: i64 =
        sqlx::query_scalar("select count(*) from event_attendees where event_id = $1")
            .bind(event.id)
            .fetch_one(pool)
            .await?;
    Ok(am_termin.max(1))
}

/// Die Punkte einer Liste, samt Haken.
pub async fn note_items(
    pool: &PgPool,
    note_id: Uuid,
    viewer: Uuid,
    eingeladene: i64,
) -> AppResult<Vec<crate::dto::EventNoteItemDto>> {
    Ok(note_items_many(pool, &[note_id], viewer, eingeladene)
        .await?
        .remove(&note_id)
        .unwrap_or_default())
}

/// [`note_items`] für viele Notizen auf einmal – drei Abfragen, gleich wie
/// viele Notizen und Punkte.
pub async fn note_items_many(
    pool: &PgPool,
    note_ids: &[Uuid],
    viewer: Uuid,
    eingeladene: i64,
) -> AppResult<std::collections::HashMap<Uuid, Vec<crate::dto::EventNoteItemDto>>> {
    let mut je_notiz: std::collections::HashMap<Uuid, Vec<crate::dto::EventNoteItemDto>> =
        std::collections::HashMap::new();
    if note_ids.is_empty() {
        return Ok(je_notiz);
    }
    let rows = sqlx::query_as::<_, crate::db::EventNoteItemRow>(
        "select * from event_note_items where note_id = any($1) order by position, created_at",
    )
    .bind(note_ids)
    .fetch_all(pool)
    .await?;

    // Abhaken und Zuständige aller Punkte in je EINER Abfrage – vorher zwei
    // je Punkt, bei einer Einkaufsliste mit fünfzig Punkten hundert.
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let mut abgehakt: std::collections::HashMap<Uuid, Vec<Uuid>> = std::collections::HashMap::new();
    let mut zustaendig: std::collections::HashMap<Uuid, Vec<Uuid>> =
        std::collections::HashMap::new();
    if !ids.is_empty() {
        let zeilen: Vec<(Uuid, Uuid)> = sqlx::query_as(
            "select item_id, user_id from event_note_checks
              where item_id = any($1) order by checked_at",
        )
        .bind(&ids)
        .fetch_all(pool)
        .await?;
        for (punkt, person) in zeilen {
            abgehakt.entry(punkt).or_default().push(person);
        }
        let zeilen: Vec<(Uuid, Uuid)> = sqlx::query_as(
            "select item_id, user_id from event_note_item_assignees where item_id = any($1)",
        )
        .bind(&ids)
        .fetch_all(pool)
        .await?;
        for (punkt, person) in zeilen {
            zustaendig.entry(punkt).or_default().push(person);
        }
    }

    for row in rows {
        let checked_by: Vec<Uuid> = abgehakt.remove(&row.id).unwrap_or_default();
        let assignee_ids: Vec<Uuid> = zustaendig.remove(&row.id).unwrap_or_default();

        // Drei Fälle, in dieser Reihenfolge – die genaueste Angabe gewinnt.
        //
        // Sind Personen benannt, ist das die schärfste Aussage: Dieser Punkt
        // gehört ihnen. „Alle“ wird hier aufgelöst und nicht in der
        // Oberfläche, weil die Zahl an der Einladungsliste hängt und die nur
        // der Server verlässlich kennt.
        let (needed, done) = if !assignee_ids.is_empty() {
            (
                assignee_ids.len() as i32,
                assignee_ids.iter().all(|id| checked_by.contains(id)),
            )
        } else {
            let needed = if row.required_all {
                eingeladene.max(0) as i32
            } else {
                row.required_checks
            };
            (needed, needed > 0 && checked_by.len() as i32 >= needed)
        };

        je_notiz
            .entry(row.note_id)
            .or_default()
            .push(crate::dto::EventNoteItemDto {
                id: row.id,
                text: row.text,
                position: row.position,
                required_checks: row.required_checks,
                required_all: row.required_all,
                assignee_ids,
                checked_by_me: checked_by.contains(&viewer),
                done,
                checked_by,
                needed,
            });
    }
    Ok(je_notiz)
}

pub async fn to_note_dto(
    pool: &PgPool,
    event: &CalendarEventRow,
    note: EventNoteRow,
    viewer: Uuid,
) -> AppResult<EventNoteDto> {
    let can_edit = may_edit_note(pool, event, &note, viewer).await?;
    let can_add = may_add_item(pool, event, &note, viewer).await?;
    let can_check = may_check_item(pool, event, &note, viewer).await?;

    let benannte = |scope: &str, rolle: &'static str| {
        let listed = scope == "listed";
        async move {
            if listed {
                note_editor_ids(pool, note.id, rolle).await
            } else {
                Ok(Vec::new())
            }
        }
    };
    let editor_ids = benannte(&note.edit_scope, "edit").await?;
    let adder_ids = benannte(&note.add_scope, "add").await?;
    let checker_ids = benannte(&note.check_scope, "check").await?;

    let eingeladene = attendee_count(pool, event).await?;
    let items = note_items(pool, note.id, viewer, eingeladene).await?;

    Ok(EventNoteDto {
        id: note.id,
        event_id: note.event_id,
        author_id: note.author_id,
        title: note.title,
        body: note.body,
        kind: note.kind,
        edit_scope: note.edit_scope,
        add_scope: note.add_scope,
        check_scope: note.check_scope,
        editor_ids,
        adder_ids,
        checker_ids,
        can_edit,
        can_add,
        can_check,
        items,
        position: note.position,
        created_at: note.created_at,
        updated_at: note.updated_at,
    })
}

/**
 * [`to_note_dto`] für alle Notizen eines Termins – mit einer festen Zahl an
 * Abfragen statt gut zehn je Notiz.
 *
 * Die Rechte werden aus denselben Zutaten berechnet wie in [`erlaubt`]:
 * Verfasser, Eingeladen (einmal gefragt), und die Benannten je Rolle (eine
 * Abfrage für alle Notizen).
 */
pub async fn to_note_dtos(
    pool: &PgPool,
    event: &CalendarEventRow,
    notes: Vec<EventNoteRow>,
    viewer: Uuid,
) -> AppResult<Vec<EventNoteDto>> {
    if notes.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<Uuid> = notes.iter().map(|n| n.id).collect();
    let eingeladen = is_attendee(pool, event, viewer).await?;
    let benannt: Vec<(Uuid, String, Uuid)> = sqlx::query_as(
        "select note_id, role, user_id from event_note_editors where note_id = any($1)",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await?;
    let eingeladene = attendee_count(pool, event).await?;
    let mut punkte = note_items_many(pool, &ids, viewer, eingeladene).await?;

    let namen = |note: Uuid, rolle: &str| -> Vec<Uuid> {
        benannt
            .iter()
            .filter(|(n, r, _)| *n == note && r == rolle)
            .map(|(_, _, person)| *person)
            .collect()
    };
    let darf = |note: &EventNoteRow, scope: &str, rolle: &str| -> bool {
        if note.author_id == Some(viewer) {
            return true;
        }
        match scope {
            "members" => eingeladen,
            "listed" => benannt
                .iter()
                .any(|(n, r, person)| *n == note.id && r == rolle && *person == viewer),
            _ => false,
        }
    };

    Ok(notes
        .into_iter()
        .map(|note| {
            let can_edit = darf(&note, &note.edit_scope, "edit");
            let can_add = darf(&note, &note.add_scope, "add");
            let can_check = note.check_scope != "nobody" && darf(&note, &note.check_scope, "check");
            let liste = |scope: &str, rolle: &str| {
                if scope == "listed" {
                    namen(note.id, rolle)
                } else {
                    Vec::new()
                }
            };
            EventNoteDto {
                id: note.id,
                event_id: note.event_id,
                author_id: note.author_id,
                editor_ids: liste(&note.edit_scope, "edit"),
                adder_ids: liste(&note.add_scope, "add"),
                checker_ids: liste(&note.check_scope, "check"),
                can_edit,
                can_add,
                can_check,
                items: punkte.remove(&note.id).unwrap_or_default(),
                title: note.title,
                body: note.body,
                kind: note.kind,
                edit_scope: note.edit_scope,
                add_scope: note.add_scope,
                check_scope: note.check_scope,
                position: note.position,
                created_at: note.created_at,
                updated_at: note.updated_at,
            }
        })
        .collect())
}

pub async fn require_note(pool: &PgPool, event_id: Uuid, note_id: Uuid) -> AppResult<EventNoteRow> {
    sqlx::query_as::<_, EventNoteRow>(
        "select * from event_notes where id = $1 and event_id = $2 and deleted_at is null",
    )
    .bind(note_id)
    .bind(event_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("Notiz nicht gefunden"))
}
