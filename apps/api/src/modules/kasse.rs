//! Mitgliedsbeiträge und Kasse – die Endpunkte. Regeln und Rechnung stehen in
//! `services::kasse`; hier wird geprüft, wer was darf, und gespeichert.
//!
//! Jede Route beginnt mit [`kasse::zugang`]: Mitglied eines Gruppenchats,
//! sonst nichts. Was jemand über ANDERE sieht, entscheidet `sieht_alle` –
//! auch in der CSV und im Kassenbuch, nicht nur in der Oberfläche.

use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::db::AttachmentRow;
use crate::dto::AttachmentDto;
use crate::error::{AppError, AppResult};
use crate::modules::double_option;
use crate::services::aemter;
use crate::services::attachments::to_attachment_dto;
use crate::services::kasse::{
    self, csv_betrag, csv_feld, AusnahmeRow, Einstellungen, MitgliedKonto, Periode, RegelRow,
    ZahlungRow, ZeitraumSumme, Zugang, BETRAG_MAX, KATEGORIEN, METHODEN, NAME_MAX, NOTIZ_MAX,
};
use crate::state::AppState;
use crate::validate::{clean, Validator};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/kasse/{chat}", get(uebersicht))
        .route("/kasse/{chat}/einstellungen", put(einstellungen_speichern))
        .route(
            "/kasse/{chat}/kassenwarte/{user}",
            put(kassenwart_setzen).delete(kassenwart_entfernen),
        )
        .route("/kasse/{chat}/regeln", post(regel_anlegen))
        .route(
            "/kasse/{chat}/regeln/{id}",
            axum::routing::patch(regel_aendern).delete(regel_entfernen),
        )
        .route(
            "/kasse/{chat}/regeln/{id}/mitglieder/{user}",
            put(ausnahme_setzen).delete(ausnahme_entfernen),
        )
        .route(
            "/kasse/{chat}/zahlungen",
            get(zahlungen).post(zahlung_anlegen),
        )
        .route("/kasse/{chat}/zahlungen/{id}", delete(zahlung_entfernen))
        .route(
            "/kasse/{chat}/zahlungen/{id}/bestaetigen",
            post(zahlung_bestaetigen),
        )
        .route(
            "/kasse/{chat}/zahlungen/{id}/ablehnen",
            post(zahlung_ablehnen),
        )
        .route(
            "/kasse/{chat}/buchungen",
            get(buchungen).post(buchung_anlegen),
        )
        .route(
            "/kasse/{chat}/buchungen/{id}",
            axum::routing::patch(buchung_aendern).delete(buchung_entfernen),
        )
        .route("/kasse/{chat}/export", get(export))
}

fn nur_verwalten(z: &Zugang) -> AppResult<()> {
    if z.verwalten {
        Ok(())
    } else {
        Err(AppError::forbidden(
            "Das dürfen nur Kassenwarte und Admins des Chats",
        ))
    }
}

fn waehrung_ok(code: &str) -> bool {
    code.len() == 3 && code.chars().all(|c| c.is_ascii_alphabetic())
}

async fn ist_mitglied(state: &AppState, chat: Uuid, person: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from conversation_members
                         where conversation_id = $1 and user_id = $2)",
    )
    .bind(chat)
    .bind(person)
    .fetch_one(&state.pool)
    .await?)
}

/* ---------- Übersicht ------------------------------------------------------ */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RegelDto {
    id: Uuid,
    name: String,
    betrag_cents: i64,
    currency: String,
    periode: String,
    beginn: NaiveDate,
    ende: Option<NaiveDate>,
    faellig_tag: i16,
    /// Ausnahmen: wer verwaltet oder alle sieht, alle; sonst nur die eigene.
    mitglieder: Vec<AusnahmeRow>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UebersichtDto {
    conversation_id: Uuid,
    heute: NaiveDate,
    rechte: Zugang,
    einstellungen: Einstellungen,
    kassenwarte: Vec<Uuid>,
    regeln: Vec<RegelDto>,
    konten: Vec<MitgliedKonto>,
    summen: Vec<ZeitraumSumme>,
    /// Gemeldete Zahlungen, die auf Bestätigung warten (eigene bzw. alle).
    meldungen: Vec<ZahlungRow>,
}

async fn uebersicht(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
) -> AppResult<Json<UebersichtDto>> {
    let mut conn = state.pool.acquire().await?;
    let z = kasse::zugang(&mut conn, chat, user.id()).await?;
    let heute = kasse::heute(&mut conn).await?;
    let daten = kasse::laden(&mut conn, chat).await?;
    let nur = (!z.sieht_alle).then_some(user.id());
    let konten = daten.konten(heute, nur);
    let summen = if z.sieht_alle {
        kasse::summen(&daten, &konten)
    } else {
        Vec::new()
    };
    let kassenwarte = aemter::inhaber_mit_recht(&mut *conn, chat, aemter::Recht::Kasse).await?;
    let regeln = daten
        .regeln
        .iter()
        .map(|r| RegelDto {
            id: r.id,
            name: r.name.clone(),
            betrag_cents: r.betrag_cents,
            currency: r.currency.clone(),
            periode: r.periode.clone(),
            beginn: r.beginn,
            ende: r.ende,
            faellig_tag: r.faellig_tag,
            mitglieder: daten
                .ausnahmen
                .iter()
                .filter(|a| a.regel_id == r.id && (z.sieht_alle || a.user_id == user.id()))
                .cloned()
                .collect(),
        })
        .collect();
    let meldungen = daten
        .zahlungen
        .iter()
        .filter(|p| p.status == "gemeldet" && (z.verwalten || p.user_id == Some(user.id())))
        .cloned()
        .collect();
    Ok(Json(UebersichtDto {
        conversation_id: chat,
        heute,
        rechte: z,
        einstellungen: daten.einstellungen.clone(),
        kassenwarte,
        regeln,
        konten,
        summen,
        meldungen,
    }))
}

/* ---------- Einstellungen und Kassenwarte ---------------------------------- */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EinstellungenInput {
    mitglieder_sehen_status: bool,
    kassenbuch_fuer_mitglieder: bool,
    erinnern_tage: Option<i32>,
    #[serde(default)]
    erinnern_mail: bool,
    #[serde(default)]
    wochenbericht: bool,
}

async fn einstellungen_speichern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Json(input): Json<EinstellungenInput>,
) -> AppResult<Json<Einstellungen>> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    Validator::new()
        .require(
            "erinnernTage",
            input.erinnern_tage.is_none_or(|t| (0..=365).contains(&t)),
            "0 bis 365 Tage",
        )
        .finish()?;
    sqlx::query(
        "insert into kasse_einstellungen
           (conversation_id, mitglieder_sehen_status, kassenbuch_fuer_mitglieder,
            erinnern_tage, erinnern_mail, wochenbericht)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (conversation_id) do update
            set mitglieder_sehen_status = excluded.mitglieder_sehen_status,
                kassenbuch_fuer_mitglieder = excluded.kassenbuch_fuer_mitglieder,
                erinnern_tage = excluded.erinnern_tage,
                erinnern_mail = excluded.erinnern_mail,
                -- Wer den Wochenbericht neu einschaltet, bekommt den ersten gleich.
                wochenbericht_ab = case when excluded.wochenbericht
                                         and not kasse_einstellungen.wochenbericht
                                        then null else kasse_einstellungen.wochenbericht_ab end,
                wochenbericht = excluded.wochenbericht,
                updated_at = now()",
    )
    .bind(chat)
    .bind(input.mitglieder_sehen_status)
    .bind(input.kassenbuch_fuer_mitglieder)
    .bind(input.erinnern_tage)
    .bind(input.erinnern_mail)
    .bind(input.wochenbericht)
    .execute(&mut *conn)
    .await?;
    let e = kasse::einstellungen(&mut conn, chat).await?;
    drop(conn);
    kasse::geaendert(&state, chat).await;
    Ok(Json(e))
}

