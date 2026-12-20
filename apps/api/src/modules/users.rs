//! Profile, Suche und Einstellungen.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::password::verify_password_async;
use crate::auth::AuthUser;
use crate::db::UserRow;
use crate::drossel::regeln;
use crate::dto::{ListResult, SelfUserDto, UserDto};
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::attachments::require_eigener_anhang;
use crate::services::users::{
    contacts_of, load_user, merge_settings, to_self_user_dto, to_user_dto,
};
use crate::state::AppState;
use crate::validate::{clean, Validator};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/users", get(search))
        .route("/users/batch", get(batch))
        .route("/users/me", patch(update_me).delete(loeschen))
        .route("/users/me/export", get(export))
        .route("/users/{id}", get(by_id))
}

#[derive(Debug, Deserialize)]
struct SearchQuery {
    q: String,
    limit: Option<i64>,
}

async fn search(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<SearchQuery>,
) -> AppResult<Json<ListResult<UserDto>>> {
    let needle = query.q.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Json(ListResult::new(Vec::new())));
    }
    // Die Suche liest ueber den ganzen Bestand. Ohne Bremse holt sich ein
    // angemeldetes Konto das Verzeichnis Buchstabe fuer Buchstabe ab.
    if !state
        .drossel
        .erlaubt(&format!("suche:{}", user.id()), regeln::SUCHEN)
    {
        return Err(AppError::too_many(
            "Zu viele Suchanfragen. Warte einen Moment.",
        ));
    }
    let pattern = format!("%{needle}%");
    let rows = sqlx::query_as::<_, UserRow>(
        "select * from users
         where id <> $1 and (lower(username) like $2 or lower(display_name) like $2)
           -- Wer blockiert ist oder mich blockiert hat, taucht nicht auf – in
           -- keiner Richtung. Sonst führte die Suche zurück zu jemandem, mit
           -- dem es ohnehin keinen Chat geben kann (`einzelchats_sichern`).
           and not exists (select 1 from user_blocks b
                            where (b.blocker_id = $1 and b.blocked_id = users.id)
                               or (b.blocked_id = $1 and b.blocker_id = users.id))
         order by case when lower(username) = $3 then 0 else 1 end, display_name asc
         limit $4",
    )
    .bind(user.id())
    .bind(&pattern)
    .bind(&needle)
    .bind(query.limit.unwrap_or(20).clamp(1, 50))
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(ListResult::new(
        fuer_mich(&state, user.id(), rows.iter()).await?,
    )))
}

