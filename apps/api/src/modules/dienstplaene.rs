//! Dienstpläne im Wechsel – die Regeln stehen in
//! [`crate::services::dienstplaene`].

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::dto::ListResult;
use crate::error::{AppError, AppResult};
use crate::recurrence;
use crate::services::dienstplaene::{
    self as dienst, eindeutig, lokal_zeitpunkt, regel_bauen, zeit_text, DienstDto, DienstplanDto,
    TauschDto, ARTEN, NAME_MAX,
};
use crate::state::AppState;
use crate::validate::Validator;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/dienstplaene", post(anlegen))
        .route("/dienstplaene/meine", get(meine))
        .route(
            "/dienstplaene/{id}",
            get(einzeln).patch(aendern).delete(loeschen),
        )
        .route("/dienstplaene/{id}/pause/{person}", put(pause_setzen))
        .route("/conversations/{id}/dienstplaene", get(im_chat))
        .route("/dienste/{id}/erledigt", post(abhaken).delete(oeffnen))
        .route("/dienste/{id}/tausch", post(tausch_anbieten))
        .route("/dienst-tausche/{id}/annehmen", post(annehmen))
        .route("/dienst-tausche/{id}/ablehnen", post(ablehnen))
        .route("/dienst-tausche/{id}", delete(zurueckziehen))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rhythmus {
    art: String,
    #[serde(default)]
    wochentage: Vec<String>,
    alle_n_wochen: Option<u32>,
    event_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Anlegen {
    conversation_id: Uuid,
    name: String,
    personen: Vec<Uuid>,
    rhythmus: Rhythmus,
    /// `JJJJ-MM-TT`; bei Terminen unnötig.
    start_datum: Option<String>,
    /// `HH:MM`, ohne Angabe 09:00.
    uhrzeit: Option<String>,
    /// `JJJJ-MM-TT`, einschließlich.
    end_datum: Option<String>,
    zeitzone: Option<String>,
    #[serde(default = "eins")]
    plaetze: i16,
    erinnern_std: Option<i16>,
    #[serde(default = "ja")]
    karte: bool,
    /// Verwaltet von einem Amt des Chats (wer es gerade hat).
    verwaltung_amt_id: Option<Uuid>,
}

fn eins() -> i16 {
    1
}
fn ja() -> bool {
    true
}

fn felder_pruefen(
    name: Option<&str>,
    plaetze: Option<i16>,
    erinnern: Option<i16>,
) -> AppResult<()> {
    let mut v = Validator::new();
    if let Some(name) = name {
        v.length("name", name, 1, NAME_MAX);
    }
    if let Some(p) = plaetze {
        v.require(
            "plaetze",
            (1..=20).contains(&p),
            "1 bis 20 Personen je Dienst",
        );
    }
    if let Some(e) = erinnern {
        v.require("erinnernStd", (1..=168).contains(&e), "1 Stunde bis 7 Tage");
    }
    v.finish()
}

/// Was aus Rhythmus, Datum und Zone folgt: (art, rrule, event_id, beginn,
/// ende, zeitzone).
type Reihe = (
    String,
    Option<String>,
    Option<Uuid>,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
    String,
);

async fn reihe_aus(
    state: &AppState,
    person: Uuid,
    rhythmus: &Rhythmus,
    start_datum: Option<&str>,
    uhrzeit: Option<&str>,
    end_datum: Option<&str>,
    zeitzone: Option<&str>,
) -> AppResult<Reihe> {
    if !ARTEN.contains(&rhythmus.art.as_str()) {
        return Err(AppError::bad_request("Unbekannter Rhythmus."));
    }
    let rrule = regel_bauen(
        &rhythmus.art,
        &rhythmus.wochentage,
        rhythmus.alle_n_wochen.unwrap_or(1),
    )?;
    if rhythmus.art == "termine" {
        let termin = rhythmus
            .event_id
            .ok_or_else(|| AppError::bad_request("Welche Terminserie?"))?;
        let row = crate::services::calendar::require_event(state, termin).await?;
        crate::services::events::assert_attendee(&state.pool, &row, person).await?;
        let ende = match end_datum {
            Some(d) => Some(lokal_zeitpunkt(d, "23:59", &row.zeitzone)?),
            None => None,
        };
        return Ok((
            rhythmus.art.clone(),
            None,
            Some(termin),
            row.starts_at,
            ende,
            row.zeitzone,
        ));
    }
    let zone = zeitzone
        .map(str::trim)
        .filter(|z| !z.is_empty())
        .unwrap_or(recurrence::STANDARD_ZEITZONE)
        .to_string();
    if !recurrence::zeitzone_ist_gueltig(&zone) {
        return Err(AppError::bad_request("Unbekannte Zeitzone."));
    }
    let datum = start_datum.ok_or_else(|| AppError::bad_request("Ab wann?"))?;
    let beginn = lokal_zeitpunkt(datum, uhrzeit.unwrap_or("09:00"), &zone)?;
    let ende = match end_datum {
        Some(d) => {
            let e = lokal_zeitpunkt(d, "23:59", &zone)?;
            if e < beginn {
                return Err(AppError::bad_request("Das Ende liegt vor dem Beginn."));
            }
            Some(e)
        }
        None => None,
    };
    Ok((rhythmus.art.clone(), rrule, None, beginn, ende, zone))
}

async fn antwort(state: &AppState, id: Uuid, person: Uuid) -> AppResult<DienstplanDto> {
    let (plan, darf) = dienst::sichtbar(&state.pool, id, person).await?;
    dienst::dto(&state.pool, &plan, darf, person).await
}

async fn anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(e): Json<Anlegen>,
) -> AppResult<(StatusCode, Json<DienstplanDto>)> {
    let ich = user.id();
    crate::services::conversations::senden_erlaubt(&state.pool, e.conversation_id, ich, None)
        .await?;
    let name = e.name.trim().to_string();
    felder_pruefen(Some(&name), Some(e.plaetze), e.erinnern_std)?;
    let personen = eindeutig(&e.personen);
    dienst::personen_pruefen(&state.pool, e.conversation_id, &personen).await?;
    if let Some(amt) = e.verwaltung_amt_id {
        crate::services::aemter::ziel_pruefen(&state.pool, e.conversation_id, amt).await?;
    }
    let (art, rrule, event_id, beginn, ende, zone) = reihe_aus(
        &state,
        ich,
        &e.rhythmus,
        e.start_datum.as_deref(),
        e.uhrzeit.as_deref(),
        e.end_datum.as_deref(),
        e.zeitzone.as_deref(),
    )
    .await?;

    let id = Uuid::now_v7();
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "insert into dienstplaene (id, conversation_id, created_by, name, art, rrule, event_id,
                                   beginn, ende, zeitzone, plaetze, erinnern_std, karte,
                                   verwaltung_amt_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)",
    )
    .bind(id)
    .bind(e.conversation_id)
    .bind(ich)
    .bind(&name)
    .bind(&art)
    .bind(&rrule)
    .bind(event_id)
    .bind(beginn)
    .bind(ende)
    .bind(&zone)
    .bind(e.plaetze)
    .bind(e.erinnern_std)
    .bind(e.karte)
    .bind(e.verwaltung_amt_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into dienstplan_personen (dienstplan_id, user_id, position)
         select $1, p, (n - 1)::int from unnest($2::uuid[]) with ordinality as t(p, n)",
    )
    .bind(id)
    .bind(&personen)
    .execute(&mut *tx)
    .await?;
    dienst::planen(&mut tx, id, Utc::now(), true).await?;
    tx.commit().await?;
    dienst::melden(&state, e.conversation_id, id, false).await;
    Ok((StatusCode::CREATED, Json(antwort(&state, id, ich).await?)))
}