/// Kassenwart ernennen – seit den Ämtern (Migration 0108) heisst das: das Amt
/// „Kassenwart“ vergeben (es entsteht beim ersten Mal). Systemzeile und
/// Echtzeit kommen aus `services::aemter`.
async fn kassenwart_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, person)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let mut conn = state.pool.acquire().await?;
    if !kasse::zugang(&mut conn, chat, user.id()).await?.admin {
        return Err(AppError::forbidden(
            "Kassenwarte ernennen nur Admins des Chats",
        ));
    }
    drop(conn);
    if !ist_mitglied(&state, chat, person).await? {
        return Err(AppError::bad_request("Diese Person ist nicht im Chat"));
    }
    let vorlage = aemter::vorlage("kassenwart").expect("Vorlage Kassenwart");
    let amt = aemter::vorlage_sichern(&state.pool, chat, vorlage, user.id()).await?;
    aemter::vergeben(&state, &amt, person, user.id()).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Kassenwart abberufen: das Amt „Kassenwart“ nehmen. Ein eigenes Amt mit dem
/// Bündel „kasse“ bleibt – das verwaltet man unter „Ämter“.
async fn kassenwart_entfernen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, person)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let mut conn = state.pool.acquire().await?;
    let z = kasse::zugang(&mut conn, chat, user.id()).await?;
    drop(conn);
    // Ein Kassenwart darf sein Amt selbst abgeben.
    if !z.admin && !(z.kassenwart && person == user.id()) {
        return Err(AppError::forbidden(
            "Kassenwarte abberufen nur Admins des Chats",
        ));
    }
    let amt: Option<Uuid> = sqlx::query_scalar(
        "select id from aemter where conversation_id = $1 and vorlage = 'kassenwart'",
    )
    .bind(chat)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(amt) = amt {
        let amt = aemter::amt_laden(&state.pool, chat, amt).await?;
        aemter::entziehen(&state, &amt, person, user.id()).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Regeln --------------------------------------------------------- */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegelInput {
    name: Option<String>,
    betrag_cents: Option<i64>,
    currency: Option<String>,
    periode: Option<String>,
    beginn: Option<NaiveDate>,
    #[serde(default, deserialize_with = "double_option")]
    ende: Option<Option<NaiveDate>>,
    faellig_tag: Option<i16>,
}

fn regel_pruefen(r: &RegelRow) -> AppResult<()> {
    Validator::new()
        .length("name", r.name.trim(), 1, NAME_MAX)
        .require(
            "betragCents",
            r.betrag_cents > 0 && r.betrag_cents <= BETRAG_MAX,
            "Betrag muss größer als 0 sein",
        )
        .require(
            "currency",
            waehrung_ok(&r.currency),
            "Dreibuchstabiger Währungscode",
        )
        .require(
            "periode",
            Periode::parse(&r.periode).is_some(),
            "monat, quartal, jahr oder einmalig",
        )
        .require(
            "ende",
            r.ende.is_none_or(|e| e >= r.beginn),
            "Ende liegt vor dem Beginn",
        )
        .require(
            "faelligTag",
            (1..=31).contains(&r.faellig_tag),
            "Tag 1 bis 31",
        )
        .finish()
}

async fn regel_laden(state: &AppState, chat: Uuid, id: Uuid) -> AppResult<RegelRow> {
    sqlx::query_as::<_, RegelRow>(
        "select id, conversation_id, name, betrag_cents, currency, periode, beginn, ende,
                faellig_tag, created_at, archiviert_at
           from beitragsregeln
          where id = $1 and conversation_id = $2 and archiviert_at is null",
    )
    .bind(id)
    .bind(chat)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("Beitragsregel nicht gefunden"))
}

