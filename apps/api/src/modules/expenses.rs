//! Ausgaben, Anteile und Zahlungswege.
//!
//! Zwei Dinge, die hier bewusst entschieden sind:
//!
//! Erstens rechnet alles in **Cent**. Fließkomma wäre bei Geld die falsche
//! Zahlenart.
//!
//! Zweitens lässt sich eine Ausgabe nur vor jemandem verbergen, der **keinen
//! Anteil** daran hat. Sonst schuldete er Geld, das in seinem eigenen Saldo
//! nicht auftaucht – der Saldo wäre still falsch statt sichtbar unvollständig.
//! Für das Geschenk vor dem Beschenkten reicht die Regel: Wer beschenkt wird,
//! zahlt nicht mit.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::db::{ExpenseRow, PaymentProfileRow};
use crate::dto::{BalanceDto, ExpenseDto, ListResult, PaymentProfileDto};
use crate::error::{AppError, AppResult};
use crate::modules::double_option;
use crate::services::calendar::require_event;
use crate::services::conversations::assert_membership;
use crate::services::events::assert_attendee;
use crate::services::expenses::{
    balances, may_edit, paypal_me_url, push_zu_ausgabe, readable_expense, require_expense,
    split_evenly, to_expense_dto, unpassende_personen, Anlass, PERSONEN_MAX, VISIBILITIES,
};
use crate::state::AppState;
use crate::validate::{clean, Validator};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/expenses", get(list).post(create))
        .route("/expenses/{id}", get(by_id).patch(update).delete(remove))
        .route("/expenses/{id}/settle", post(settle))
        .route("/expenses/settle-up", post(settle_up))
        .route("/expenses/balances", get(balance_list))
        .route(
            "/expenses/payment-profile",
            get(my_profile).put(save_profile),
        )
        .route("/expenses/payment-profile/{user_id}", get(profile_of))
        .route("/expenses/{id}/hidden/{user_id}", post(hide).delete(unhide))
}

const TITLE_MAX: usize = 160;
const NOTE_MAX: usize = 2000;
/**
 * Der grösste Betrag in Cent: zehn Milliarden Euro.
 *
 * Kein echter Betrag kommt dem nahe, aber ohne Grenze stand hier `i64` offen.
 * Feste Anteile wie `i64::MAX` liefen beim Zusammenzählen über und gingen als
 * „passend“ durch; danach rechnete jede Saldo-Übersicht der Betroffenen mit
 * übergelaufenen Zahlen. Und JavaScript zählt nur bis 2^53 genau.
 */
const BETRAG_MAX: i64 = 1_000_000_000_000;

