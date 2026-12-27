//! Abonnierte öffentliche Kalender – die Endpunkte. Abruf, Lesen und Takt
//! stehen in `services::kalender_abos`.
//!
//! * **Sehen** (Ebene und Termine): Mitglieder der Gruppe; fremde Gruppen
//!   gibt es nicht (404).
//! * **Anlegen, ändern, löschen, neu abrufen**: Admins und die
//!   Terminverwaltung (Amt mit dem Bündel „termine“). Nur sie sehen die
//!   Adresse – sie kann ein Zugangsschlüssel des Anbieters sein.
//! * **Persönliche** (`/kalender-abos/eigene`): sieht, ändert und löscht nur die
//!   Person selbst; für alle anderen gibt es sie nicht (404).
//! * **Für mich ausblenden, an einen Termin erinnern**: jedes Mitglied für sich.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Duration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::dto::ListResult;
use crate::error::{AppError, AppResult};
use crate::recurrence::{zeitzone_von, STANDARD_ZEITZONE};
use crate::services::aemter::{self, Recht};
use crate::services::conversations::get_membership;
use crate::services::kalender_abos::{
    self as abos, AboRow, Ergebnis, ABOS_MAX, ABO_SPALTEN, NAME_MAX,
};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/conversations/{id}/kalender-abos",
            get(liste).post(anlegen),
        )
        .route("/kalender-abos", get(alle).post(eigenen_anlegen))
        .route("/kalender-abos/eigene", get(eigene))
        .route("/kalender-abos/termine", get(termine))
        .route("/kalender-abos/{id}", patch(aendern).delete(loeschen))
        .route("/kalender-abos/{id}/aktualisieren", post(neu_abrufen))
        .route("/kalender-abos/{id}/ausblenden", put(ausblenden))
        .route("/kalender-abos/{id}/erinnerung", put(erinnerung))
}

const FARBEN_STANDARD: &str = "#6d7cff";