async fn regel_anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Json(input): Json<RegelInput>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    let heute = kasse::heute(&mut conn).await?;
    let r = RegelRow {
        id: Uuid::now_v7(),
        conversation_id: chat,
        name: input
            .name
            .map(|n| n.trim().to_string())
            .unwrap_or_else(|| "Mitgliedsbeitrag".into()),
        betrag_cents: input.betrag_cents.unwrap_or(0),
        currency: input
            .currency
            .unwrap_or_else(|| "EUR".into())
            .to_uppercase(),
        periode: input.periode.unwrap_or_else(|| "monat".into()),
        beginn: input.beginn.unwrap_or(heute),
        ende: input.ende.flatten(),
        faellig_tag: input.faellig_tag.unwrap_or(1),
        created_at: Utc::now(),
        archiviert_at: None,
    };
    regel_pruefen(&r)?;
    let anzahl: i64 = sqlx::query_scalar(
        "select count(*) from beitragsregeln where conversation_id = $1 and archiviert_at is null",
    )
    .bind(chat)
    .fetch_one(&mut *conn)
    .await?;
    if anzahl >= 20 {
        return Err(AppError::bad_request("Höchstens 20 Beitragsregeln je Chat"));
    }
    sqlx::query(
        "insert into beitragsregeln
           (id, conversation_id, name, betrag_cents, currency, periode, beginn, ende,
            faellig_tag, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
    )
    .bind(r.id)
    .bind(chat)
    .bind(&r.name)
    .bind(r.betrag_cents)
    .bind(&r.currency)
    .bind(&r.periode)
    .bind(r.beginn)
    .bind(r.ende)
    .bind(r.faellig_tag)
    .bind(user.id())
    .execute(&mut *conn)
    .await?;
    drop(conn);
    kasse::geaendert(&state, chat).await;
    Ok((StatusCode::CREATED, Json(json!({ "id": r.id }))))
}

async fn regel_aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, id)): Path<(Uuid, Uuid)>,
    Json(input): Json<RegelInput>,
) -> AppResult<StatusCode> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    drop(conn);
    let mut r = regel_laden(&state, chat, id).await?;
    let hat_zahlungen: bool =
        sqlx::query_scalar("select exists (select 1 from beitrag_zahlungen where regel_id = $1)")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;
    // Die Währung einer Regel mit Zahlungen bleibt: Sonst stünden Zahlungen in
    // Euro plötzlich als Dollar da.
    if let Some(c) = input.currency {
        let c = c.to_uppercase();
        if hat_zahlungen && c != r.currency {
            return Err(AppError::conflict(
                "Die Währung lässt sich nach der ersten Zahlung nicht mehr ändern",
            ));
        }
        r.currency = c;
    }
    if let Some(n) = input.name {
        r.name = n.trim().to_string();
    }
    if let Some(b) = input.betrag_cents {
        r.betrag_cents = b;
    }
    if let Some(p) = input.periode {
        r.periode = p;
    }
    if let Some(b) = input.beginn {
        r.beginn = b;
    }
    if let Some(e) = input.ende {
        r.ende = e;
    }
    if let Some(t) = input.faellig_tag {
        r.faellig_tag = t;
    }
    regel_pruefen(&r)?;
    sqlx::query(
        "update beitragsregeln
            set name = $2, betrag_cents = $3, currency = $4, periode = $5, beginn = $6,
                ende = $7, faellig_tag = $8, updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(&r.name)
    .bind(r.betrag_cents)
    .bind(&r.currency)
    .bind(&r.periode)
    .bind(r.beginn)
    .bind(r.ende)
    .bind(r.faellig_tag)
    .execute(&state.pool)
    .await?;
    kasse::geaendert(&state, chat).await;
    Ok(StatusCode::NO_CONTENT)
}

/// Ohne Zahlungen wird gelöscht; mit Zahlungen nur abgelegt – die Zahlungen
/// stehen weiter im Kassenbuch.
async fn regel_entfernen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    drop(conn);
    regel_laden(&state, chat, id).await?;
    sqlx::query(
        "delete from beitragsregeln r where r.id = $1
            and not exists (select 1 from beitrag_zahlungen z where z.regel_id = r.id)",
    )
    .bind(id)
    .execute(&state.pool)
    .await?;
    sqlx::query("update beitragsregeln set archiviert_at = now() where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    kasse::geaendert(&state, chat).await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AusnahmeInput {
    art: String,
    betrag_cents: Option<i64>,
    ab: Option<NaiveDate>,
    bis: Option<NaiveDate>,
    notiz: Option<String>,
}