/* ---------- Auflisten ---------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListQuery {
    conversation_id: Option<Uuid>,
    event_id: Option<Uuid>,
    /// Auch die schon abgerechneten mitliefern.
    #[serde(default)]
    include_settled: bool,
}

async fn list(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<ListQuery>,
) -> AppResult<Json<ListResult<ExpenseDto>>> {
    if let Some(conversation_id) = query.conversation_id {
        assert_membership(&state.pool, conversation_id, user.id()).await?;
    }
    if let Some(event_id) = query.event_id {
        let event = require_event(&state, event_id).await?;
        assert_attendee(&state.pool, &event, user.id()).await?;
    }

    let rows = sqlx::query_as::<_, ExpenseRow>(
        "select * from expenses
          where deleted_at is null
            and ($1::uuid is null or conversation_id = $1)
            and ($2::uuid is null or event_id = $2)
            and ($3 or settled_at is null)
            -- Grob vorsortiert: Ohne Filter kamen hier sonst ALLE Ausgaben
            -- des Systems in den Speicher, je mit eigenen Abfragen. Das ist
            -- bewusst eine Obermenge (jeder Weg, auf dem `may_see` ja sagen
            -- kann) – entschieden wird weiter unten, an einer Stelle.
            and (
              created_by = $4 or paid_by = $4
              or exists (select 1 from expense_shares s
                          where s.expense_id = expenses.id and s.user_id = $4)
              or exists (select 1 from expense_viewers v
                          where v.expense_id = expenses.id and v.user_id = $4)
              or exists (select 1 from conversation_members m
                          where m.conversation_id = expenses.conversation_id
                            and m.user_id = $4)
            )
          order by spent_at desc",
    )
    .bind(query.conversation_id)
    .bind(query.event_id)
    .bind(query.include_settled)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;

    // Die Sichtbarkeit entscheidet je Ausgabe – mit derselben Regel wie
    // `may_see`, nur mit gebündelt geladenen Fakten statt einer Handvoll
    // Abfragen je Ausgabe.
    let items = crate::services::expenses::sichtbare_dtos(&state.pool, rows, user.id()).await?;
    Ok(Json(ListResult::new(items)))
}

async fn by_id(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<ExpenseDto>> {
    let expense = readable_expense(&state.pool, id, user.id()).await?;
    Ok(Json(to_expense_dto(&state.pool, expense, user.id()).await?))
}

/* ---------- Anlegen ---------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShareInput {
    user_id: Uuid,
    /// Fester Anteil in Cent. Ohne Angabe wird gleichmäßig geteilt.
    amount_cents: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateInput {
    conversation_id: Option<Uuid>,
    event_id: Option<Uuid>,
    title: String,
    note: Option<String>,
    amount_cents: i64,
    #[serde(default = "default_currency")]
    currency: String,
    /// Wer ausgelegt hat. Ohne Angabe: ich.
    paid_by: Option<Uuid>,
    spent_at: Option<DateTime<Utc>>,
    /// Unter wem geteilt wird.
    shares: Vec<ShareInput>,
    #[serde(default = "default_visibility")]
    visibility: String,
    #[serde(default)]
    viewer_ids: Vec<Uuid>,
    /// Wem sie verborgen bleiben soll – etwa dem Beschenkten.
    #[serde(default)]
    hidden_from_ids: Vec<Uuid>,
}

fn default_currency() -> String {
    "EUR".to_string()
}

fn default_visibility() -> String {
    "participants".to_string()
}

async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<CreateInput>,
) -> AppResult<(StatusCode, Json<ExpenseDto>)> {
    let title = input.title.trim().to_string();
    Validator::new()
        .length("title", &title, 1, TITLE_MAX)
        .one_of("visibility", &input.visibility, VISIBILITIES)
        .require("amountCents", input.amount_cents > 0, "Betrag fehlt")
        .require(
            "amountCents",
            input.amount_cents <= BETRAG_MAX,
            "Betrag ist zu gross",
        )
        .require("shares", !input.shares.is_empty(), "mindestens eine Person")
        .require(
            "currency",
            input.currency.len() == 3 && input.currency.chars().all(|c| c.is_ascii_alphabetic()),
            "Währung als drei Buchstaben, z. B. EUR",
        )
        .finish()?;
    if let Some(note) = input.note.as_deref() {
        Validator::new()
            .length("note", note, 0, NOTE_MAX)
            .finish()?;
    }

    if let Some(conversation_id) = input.conversation_id {
        assert_membership(&state.pool, conversation_id, user.id()).await?;
    }
    if let Some(event_id) = input.event_id {
        let event = require_event(&state, event_id).await?;
        assert_attendee(&state.pool, &event, user.id()).await?;
    }

    // Jede Liste in Grenzen; Anteile dürfen niemanden doppelt nennen (zwei
    // Zeilen für dieselbe Person verstießen gegen den Schlüssel der Tabelle,
    // und welcher Betrag gilt, wäre ohnehin offen). Bei Zuschauern und
    // Ausgenommenen ist doppelt nur überflüssig – dort wird still entdoppelt.
    let mut viewer_ids = input.viewer_ids.clone();
    viewer_ids.sort();
    viewer_ids.dedup();
    let mut hidden_from_ids = input.hidden_from_ids.clone();
    hidden_from_ids.sort();
    hidden_from_ids.dedup();
    let beteiligte: Vec<Uuid> = input.shares.iter().map(|share| share.user_id).collect();
    let mut einmalig = beteiligte.clone();
    einmalig.sort();
    einmalig.dedup();
    Validator::new()
        .require(
            "shares",
            beteiligte.len() <= PERSONEN_MAX,
            "zu viele Personen",
        )
        .require(
            "shares",
            einmalig.len() == beteiligte.len(),
            "jede Person nur einmal",
        )
        .require(
            "viewerIds",
            viewer_ids.len() <= PERSONEN_MAX,
            "zu viele Personen",
        )
        .require(
            "hiddenFromIds",
            hidden_from_ids.len() <= PERSONEN_MAX,
            "zu viele Personen",
        )
        .finish()?;

    let anteile = verteile(input.amount_cents, &input.shares)?;

    // Verbergen geht nur vor jemandem, der nicht mitzahlt.
    for hidden in &hidden_from_ids {
        if beteiligte.contains(hidden) {
            return Err(AppError::bad_request(
                "Eine Ausgabe lässt sich nur vor jemandem verbergen, der keinen Anteil daran hat – sonst stimmte sein Saldo nicht mehr",
            ));
        }
    }

    // Nur Personen aus dem Zusammenhang der Ausgabe – siehe
    // `unpassende_personen`. Auch wer auslegt: Sonst ließe sich einem
    // Fremden eine Forderung zuschreiben, die in seinem Saldo auftaucht.
    let paid_by = input.paid_by.unwrap_or_else(|| user.id());
    let mut genannt: Vec<Uuid> = beteiligte.clone();
    genannt.push(paid_by);
    genannt.extend(&viewer_ids);
    genannt.extend(&hidden_from_ids);
    genannt.sort();
    genannt.dedup();
    let unpassend = unpassende_personen(
        &state.pool,
        user.id(),
        input.conversation_id,
        input.event_id,
        &genannt,
    )
    .await?;
    if !unpassend.is_empty() {
        return Err(AppError::bad_request(
            "Eine Ausgabe kann nur Personen nennen, die zum Chat oder Termin gehören – ohne beides nur Leute, mit denen du einen Chat teilst",
        ));
    }

    let id = Uuid::now_v7();
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "insert into expenses
           (id, conversation_id, event_id, created_by, title, note, amount_cents, currency,
            paid_by, spent_at, visibility)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10, now()), $11)",
    )
    .bind(id)
    .bind(input.conversation_id)
    .bind(input.event_id)
    .bind(user.id())
    .bind(&title)
    .bind(clean(input.note))
    .bind(input.amount_cents)
    .bind(input.currency.to_uppercase())
    .bind(paid_by)
    .bind(input.spent_at)
    .bind(&input.visibility)
    .execute(&mut *tx)
    .await?;

    for (share, betrag) in input.shares.iter().zip(anteile) {
        sqlx::query(
            "insert into expense_shares (expense_id, user_id, amount_cents) values ($1, $2, $3)",
        )
        .bind(id)
        .bind(share.user_id)
        .bind(betrag)
        .execute(&mut *tx)
        .await?;
    }
    for viewer in &viewer_ids {
        sqlx::query("insert into expense_viewers (expense_id, user_id) values ($1, $2)")
            .bind(id)
            .bind(viewer)
            .execute(&mut *tx)
            .await?;
    }
    for hidden in &hidden_from_ids {
        sqlx::query("insert into expense_hidden_from (expense_id, user_id) values ($1, $2)")
            .bind(id)
            .bind(hidden)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;

    let expense = require_expense(&state.pool, id).await?;
    crate::services::expenses::melde_ausgabe(&state, &expense).await;
    push_zu_ausgabe(&state, &expense, user.id(), Anlass::Neu).await;
    Ok((
        StatusCode::CREATED,
        Json(to_expense_dto(&state.pool, expense, user.id()).await?),
    ))
}

/// Verteilt den Betrag auf die Anteile.
///
/// Wer einen festen Betrag angibt, bekommt genau den. Der Rest wird unter den
/// Übrigen gleichmäßig aufgeteilt – restlos, bis auf den letzten Cent.
fn verteile(amount_cents: i64, shares: &[ShareInput]) -> AppResult<Vec<i64>> {
    // Jeder feste Anteil einzeln in Grenzen, dann geprüft summiert: Mit
    // `sum()` ergaben zwei Anteile von `i64::MAX` und einer von 3 nach dem
    // Überlauf genau 1 – und passten damit zu einem Betrag von einem Cent.
    if shares
        .iter()
        .filter_map(|share| share.amount_cents)
        .any(|betrag| !(0..=amount_cents).contains(&betrag))
    {
        return Err(AppError::bad_request(
            "Ein Anteil muss zwischen null und dem Betrag liegen",
        ));
    }
    let feste: i64 = shares
        .iter()
        .filter_map(|share| share.amount_cents)
        .try_fold(0i64, i64::checked_add)
        .ok_or_else(|| {
            AppError::bad_request("Die festen Anteile sind zusammen größer als der Betrag")
        })?;
    if feste > amount_cents {
        return Err(AppError::bad_request(
            "Die festen Anteile sind zusammen größer als der Betrag",
        ));
    }
    let offene = shares
        .iter()
        .filter(|share| share.amount_cents.is_none())
        .count();
    if offene == 0 && feste != amount_cents {
        return Err(AppError::bad_request(format!(
            "Die Anteile ergeben {} statt {}",
            feste, amount_cents
        )));
    }

    let mut rest = split_evenly(amount_cents - feste, offene).into_iter();
    shares
        .iter()
        .map(|share| match share.amount_cents {
            Some(betrag) if betrag < 0 => {
                Err(AppError::bad_request("Ein Anteil kann nicht negativ sein"))
            }
            Some(betrag) => Ok(betrag),
            None => Ok(rest.next().unwrap_or(0)),
        })
        .collect()
}

/* ---------- Ändern ---------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInput {
    title: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    note: Option<Option<String>>,
    spent_at: Option<DateTime<Utc>>,
    visibility: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    event_id: Option<Option<Uuid>>,
}

async fn update(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<UpdateInput>,
) -> AppResult<Json<ExpenseDto>> {
    let expense = readable_expense(&state.pool, id, user.id()).await?;
    if !may_edit(&expense, user.id()) {
        return Err(AppError::forbidden(
            "Ändern darf nur, wer die Ausgabe eingetragen hat",
        ));
    }
    if let Some(title) = input.title.as_deref() {
        Validator::new()
            .length("title", title.trim(), 1, TITLE_MAX)
            .finish()?;
    }
    if let Some(visibility) = input.visibility.as_deref() {
        Validator::new()
            .one_of("visibility", visibility, VISIBILITIES)
            .finish()?;
    }
    if let Some(Some(event_id)) = input.event_id {
        let event = require_event(&state, event_id).await?;
        assert_attendee(&state.pool, &event, user.id()).await?;
    }

    sqlx::query(
        "update expenses set
           title      = coalesce($2, title),
           note       = case when $3 then $4 else note end,
           spent_at   = coalesce($5, spent_at),
           visibility = coalesce($6, visibility),
           event_id   = case when $7 then $8 else event_id end,
           updated_at = now()
         where id = $1 and deleted_at is null",
    )
    .bind(id)
    .bind(input.title.map(|value| value.trim().to_string()))
    .bind(input.note.is_some())
    .bind(input.note.flatten())
    .bind(input.spent_at)
    .bind(input.visibility)
    .bind(input.event_id.is_some())
    .bind(input.event_id.flatten())
    .execute(&state.pool)
    .await?;

    let expense = require_expense(&state.pool, id).await?;
    // Allen Beteiligten Bescheid sagen – jedem seine eigene Fassung.
    crate::services::expenses::melde_ausgabe(&state, &expense).await;
    Ok(Json(to_expense_dto(&state.pool, expense, user.id()).await?))
}

async fn remove(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let expense = readable_expense(&state.pool, id, user.id()).await?;
    if !may_edit(&expense, user.id()) {
        return Err(AppError::forbidden(
            "Löschen darf nur, wer die Ausgabe eingetragen hat",
        ));
    }
    sqlx::query("update expenses set deleted_at = now(), updated_at = now() where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    // Vor dem Loeschen gelesen, deshalb sind die Empfaenger noch bekannt.
    crate::services::expenses::melde_ausgabe_geloescht(&state, &expense).await;
    push_zu_ausgabe(&state, &expense, user.id(), Anlass::Geloescht).await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettleInput {
    /// Wessen Anteil beglichen ist. Ohne Angabe: der eigene.
    user_id: Option<Uuid>,
    #[serde(default = "default_true")]
    settled: bool,
}

fn default_true() -> bool {
    true
}

/// Markiert einen Anteil als beglichen.
///
/// Den eigenen darf jeder abhaken; fremde nur, wer die Ausgabe eingetragen
/// hat oder ausgelegt hat – das Geld ist ja bei ihm angekommen.
/// Einen einzelnen Anteil markieren – oder die Markierung zurücknehmen.
///
/// Die eigentliche Feinheit steckt in der Frage, ob dies die ERSTE Äußerung zu
/// dem Anteil ist oder die Gegenzeichnung der anderen Seite. Beides in dasselbe
/// Feld zu schreiben hieße, die erste Meldung zu löschen – und damit den
/// Normalfall unsichtbar zu machen: Einer überweist und meldet es, der andere
/// sieht das Geld und bestätigt.
async fn abhaken(
    conn: &mut sqlx::PgConnection,
    expense_id: Uuid,
    ziel: Uuid,
    wer: Uuid,
    gesetzt: bool,
) -> AppResult<()> {
    sqlx::query(
        "update expense_shares
            set settled_at = case
                  when not $4 then null
                  when settled_at is null then now()
                  else settled_at
                end,
                settled_by = case
                  when not $4 then null
                  when settled_at is null then $3::uuid
                  else settled_by
                end,
                confirmed_at = case
                  when not $4 then null
                  when settled_at is not null and settled_by is distinct from $3::uuid
                    then coalesce(confirmed_at, now())
                  else confirmed_at
                end,
                confirmed_by = case
                  when not $4 then null
                  when settled_at is not null and settled_by is distinct from $3::uuid
                    then coalesce(confirmed_by, $3::uuid)
                  else confirmed_by
                end
          where expense_id = $1 and user_id = $2",
    )
    .bind(expense_id)
    .bind(ziel)
    .bind(wer)
    .bind(gesetzt)
    .execute(conn)
    .await?;
    Ok(())
}

async fn settle(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<SettleInput>,
) -> AppResult<Json<ExpenseDto>> {
    let expense = readable_expense(&state.pool, id, user.id()).await?;
    let ziel = input.user_id.unwrap_or_else(|| user.id());
    if ziel != user.id() && !may_edit(&expense, user.id()) && expense.paid_by != Some(user.id()) {
        return Err(AppError::forbidden(
            "Fremde Anteile darf nur abhaken, wer ausgelegt oder eingetragen hat",
        ));
    }

    // Anteil und Stand der Ausgabe zusammen – wie bei `settle_up`.
    let mut tx = state.pool.begin().await?;
    // Der Stand davor entscheidet, ob dies die erste Meldung, die Gegen-
    // zeichnung oder nur ein zweiter Tipp ist (dann keine Mitteilung).
    let vorher: Option<(bool, bool, Option<Uuid>)> = sqlx::query_as(
        "select settled_at is not null, confirmed_at is not null, settled_by
           from expense_shares where expense_id = $1 and user_id = $2 for update",
    )
    .bind(id)
    .bind(ziel)
    .fetch_optional(&mut *tx)
    .await?;
    abhaken(&mut tx, id, ziel, user.id(), input.settled).await?;

    // Ist alles abgehakt, gilt die ganze Ausgabe als erledigt.
    sqlx::query(
        "update expenses set
           settled_at = case
             when exists (
               select 1 from expense_shares
                where expense_id = $1 and settled_at is null and user_id <> coalesce(paid_by, user_id)
             ) then null
             else coalesce(settled_at, now())
           end,
           updated_at = now()
         where id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let expense = require_expense(&state.pool, id).await?;
    // Allen Beteiligten Bescheid sagen – jedem seine eigene Fassung.
    crate::services::expenses::melde_ausgabe(&state, &expense).await;
    let anlass = match vorher {
        Some((false, _, _)) if input.settled => Some(Anlass::Bezahlt(ziel)),
        Some((true, false, von)) if input.settled && von != Some(user.id()) => {
            Some(Anlass::Bestaetigt(ziel))
        }
        _ => None,
    };
    if let Some(anlass) = anlass {
        push_zu_ausgabe(&state, &expense, user.id(), anlass).await;
    }
    Ok(Json(to_expense_dto(&state.pool, expense, user.id()).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettleUpInput {
    /// Mit wem abgerechnet wird.
    user_id: Uuid,
    /// `false` macht den Haken wieder weg – falls jemand zu früh geklickt hat.
    #[serde(default = "wahr")]
    settled: bool,
    /// Nur Ausgaben in dieser Währung. Ohne Angabe alle – wie bisher. Die
    /// Übersicht zeigt je Währung einen eigenen Saldo; wer den Euro-Betrag
    /// überweist, hat damit die Dollar-Schulden nicht beglichen.
    #[serde(default)]
    currency: Option<String>,
}

fn wahr() -> bool {
    true
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SettleUpResult {
    /// Wie viele Anteile angefasst wurden.
    count: i64,
    /// Was dabei zusammenkam – in Cent. Nur bei genau einer Währung, sonst 0:
    /// über Währungen hinweg gibt es keine Summe.
    amount_cents: i64,
    /// Die Währung dazu – `null`, wenn nichts oder mehrere angefasst wurden.
    currency: Option<String>,
    /// Die Summen je Währung, immer vollständig.
    amounts: Vec<BetragDto>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BetragDto {
    currency: String,
    amount_cents: i64,
}

/// Alles begleichen, was zwischen mir und einer Person offen ist.
///
/// Bisher ging Abhaken nur je Ausgabe. Bei fünf gemeinsamen Abenden waren das
/// fünf Klicks an fünf Karten – während die Übersicht nur eine einzige Summe
/// zeigt. Wer diese Summe überweist, will einmal bestätigen, nicht fünfmal.
///
/// Es werden **beide Richtungen** abgehakt, und das ist Absicht: „Abrechnen“
/// heißt, dass zwischen uns nichts mehr offen ist. Wenn ich 20 schulde und mir
/// 5 zustehen, überweise ich 15 – danach ist beides erledigt, nicht nur eine
/// Hälfte. Genau diese Zahl steht auch in der Übersicht.
///
/// Erlaubt ist das, weil jeder Anteil ohnehin von einem der beiden abgehakt
/// werden dürfte: der eigene immer, der fremde auf einer Ausgabe, die man
/// selbst ausgelegt hat.
async fn settle_up(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<SettleUpInput>,
) -> AppResult<Json<SettleUpResult>> {
    if input.user_id == user.id() {
        return Err(AppError::bad_request(
            "Mit sich selbst rechnet man nicht ab",
        ));
    }

    // Nur Anteile, die ich auch einzeln abhaken dürfte – dieselbe Regel wie in
    // `settle`, nur als Mengenoperation.
    // Anteile und der Stand der Ausgaben in EINER Transaktion: Vorher waren
    // die Anteile schon abgehakt, während die Ausgaben noch als offen galten –
    // ein Abbruch dazwischen liess Ausgaben „offen“ stehen, an denen nichts
    // mehr offen war (und die keine spätere Abrechnung mehr anfasste).
    let currency = match input.currency.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(code) if code.len() == 3 && code.chars().all(|c| c.is_ascii_alphabetic()) => {
            Some(code.to_ascii_uppercase())
        }
        Some(_) => {
            return Err(AppError::validation(vec![(
                "currency",
                "Währung als drei Buchstaben, z. B. EUR".to_string(),
            )]))
        }
    };
    let mut tx = state.pool.begin().await?;
    let rows = sqlx::query_as::<_, (Uuid, i64, String)>(
        // Dieselbe Regel wie in `abhaken`, nur als Mengenoperation: Hat die
        // ANDERE Seite bereits markiert, ist dies die Gegenzeichnung – sonst
        // die erste Meldung.
        "update expense_shares s
            set settled_at = case
                  when not $3 then null
                  when s.settled_at is null then now()
                  else s.settled_at
                end,
                settled_by = case
                  when not $3 then null
                  when s.settled_at is null then $1::uuid
                  else s.settled_by
                end,
                confirmed_at = case
                  when not $3 then null
                  when s.settled_at is not null and s.settled_by is distinct from $1::uuid
                    then coalesce(s.confirmed_at, now())
                  else s.confirmed_at
                end,
                confirmed_by = case
                  when not $3 then null
                  when s.settled_at is not null and s.settled_by is distinct from $1::uuid
                    then coalesce(s.confirmed_by, $1::uuid)
                  else s.confirmed_by
                end
           from expenses e
          where s.expense_id = e.id
            -- Gelöschte nicht: Sie zählen in keinem Saldo, und ihr Betrag
            -- stand sonst in der Summe, die diese Antwort meldet.
            and e.deleted_at is null
            and (
              -- Ich schulde: mein Anteil auf einer Ausgabe, die der andere
              -- ausgelegt hat.
              (s.user_id = $1 and e.paid_by = $2)
              -- Der andere schuldet mir: sein Anteil auf meiner Ausgabe.
              or (s.user_id = $2 and e.paid_by = $1)
            )
            and s.user_id <> coalesce(e.paid_by, s.user_id)
            and (s.settled_at is null) = $3
            and ($4::text is null or e.currency = $4)
          returning s.expense_id, s.amount_cents, e.currency",
    )
    .bind(user.id())
    .bind(input.user_id)
    .bind(input.settled)
    .bind(currency.as_deref())
    .fetch_all(&mut *tx)
    .await?;

    let betroffene: Vec<Uuid> = {
        let mut ids: Vec<Uuid> = rows.iter().map(|(expense_id, _, _)| *expense_id).collect();
        ids.sort();
        ids.dedup();
        ids
    };

    // Ausgaben, an denen nichts mehr offen ist, gelten als erledigt.
    for expense_id in &betroffene {
        sqlx::query(
            "update expenses set
               settled_at = case
                 when exists (
                   select 1 from expense_shares
                    where expense_id = $1 and settled_at is null
                      and user_id <> coalesce(paid_by, user_id)
                 ) then null
                 else coalesce(settled_at, now())
               end,
               updated_at = now()
             where id = $1",
        )
        .bind(expense_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    let summen = crate::services::expenses::summen_je_waehrung(
        rows.iter().map(|(_, cents, code)| (code.as_str(), *cents)),
    );

    if !betroffene.is_empty() {
        crate::services::expenses::melde_abrechnung(
            &state,
            user.id(),
            input.user_id,
            &summen,
            input.settled,
        )
        .await;
    }

    // Jede angefasste Ausgabe einzeln melden – der Zustand haengt am
    // Betrachter, eine Sammelmeldung koennte ihn nicht tragen.
    for expense_id in &betroffene {
        if let Ok(expense) = require_expense(&state.pool, *expense_id).await {
            crate::services::expenses::melde_ausgabe(&state, &expense).await;
        }
    }

    let (amount_cents, currency) = match summen.as_slice() {
        [(code, cents)] => (*cents, Some(code.clone())),
        _ => (0, None),
    };
    Ok(Json(SettleUpResult {
        count: rows.len() as i64,
        amount_cents,
        currency,
        amounts: summen
            .into_iter()
            .map(|(currency, amount_cents)| BetragDto {
                currency,
                amount_cents,
            })
            .collect(),
    }))
}

/* ---------- Wer schuldet wem ---------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BalanceQuery {
    conversation_id: Option<Uuid>,
}

async fn balance_list(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<BalanceQuery>,
) -> AppResult<Json<ListResult<BalanceDto>>> {
    if let Some(conversation_id) = query.conversation_id {
        assert_membership(&state.pool, conversation_id, user.id()).await?;
    }
    Ok(Json(ListResult::new(
        balances(&state.pool, user.id(), query.conversation_id).await?,
    )))
}

/* ---------- Verbergen ---------- */