fn farbe_ok(farbe: &str) -> bool {
    farbe.len() == 7 && farbe.starts_with('#') && farbe[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Mitglied einer Gruppe (sonst 404) – und ob die Person die Abos pflegen darf.
async fn zugang(state: &AppState, chat: Uuid, ich: Uuid) -> AppResult<bool> {
    let mitglied = get_membership(&state.pool, chat, ich)
        .await?
        .ok_or_else(|| AppError::not_found("Chat nicht gefunden"))?;
    let art: String = sqlx::query_scalar("select type from conversations where id = $1")
        .bind(chat)
        .fetch_one(&state.pool)
        .await?;
    if art != "group" {
        return Err(AppError::bad_request(
            "Kalender abonnieren lassen sich nur in Gruppen",
        ));
    }
    Ok(mitglied.role != "member"
        || aemter::hat_recht(&state.pool, chat, ich, Recht::Termine).await?)
}

async fn nur_pflegen(state: &AppState, chat: Uuid, ich: Uuid) -> AppResult<()> {
    if zugang(state, chat, ich).await? {
        Ok(())
    } else {
        Err(AppError::forbidden(
            "Kalender abonnieren dürfen Admins und die Terminverwaltung",
        ))
    }
}

/// Ein Abo, das die Person sehen darf – sonst 404.
async fn abo_sichtbar(state: &AppState, id: Uuid, ich: Uuid) -> AppResult<(AboRow, bool)> {
    let abo = abos::abo_laden(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::not_found("Kalender nicht gefunden"))?;
    let darf = match abo.conversation_id {
        Some(chat) => zugang(state, chat, ich).await.ok(),
        None => (abo.user_id == Some(ich)).then_some(true),
    };
    let darf = darf.ok_or_else(|| AppError::not_found("Kalender nicht gefunden"))?;
    Ok((abo, darf))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AboDto {
    id: Uuid,
    /// Leer: mein persönlicher Kalender.
    conversation_id: Option<Uuid>,
    name: String,
    farbe: String,
    /// Nur für wer pflegen darf.
    url: Option<String>,
    anzahl: i32,
    abgerufen_at: Option<DateTime<Utc>>,
    fehler: Option<String>,
    ausgeblendet: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ListeDto {
    darf_verwalten: bool,
    max: i64,
    abos: Vec<AboDto>,
}

async fn dto(state: &AppState, abo: &AboRow, darf: bool, ich: Uuid) -> AppResult<AboDto> {
    let ausgeblendet: bool = sqlx::query_scalar(
        "select exists (select 1 from kalender_abo_ausgeblendet where abo_id = $1 and user_id = $2)",
    )
    .bind(abo.id)
    .bind(ich)
    .fetch_one(&state.pool)
    .await?;
    Ok(AboDto {
        id: abo.id,
        conversation_id: abo.conversation_id,
        name: abo.name.clone(),
        farbe: abo.farbe.clone(),
        url: darf.then(|| abo.url.clone()),
        anzahl: abo.anzahl,
        abgerufen_at: abo.abgerufen_at,
        fehler: abo.fehler.clone(),
        ausgeblendet,
    })
}

async fn liste(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
) -> AppResult<Json<ListeDto>> {
    let darf = zugang(&state, chat, user.id()).await?;
    let zeilen = sqlx::query_as::<_, AboRow>(&format!(
        "select {ABO_SPALTEN} from kalender_abos where conversation_id = $1 order by created_at"
    ))
    .bind(chat)
    .fetch_all(&state.pool)
    .await?;
    let mut abos = Vec::with_capacity(zeilen.len());
    for abo in &zeilen {
        abos.push(dto(&state, abo, darf, user.id()).await?);
    }
    Ok(Json(ListeDto {
        darf_verwalten: darf,
        max: ABOS_MAX,
        abos,
    }))
}

/// Alle abonnierten Kalender meiner Gruppen – für die Ebenen im Kalender,
/// auch die ausgeblendeten (zum Wiedereinblenden). Ohne Adresse.
async fn alle(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<ListResult<AboDto>>> {
    let zeilen = sqlx::query_as::<_, AboRow>(&format!(
        "select {ABO_SPALTEN} from kalender_abos
          where conversation_id in (select conversation_id from conversation_members
                                     where user_id = $1)
             or user_id = $1
          order by created_at"
    ))
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    let mut items = Vec::with_capacity(zeilen.len());
    for abo in &zeilen {
        items.push(dto(&state, abo, false, user.id()).await?);
    }
    Ok(Json(ListResult::new(items)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Anlegen {
    url: String,
    name: Option<String>,
    farbe: Option<String>,
}

fn name_pruefen(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > NAME_MAX {
        return Err(AppError::bad_request(format!(
            "Der Name braucht 1 bis {NAME_MAX} Zeichen"
        )));
    }
    Ok(name.to_string())
}

/// Anlegen heisst: sofort abrufen. Nur ein Kalender, der sich holen und lesen
/// lässt, wird gespeichert – sonst die Meldung, woran es lag.
async fn anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Json(e): Json<Anlegen>,
) -> AppResult<(StatusCode, Json<AboDto>)> {
    nur_pflegen(&state, chat, user.id()).await?;
    abo_anlegen(&state, Some(chat), user.id(), e).await
}

/// Ein Kalender nur für mich.
async fn eigenen_anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(e): Json<Anlegen>,
) -> AppResult<(StatusCode, Json<AboDto>)> {
    abo_anlegen(&state, None, user.id(), e).await
}

async fn eigene(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<ListeDto>> {
    let zeilen = sqlx::query_as::<_, AboRow>(&format!(
        "select {ABO_SPALTEN} from kalender_abos where user_id = $1 order by created_at"
    ))
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    let mut abos = Vec::with_capacity(zeilen.len());
    for abo in &zeilen {
        abos.push(dto(&state, abo, true, user.id()).await?);
    }
    Ok(Json(ListeDto {
        darf_verwalten: true,
        max: ABOS_MAX,
        abos,
    }))
}

/// `chat` leer: gehört nur `ich`.
async fn abo_anlegen(
    state: &AppState,
    chat: Option<Uuid>,
    ich: Uuid,
    e: Anlegen,
) -> AppResult<(StatusCode, Json<AboDto>)> {
    let person = chat.is_none().then_some(ich);
    let url = abos::adresse(&e.url).map_err(AppError::bad_request)?;
    let farbe = e.farbe.unwrap_or_else(|| FARBEN_STANDARD.into());
    if !farbe_ok(&farbe) {
        return Err(AppError::bad_request("Unbekannte Farbe"));
    }
    let gewuenscht = e.name.as_deref().map(name_pruefen).transpose()?;
    let anzahl: i64 = sqlx::query_scalar(
        "select count(*) from kalender_abos where conversation_id = $1 or user_id = $2",
    )
    .bind(chat)
    .bind(person)
    .fetch_one(&state.pool)
    .await?;
    if anzahl >= ABOS_MAX {
        return Err(AppError::conflict(format!(
            "Mehr als {ABOS_MAX} Kalender gehen nicht"
        )));
    }
    let vorlaeufig = gewuenscht.clone().unwrap_or_else(|| {
        url.host_str()
            .unwrap_or("Kalender")
            .chars()
            .take(NAME_MAX)
            .collect()
    });
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into kalender_abos (id, conversation_id, url, name, farbe, created_by,
                                    naechster_abruf, user_id)
         values ($1, $2, $3, $4, $5, $6, now() + interval '1 hour', $7)",
    )
    .bind(id)
    .bind(chat)
    .bind(url.as_str())
    .bind(&vorlaeufig)
    .bind(&farbe)
    .bind(ich)
    .bind(person)
    .execute(&state.pool)
    .await
    .map_err(|fehler| match &fehler {
        sqlx::Error::Database(db) if db.is_unique_violation() => {
            AppError::conflict("Dieser Kalender ist schon abonniert")
        }
        _ => fehler.into(),
    })?;
    let abo = abos::abo_laden(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::not_found("Kalender nicht gefunden"))?;
    match abos::aktualisieren(state, &abo).await {
        Ok(Ergebnis::Gespeichert { name, .. }) => {
            // Ohne eigenen Namen: der des Kalenders, wenn er einen nennt.
            if let (None, Some(name)) = (gewuenscht, name) {
                sqlx::query("update kalender_abos set name = $2 where id = $1")
                    .bind(id)
                    .bind(name)
                    .execute(&state.pool)
                    .await?;
            }
        }
        Ok(Ergebnis::Unveraendert) => {}
        Err(grund) => {
            sqlx::query("delete from kalender_abos where id = $1")
                .bind(id)
                .execute(&state.pool)
                .await?;
            abos::melden(state, chat, person).await;
            return Err(AppError::bad_request(grund));
        }
    }
    let abo = abos::abo_laden(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::not_found("Kalender nicht gefunden"))?;
    abos::melden(state, chat, person).await;
    Ok((
        StatusCode::CREATED,
        Json(dto(state, &abo, true, ich).await?),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Aendern {
    name: Option<String>,
    farbe: Option<String>,
}

async fn aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Aendern>,
) -> AppResult<Json<AboDto>> {
    let ich = user.id();
    let (abo, darf) = abo_sichtbar(&state, id, ich).await?;
    if !darf {
        return Err(AppError::forbidden(
            "Kalender ändern dürfen Admins und die Terminverwaltung",
        ));
    }
    let name = e.name.as_deref().map(name_pruefen).transpose()?;
    if let Some(f) = &e.farbe {
        if !farbe_ok(f) {
            return Err(AppError::bad_request("Unbekannte Farbe"));
        }
    }
    sqlx::query(
        "update kalender_abos set name = coalesce($2, name), farbe = coalesce($3, farbe),
                updated_at = now() where id = $1",
    )
    .bind(id)
    .bind(name)
    .bind(e.farbe)
    .execute(&state.pool)
    .await?;
    abos::melden(&state, abo.conversation_id, abo.user_id).await;
    let abo = abos::abo_laden(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::not_found("Kalender nicht gefunden"))?;
    Ok(Json(dto(&state, &abo, true, ich).await?))
}

async fn loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let (abo, darf) = abo_sichtbar(&state, id, user.id()).await?;
    if !darf {
        return Err(AppError::forbidden(
            "Kalender abbestellen dürfen Admins und die Terminverwaltung",
        ));
    }
    sqlx::query("delete from kalender_abos where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    abos::melden(&state, abo.conversation_id, abo.user_id).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn neu_abrufen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<AboDto>> {
    let ich = user.id();
    let (abo, darf) = abo_sichtbar(&state, id, ich).await?;
    if !darf {
        return Err(AppError::forbidden(
            "Neu abrufen dürfen Admins und die Terminverwaltung",
        ));
    }
    // Höchstens einmal je Minute – der fremde Server soll nicht unter einem
    // ungeduldigen Finger leiden.
    let eben = abo
        .abgerufen_at
        .is_some_and(|a| a > Utc::now() - Duration::minutes(1));
    if !eben {
        if let Err(grund) = abos::aktualisieren(&state, &abo).await {
            return Err(AppError::bad_request(grund));
        }
    }
    let abo = abos::abo_laden(&state.pool, id)
        .await?
        .ok_or_else(|| AppError::not_found("Kalender nicht gefunden"))?;
    Ok(Json(dto(&state, &abo, true, ich).await?))
}

#[derive(Deserialize)]
struct Ausblenden {
    ausgeblendet: bool,
}

async fn ausblenden(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Ausblenden>,
) -> AppResult<Json<AboDto>> {
    let ich = user.id();
    let (abo, darf) = abo_sichtbar(&state, id, ich).await?;
    if e.ausgeblendet {
        sqlx::query(
            "insert into kalender_abo_ausgeblendet (abo_id, user_id) values ($1, $2)
             on conflict do nothing",
        )
        .bind(id)
        .bind(ich)
        .execute(&state.pool)
        .await?;
    } else {
        sqlx::query("delete from kalender_abo_ausgeblendet where abo_id = $1 and user_id = $2")
            .bind(id)
            .bind(ich)
            .execute(&state.pool)
            .await?;
    }
    Ok(Json(dto(&state, &abo, darf, ich).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TermineQuery {
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    conversation_id: Option<Uuid>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct TerminDto {
    abo_id: Uuid,
    /// Leer: mein persönlicher Kalender.
    conversation_id: Option<Uuid>,
    abo_name: String,
    farbe: String,
    uid: String,
    titel: String,
    beginn: DateTime<Utc>,
    ende: DateTime<Utc>,
    ganztags: bool,
    ort: Option<String>,
    beschreibung: Option<String>,
    /// Meine Erinnerung an diesen Termin (Minuten vorher) – sonst keine.
    erinnerung_minuten: Option<i32>,
    /// Bei ganztägigen: der erste Tag und der Tag nach dem letzten (deutsche
    /// Zeit), damit die App nicht über Zeitzonen rätseln muss.
    #[sqlx(skip)]
    tag: Option<NaiveDate>,
    #[sqlx(skip)]
    bis_tag: Option<NaiveDate>,
}

/// Die Termine aller abonnierten Kalender meiner Gruppen im Zeitraum –
/// ohne die, die ich für mich ausgeblendet habe.
async fn termine(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<TermineQuery>,
) -> AppResult<Json<ListResult<TerminDto>>> {
    if q.to < q.from || q.to - q.from > Duration::days(450) {
        return Err(AppError::bad_request("Zeitraum höchstens 450 Tage"));
    }
    if let Some(chat) = q.conversation_id {
        zugang(&state, chat, user.id()).await?;
    }
    let mut items = sqlx::query_as::<_, TerminDto>(
        "select a.id as abo_id, a.conversation_id, a.name as abo_name, a.farbe,
                t.uid, t.titel, t.beginn, t.ende, t.ganztags, t.ort, t.beschreibung,
                r.minuten as erinnerung_minuten
           from kalender_abos a
           join kalender_abo_termine t on t.abo_id = a.id
           left join kalender_abo_erinnerungen r
             on r.abo_id = t.abo_id and r.uid = t.uid and r.beginn = t.beginn and r.user_id = $1
          where t.beginn < $3 and t.ende >= $2
            and (a.user_id = $1
                 or exists (select 1 from conversation_members cm
                             where cm.conversation_id = a.conversation_id and cm.user_id = $1))
            and ($4::uuid is null or a.conversation_id = $4)
            and not exists (select 1 from kalender_abo_ausgeblendet h
                             where h.abo_id = a.id and h.user_id = $1)
          order by t.beginn, a.id, t.uid
          limit 5000",
    )
    .bind(user.id())
    .bind(q.from)
    .bind(q.to)
    .bind(q.conversation_id)
    .fetch_all(&state.pool)
    .await?;
    let tz = zeitzone_von(STANDARD_ZEITZONE);
    for t in items.iter_mut().filter(|t| t.ganztags) {
        t.tag = Some(t.beginn.with_timezone(&tz).date_naive());
        t.bis_tag = Some(t.ende.with_timezone(&tz).date_naive());
    }
    Ok(Json(ListResult::new(items)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ErinnerungInput {
    uid: String,
    beginn: DateTime<Utc>,
    /// Minuten vorher; `null` nimmt die Erinnerung zurück.
    minuten: Option<i32>,
}

/// Abonnierte Termine melden sich nie von selbst – ausser so: ausdrücklich,
/// je Person und Termin.
async fn erinnerung(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<ErinnerungInput>,
) -> AppResult<StatusCode> {
    let ich = user.id();
    let (abo, _) = abo_sichtbar(&state, id, ich).await?;
    let Some(minuten) = e.minuten else {
        sqlx::query(
            "delete from kalender_abo_erinnerungen
              where abo_id = $1 and uid = $2 and beginn = $3 and user_id = $4",
        )
        .bind(id)
        .bind(&e.uid)
        .bind(e.beginn)
        .bind(ich)
        .execute(&state.pool)
        .await?;
        return Ok(StatusCode::NO_CONTENT);
    };
    if !(0..=20160).contains(&minuten) {
        return Err(AppError::bad_request("0 Minuten bis 14 Tage vorher"));
    }
    let da: bool = sqlx::query_scalar(
        "select exists (select 1 from kalender_abo_termine
                         where abo_id = $1 and uid = $2 and beginn = $3)",
    )
    .bind(id)
    .bind(&e.uid)
    .bind(e.beginn)
    .fetch_one(&state.pool)
    .await?;
    if !da {
        return Err(AppError::not_found("Termin nicht gefunden"));
    }
    let um = e.beginn - Duration::minutes(i64::from(minuten));
    if um <= Utc::now() {
        return Err(AppError::bad_request("Dieser Zeitpunkt ist schon vorbei"));
    }
    sqlx::query(
        "insert into kalender_abo_erinnerungen
           (abo_id, uid, beginn, conversation_id, user_id, minuten, erinnern_at)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (abo_id, uid, beginn, user_id) do update
            set minuten = excluded.minuten, erinnern_at = excluded.erinnern_at,
                gesendet_at = null",
    )
    .bind(id)
    .bind(&e.uid)
    .bind(e.beginn)
    .bind(abo.conversation_id)
    .bind(ich)
    .bind(minuten)
    .bind(um)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