async fn ausnahme_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, id, person)): Path<(Uuid, Uuid, Uuid)>,
    Json(input): Json<AusnahmeInput>,
) -> AppResult<StatusCode> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    drop(conn);
    regel_laden(&state, chat, id).await?;
    if !ist_mitglied(&state, chat, person).await? {
        return Err(AppError::bad_request("Diese Person ist nicht im Chat"));
    }
    let notiz = clean(input.notiz);
    Validator::new()
        .one_of("art", &input.art, &["normal", "ermaessigt", "befreit"])
        .require(
            "betragCents",
            input.art != "ermaessigt"
                || input.betrag_cents.is_some_and(|b| b > 0 && b <= BETRAG_MAX),
            "Ermäßigt braucht einen Betrag größer als 0",
        )
        .require(
            "bis",
            match (input.ab, input.bis) {
                (Some(a), Some(b)) => b >= a,
                _ => true,
            },
            "„bis“ liegt vor „ab“",
        )
        .require(
            "notiz",
            notiz
                .as_ref()
                .is_none_or(|n| n.chars().count() <= NOTIZ_MAX),
            "zu lang",
        )
        .finish()?;
    sqlx::query(
        "insert into beitrag_mitglieder (regel_id, user_id, art, betrag_cents, ab, bis, notiz)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (regel_id, user_id) do update
            set art = excluded.art, betrag_cents = excluded.betrag_cents, ab = excluded.ab,
                bis = excluded.bis, notiz = excluded.notiz, updated_at = now()",
    )
    .bind(id)
    .bind(person)
    .bind(&input.art)
    .bind(input.betrag_cents.filter(|_| input.art == "ermaessigt"))
    .bind(input.ab)
    .bind(input.bis)
    .bind(notiz)
    .execute(&state.pool)
    .await?;
    kasse::geaendert(&state, chat).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn ausnahme_entfernen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, id, person)): Path<(Uuid, Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    drop(conn);
    regel_laden(&state, chat, id).await?;
    sqlx::query("delete from beitrag_mitglieder where regel_id = $1 and user_id = $2")
        .bind(id)
        .bind(person)
        .execute(&state.pool)
        .await?;
    kasse::geaendert(&state, chat).await;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Zahlungen ------------------------------------------------------ */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ZahlungenQuery {
    user_id: Option<Uuid>,
}

async fn zahlungen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Query(q): Query<ZahlungenQuery>,
) -> AppResult<Json<serde_json::Value>> {
    let mut conn = state.pool.acquire().await?;
    let z = kasse::zugang(&mut conn, chat, user.id()).await?;
    let fuer = q.user_id;
    if !z.sieht_alle && fuer.is_some_and(|f| f != user.id()) {
        return Err(AppError::forbidden(
            "Fremde Zahlungen sehen in diesem Chat nur Kassenwarte und Admins",
        ));
    }
    let fuer = if z.sieht_alle { fuer } else { Some(user.id()) };
    let items = sqlx::query_as::<_, ZahlungRow>(
        "select * from beitrag_zahlungen
          where conversation_id = $1 and ($2::uuid is null or user_id = $2)
          order by bezahlt_am desc, created_at desc
          limit 1000",
    )
    .bind(chat)
    .bind(fuer)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ZahlungInput {
    regel_id: Uuid,
    /// Für wen; ohne: für mich.
    user_id: Option<Uuid>,
    betrag_cents: i64,
    bezahlt_am: Option<NaiveDate>,
    #[serde(default = "bar")]
    methode: String,
    notiz: Option<String>,
    von_periode: Option<NaiveDate>,
    bis_periode: Option<NaiveDate>,
}

fn bar() -> String {
    "bar".into()
}

async fn zahlung_anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Json(input): Json<ZahlungInput>,
) -> AppResult<(StatusCode, Json<ZahlungRow>)> {
    let mut conn = state.pool.acquire().await?;
    let z = kasse::zugang(&mut conn, chat, user.id()).await?;
    let heute = kasse::heute(&mut conn).await?;
    drop(conn);
    let fuer = input.user_id.unwrap_or(user.id());
    // Für andere erfassen nur Verwaltende; alle anderen melden für sich.
    if fuer != user.id() {
        nur_verwalten(&z)?;
    }
    let regel = regel_laden(&state, chat, input.regel_id).await?;
    if !ist_mitglied(&state, chat, fuer).await? {
        return Err(AppError::bad_request("Diese Person ist nicht im Chat"));
    }
    let notiz = clean(input.notiz);
    Validator::new()
        .require(
            "betragCents",
            input.betrag_cents > 0 && input.betrag_cents <= BETRAG_MAX,
            "Betrag muss größer als 0 sein",
        )
        .one_of("methode", &input.methode, METHODEN)
        .require(
            "bisPeriode",
            match (input.von_periode, input.bis_periode) {
                (None, Some(_)) => false,
                (Some(a), Some(b)) => b >= a,
                _ => true,
            },
            "Zeitraum ungültig",
        )
        .require(
            "bezahltAm",
            input
                .bezahlt_am
                .is_none_or(|d| d <= heute + chrono::Duration::days(1)),
            "Datum liegt in der Zukunft",
        )
        .require(
            "notiz",
            notiz
                .as_ref()
                .is_none_or(|n| n.chars().count() <= NOTIZ_MAX),
            "zu lang",
        )
        .finish()?;
    let status = if z.verwalten {
        "bestaetigt"
    } else {
        "gemeldet"
    };
    let mut tx = state.pool.begin().await?;
    let zeile = sqlx::query_as::<_, ZahlungRow>(
        "insert into beitrag_zahlungen
           (id, conversation_id, regel_id, user_id, betrag_cents, bezahlt_am, methode, notiz,
            von_periode, bis_periode, status, erfasst_von, bestaetigt_von, bestaetigt_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
                 case when $11 = 'bestaetigt' then $12 end,
                 case when $11 = 'bestaetigt' then now() end)
         returning *",
    )
    .bind(Uuid::now_v7())
    .bind(chat)
    .bind(regel.id)
    .bind(fuer)
    .bind(input.betrag_cents)
    .bind(input.bezahlt_am.unwrap_or(heute))
    .bind(&input.methode)
    .bind(notiz)
    .bind(input.von_periode)
    .bind(input.bis_periode)
    .bind(status)
    .bind(user.id())
    .fetch_one(&mut *tx)
    .await?;
    if status == "bestaetigt" {
        einbuchen(&mut tx, &zeile, &regel, user.id()).await?;
    }
    tx.commit().await?;

    let mut conn = state.pool.acquire().await?;
    let titel = kasse::chat_titel(&mut conn, chat).await;
    let betrag = crate::services::expenses::format_betrag(zeile.betrag_cents, &regel.currency);
    if status == "gemeldet" {
        let name = kasse::anzeigename(&mut conn, chat, fuer).await;
        let an: Vec<(Uuid, String)> = kasse::verwalter(&mut conn, chat)
            .await?
            .into_iter()
            .filter(|p| *p != user.id())
            .map(|p| {
                (
                    p,
                    format!("Kasse „{titel}“: {name} meldet {betrag} bezahlt – bitte bestätigen"),
                )
            })
            .collect();
        drop(conn);
        kasse::mitteilen(
            &state,
            chat,
            &an,
            "Eine Zahlung wartet auf Bestätigung",
            "kasse-meldung",
        )
        .await;
    } else if fuer != user.id() {
        drop(conn);
        kasse::mitteilen(
            &state,
            chat,
            &[(
                fuer,
                format!("Kasse „{titel}“: Deine Zahlung über {betrag} ist eingetragen"),
            )],
            "Deine Zahlung ist eingetragen",
            "kasse-zahlung",
        )
        .await;
    }
    kasse::geaendert(&state, chat).await;
    Ok((StatusCode::CREATED, Json(zeile)))
}