/// Profile so, wie dieser Betrachter sie sehen darf (Privatsphäre, Sperren).
async fn fuer_mich<'a>(
    state: &AppState,
    betrachter: Uuid,
    rows: impl Iterator<Item = &'a UserRow>,
) -> AppResult<Vec<UserDto>> {
    let mut profile: Vec<UserDto> = rows.map(|row| to_user_dto(row, &state.config)).collect();
    crate::services::privatsphaere::fuer_betrachter(
        &state.pool,
        betrachter,
        profile.iter_mut(),
        false,
    )
    .await?;
    Ok(profile)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchQuery {
    /// Kennungen, durch Komma getrennt.
    ids: String,
}

/// Mehrere Personen auf einmal nachschlagen.
///
/// Vorher holte die Oberflaeche jeden Namen einzeln: Eine Ausgabenliste mit
/// acht Beteiligten waren acht Anfragen, und weil sie nacheinander durch
/// dieselbe Verbindung mussten, war die Liste spuerbar lange ohne Namen. Die
/// Antwort ist immer dieselbe Handvoll Leute – das ist eine Anfrage wert,
/// nicht acht.
///
/// Gedeckelt, damit eine geratene Adresse nicht die ganze Benutzertabelle
/// ausliest.
async fn batch(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<BatchQuery>,
) -> AppResult<Json<ListResult<UserDto>>> {
    let ids: Vec<Uuid> = query
        .ids
        .split(',')
        .filter_map(|teil| Uuid::parse_str(teil.trim()).ok())
        .take(200)
        .collect();
    if ids.is_empty() {
        return Ok(Json(ListResult::new(Vec::new())));
    }

    let rows = sqlx::query_as::<_, UserRow>("select * from users where id = any($1)")
        .bind(&ids)
        .fetch_all(&state.pool)
        .await?;

    Ok(Json(ListResult::new(
        fuer_mich(&state, user.id(), rows.iter()).await?,
    )))
}

/// Alles, was ueber mich gespeichert ist – als eine Datei.
///
/// Art. 15 und Art. 20 DSGVO geben jedem das Recht, seine Daten zu bekommen,
/// und zwar in einem gaengigen, maschinenlesbaren Format. Das ist kein
/// Beiwerk: Wer nicht sehen kann, was ueber ihn gespeichert ist, kann auch
/// nicht beurteilen, ob er einverstanden ist.
///
/// Bewusst NICHT enthalten: fremde Nachrichten aus gemeinsamen Chats. Die
/// gehoeren den anderen genauso, und ein Ausdruck aller Gespraeche waere ein
/// Ausdruck der Daten Dritter. Enthalten ist, was ICH geschrieben und
/// eingetragen habe.
async fn export(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let id = user.id();

    let konto = sqlx::query_as::<_, UserRow>("select * from users where id = $1")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("Konto nicht gefunden"))?;

    // Je Bereich eine schlichte Liste. `json_agg` statt vieler Runden, und
    // `coalesce`, damit leere Bereiche als [] und nicht als null erscheinen.
    let sammeln = |sql: &'static str| {
        let pool = state.pool.clone();
        async move {
            sqlx::query_scalar::<_, Value>(sql)
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap_or(Value::Array(Vec::new()))
        }
    };

    let nachrichten = sammeln(
        "select coalesce(json_agg(json_build_object(
           'id', id, 'conversationId', conversation_id, 'type', type,
           'body', body, 'createdAt', created_at
         ) order by created_at), '[]'::json)
         from messages where sender_id = $1 and deleted_at is null",
    )
    .await;

    let chats = sammeln(
        "select coalesce(json_agg(json_build_object(
           'id', c.id, 'type', c.type, 'title', c.title,
           'rolle', m.role, 'dabeiSeit', m.joined_at
         ) order by m.joined_at), '[]'::json)
         from conversation_members m join conversations c on c.id = m.conversation_id
         where m.user_id = $1",
    )
    .await;

    let ausgaben = sammeln(
        "select coalesce(json_agg(json_build_object(
           'id', id, 'titel', title, 'betragCent', amount_cents,
           'waehrung', currency, 'am', spent_at
         ) order by spent_at), '[]'::json)
         from expenses where paid_by = $1 and deleted_at is null",
    )
    .await;

    let termine = sammeln(
        "select coalesce(json_agg(json_build_object(
           'id', id, 'titel', title, 'beginn', starts_at, 'ende', ends_at
         ) order by starts_at), '[]'::json)
         from calendar_events where created_by = $1 and deleted_at is null",
    )
    .await;

    let geraete = sammeln(
        "select coalesce(json_agg(json_build_object(
           'geraet', user_agent, 'angelegt', created_at
         ) order by created_at), '[]'::json)
         from push_subscriptions where user_id = $1",
    )
    .await;

    Ok(Json(json!({
        "hinweis": "Alles, was dieser Dienst über dich gespeichert hat. Nachrichten anderer Leute aus gemeinsamen Chats sind nicht enthalten – die gehören ihnen.",
        "erstelltAm": chrono::Utc::now().to_rfc3339(),
        "konto": {
            "id": konto.id,
            "benutzername": konto.username,
            "anzeigename": konto.display_name,
            "ueberMich": konto.bio,
            "einstellungen": konto.settings,
            "angelegtAm": konto.created_at,
            "zuletztGesehen": konto.last_seen_at,
        },
        "chats": chats,
        "meineNachrichten": nachrichten,
        "meineAusgaben": ausgaben,
        "meineTermine": termine,
        "pushGeraete": geraete,
    })))
}

