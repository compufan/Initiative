//! Umfragen und Terminfindung.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::constants::{
    POLL_KINDS, POLL_OPTIONS_MAX, POLL_OPTION_MAX, POLL_QUESTION_MAX, VOTE_VALUES,
};
use crate::db::{PollOptionRow, PollPlacementRow, PollRow, PollVoteRow};
use crate::dto::{CalendarEventDto, PollDto};
use crate::error::{AppError, AppResult};
use crate::services::calendar::{create_event, NewEvent};
use crate::services::conversations::get_membership;
use crate::services::polls::{
    assert_poll_access, best_option, broadcast_poll, create_poll, is_closed, load_poll_dto,
    place_poll, poll_conversation_ids, require_poll, set_votes, unplace_poll, NewPoll,
    NewPollOption, QuizEingabe,
};
use crate::state::AppState;
use crate::validate::Validator;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/polls", post(create))
        .route("/polls/{id}", get(by_id).delete(remove))
        .route("/polls/{id}/vote", post(vote))
        .route("/polls/{id}/options", post(add_option))
        .route("/polls/{id}/close", post(close))
        .route("/polls/{id}/reopen", post(reopen))
        .route("/polls/{id}/event", post(create_event_from_poll))
        .route("/polls/{id}/best-option", get(best))
        .route(
            "/polls/{id}/placements",
            get(placements).post(add_placement),
        )
        .route(
            "/polls/{id}/placements/{placement_id}",
            delete(remove_placement),
        )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OptionInput {
    /// Im Quiz: eine richtige Antwort.
    #[serde(default)]
    richtig: bool,
    label: Option<String>,
    starts_at: Option<DateTime<Utc>>,
    ends_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatePollInput {
    conversation_id: Uuid,
    #[serde(default = "default_kind")]
    kind: String,
    question: String,
    description: Option<String>,
    options: Vec<OptionInput>,
    #[serde(default)]
    multiple: bool,
    #[serde(default)]
    anonymous: bool,
    #[serde(default)]
    allow_add_options: bool,
    closes_at: Option<DateTime<Utc>>,
    /// Quiz-Umfrage: mindestens eine Option `richtig`.
    #[serde(default)]
    quiz: bool,
    /// Optional: warum die Antwort richtig ist – erscheint mit der Auflösung.
    erklaerung: Option<String>,
}

/// Wie lang die Erklärung eines Quiz sein darf.
const QUIZ_ERKLAERUNG_MAX: usize = 500;

fn default_kind() -> String {
    "choice".to_string()
}

async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<CreatePollInput>,
) -> AppResult<(StatusCode, Json<PollDto>)> {
    // Eine Umfrage ist eine Nachricht: dieselben Gruppenrechte, Sperren und
    // derselbe langsame Modus (`senden_erlaubt`).
    crate::services::conversations::senden_erlaubt(
        &state.pool,
        input.conversation_id,
        user.id(),
        None,
    )
    .await?;

    let question = input.question.trim().to_string();
    let mut validator = Validator::new();
    validator
        .one_of("kind", &input.kind, POLL_KINDS)
        .length("question", &question, 1, POLL_QUESTION_MAX)
        // Die Beschreibung steht in der Karte jedes Chats, in dem die Umfrage
        // steht – dieselbe Grenze wie bei einem Termin.
        .length(
            "description",
            input.description.as_deref().unwrap_or_default(),
            0,
            crate::constants::EVENT_DESCRIPTION_MAX,
        )
        .require(
            "options",
            input.options.len() >= 2,
            "mindestens zwei Optionen",
        )
        .require(
            "options",
            input.options.len() <= POLL_OPTIONS_MAX,
            "zu viele Optionen",
        );
    for option in &input.options {
        let has_label = option
            .label
            .as_deref()
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false);
        validator.require(
            "options",
            has_label || option.starts_at.is_some(),
            "Option braucht Text oder Datum",
        );
        if input.kind == "date" {
            validator.require(
                "options",
                option.starts_at.is_some(),
                "Terminvorschläge brauchen ein Datum",
            );
        }
        if let Some(label) = &option.label {
            validator.length("options", label.trim(), 0, POLL_OPTION_MAX);
        }
    }
    let richtige: Vec<usize> = input
        .options
        .iter()
        .enumerate()
        .filter(|(_, option)| option.richtig)
        .map(|(stelle, _)| stelle)
        .collect();
    let erklaerung = input
        .erklaerung
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    if input.quiz {
        validator
            .require(
                "kind",
                input.kind == "choice",
                "Ein Quiz ist eine Auswahl-Umfrage",
            )
            .require(
                "options",
                !richtige.is_empty(),
                "Ein Quiz braucht mindestens eine richtige Antwort",
            )
            .require(
                "options",
                input.multiple || richtige.len() == 1,
                "Mit nur einer Antwort gibt es genau eine richtige",
            )
            .require(
                "options",
                richtige.len() < input.options.len(),
                "Mindestens eine Antwort muss falsch sein",
            )
            .require(
                "allowAddOptions",
                !input.allow_add_options,
                "In einem Quiz ergänzt niemand Antworten",
            )
            .require(
                "erklaerung",
                erklaerung
                    .as_deref()
                    .is_none_or(|text| text.chars().count() <= QUIZ_ERKLAERUNG_MAX),
                "Die Erklärung ist zu lang",
            );
    } else {
        validator.require(
            "options",
            richtige.is_empty(),
            "Richtige Antworten gibt es nur im Quiz",
        );
    }
    validator.finish()?;

    let poll = create_poll(
        &state,
        NewPoll {
            quiz: input.quiz.then(|| QuizEingabe {
                richtig: richtige.clone(),
                erklaerung: erklaerung.clone(),
            }),
            conversation_id: input.conversation_id,
            created_by: user.id(),
            // Date polls always allow one answer per slot.
            multiple: input.kind == "date" || input.multiple,
            kind: input.kind,
            question,
            description: input.description,
            anonymous: input.anonymous,
            allow_add_options: input.allow_add_options,
            closes_at: input.closes_at,
            options: input
                .options
                .into_iter()
                .map(|option| NewPollOption {
                    label: option
                        .label
                        .map(|value| value.trim().to_string())
                        .filter(|value| !value.is_empty()),
                    starts_at: option.starts_at,
                    ends_at: option.ends_at,
                })
                .collect(),
        },
    )
    .await?;

    Ok((StatusCode::CREATED, Json(poll)))
}