/// Eine bestätigte Zahlung steht als Einnahme „Beitrag“ im Kassenbuch.
async fn einbuchen(
    tx: &mut sqlx::PgConnection,
    zahlung: &ZahlungRow,
    regel: &RegelRow,
    von: Uuid,
) -> AppResult<()> {
    sqlx::query(
        "insert into kasse_buchungen
           (id, conversation_id, art, kategorie, betrag_cents, currency, datum, titel,
            person_id, zahlung_id, erfasst_von)
         values ($1, $2, 'einnahme', 'beitrag', $3, $4, $5, $6, $7, $8, $9)
         on conflict (zahlung_id) do nothing",
    )
    .bind(Uuid::now_v7())
    .bind(zahlung.conversation_id)
    .bind(zahlung.betrag_cents)
    .bind(&regel.currency)
    .bind(zahlung.bezahlt_am)
    .bind(&regel.name)
    .bind(zahlung.user_id)
    .bind(zahlung.id)
    .bind(von)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

async fn zahlung_laden(state: &AppState, chat: Uuid, id: Uuid) -> AppResult<ZahlungRow> {
    sqlx::query_as::<_, ZahlungRow>(
        "select * from beitrag_zahlungen where id = $1 and conversation_id = $2",
    )
    .bind(id)
    .bind(chat)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("Zahlung nicht gefunden"))
}

async fn zahlung_bestaetigen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<ZahlungRow>> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    drop(conn);
    let vorher = zahlung_laden(&state, chat, id).await?;
    let regel = sqlx::query_as::<_, RegelRow>(
        "select id, conversation_id, name, betrag_cents, currency, periode, beginn, ende,
                faellig_tag, created_at, archiviert_at
           from beitragsregeln where id = $1",
    )
    .bind(vorher.regel_id)
    .fetch_one(&state.pool)
    .await?;
    let mut tx = state.pool.begin().await?;
    // Bedingt: Zwei Kassenwarte, die gleichzeitig bestätigen, buchen einmal.
    let zeile = sqlx::query_as::<_, ZahlungRow>(
        "update beitrag_zahlungen
            set status = 'bestaetigt', bestaetigt_von = $2, bestaetigt_at = now()
          where id = $1 and status <> 'bestaetigt'
          returning *",
    )
    .bind(id)
    .bind(user.id())
    .fetch_optional(&mut *tx)
    .await?;
    let Some(zeile) = zeile else {
        return Ok(Json(vorher));
    };
    einbuchen(&mut tx, &zeile, &regel, user.id()).await?;
    tx.commit().await?;
    if let Some(person) = zeile.user_id.filter(|p| *p != user.id()) {
        let mut conn = state.pool.acquire().await?;
        let titel = kasse::chat_titel(&mut conn, chat).await;
        drop(conn);
        let betrag = crate::services::expenses::format_betrag(zeile.betrag_cents, &regel.currency);
        kasse::mitteilen(
            &state,
            chat,
            &[(
                person,
                format!("Kasse „{titel}“: Deine Zahlung über {betrag} ist bestätigt"),
            )],
            "Deine Zahlung ist bestätigt",
            "kasse-zahlung",
        )
        .await;
    }
    kasse::geaendert(&state, chat).await;
    Ok(Json(zeile))
}

async fn zahlung_ablehnen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<ZahlungRow>> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    drop(conn);
    zahlung_laden(&state, chat, id).await?;
    let zeile = sqlx::query_as::<_, ZahlungRow>(
        "update beitrag_zahlungen set status = 'abgelehnt', bestaetigt_von = $2, bestaetigt_at = now()
          where id = $1 and status = 'gemeldet'
          returning *",
    )
    .bind(id)
    .bind(user.id())
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::conflict("Nur gemeldete Zahlungen lassen sich ablehnen"))?;
    if let Some(person) = zeile.user_id.filter(|p| *p != user.id()) {
        let mut conn = state.pool.acquire().await?;
        let titel = kasse::chat_titel(&mut conn, chat).await;
        drop(conn);
        kasse::mitteilen(
            &state,
            chat,
            &[(
                person,
                format!("Kasse „{titel}“: Deine gemeldete Zahlung wurde nicht bestätigt"),
            )],
            "Eine gemeldete Zahlung wurde nicht bestätigt",
            "kasse-zahlung",
        )
        .await;
    }
    kasse::geaendert(&state, chat).await;
    Ok(Json(zeile))
}

/// Verwaltende löschen jede Zahlung (samt Kassenbuch-Eintrag); Mitglieder nur
/// ihre eigene, noch unbestätigte Meldung.
async fn zahlung_entfernen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let mut conn = state.pool.acquire().await?;
    let z = kasse::zugang(&mut conn, chat, user.id()).await?;
    drop(conn);
    let zeile = zahlung_laden(&state, chat, id).await?;
    let eigene_meldung = zeile.status == "gemeldet" && zeile.erfasst_von == Some(user.id());
    if !z.verwalten && !eigene_meldung {
        return Err(AppError::forbidden(
            "Löschen dürfen nur Kassenwarte und Admins – oder du deine eigene Meldung",
        ));
    }
    // Bedingt: Bestätigt ein Kassenwart die Meldung, während ihr Mitglied sie
    // löscht, darf das Löschen keine bestätigte Zahlung (samt Kassenbuch)
    // mitnehmen.
    let weg =
        sqlx::query("delete from beitrag_zahlungen where id = $1 and ($2 or status = 'gemeldet')")
            .bind(id)
            .bind(z.verwalten)
            .execute(&state.pool)
            .await?
            .rows_affected();
    if weg == 0 {
        return Err(AppError::conflict(
            "Die Meldung ist inzwischen bestätigt, abgelehnt oder gelöscht",
        ));
    }
    kasse::geaendert(&state, chat).await;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Kassenbuch ----------------------------------------------------- */