/// Das eigene Konto loeschen.
///
/// Art. 17 DSGVO. Bisher konnte das nur ein Verwalter fuer andere – das eigene
/// Konto loszuwerden war schlicht nicht vorgesehen, und niemand sollte darum
/// bitten muessen.
///
/// Was dabei geschieht, ist bewusst hart: `delete from users` mit den
/// Fremdschluessel-Kaskaden aus der Datenbank. Nachrichten bleiben stehen,
/// verlieren aber ihren Absender (`on delete set null`) – sonst risse man
/// fremden Leuten Loecher in ihre Gespraeche. Wer auch seine Texte entfernt
/// haben will, loescht sie vorher; darauf weist die Oberflaeche hin.
///
/// Das Passwort wird verlangt, damit ein vergessenes offenes Geraet nicht
/// genuegt, um jemandem sein Konto zu nehmen.
async fn loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<LoeschInput>,
) -> AppResult<StatusCode> {
    // Dieselbe Bremse wie beim Passwortwechsel und mit demselben Zähler: Ohne
    // sie war das hier ein ungebremster Weg, das Passwort zu einem
    // abgegriffenen Zugang zu erraten – und jeder Versuch kostet den Server
    // eine volle Argon2-Rechnung.
    if !state
        .drossel
        .erlaubt(&format!("pw:{}", user.id()), regeln::PASSWORT)
    {
        return Err(AppError::too_many(
            "Zu viele Versuche. Warte einen Moment und versuch es dann noch einmal.",
        ));
    }
    let konto = sqlx::query_as::<_, UserRow>("select * from users where id = $1")
        .bind(user.id())
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("Konto nicht gefunden"))?;

    if !verify_password_async(input.password, konto.password_hash.clone()).await {
        return Err(AppError::unauthorized("Das Passwort stimmt nicht."));
    }

    // Der letzte Verwalter darf nicht gehen – sonst kaeme niemand mehr in die
    // Verwaltung hinein, ausser ueber die Datenbank.
    let bin_verwalter: bool = sqlx::query_scalar("select is_admin from users where id = $1")
        .bind(user.id())
        .fetch_optional(&state.pool)
        .await?
        .unwrap_or(false);
    if bin_verwalter {
        let admins: i64 = sqlx::query_scalar("select count(*) from users where is_admin")
            .fetch_one(&state.pool)
            .await?;
        if admins <= 1 {
            return Err(AppError::bad_request(
                "Das ist das letzte Konto mit Verwaltungsrechten. Mach jemand anderen zum Verwalter, bevor du gehst.",
            ));
        }
    }

    // Mit Besitzübergabe in den Gruppen, die dabei ihren Besitzer verlieren.
    crate::services::conversations::konto_loeschen(&state, user.id()).await?;

    tracing::info!(user = %user.id(), "Konto auf eigenen Wunsch geloescht");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct LoeschInput {
    password: String,
}