async fn hide(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, user_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<ExpenseDto>> {
    let expense = readable_expense(&state.pool, id, user.id()).await?;
    if !may_edit(&expense, user.id()) {
        return Err(AppError::forbidden(
            "Das darf nur, wer die Ausgabe eingetragen hat",
        ));
    }
    let hat_anteil: bool = sqlx::query_scalar(
        "select exists (select 1 from expense_shares where expense_id = $1 and user_id = $2)",
    )
    .bind(id)
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;
    if hat_anteil {
        return Err(AppError::bad_request(
            "Wer einen Anteil trägt, kann die Ausgabe nicht verborgen bekommen – sein Saldo stimmte sonst nicht",
        ));
    }
    // Dieselbe Regel wie beim Anlegen (`unpassende_personen`): nur Personen
    // aus dem Zusammenhang der Ausgabe. Hier stand jede Kennung offen – eine
    // Zeile je fremdem Konto, und jeder davon bekam ein Ereignis zur Ausgabe.
    let unpassend = crate::services::expenses::unpassende_personen(
        &state.pool,
        user.id(),
        expense.conversation_id,
        expense.event_id,
        &[user_id],
    )
    .await?;
    if !unpassend.is_empty() {
        return Err(AppError::bad_request(
            "Verbergen lässt sich eine Ausgabe nur vor Personen, die zum Chat oder Termin gehören – ohne beides nur vor Leuten, mit denen du einen Chat teilst",
        ));
    }

    sqlx::query(
        "insert into expense_hidden_from (expense_id, user_id) values ($1, $2)
         on conflict do nothing",
    )
    .bind(id)
    .bind(user_id)
    .execute(&state.pool)
    .await?;

    let expense = require_expense(&state.pool, id).await?;
    // Allen Beteiligten Bescheid sagen – jedem seine eigene Fassung.
    crate::services::expenses::melde_ausgabe(&state, &expense).await;
    Ok(Json(to_expense_dto(&state.pool, expense, user.id()).await?))
}

/// Gibt eine verborgene Ausgabe wieder frei – nach dem Geburtstag.
async fn unhide(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, user_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<ExpenseDto>> {
    let expense = readable_expense(&state.pool, id, user.id()).await?;
    if !may_edit(&expense, user.id()) {
        return Err(AppError::forbidden(
            "Das darf nur, wer die Ausgabe eingetragen hat",
        ));
    }
    sqlx::query("delete from expense_hidden_from where expense_id = $1 and user_id = $2")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await?;

    let expense = require_expense(&state.pool, id).await?;
    // Allen Beteiligten Bescheid sagen – jedem seine eigene Fassung.
    crate::services::expenses::melde_ausgabe(&state, &expense).await;
    Ok(Json(to_expense_dto(&state.pool, expense, user.id()).await?))
}

/* ---------- Zahlungswege ---------- */

fn to_profile_dto(row: PaymentProfileRow) -> PaymentProfileDto {
    PaymentProfileDto {
        user_id: row.user_id,
        paypal_me: row.paypal_me,
        iban: row.iban,
        bic: row.bic,
        account_holder: row.account_holder,
        note: row.note,
    }
}

async fn my_profile(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<PaymentProfileDto>> {
    let row =
        sqlx::query_as::<_, PaymentProfileRow>("select * from payment_profiles where user_id = $1")
            .bind(user.id())
            .fetch_optional(&state.pool)
            .await?;
    Ok(Json(row.map(to_profile_dto).unwrap_or(PaymentProfileDto {
        user_id: user.id(),
        paypal_me: None,
        iban: None,
        bic: None,
        account_holder: None,
        note: None,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProfileInput {
    paypal_me: Option<String>,
    iban: Option<String>,
    bic: Option<String>,
    account_holder: Option<String>,
    note: Option<String>,
}

async fn save_profile(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<ProfileInput>,
) -> AppResult<Json<PaymentProfileDto>> {
    // Den PayPal-Namen gleich hier prüfen, statt ihn erst beim Bezahlen
    // scheitern zu lassen: Wer ihn falsch einträgt, merkt es sonst nie.
    if let Some(name) = input
        .paypal_me
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        if paypal_me_url(name, 100, "EUR").is_none() {
            return Err(AppError::bad_request(
                "Der PayPal.Me-Name passt nicht. Erlaubt sind Buchstaben, Ziffern und Bindestriche – oder füge einfach deinen Link ein.",
            ));
        }
    }

    // Grenzen wie überall sonst: Die Angaben gehen an jeden mit gemeinsamem
    // Chat (`profile_of`), ohne Grenze trüge ein Feld Megabytes dorthin.
    let mut pruefer = Validator::new();
    for (feld, wert, max) in [
        ("paypalMe", &input.paypal_me, 200),
        ("iban", &input.iban, 64),
        ("bic", &input.bic, 32),
        ("accountHolder", &input.account_holder, TITLE_MAX),
        ("note", &input.note, NOTE_MAX),
    ] {
        pruefer.length(feld, wert.as_deref().unwrap_or_default().trim(), 0, max);
    }
    pruefer.finish()?;

    let row = sqlx::query_as::<_, PaymentProfileRow>(
        "insert into payment_profiles (user_id, paypal_me, iban, bic, account_holder, note)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (user_id) do update set
           paypal_me      = excluded.paypal_me,
           iban           = excluded.iban,
           bic            = excluded.bic,
           account_holder = excluded.account_holder,
           note           = excluded.note,
           updated_at     = now()
         returning *",
    )
    .bind(user.id())
    .bind(clean(input.paypal_me))
    .bind(clean(input.iban).map(|value| value.replace(' ', "").to_uppercase()))
    .bind(clean(input.bic).map(|value| value.to_uppercase()))
    .bind(clean(input.account_holder))
    .bind(clean(input.note))
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(to_profile_dto(row)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProfileQuery {
    /// Für den fertigen PayPal-Link mit Betrag.
    amount_cents: Option<i64>,
    currency: Option<String>,
}

/// Wie ich dieser Person Geld zurückgeben kann.
///
/// Nur einsehbar, wenn wir wenigstens einen Chat teilen – Bankdaten sind
/// nichts, was jeder abfragen können soll.
async fn profile_of(
    State(state): State<AppState>,
    user: AuthUser,
    Path(user_id): Path<Uuid>,
    Query(query): Query<ProfileQuery>,
) -> AppResult<Json<serde_json::Value>> {
    if user_id != user.id() {
        let gemeinsam: bool = sqlx::query_scalar(
            "select exists (
               select 1
                 from conversation_members a
                 join conversation_members b on a.conversation_id = b.conversation_id
                where a.user_id = $1 and b.user_id = $2
             )",
        )
        .bind(user.id())
        .bind(user_id)
        .fetch_one(&state.pool)
        .await?;
        if !gemeinsam {
            return Err(AppError::forbidden("Ihr habt keinen gemeinsamen Chat"));
        }
    }

    let row =
        sqlx::query_as::<_, PaymentProfileRow>("select * from payment_profiles where user_id = $1")
            .bind(user_id)
            .fetch_optional(&state.pool)
            .await?;
    let profile = row.map(to_profile_dto).unwrap_or(PaymentProfileDto {
        user_id,
        paypal_me: None,
        iban: None,
        bic: None,
        account_holder: None,
        note: None,
    });

    let paypal_url = profile.paypal_me.as_deref().and_then(|name| {
        paypal_me_url(
            name,
            query.amount_cents.unwrap_or(0).max(0),
            query.currency.as_deref().unwrap_or("EUR"),
        )
    });

    Ok(Json(json!({ "profile": profile, "paypalUrl": paypal_url })))
}