#[derive(Debug, sqlx::FromRow)]
struct BuchungRow {
    id: Uuid,
    art: String,
    kategorie: String,
    betrag_cents: i64,
    currency: String,
    datum: NaiveDate,
    titel: String,
    notiz: Option<String>,
    person_id: Option<Uuid>,
    zahlung_id: Option<Uuid>,
    expense_id: Option<Uuid>,
    beleg_id: Option<Uuid>,
    erfasst_von: Option<Uuid>,
    created_at: DateTime<Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BuchungDto {
    id: Uuid,
    art: String,
    kategorie: String,
    betrag_cents: i64,
    currency: String,
    datum: NaiveDate,
    titel: String,
    notiz: Option<String>,
    /// Nur, wer fremde Zahlungen sehen darf (oder es selbst ist), sieht den Namen.
    person_id: Option<Uuid>,
    zahlung_id: Option<Uuid>,
    expense_id: Option<Uuid>,
    beleg: Option<AttachmentDto>,
    erfasst_von: Option<Uuid>,
    /// Kassenstand in dieser Währung nach dieser Buchung.
    saldo_cents: i64,
    created_at: DateTime<Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaldoDto {
    currency: String,
    einnahmen_cents: i64,
    ausgaben_cents: i64,
    saldo_cents: i64,
}

async fn buchungen_lesen(
    state: &AppState,
    chat: Uuid,
    ich: Uuid,
    z: &Zugang,
) -> AppResult<(Vec<BuchungDto>, Vec<SaldoDto>)> {
    let zeilen = sqlx::query_as::<_, BuchungRow>(
        "select id, art, kategorie, betrag_cents, currency, datum, titel, notiz, person_id,
                zahlung_id, expense_id, beleg_id, erfasst_von, created_at
           from kasse_buchungen where conversation_id = $1
          order by datum, created_at, id",
    )
    .bind(chat)
    .fetch_all(&state.pool)
    .await?;
    let beleg_ids: Vec<Uuid> = zeilen.iter().filter_map(|b| b.beleg_id).collect();
    let belege = sqlx::query_as::<_, AttachmentRow>("select * from attachments where id = any($1)")
        .bind(&beleg_ids)
        .fetch_all(&state.pool)
        .await?;
    // Gesperrte oder dieser Person genommene Belege: ohne Datei (Migration 0090).
    let verwehrt = crate::services::attachments::verwehrte(&state.pool, &beleg_ids, ich).await?;
    let mut salden: Vec<SaldoDto> = Vec::new();
    let mut aus = Vec::with_capacity(zeilen.len());
    for b in zeilen {
        let s = match salden.iter_mut().position(|s| s.currency == b.currency) {
            Some(i) => &mut salden[i],
            None => {
                salden.push(SaldoDto {
                    currency: b.currency.clone(),
                    einnahmen_cents: 0,
                    ausgaben_cents: 0,
                    saldo_cents: 0,
                });
                salden.last_mut().expect("eben angelegt")
            }
        };
        if b.art == "einnahme" {
            s.einnahmen_cents += b.betrag_cents;
            s.saldo_cents += b.betrag_cents;
        } else {
            s.ausgaben_cents += b.betrag_cents;
            s.saldo_cents -= b.betrag_cents;
        }
        let saldo = s.saldo_cents;
        aus.push(BuchungDto {
            id: b.id,
            art: b.art,
            kategorie: b.kategorie,
            betrag_cents: b.betrag_cents,
            currency: b.currency,
            datum: b.datum,
            titel: b.titel,
            notiz: b.notiz,
            person_id: b.person_id.filter(|p| z.sieht_alle || *p == ich),
            zahlung_id: b.zahlung_id.filter(|_| z.sieht_alle),
            expense_id: b.expense_id,
            beleg: b
                .beleg_id
                .filter(|id| !verwehrt.contains(id))
                .and_then(|id| {
                    belege
                        .iter()
                        .find(|a| a.id == id)
                        .map(|a| to_attachment_dto(a, &state.config))
                }),
            erfasst_von: b.erfasst_von.filter(|_| z.verwalten),
            saldo_cents: saldo,
            created_at: b.created_at,
        });
    }
    // Neueste zuerst; der laufende Saldo ist schon gerechnet.
    aus.reverse();
    salden.sort_by(|a, b| a.currency.cmp(&b.currency));
    Ok((aus, salden))
}

async fn buchungen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let mut conn = state.pool.acquire().await?;
    let z = kasse::zugang(&mut conn, chat, user.id()).await?;
    drop(conn);
    if !z.sieht_kassenbuch {
        return Err(AppError::forbidden(
            "Das Kassenbuch sehen in diesem Chat nur Kassenwarte und Admins",
        ));
    }
    let (items, salden) = buchungen_lesen(&state, chat, user.id(), &z).await?;
    Ok(Json(json!({ "items": items, "salden": salden })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuchungInput {
    /// spende, einnahme, ausgabe („beitrag“ entsteht nur über Zahlungen).
    kategorie: Option<String>,
    betrag_cents: Option<i64>,
    currency: Option<String>,
    datum: Option<NaiveDate>,
    titel: Option<String>,
    notiz: Option<String>,
    person_id: Option<Uuid>,
    /// „Aus der Kasse bezahlt“: Betrag, Währung, Titel, Datum kommen aus der Ausgabe.
    expense_id: Option<Uuid>,
    #[serde(default, deserialize_with = "double_option")]
    beleg_id: Option<Option<Uuid>>,
}

/// Ein Beleg muss der Person gehören, die ihn einträgt: Über die Kasse sehen
/// ihn alle Mitglieder, und den Kreis eines fremden Bildes zu erweitern, darf
/// nur sein Besitzer (wie überall, `services::zugriff`).
async fn beleg_pruefen(state: &AppState, beleg: Uuid, ich: Uuid) -> AppResult<()> {
    let besitzer: Option<Option<Uuid>> = sqlx::query_scalar(
        "select besitzer_id from attachments where id = $1 and status = 'ready'",
    )
    .bind(beleg)
    .fetch_optional(&state.pool)
    .await?;
    match besitzer {
        None => Err(AppError::not_found(
            "Beleg nicht gefunden oder noch nicht fertig",
        )),
        Some(b) if b != Some(ich) => Err(AppError::forbidden(
            "Als Beleg geht nur eine Datei, die du selbst hochgeladen hast",
        )),
        Some(_) => Ok(()),
    }
}

async fn buchung_anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Json(input): Json<BuchungInput>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    let heute = kasse::heute(&mut conn).await?;
    drop(conn);

    let (mut kategorie, mut betrag, mut currency, mut titel, mut datum) = (
        input.kategorie.unwrap_or_else(|| "ausgabe".into()),
        input.betrag_cents.unwrap_or(0),
        input
            .currency
            .unwrap_or_else(|| "EUR".into())
            .to_uppercase(),
        input
            .titel
            .map(|t| t.trim().to_string())
            .unwrap_or_default(),
        input.datum.unwrap_or(heute),
    );
    if let Some(expense_id) = input.expense_id {
        // Nur eine Ausgabe dieses Chats, die ich sehen darf.
        let expense =
            crate::services::expenses::readable_expense(&state.pool, expense_id, user.id()).await?;
        if expense.conversation_id != Some(chat) || expense.deleted_at.is_some() {
            return Err(AppError::bad_request(
                "Die Ausgabe gehört nicht zu diesem Chat",
            ));
        }
        kategorie = "ausgabe".into();
        betrag = expense.amount_cents;
        currency = expense.currency.clone();
        if titel.is_empty() {
            titel = expense.title.clone();
        }
        if input.datum.is_none() {
            datum = expense.spent_at.date_naive();
        }
    }
    let notiz = clean(input.notiz);
    Validator::new()
        .one_of("kategorie", &kategorie, &KATEGORIEN[1..])
        .require(
            "betragCents",
            betrag > 0 && betrag <= BETRAG_MAX,
            "Betrag muss größer als 0 sein",
        )
        .require(
            "currency",
            waehrung_ok(&currency),
            "Dreibuchstabiger Währungscode",
        )
        .length("titel", &titel, 1, NAME_MAX)
        .require(
            "notiz",
            notiz
                .as_ref()
                .is_none_or(|n| n.chars().count() <= NOTIZ_MAX),
            "zu lang",
        )
        .finish()?;
    if let Some(p) = input.person_id {
        if !ist_mitglied(&state, chat, p).await? {
            return Err(AppError::bad_request("Diese Person ist nicht im Chat"));
        }
    }
    let beleg = input.beleg_id.flatten();
    if let Some(b) = beleg {
        beleg_pruefen(&state, b, user.id()).await?;
    }
    let art = if kategorie == "ausgabe" {
        "ausgabe"
    } else {
        "einnahme"
    };
    let id = Uuid::now_v7();
    let ergebnis = sqlx::query(
        "insert into kasse_buchungen
           (id, conversation_id, art, kategorie, betrag_cents, currency, datum, titel, notiz,
            person_id, expense_id, beleg_id, erfasst_von)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)",
    )
    .bind(id)
    .bind(chat)
    .bind(art)
    .bind(&kategorie)
    .bind(betrag)
    .bind(&currency)
    .bind(datum)
    .bind(&titel)
    .bind(notiz)
    .bind(input.person_id)
    .bind(input.expense_id)
    .bind(beleg)
    .bind(user.id())
    .execute(&state.pool)
    .await;
    match ergebnis {
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(AppError::conflict(
                "Diese Ausgabe steht schon im Kassenbuch",
            ))
        }
        other => {
            other?;
        }
    }
    kasse::geaendert(&state, chat).await;
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuchungAendern {
    titel: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    notiz: Option<Option<String>>,
    datum: Option<NaiveDate>,
    #[serde(default, deserialize_with = "double_option")]
    beleg_id: Option<Option<Uuid>>,
}

async fn buchung_aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, id)): Path<(Uuid, Uuid)>,
    Json(input): Json<BuchungAendern>,
) -> AppResult<StatusCode> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    drop(conn);
    let vorhanden: Option<Option<Uuid>> = sqlx::query_scalar(
        "select zahlung_id from kasse_buchungen where id = $1 and conversation_id = $2",
    )
    .bind(id)
    .bind(chat)
    .fetch_optional(&state.pool)
    .await?;
    let Some(zahlung) = vorhanden else {
        return Err(AppError::not_found("Buchung nicht gefunden"));
    };
    let titel = input.titel.map(|t| t.trim().to_string());
    if let Some(t) = &titel {
        Validator::new().length("titel", t, 1, NAME_MAX).finish()?;
    }
    // Datum einer Beitragsbuchung folgt der Zahlung.
    if zahlung.is_some() && input.datum.is_some() {
        return Err(AppError::bad_request(
            "Das Datum einer Beitragszahlung änderst du an der Zahlung",
        ));
    }
    if let Some(Some(b)) = input.beleg_id {
        beleg_pruefen(&state, b, user.id()).await?;
    }
    let notiz = input.notiz.map(clean);
    sqlx::query(
        "update kasse_buchungen
            set titel = coalesce($2, titel),
                notiz = case when $3 then $4 else notiz end,
                datum = coalesce($5, datum),
                beleg_id = case when $6 then $7 else beleg_id end
          where id = $1",
    )
    .bind(id)
    .bind(titel)
    .bind(notiz.is_some())
    .bind(notiz.flatten())
    .bind(input.datum)
    .bind(input.beleg_id.is_some())
    .bind(input.beleg_id.flatten())
    .execute(&state.pool)
    .await?;
    kasse::geaendert(&state, chat).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn buchung_entfernen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((chat, id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let mut conn = state.pool.acquire().await?;
    nur_verwalten(&kasse::zugang(&mut conn, chat, user.id()).await?)?;
    drop(conn);
    let vorhanden: Option<Option<Uuid>> = sqlx::query_scalar(
        "select zahlung_id from kasse_buchungen where id = $1 and conversation_id = $2",
    )
    .bind(id)
    .bind(chat)
    .fetch_optional(&state.pool)
    .await?;
    match vorhanden {
        None => return Err(AppError::not_found("Buchung nicht gefunden")),
        Some(Some(_)) => {
            return Err(AppError::conflict(
                "Eine Beitragszahlung löschst du an der Zahlung selbst",
            ))
        }
        Some(None) => {}
    }
    sqlx::query("delete from kasse_buchungen where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    kasse::geaendert(&state, chat).await;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- CSV ------------------------------------------------------------ */

#[derive(Deserialize)]
struct ExportQuery {
    /// konten (Voreinstellung) oder kassenbuch
    was: Option<String>,
}

async fn export(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Query(q): Query<ExportQuery>,
) -> AppResult<Response> {
    let mut conn = state.pool.acquire().await?;
    let z = kasse::zugang(&mut conn, chat, user.id()).await?;
    let heute = kasse::heute(&mut conn).await?;
    let mut csv = String::from("\u{feff}");
    // Nur die zwei bekannten Werte: `was` steht im Dateinamen des Kopfes.
    let was = if q.was.as_deref() == Some("kassenbuch") {
        "kassenbuch"
    } else {
        "konten"
    };
    if was == "kassenbuch" {
        drop(conn);
        if !z.sieht_kassenbuch {
            return Err(AppError::forbidden(
                "Das Kassenbuch sehen in diesem Chat nur Kassenwarte und Admins",
            ));
        }
        let (items, _) = buchungen_lesen(&state, chat, user.id(), &z).await?;
        let ids: Vec<Uuid> = items.iter().filter_map(|b| b.person_id).collect();
        let namen = namen(&state, chat, &ids).await?;
        csv.push_str("Datum;Art;Kategorie;Titel;Person;Betrag;Währung;Kassenstand;Notiz\r\n");
        for b in items.iter().rev() {
            let betrag = if b.art == "ausgabe" {
                -b.betrag_cents
            } else {
                b.betrag_cents
            };
            let person = b
                .person_id
                .and_then(|p| namen.iter().find(|(id, _)| *id == p))
                .map(|(_, n)| n.as_str())
                .unwrap_or("");
            csv.push_str(&format!(
                "{};{};{};{};{};{};{};{};{}\r\n",
                b.datum.format("%d.%m.%Y"),
                csv_feld(&b.art),
                csv_feld(&b.kategorie),
                csv_feld(&b.titel),
                csv_feld(person),
                csv_betrag(betrag),
                csv_feld(&b.currency),
                csv_betrag(b.saldo_cents),
                csv_feld(b.notiz.as_deref().unwrap_or("")),
            ));
        }
    } else {
        let daten = kasse::laden(&mut conn, chat).await?;
        drop(conn);
        let konten = daten.konten(heute, (!z.sieht_alle).then_some(user.id()));
        let ids: Vec<Uuid> = konten.iter().map(|k| k.user_id).collect();
        let namen = namen(&state, chat, &ids).await?;
        csv.push_str(
            "Mitglied;Beitrag;Art;Betrag je Zeitraum;Währung;Soll fällig;Bezahlt;Offen;Guthaben;Bezahlt bis;Offen seit\r\n",
        );
        for k in &konten {
            let name = namen
                .iter()
                .find(|(id, _)| *id == k.user_id)
                .map(|(_, n)| n.as_str())
                .unwrap_or("");
            for r in &k.regeln {
                let regel = daten
                    .regeln
                    .iter()
                    .find(|x| x.id == r.regel_id)
                    .map(|x| x.name.as_str())
                    .unwrap_or("");
                let datum = |d: Option<NaiveDate>| {
                    d.map(|d| d.format("%d.%m.%Y").to_string())
                        .unwrap_or_default()
                };
                csv.push_str(&format!(
                    "{};{};{};{};{};{};{};{};{};{};{}\r\n",
                    csv_feld(name),
                    csv_feld(regel),
                    csv_feld(&r.konto.art),
                    csv_betrag(r.konto.betrag_cents),
                    csv_feld(&r.currency),
                    csv_betrag(r.konto.soll_faellig_cents),
                    csv_betrag(r.konto.bezahlt_cents),
                    csv_betrag(r.konto.offen_cents),
                    csv_betrag(r.konto.guthaben_cents),
                    datum(r.konto.bezahlt_bis),
                    datum(r.konto.offen_seit),
                ));
            }
        }
    }
    let dateiname = format!("kasse-{was}-{}.csv", heute.format("%Y-%m-%d"));
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{dateiname}\""),
            ),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        csv,
    )
        .into_response())
}

async fn namen(state: &AppState, chat: Uuid, ids: &[Uuid]) -> AppResult<Vec<(Uuid, String)>> {
    Ok(sqlx::query_as(
        "select u.id, coalesce(nullif(cm.nickname, ''), u.display_name) from users u
           left join conversation_members cm on cm.user_id = u.id and cm.conversation_id = $2
          where u.id = any($1)",
    )
    .bind(ids)
    .bind(chat)
    .fetch_all(&state.pool)
    .await?)
}