async fn by_id(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<UserDto>> {
    let row = load_user(&state.pool, id).await?;
    let profil = fuer_mich(&state, user.id(), std::iter::once(&row))
        .await?
        .pop()
        .ok_or_else(|| AppError::not_found("Benutzer nicht gefunden"))?;
    Ok(Json(profil))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProfileInput {
    display_name: Option<String>,
    #[serde(default, deserialize_with = "crate::modules::double_option")]
    bio: Option<Option<String>>,
    #[serde(default, deserialize_with = "crate::modules::double_option")]
    avatar_attachment_id: Option<Option<Uuid>>,
    settings: Option<Value>,
    /// Geburtstag `MM-TT` (freiwillig); `null` löscht ihn.
    #[serde(default, deserialize_with = "crate::modules::double_option")]
    geburtstag: Option<Option<String>>,
}

async fn update_me(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<UpdateProfileInput>,
) -> AppResult<Json<SelfUserDto>> {
    let current = load_user(&state.pool, user.id()).await?;

    let display_name = clean(input.display_name);
    if let Some(name) = &display_name {
        Validator::new()
            .length("displayName", name, 1, crate::constants::DISPLAY_NAME_MAX)
            .finish()?;
    }

    // Ein Profilbild muss die eigene Datei sein – sonst wäre eine geratene
    // Anhangskennung ein Mittel, eine fremde Datei allen zu zeigen, die mich
    // sehen. Siehe `require_eigener_anhang`.
    if let Some(Some(anhang)) = input.avatar_attachment_id {
        require_eigener_anhang(&state.pool, anhang, user.id()).await?;
    }
    if let Some(Some(bio)) = &input.bio {
        Validator::new()
            .length("bio", bio, 0, crate::constants::BIO_MAX)
            .finish()?;
    }
    let geburtstag = input
        .geburtstag
        .clone()
        .map(|g| g.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()));
    if let Some(Some(tag)) = &geburtstag {
        Validator::new()
            .require(
                "geburtstag",
                geburtstag_gueltig(tag),
                "Geburtstag als MM-TT (z. B. 05-17)",
            )
            .finish()?;
    }

    let settings = match input.settings {
        Some(patch) => {
            // Das Strichmännchen für Pressen liegt in den Modul-Einstellungen,
            // die sonst frei sind. Es geht an alle Mitspielenden hinaus und wird
            // dort gezeichnet – deshalb nur geprüft und nur in den Grenzen.
            let mut patch = patch;
            if let Some(figur) = patch
                .get_mut("modules")
                .and_then(Value::as_object_mut)
                .and_then(|m| m.get_mut("pressenFigur"))
            {
                if !figur.is_null() {
                    *figur = crate::games::pressen_figur::pruefen(figur)
                        .map_err(|meldung| AppError::bad_request(&meldung))?;
                }
            }
            // Die Privatsphäre filtert der Server – ein kaputter Wert darf dort
            // nicht still als „alle“ gelesen werden, ohne dass jemand es merkt.
            if let Some(privat) = patch.get("privacy") {
                privatsphaere_pruefen(privat)?;
            }
            let mut merged = merge_settings(&current.settings);
            if let (Some(target), Some(source)) = (merged.as_object_mut(), patch.as_object()) {
                for (key, value) in source {
                    if key == "notifications" || key == "modules" || key == "privacy" {
                        if let (Some(existing), Some(incoming)) = (
                            target.get_mut(key).and_then(Value::as_object_mut),
                            value.as_object(),
                        ) {
                            for (inner_key, inner_value) in incoming {
                                existing.insert(inner_key.clone(), inner_value.clone());
                            }
                            continue;
                        }
                    }
                    target.insert(key.clone(), value.clone());
                }
            }
            Some(merged)
        }
        None => None,
    };

    let updated = sqlx::query_as::<_, UserRow>(
        "update users set
           display_name = coalesce($2, display_name),
           bio = case when $3 then $4 else bio end,
           avatar_attachment_id = case when $5 then $6 else avatar_attachment_id end,
           settings = coalesce($7, settings),
           geburtstag = case when $8 then $9 else geburtstag end,
           updated_at = now()
         where id = $1
         returning *",
    )
    .bind(user.id())
    .bind(&display_name)
    .bind(input.bio.is_some())
    .bind(input.bio.clone().flatten())
    .bind(input.avatar_attachment_id.is_some())
    .bind(input.avatar_attachment_id.flatten())
    .bind(&settings)
    .bind(geburtstag.is_some())
    .bind(geburtstag.flatten())
    .fetch_one(&state.pool)
    .await
    .map_err(|error| match error {
        sqlx::Error::RowNotFound => AppError::not_found("Benutzer nicht gefunden"),
        other => AppError::from(other),
    })?;

    // Everyone sharing a chat sees the new profile instantly – jeder in der
    // Fassung, die ihm zusteht: Kontakte sind sie alle (sie teilen einen
    // Chat), also unterscheidet nur, ob ich jemanden blockiert habe.
    let contacts = contacts_of(&state.pool, user.id()).await?;
    let sperren =
        crate::services::privatsphaere::sperren_von(&state.pool, user.id(), &contacts).await?;
    let einstellungen = crate::services::privatsphaere::Privatsphaere::aus_einstellungen(
        &merge_settings(&updated.settings),
    );
    let (gesperrt, offen): (Vec<Uuid>, Vec<Uuid>) = contacts
        .into_iter()
        .partition(|id| sperren.von_mir.contains(id));
    for (empfaenger, sperrt) in [(offen, false), (gesperrt, true)] {
        if empfaenger.is_empty() {
            continue;
        }
        let mut dto = to_user_dto(&updated, &state.config);
        crate::services::privatsphaere::maskieren(&mut dto, &einstellungen, true, sperrt);
        state
            .hub
            .publish(empfaenger, Event::user_updated(&dto))
            .await;
    }

    Ok(Json(to_self_user_dto(&updated, &state.config)))
}

/// Nur bekannte Schlüssel mit gültigen Werten (siehe `privacySettingsSchema`).
fn privatsphaere_pruefen(privat: &Value) -> AppResult<()> {
    let Some(felder) = privat.as_object() else {
        return Err(AppError::bad_request("`privacy` muss ein Objekt sein"));
    };
    for (schluessel, wert) in felder {
        let gueltig = match schluessel.as_str() {
            "lastSeen" | "online" => wert
                .as_str()
                .is_some_and(|w| ["alle", "kontakte", "niemand"].contains(&w)),
            "readReceipts" | "typing" => wert.is_boolean(),
            _ => false,
        };
        if !gueltig {
            return Err(AppError::bad_request(format!(
                "Ungültige Privatsphäre-Einstellung „{schluessel}“"
            )));
        }
    }
    Ok(())
}

/// `MM-TT` mit einem Tag, den es in einem Schaltjahr gibt (29.02. erlaubt).
fn geburtstag_gueltig(tag: &str) -> bool {
    let Some((m, t)) = tag.split_once('-') else {
        return false;
    };
    if m.len() != 2 || t.len() != 2 {
        return false;
    }
    match (m.parse::<u32>(), t.parse::<u32>()) {
        (Ok(m), Ok(t)) => chrono::NaiveDate::from_ymd_opt(2024, m, t).is_some(),
        _ => false,
    }
}

#[cfg(test)]
mod geburtstag_tests {
    #[test]
    fn form() {
        assert!(super::geburtstag_gueltig("02-29"));
        assert!(super::geburtstag_gueltig("12-31"));
        assert!(!super::geburtstag_gueltig("02-30"));
        assert!(!super::geburtstag_gueltig("2-3"));
        assert!(!super::geburtstag_gueltig("13-01"));
    }
}