async fn readable_poll(state: &AppState, id: Uuid, viewer: Uuid) -> AppResult<PollRow> {
    let poll = require_poll(state, id).await?;
    // Es genuegt, in einem der beteiligten Chats zu sein: Wer die Frage im
    // Einzelchat bekommen hat, muss nicht auch in der Gruppe sein.
    assert_poll_access(&state.pool, &poll, viewer).await?;
    Ok(poll)
}

async fn owned_poll(state: &AppState, id: Uuid, viewer: Uuid) -> AppResult<PollRow> {
    let poll = require_poll(state, id).await?;
    if poll.created_by == Some(viewer) {
        return Ok(poll);
    }
    // Verwalten darf sonst nur, wer im **Ursprungschat** etwas zu sagen hat.
    // Ein Auftritt in einem Einzelchat gibt Stimmrecht, nicht Hausrecht.
    let membership = get_membership(&state.pool, poll.conversation_id, viewer)
        .await?
        .ok_or_else(|| AppError::forbidden("Du bist kein Mitglied dieses Chats"))?;
    if membership.role == "member" {
        return Err(AppError::forbidden(
            "Nur der Ersteller darf die Umfrage verwalten",
        ));
    }
    Ok(poll)
}

async fn by_id(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<PollDto>> {
    readable_poll(&state, id, user.id()).await?;
    Ok(Json(load_poll_dto(&state, id, user.id()).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoteEntry {
    option_id: Uuid,
    #[serde(default = "default_vote")]
    value: String,
}

fn default_vote() -> String {
    "yes".to_string()
}

#[derive(Debug, Deserialize)]
struct VoteInput {
    votes: Vec<VoteEntry>,
}

async fn vote(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<VoteInput>,
) -> AppResult<Json<PollDto>> {
    let poll = readable_poll(&state, id, user.id()).await?;
    if is_closed(&poll) {
        return Err(AppError::bad_request("Die Umfrage ist beendet"));
    }
    let mut validator = Validator::new();
    for entry in &input.votes {
        validator.one_of("value", &entry.value, VOTE_VALUES);
    }
    validator.finish()?;

    set_votes(
        &state,
        &poll,
        user.id(),
        input
            .votes
            .into_iter()
            .map(|entry| (entry.option_id, entry.value))
            .collect(),
    )
    .await?;

    let dto = load_poll_dto(&state, id, user.id()).await?;
    broadcast_poll(&state, &dto).await?;
    Ok(Json(dto))
}

async fn add_option(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<OptionInput>,
) -> AppResult<(StatusCode, Json<PollDto>)> {
    let poll = readable_poll(&state, id, user.id()).await?;
    if is_closed(&poll) {
        return Err(AppError::bad_request("Die Umfrage ist beendet"));
    }
    // Ein Quiz bekommt keine Antworten dazu – auch nicht von der Erstellerin:
    // Wer schon abgestimmt hat, sähe sonst eine Option, die es beim
    // Abstimmen nicht gab.
    if poll.quiz {
        return Err(AppError::bad_request("Ein Quiz lässt sich nicht ergänzen"));
    }
    if !poll.allow_add_options && poll.created_by != Some(user.id()) {
        return Err(AppError::forbidden(
            "Hier dürfen keine Optionen ergänzt werden",
        ));
    }
    if poll.kind == "date" && input.starts_at.is_none() {
        return Err(AppError::bad_request(
            "Ein Terminvorschlag braucht ein Datum",
        ));
    }
    // Dieselben Regeln wie beim Anlegen: Text oder Datum, und der Text in
    // seiner Grenze. Hier fehlten beide – eine leere Option oder eine mit
    // beliebig langem Text ging durch.
    let label = input
        .label
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    Validator::new()
        .require(
            "label",
            label.is_some() || input.starts_at.is_some(),
            "Option braucht Text oder Datum",
        )
        .length(
            "label",
            label.as_deref().unwrap_or_default(),
            0,
            POLL_OPTION_MAX,
        )
        .finish()?;

    let (count,): (i64,) =
        sqlx::query_as("select count(*)::bigint from poll_options where poll_id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;
    if count as usize >= POLL_OPTIONS_MAX {
        return Err(AppError::bad_request(format!(
            "Maximal {POLL_OPTIONS_MAX} Optionen"
        )));
    }

    sqlx::query(
        "insert into poll_options (id, poll_id, label, starts_at, ends_at, position, created_by)
         values ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Uuid::now_v7())
    .bind(id)
    .bind(&label)
    .bind(input.starts_at)
    .bind(input.ends_at)
    .bind(count as i32)
    .bind(user.id())
    .execute(&state.pool)
    .await?;

    let dto = load_poll_dto(&state, id, user.id()).await?;
    broadcast_poll(&state, &dto).await?;
    Ok((StatusCode::CREATED, Json(dto)))
}

/// Eine Umfrage samt Stimmen löschen – ihr Ersteller oder die Verwaltung der
/// Gruppe, in der sie entstand (im Direktchat gibt es keine Verwaltung). Die
/// Karten bleiben stehen und sagen „Umfrage gelöscht“
/// (`metadata.umfrageGeloescht`), in jedem Chat, in dem sie stand.
async fn remove(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let poll = require_poll(&state, id).await?;
    if poll.created_by != Some(user.id()) {
        let chat =
            crate::services::conversations::require_conversation(&state.pool, poll.conversation_id)
                .await?;
        let rolle = get_membership(&state.pool, poll.conversation_id, user.id())
            .await?
            .map(|m| m.role);
        if chat.r#type != "group" || rolle.as_deref().is_none_or(|r| r == "member") {
            return Err(AppError::forbidden(
                "Löschen kann die Umfrage nur, wer sie erstellt hat, oder ein Admin der Gruppe",
            ));
        }
    }
    let mut tx = state.pool.begin().await?;
    let karten: Vec<Uuid> = sqlx::query_scalar(
        "select message_id from polls where id = $1 and message_id is not null
         union
         select message_id from poll_placements where poll_id = $1 and message_id is not null",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    sqlx::query(
        "update messages set metadata = metadata
              || jsonb_build_object('umfrageGeloescht', true, 'umfrageGeloeschtVon', $2::text)
          where id = any($1)",
    )
    .bind(&karten)
    .bind(user.id())
    .execute(&mut *tx)
    .await?;
    // Optionen, Stimmen und Auftritte hängen mit `on delete cascade` daran.
    sqlx::query("delete from polls where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    for karte in karten {
        crate::services::messages::republish_message(&state, Some(karte), user.id()).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn close(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<PollDto>> {
    owned_poll(&state, id, user.id()).await?;
    sqlx::query("update polls set closed_at = now() where id = $1 and closed_at is null")
        .bind(id)
        .execute(&state.pool)
        .await?;
    let dto = load_poll_dto(&state, id, user.id()).await?;
    broadcast_poll(&state, &dto).await?;
    Ok(Json(dto))
}

async fn reopen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<PollDto>> {
    owned_poll(&state, id, user.id()).await?;
    sqlx::query("update polls set closed_at = null, closes_at = null where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    let dto = load_poll_dto(&state, id, user.id()).await?;
    broadcast_poll(&state, &dto).await?;
    Ok(Json(dto))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EventFromPollInput {
    option_id: Uuid,
    title: Option<String>,
    location: Option<String>,
    description: Option<String>,
    #[serde(default = "default_true")]
    close_poll: bool,
}

fn default_true() -> bool {
    true
}

/// Terminfindung → Termin: turns the winning slot into a real calendar event
/// and carries the answers over as RSVP states.
async fn create_event_from_poll(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<EventFromPollInput>,
) -> AppResult<(StatusCode, Json<CalendarEventDto>)> {
    let poll = owned_poll(&state, id, user.id()).await?;
    if poll.kind != "date" {
        return Err(AppError::bad_request(
            "Nur aus einer Terminfindung entsteht ein Termin",
        ));
    }
    if poll.created_event_id.is_some() {
        return Err(AppError::bad_request(
            "Aus dieser Umfrage wurde bereits ein Termin erstellt",
        ));
    }

    let option = sqlx::query_as::<_, PollOptionRow>(
        "select * from poll_options where id = $1 and poll_id = $2",
    )
    .bind(input.option_id)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::bad_request("Unbekannter Terminvorschlag"))?;

    let Some(starts_at) = option.starts_at else {
        return Err(AppError::bad_request("Unbekannter Terminvorschlag"));
    };

    let votes = sqlx::query_as::<_, PollVoteRow>(
        "select * from poll_votes where poll_id = $1 and option_id = $2",
    )
    .bind(id)
    .bind(option.id)
    .fetch_all(&state.pool)
    .await?;
    let attendee_statuses: HashMap<Uuid, String> = votes
        .iter()
        .map(|vote| (vote.user_id, vote.value.clone()))
        .collect();

    let event = create_event(
        &state,
        NewEvent {
            conversation_id: Some(poll.conversation_id),
            created_by: user.id(),
            title: input
                .title
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| poll.question.clone()),
            description: input.description.or_else(|| poll.description.clone()),
            location: input.location,
            starts_at,
            ends_at: option.ends_at.unwrap_or(starts_at + Duration::hours(1)),
            all_day: false,
            rrule: None,
            zeitzone: None,
            color: None,
            reminder_minutes: Vec::new(),
            source_poll_id: Some(poll.id),
            status: "confirmed".to_string(),
            poll_id: None,
            attendee_ids: attendee_statuses.keys().copied().collect(),
            attendee_statuses,
            announce: Some(true),
            zustellung: None,
            client_id: None,
            erinnern: None,
        },
    )
    .await?;

    sqlx::query(
        "update polls set created_event_id = $2, closed_at = case when $3 then now() else closed_at end
         where id = $1",
    )
    .bind(id)
    .bind(event.id)
    .bind(input.close_poll)
    .execute(&state.pool)
    .await?;

    let dto = load_poll_dto(&state, id, user.id()).await?;
    broadcast_poll(&state, &dto).await?;

    Ok((StatusCode::CREATED, Json(event)))
}

async fn best(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    readable_poll(&state, id, user.id()).await?;
    let dto = load_poll_dto(&state, id, user.id()).await?;
    Ok(Json(
        json!({ "option": best_option(&dto.options, &dto.tally) }),
    ))
}

/* ---------- Auftritte: dieselbe Umfrage in mehreren Chats ---------- */

/// In welchen Chats diese Umfrage steht.
async fn placements(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let poll = readable_poll(&state, id, user.id()).await?;
    let ids = poll_conversation_ids(&state.pool, &poll).await?;
    let rows = sqlx::query_as::<_, PollPlacementRow>(
        "select * from poll_placements where poll_id = $1 order by created_at asc",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({
        "originConversationId": poll.conversation_id,
        "conversationIds": ids,
        "items": rows
            .into_iter()
            .map(|row| json!({
                "id": row.id,
                "conversationId": row.conversation_id,
                "messageId": row.message_id,
                "createdBy": row.created_by,
                "createdAt": row.created_at,
            }))
            .collect::<Vec<_>>(),
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlacementInput {
    conversation_id: Uuid,
}

/// Stellt die Umfrage zusaetzlich in einen anderen Chat.
///
/// Das Ergebnis bleibt eines: Wer im Einzelchat abstimmt, hat damit auch fuer
/// die Gruppe abgestimmt. Deshalb darf das nur, wer die Umfrage verwaltet -
/// sonst koennte jeder die Frage in beliebige Chats tragen.
async fn add_placement(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<PlacementInput>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    let poll = owned_poll(&state, id, user.id()).await?;
    // Und nur in einen Chat, in dem man selbst ist – und schreiben darf.
    crate::services::conversations::senden_erlaubt(
        &state.pool,
        input.conversation_id,
        user.id(),
        None,
    )
    .await?;

    let row = place_poll(&state, &poll, input.conversation_id, user.id()).await?;
    let dto = load_poll_dto(&state, id, user.id()).await?;
    broadcast_poll(&state, &dto).await?;

    Ok((
        StatusCode::CREATED,
        Json(match row {
            Some(row) => {
                json!({ "id": row.id, "conversationId": row.conversation_id, "messageId": row.message_id })
            }
            None => json!({ "alreadyThere": true }),
        }),
    ))
}

async fn remove_placement(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, placement_id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let poll = owned_poll(&state, id, user.id()).await?;
    unplace_poll(&state, &poll, placement_id).await?;
    let dto = load_poll_dto(&state, id, user.id()).await?;
    broadcast_poll(&state, &dto).await?;
    Ok(StatusCode::NO_CONTENT)
}