async fn einzeln(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<DienstplanDto>> {
    dienst::sichtbar(&state.pool, id, user.id()).await?;
    dienst::planen_wenn_faellig(&state.pool, &[id]).await?;
    Ok(Json(antwort(&state, id, user.id()).await?))
}

async fn im_chat(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
) -> AppResult<Json<ListResult<DienstplanDto>>> {
    let admin = dienst::mitglied(&state.pool, chat, user.id()).await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select id from dienstplaene where conversation_id = $1 order by created_at",
    )
    .bind(chat)
    .fetch_all(&state.pool)
    .await?;
    dienst::planen_wenn_faellig(&state.pool, &ids).await?;
    let mut items = Vec::with_capacity(ids.len());
    for id in ids {
        let plan = dienst::plan_laden(&state.pool, id).await?;
        let darf = dienst::darf_verwalten(&state.pool, &plan, user.id(), admin).await?;
        items.push(dienst::dto(&state.pool, &plan, darf, user.id()).await?);
    }
    Ok(Json(ListResult {
        items,
        next_cursor: None,
    }))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MeinDienst {
    dienst: DienstDto,
    name: String,
    conversation_id: Uuid,
    zeitzone: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Meine {
    dienste: Vec<MeinDienst>,
    /// Offene Anfragen an mich und offene Angebote in meinen Plänen.
    tausche: Vec<TauschMitPlan>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TauschMitPlan {
    #[serde(flatten)]
    tausch: TauschDto,
    name: String,
    conversation_id: Uuid,
    zeitzone: String,
}

/// Meine nächsten Dienste über alle Chats, in denen ich (noch) Mitglied bin.
async fn meine(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Meine>> {
    let ich = user.id();
    let plaene: Vec<Uuid> = sqlx::query_scalar(
        "select p.id from dienstplaene p
           join conversation_members cm on cm.conversation_id = p.conversation_id and cm.user_id = $1
          where exists (select 1 from dienstplan_personen x where x.dienstplan_id = p.id and x.user_id = $1)",
    )
    .bind(ich)
    .fetch_all(&state.pool)
    .await?;
    dienst::planen_wenn_faellig(&state.pool, &plaene).await?;
    #[derive(sqlx::FromRow)]
    struct Zeile {
        id: Uuid,
        dienstplan_id: Uuid,
        beginn: DateTime<Utc>,
        ende: DateTime<Utc>,
        getauscht: bool,
        erledigt_at: Option<DateTime<Utc>>,
        erledigt_von: Option<Uuid>,
        personen: Vec<Uuid>,
        name: String,
        conversation_id: Uuid,
        zeitzone: String,
    }
    let zeilen = sqlx::query_as::<_, Zeile>(
        "select d.id, d.dienstplan_id, d.beginn, d.ende, d.getauscht, d.erledigt_at, d.erledigt_von,
                (select array_agg(dp.user_id order by dp.user_id) from dienst_personen dp
                  where dp.dienst_id = d.id) as personen,
                p.name, p.conversation_id, p.zeitzone
           from dienste d
           join dienstplaene p on p.id = d.dienstplan_id
          where p.id = any($1) and d.ende > now()
            and exists (select 1 from dienst_personen dp where dp.dienst_id = d.id and dp.user_id = $2)
          order by d.beginn limit 50",
    )
    .bind(&plaene)
    .bind(ich)
    .fetch_all(&state.pool)
    .await?;
    let dienste = zeilen
        .into_iter()
        .map(|z| MeinDienst {
            dienst: DienstDto {
                id: z.id,
                dienstplan_id: z.dienstplan_id,
                beginn: z.beginn,
                ende: z.ende,
                personen: z.personen,
                getauscht: z.getauscht,
                erledigt_at: z.erledigt_at,
                erledigt_von: z.erledigt_von,
            },
            name: z.name,
            conversation_id: z.conversation_id,
            zeitzone: z.zeitzone,
        })
        .collect();
    #[derive(sqlx::FromRow)]
    struct TZeile {
        #[sqlx(flatten)]
        t: TauschDto,
        name: String,
        conversation_id: Uuid,
        zeitzone: String,
    }
    let tausche = sqlx::query_as::<_, TZeile>(
        "select t.id, t.dienstplan_id, t.dienst_id, t.dienst_beginn, t.von, t.an, t.gegen_dienst_id,
                t.gegen_beginn, t.status, t.angenommen_von, t.created_at, t.entschieden_at,
                p.name, p.conversation_id, p.zeitzone
           from dienst_tausche t join dienstplaene p on p.id = t.dienstplan_id
          where t.dienstplan_id = any($1) and t.status = 'offen' and t.von <> $2
            and (t.an = $2 or t.an is null)
          order by t.dienst_beginn limit 50",
    )
    .bind(&plaene)
    .bind(ich)
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .map(|z| TauschMitPlan {
        tausch: z.t,
        name: z.name,
        conversation_id: z.conversation_id,
        zeitzone: z.zeitzone,
    })
    .collect();
    Ok(Json(Meine { dienste, tausche }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Aendern {
    name: Option<String>,
    /// Reihenfolge = Position. Neue Personen bekommen einen Ausgleich.
    personen: Option<Vec<Uuid>>,
    rhythmus: Option<Rhythmus>,
    start_datum: Option<String>,
    uhrzeit: Option<String>,
    #[serde(default, deserialize_with = "super::double_option")]
    end_datum: Option<Option<String>>,
    zeitzone: Option<String>,
    plaetze: Option<i16>,
    #[serde(default, deserialize_with = "super::double_option")]
    erinnern_std: Option<Option<i16>>,
    karte: Option<bool>,
    #[serde(default, deserialize_with = "super::double_option")]
    verwaltung_amt_id: Option<Option<Uuid>>,
}

async fn aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Aendern>,
) -> AppResult<Json<DienstplanDto>> {
    let ich = user.id();
    let (plan, darf) = dienst::sichtbar(&state.pool, id, ich).await?;
    if !darf {
        return Err(AppError::forbidden(
            "Nur wer den Plan angelegt hat und Admins dürfen ihn ändern.",
        ));
    }
    let name = e.name.as_ref().map(|n| n.trim().to_string());
    felder_pruefen(name.as_deref(), e.plaetze, e.erinnern_std.flatten())?;
    let personen = e.personen.as_ref().map(|p| eindeutig(p));
    if let Some(p) = &personen {
        dienst::personen_pruefen(&state.pool, plan.conversation_id, p).await?;
    }
    if let Some(Some(amt)) = e.verwaltung_amt_id {
        crate::services::aemter::ziel_pruefen(&state.pool, plan.conversation_id, amt).await?;
    }
    let reihe_neu = e.rhythmus.is_some()
        || e.start_datum.is_some()
        || e.uhrzeit.is_some()
        || e.end_datum.is_some()
        || e.zeitzone.is_some();
    let reihe = if reihe_neu {
        // Fehlendes aus dem bisherigen Plan (lokal in seiner Zone).
        let zone = e.zeitzone.clone().unwrap_or_else(|| plan.zeitzone.clone());
        let lokal = plan
            .beginn
            .with_timezone(&recurrence::zeitzone_von(&plan.zeitzone));
        let bisher = Rhythmus {
            art: plan.art.clone(),
            wochentage: plan
                .rrule
                .as_deref()
                .and_then(|r| r.split(';').find_map(|t| t.strip_prefix("BYDAY=")))
                .map(|t| t.split(',').map(String::from).collect())
                .unwrap_or_default(),
            alle_n_wochen: plan
                .rrule
                .as_deref()
                .and_then(|r| r.split(';').find_map(|t| t.strip_prefix("INTERVAL=")))
                .and_then(|n| n.parse().ok()),
            event_id: plan.event_id,
        };
        let rhythmus = e.rhythmus.as_ref().unwrap_or(&bisher);
        let start = e
            .start_datum
            .clone()
            .unwrap_or_else(|| lokal.format("%Y-%m-%d").to_string());
        let zeit = e
            .uhrzeit
            .clone()
            .unwrap_or_else(|| lokal.format("%H:%M").to_string());
        let ende = match &e.end_datum {
            Some(x) => x.clone(),
            None => plan.ende.map(|x| {
                x.with_timezone(&recurrence::zeitzone_von(&plan.zeitzone))
                    .format("%Y-%m-%d")
                    .to_string()
            }),
        };
        Some(
            reihe_aus(
                &state,
                ich,
                rhythmus,
                Some(&start),
                Some(&zeit),
                ende.as_deref(),
                Some(&zone),
            )
            .await?,
        )
    } else {
        None
    };

    let jetzt = Utc::now();
    let mut tx = state.pool.begin().await?;
    sqlx::query("select 1 from dienstplaene where id = $1 for update")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "update dienstplaene set name = coalesce($2, name), plaetze = coalesce($3, plaetze),
                erinnern_std = case when $4 then $5 else erinnern_std end,
                karte = coalesce($6, karte),
                verwaltung_amt_id = case when $7 then $8 else verwaltung_amt_id end,
                updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(&name)
    .bind(e.plaetze)
    .bind(e.erinnern_std.is_some())
    .bind(e.erinnern_std.flatten())
    .bind(e.karte)
    .bind(e.verwaltung_amt_id.is_some())
    .bind(e.verwaltung_amt_id.flatten())
    .execute(&mut *tx)
    .await?;
    if let Some((art, rrule, event_id, beginn, ende, zone)) = reihe {
        sqlx::query(
            "update dienstplaene set art = $2, rrule = $3, event_id = $4, beginn = $5, ende = $6,
                    zeitzone = $7 where id = $1",
        )
        .bind(id)
        .bind(art)
        .bind(rrule)
        .bind(event_id)
        .bind(beginn)
        .bind(ende)
        .bind(zone)
        .execute(&mut *tx)
        .await?;
    }
    if let Some(personen) = personen {
        let bisher: Vec<Uuid> =
            sqlx::query_scalar("select user_id from dienstplan_personen where dienstplan_id = $1")
                .bind(id)
                .fetch_all(&mut *tx)
                .await?;
        sqlx::query(
            "delete from dienstplan_personen where dienstplan_id = $1 and not (user_id = any($2))",
        )
        .bind(id)
        .bind(&personen)
        .execute(&mut *tx)
        .await?;
        for (i, p) in personen.iter().enumerate() {
            if bisher.contains(p) {
                sqlx::query(
                    "update dienstplan_personen set position = $3 where dienstplan_id = $1 and user_id = $2",
                )
                .bind(id)
                .bind(p)
                .bind(i as i32)
                .execute(&mut *tx)
                .await?;
            } else {
                let ausgleich = dienst::ausgleich_fuer(&mut tx, id, *p, jetzt).await?;
                sqlx::query(
                    "insert into dienstplan_personen (dienstplan_id, user_id, position, ausgleich)
                     values ($1, $2, $3, $4)",
                )
                .bind(id)
                .bind(p)
                .bind(i as i32)
                .bind(ausgleich)
                .execute(&mut *tx)
                .await?;
            }
        }
    }
    dienst::planen(&mut tx, id, jetzt, true).await?;
    tx.commit().await?;
    dienst::melden(&state, plan.conversation_id, id, false).await;
    Ok(Json(antwort(&state, id, ich).await?))
}

async fn loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let (plan, darf) = dienst::sichtbar(&state.pool, id, user.id()).await?;
    if !darf {
        return Err(AppError::forbidden(
            "Nur wer den Plan angelegt hat und Admins dürfen ihn löschen.",
        ));
    }
    sqlx::query("delete from dienstplaene where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    dienst::melden(&state, plan.conversation_id, id, true).await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pause {
    von: Option<DateTime<Utc>>,
    bis: Option<DateTime<Utc>>,
}

/// Pause setzen (`von` null = keine Pause): Bearbeitende für alle, jede
/// Person für sich selbst.
async fn pause_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, person)): Path<(Uuid, Uuid)>,
    Json(p): Json<Pause>,
) -> AppResult<Json<DienstplanDto>> {
    let ich = user.id();
    let (plan, darf) = dienst::sichtbar(&state.pool, id, ich).await?;
    if !darf && person != ich {
        return Err(AppError::forbidden(
            "Eine Pause setzt du nur für dich selbst.",
        ));
    }
    if let (Some(von), Some(bis)) = (p.von, p.bis) {
        if bis <= von {
            return Err(AppError::bad_request(
                "Das Ende der Pause liegt vor ihrem Beginn.",
            ));
        }
    }
    let mut tx = state.pool.begin().await?;
    sqlx::query("select 1 from dienstplaene where id = $1 for update")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let n = sqlx::query(
        "update dienstplan_personen set pause_von = $3, pause_bis = $4
          where dienstplan_id = $1 and user_id = $2",
    )
    .bind(id)
    .bind(person)
    .bind(p.von)
    .bind(p.von.and(p.bis))
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if n == 0 {
        return Err(AppError::not_found("Die Person steht nicht im Plan."));
    }
    dienst::planen(&mut tx, id, Utc::now(), true).await?;
    tx.commit().await?;
    dienst::melden(&state, plan.conversation_id, id, false).await;
    Ok(Json(antwort(&state, id, ich).await?))
}

/// Ein Dienst samt Plan, sichtbar für die Person.
async fn dienst_sichtbar(
    state: &AppState,
    dienst_id: Uuid,
    person: Uuid,
) -> AppResult<(dienst::PlanRow, bool, DateTime<Utc>, Vec<Uuid>)> {
    let zeile: Option<(Uuid, DateTime<Utc>)> =
        sqlx::query_as("select dienstplan_id, beginn from dienste where id = $1")
            .bind(dienst_id)
            .fetch_optional(&state.pool)
            .await?;
    let (plan_id, beginn) = zeile.ok_or_else(|| AppError::not_found("Dienst nicht gefunden"))?;
    let (plan, darf) = dienst::sichtbar(&state.pool, plan_id, person)
        .await
        .map_err(|_| AppError::not_found("Dienst nicht gefunden"))?;
    let personen: Vec<Uuid> =
        sqlx::query_scalar("select user_id from dienst_personen where dienst_id = $1")
            .bind(dienst_id)
            .fetch_all(&state.pool)
            .await?;
    Ok((plan, darf, beginn, personen))
}

async fn erledigt_setzen(
    state: &AppState,
    id: Uuid,
    person: Uuid,
    erledigt: bool,
) -> AppResult<Json<DienstplanDto>> {
    let (plan, darf, _, personen) = dienst_sichtbar(state, id, person).await?;
    if !darf && !personen.contains(&person) {
        return Err(AppError::forbidden(
            "Abhaken können die Diensthabenden, wer den Plan angelegt hat und Admins.",
        ));
    }
    sqlx::query(
        "update dienste set erledigt_at = case when $2 then now() end,
                erledigt_von = case when $2 then $3::uuid end
          where id = $1",
    )
    .bind(id)
    .bind(erledigt)
    .bind(person)
    .execute(&state.pool)
    .await?;
    dienst::melden(state, plan.conversation_id, plan.id, false).await;
    Ok(Json(antwort(state, plan.id, person).await?))
}

async fn abhaken(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<DienstplanDto>> {
    erledigt_setzen(&state, id, user.id(), true).await
}

async fn oeffnen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<DienstplanDto>> {
    erledigt_setzen(&state, id, user.id(), false).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Anbieten {
    /// Eine bestimmte Person fragen; ohne: an alle („Wer übernimmt?“).
    an: Option<Uuid>,
    /// Gegen diesen Dienst von `an` tauschen.
    gegen_dienst_id: Option<Uuid>,
}

async fn tausch_anbieten(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(a): Json<Anbieten>,
) -> AppResult<(StatusCode, Json<TauschDto>)> {
    let ich = user.id();
    let (plan, _, beginn, personen) = dienst_sichtbar(&state, id, ich).await?;
    if !personen.contains(&ich) {
        return Err(AppError::forbidden(
            "Tauschen kannst du nur deine eigenen Dienste.",
        ));
    }
    let jetzt = Utc::now();
    if beginn <= jetzt {
        return Err(AppError::bad_request("Der Dienst hat schon begonnen."));
    }
    if a.gegen_dienst_id.is_some() && a.an.is_none() {
        return Err(AppError::bad_request("Gegen wessen Dienst?"));
    }
    let mut gegen_beginn = None;
    if let Some(an) = a.an {
        if an == ich {
            return Err(AppError::bad_request("Mit dir selbst tauschen geht nicht."));
        }
        let dabei: bool = sqlx::query_scalar(
            "select exists (select 1 from dienstplan_personen p
                              join conversation_members cm on cm.user_id = p.user_id
                                                          and cm.conversation_id = $3
                             where p.dienstplan_id = $1 and p.user_id = $2)",
        )
        .bind(plan.id)
        .bind(an)
        .bind(plan.conversation_id)
        .fetch_one(&state.pool)
        .await?;
        if !dabei {
            return Err(AppError::bad_request("Die Person steht nicht im Plan."));
        }
        if personen.contains(&an) && a.gegen_dienst_id.is_none() {
            return Err(AppError::bad_request(
                "Die Person ist an dem Tag schon dran.",
            ));
        }
        if let Some(gegen) = a.gegen_dienst_id {
            let g: Option<DateTime<Utc>> = sqlx::query_scalar(
                "select d.beginn from dienste d
                  where d.id = $1 and d.dienstplan_id = $2 and d.beginn > $4
                    and exists (select 1 from dienst_personen dp where dp.dienst_id = d.id and dp.user_id = $3)
                    and not exists (select 1 from dienst_personen dp where dp.dienst_id = d.id and dp.user_id = $5)",
            )
            .bind(gegen)
            .bind(plan.id)
            .bind(an)
            .bind(jetzt)
            .bind(ich)
            .fetch_optional(&state.pool)
            .await?;
            gegen_beginn = Some(g.ok_or_else(|| {
                AppError::bad_request("Der Gegendienst ist kein künftiger Dienst dieser Person.")
            })?);
        }
    }
    let tausch_id = Uuid::now_v7();
    let eingefuegt = sqlx::query(
        "insert into dienst_tausche (id, dienstplan_id, dienst_id, dienst_beginn, von, an,
                                     gegen_dienst_id, gegen_beginn)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict do nothing",
    )
    .bind(tausch_id)
    .bind(plan.id)
    .bind(id)
    .bind(beginn)
    .bind(ich)
    .bind(a.an)
    .bind(a.gegen_dienst_id)
    .bind(gegen_beginn)
    .execute(&state.pool)
    .await?
    .rows_affected();
    if eingefuegt == 0 {
        return Err(AppError::conflict(
            "Für diesen Dienst läuft schon ein Angebot von dir.",
        ));
    }
    let wer = dienst::namen(&state.pool, &[ich]).await;
    let wann = zeit_text(beginn, &plan.zeitzone);
    match a.an {
        Some(an) => {
            let text = match gegen_beginn {
                Some(g) => format!(
                    "{wer} möchte {} tauschen: {wann} gegen deinen am {}",
                    plan.name,
                    zeit_text(g, &plan.zeitzone)
                ),
                None => format!("{wer} fragt, ob du {} am {wann} übernimmst", plan.name),
            };
            dienst::mitteilen(
                &state,
                plan.conversation_id,
                &[an],
                format!("tausch:{tausch_id}"),
                &text,
                "Anfrage zum Diensttausch",
            )
            .await;
        }
        None => {
            let alle: Vec<Uuid> = sqlx::query_scalar(
                "select user_id from dienstplan_personen where dienstplan_id = $1 and not (user_id = any($2))",
            )
            .bind(plan.id)
            .bind(&personen)
            .fetch_all(&state.pool)
            .await?;
            dienst::mitteilen(
                &state,
                plan.conversation_id,
                &alle,
                format!("tausch:{tausch_id}"),
                &format!(
                    "{wer} sucht Ersatz: {} am {wann} – wer übernimmt?",
                    plan.name
                ),
                "Jemand sucht Ersatz für einen Dienst",
            )
            .await;
        }
    }
    dienst::melden(&state, plan.conversation_id, plan.id, false).await;
    let t = tausch_laden(&state.pool, tausch_id).await?;
    Ok((StatusCode::CREATED, Json(t)))
}

async fn tausch_laden(pool: &sqlx::PgPool, id: Uuid) -> AppResult<TauschDto> {
    sqlx::query_as::<_, TauschDto>(
        "select id, dienstplan_id, dienst_id, dienst_beginn, von, an, gegen_dienst_id, gegen_beginn,
                status, angenommen_von, created_at, entschieden_at
           from dienst_tausche where id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("Tausch nicht gefunden"))
}

async fn tausch_sichtbar(
    state: &AppState,
    id: Uuid,
    person: Uuid,
) -> AppResult<(TauschDto, dienst::PlanRow)> {
    let t = tausch_laden(&state.pool, id).await?;
    let (plan, _) = dienst::sichtbar(&state.pool, t.dienstplan_id, person)
        .await
        .map_err(|_| AppError::not_found("Tausch nicht gefunden"))?;
    Ok((t, plan))
}

/// Annehmen – unter der Sperre des Plans: Von zwei Gleichzeitigen gewinnt
/// genau einer, der andere bekommt 409.
async fn annehmen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<DienstplanDto>> {
    let ich = user.id();
    let (_, plan) = tausch_sichtbar(&state, id, ich).await?;
    let jetzt = Utc::now();
    let mut tx = state.pool.begin().await?;
    sqlx::query("select 1 from dienstplaene where id = $1 for update")
        .bind(plan.id)
        .execute(&mut *tx)
        .await?;
    let t: TauschDto = sqlx::query_as(
        "select id, dienstplan_id, dienst_id, dienst_beginn, von, an, gegen_dienst_id, gegen_beginn,
                status, angenommen_von, created_at, entschieden_at
           from dienst_tausche where id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if t.status != "offen" {
        return Err(AppError::conflict("Dieser Tausch ist schon entschieden."));
    }
    if t.von == ich {
        return Err(AppError::bad_request(
            "Dein eigenes Angebot nimmst du nicht an.",
        ));
    }
    if t.an.is_some_and(|an| an != ich) {
        return Err(AppError::forbidden("Diese Anfrage ging an jemand anderen."));
    }
    let im_plan: bool = sqlx::query_scalar(
        "select exists (select 1 from dienstplan_personen where dienstplan_id = $1 and user_id = $2)",
    )
    .bind(plan.id)
    .bind(ich)
    .fetch_one(&mut *tx)
    .await?;
    if !im_plan {
        return Err(AppError::forbidden(
            "Übernehmen kann nur, wer im Plan steht.",
        ));
    }
    let Some(dienst_id) = t.dienst_id.filter(|_| t.dienst_beginn > jetzt) else {
        return Err(AppError::conflict("Der Dienst hat schon begonnen."));
    };
    let personen: Vec<Uuid> =
        sqlx::query_scalar("select user_id from dienst_personen where dienst_id = $1")
            .bind(dienst_id)
            .fetch_all(&mut *tx)
            .await?;
    if !personen.contains(&t.von) {
        return Err(AppError::conflict("Der Dienst ist schon anders besetzt."));
    }
    if personen.contains(&ich) {
        return Err(AppError::bad_request("Du bist an dem Tag schon dran."));
    }
    // Von `von` zu mir; bei einem echten Tausch zugleich umgekehrt.
    async fn umsetzen(
        tx: &mut sqlx::PgConnection,
        dienst: Uuid,
        weg: Uuid,
        hin: Uuid,
    ) -> AppResult<()> {
        sqlx::query(
            "update dienst_personen set user_id = $3 where dienst_id = $1 and user_id = $2",
        )
        .bind(dienst)
        .bind(weg)
        .bind(hin)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "update dienste set getauscht = true,
                    erinnert_at = case when beginn > now() then null else erinnert_at end
              where id = $1",
        )
        .bind(dienst)
        .execute(&mut *tx)
        .await?;
        Ok(())
    }
    if let Some(gegen) = t.gegen_dienst_id {
        let gegen_personen: Vec<Uuid> =
            sqlx::query_scalar("select user_id from dienst_personen where dienst_id = $1")
                .bind(gegen)
                .fetch_all(&mut *tx)
                .await?;
        if !gegen_personen.contains(&ich) || gegen_personen.contains(&t.von) {
            return Err(AppError::conflict(
                "Der Gegendienst ist schon anders besetzt.",
            ));
        }
        umsetzen(&mut tx, gegen, ich, t.von).await?;
    } else if t.gegen_beginn.is_some() {
        return Err(AppError::conflict("Der Gegendienst gibt es nicht mehr."));
    }
    umsetzen(&mut tx, dienst_id, t.von, ich).await?;
    sqlx::query(
        "update dienst_tausche set status = 'angenommen', angenommen_von = $2, entschieden_at = $3
          where id = $1",
    )
    .bind(id)
    .bind(ich)
    .bind(jetzt)
    .execute(&mut *tx)
    .await?;
    // Andere offene Angebote für denselben Dienst von derselben Person sind
    // damit gegenstandslos.
    sqlx::query(
        "update dienst_tausche set status = 'verfallen', entschieden_at = $3
          where status = 'offen' and id <> $1 and (dienst_id = $2 or gegen_dienst_id = $2)
            and von = $4",
    )
    .bind(id)
    .bind(dienst_id)
    .bind(jetzt)
    .bind(t.von)
    .execute(&mut *tx)
    .await?;
    dienst::planen(&mut tx, plan.id, jetzt, false).await?;
    tx.commit().await?;

    let wer = dienst::namen(&state.pool, &[ich]).await;
    let text = format!(
        "{wer} übernimmt deinen {} am {}",
        plan.name,
        zeit_text(t.dienst_beginn, &plan.zeitzone)
    );
    dienst::mitteilen(
        &state,
        plan.conversation_id,
        &[t.von],
        format!("tausch:{id}"),
        &text,
        "Dein Diensttausch wurde angenommen",
    )
    .await;
    dienst::melden(&state, plan.conversation_id, plan.id, false).await;
    Ok(Json(antwort(&state, plan.id, ich).await?))
}

async fn entscheiden(
    state: &AppState,
    id: Uuid,
    ich: Uuid,
    status: &str,
) -> AppResult<Json<DienstplanDto>> {
    let (t, plan) = tausch_sichtbar(state, id, ich).await?;
    let erlaubt = match status {
        "abgelehnt" => t.an == Some(ich),
        _ => t.von == ich,
    };
    if !erlaubt {
        return Err(AppError::forbidden(if status == "abgelehnt" {
            "Ablehnen kann nur, wer gefragt wurde."
        } else {
            "Zurückziehen kann nur, wer angeboten hat."
        }));
    }
    let n = sqlx::query(
        "update dienst_tausche set status = $2, entschieden_at = now() where id = $1 and status = 'offen'",
    )
    .bind(id)
    .bind(status)
    .execute(&state.pool)
    .await?
    .rows_affected();
    if n == 0 {
        return Err(AppError::conflict("Dieser Tausch ist schon entschieden."));
    }
    if status == "abgelehnt" {
        let wer = dienst::namen(&state.pool, &[ich]).await;
        let text = format!(
            "{wer} kann deinen {} am {} nicht übernehmen",
            plan.name,
            zeit_text(t.dienst_beginn, &plan.zeitzone)
        );
        dienst::mitteilen(
            state,
            plan.conversation_id,
            &[t.von],
            format!("tausch:{id}"),
            &text,
            "Diensttausch abgelehnt",
        )
        .await;
    }
    dienst::melden(state, plan.conversation_id, plan.id, false).await;
    Ok(Json(antwort(state, plan.id, ich).await?))
}

async fn ablehnen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<DienstplanDto>> {
    entscheiden(&state, id, user.id(), "abgelehnt").await
}

async fn zurueckziehen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<DienstplanDto>> {
    entscheiden(&state, id, user.id(), "zurueckgezogen").await
}
