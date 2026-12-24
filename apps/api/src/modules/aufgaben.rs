//! Aufgaben mit Zuständigkeit und Frist – die Regeln stehen in
//! [`crate::services::aufgaben`].

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::dto::ListResult;
use crate::error::{AppError, AppResult};
use crate::services::aufgaben::{
    self as dienst, eindeutig, kartentext, AufgabeDto, AufgabeRow, BESCHREIBUNG_MAX, TITEL_MAX,
};
use crate::state::AppState;
use crate::validate::{clean, Validator};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/aufgaben", post(anlegen))
        .route("/aufgaben/meine", get(meine))
        .route(
            "/aufgaben/{id}",
            get(einzeln).patch(aendern).delete(loeschen),
        )
        .route("/aufgaben/{id}/uebernehmen", post(uebernehmen))
        .route("/aufgaben/{id}/erledigt", post(abhaken))
        .route("/aufgaben/{id}/oeffnen", post(oeffnen))
        .route("/conversations/{id}/aufgaben", get(im_chat))
        .route("/calendar/events/{id}/aufgaben", get(am_termin))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Anlegen {
    conversation_id: Uuid,
    titel: String,
    beschreibung: Option<String>,
    #[serde(default)]
    zustaendig: Vec<Uuid>,
    #[serde(default)]
    wer_will: bool,
    frist: Option<DateTime<Utc>>,
    event_id: Option<Uuid>,
    erinnern_min: Option<i32>,
    prioritaet: Option<i16>,
}

fn felder_pruefen(
    titel: Option<&str>,
    beschreibung: Option<&str>,
    erinnern_min: Option<i32>,
    prioritaet: Option<i16>,
) -> AppResult<()> {
    let mut v = Validator::new();
    if let Some(titel) = titel {
        v.length("titel", titel, 1, TITEL_MAX);
    }
    if let Some(b) = beschreibung {
        v.length("beschreibung", b, 0, BESCHREIBUNG_MAX);
    }
    if let Some(m) = erinnern_min {
        v.require(
            "erinnernMin",
            (5..=20160).contains(&m),
            "zwischen 5 Minuten und 14 Tagen",
        );
    }
    if let Some(p) = prioritaet {
        v.require("prioritaet", (1..=3).contains(&p), "1, 2 oder 3");
    }
    v.finish()
}

/// Ist die Person zum Termin eingeladen? Liefert dessen Beginn.
async fn termin_pruefen(state: &AppState, termin: Uuid, person: Uuid) -> AppResult<DateTime<Utc>> {
    let row = crate::services::calendar::require_event(state, termin).await?;
    if row.deleted_at.is_some() {
        return Err(AppError::not_found("Termin nicht gefunden"));
    }
    crate::services::events::assert_attendee(&state.pool, &row, person).await?;
    Ok(row.starts_at)
}

async fn anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(e): Json<Anlegen>,
) -> AppResult<(StatusCode, Json<AufgabeDto>)> {
    let ich = user.id();
    crate::services::conversations::senden_erlaubt(&state.pool, e.conversation_id, ich, None)
        .await?;
    let titel = e.titel.trim().to_string();
    let beschreibung = clean(e.beschreibung);
    felder_pruefen(
        Some(&titel),
        beschreibung.as_deref(),
        e.erinnern_min,
        e.prioritaet,
    )?;
    let zustaendig = eindeutig(&e.zustaendig);
    dienst::zustaendige_pruefen(&state.pool, e.conversation_id, &zustaendig).await?;
    let mut frist = e.frist;
    if let Some(termin) = e.event_id {
        let beginn = termin_pruefen(&state, termin, ich).await?;
        frist = frist.or(Some(beginn));
    }
    if e.erinnern_min.is_some() && frist.is_none() {
        return Err(AppError::bad_request("Eine Erinnerung braucht eine Frist."));
    }

    let id = Uuid::now_v7();
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "insert into aufgaben (id, conversation_id, created_by, titel, beschreibung, wer_will,
                               frist, event_id, erinnern_min, prioritaet)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
    )
    .bind(id)
    .bind(e.conversation_id)
    .bind(ich)
    .bind(&titel)
    .bind(&beschreibung)
    .bind(e.wer_will && zustaendig.is_empty())
    .bind(frist)
    .bind(e.event_id)
    .bind(e.erinnern_min)
    .bind(e.prioritaet)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into aufgabe_zustaendige (aufgabe_id, user_id) select $1, unnest($2::uuid[])",
    )
    .bind(id)
    .bind(&zustaendig)
    .execute(&mut *tx)
    .await?;
    // Karte und Aufgabe zusammen oder gar nicht (wie bei der Umfrage). Stumm:
    // Die Zuständigen bekommen eine eigene Mitteilung, der Rest sieht die Karte.
    let mut karte = crate::services::messages::NewMessage::entity(
        e.conversation_id,
        ich,
        "aufgabe",
        "aufgabeId",
        id,
    );
    karte.body = Some(kartentext(&titel));
    karte.silent = true;
    let karte = crate::services::messages::nachricht_anlegen(&mut tx, karte).await?;
    sqlx::query("update aufgaben set message_id = $1 where id = $2")
        .bind(karte.id())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    crate::services::messages::ausliefern(&state, karte).await?;

    let a = dienst::dto(&state.pool, id).await?;
    dienst::melden(&state, &a).await;
    dienst::zuweisung_melden(&state, &a, &a.zustaendig, ich).await;
    Ok((
        StatusCode::CREATED,
        Json(dienst::fuer(&state.pool, vec![a], ich).await?.remove(0)),
    ))
}

async fn sichtbar(state: &AppState, id: Uuid, person: Uuid) -> AppResult<AufgabeDto> {
    let a = dienst::dto(&state.pool, id).await?;
    dienst::mitglied(&state.pool, a.conversation_id, person).await?;
    Ok(a)
}

async fn einzeln(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<AufgabeDto>> {
    let a = sichtbar(&state, id, user.id()).await?;
    Ok(Json(
        dienst::fuer(&state.pool, vec![a], user.id())
            .await?
            .remove(0),
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Aendern {
    titel: Option<String>,
    #[serde(default, deserialize_with = "super::double_option")]
    beschreibung: Option<Option<String>>,
    zustaendig: Option<Vec<Uuid>>,
    wer_will: Option<bool>,
    #[serde(default, deserialize_with = "super::double_option")]
    frist: Option<Option<DateTime<Utc>>>,
    #[serde(default, deserialize_with = "super::double_option")]
    event_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "super::double_option")]
    erinnern_min: Option<Option<i32>>,
    #[serde(default, deserialize_with = "super::double_option")]
    prioritaet: Option<Option<i16>>,
    /// `updatedAt` der Fassung, die bearbeitet wurde. Ist die Aufgabe
    /// inzwischen geändert (auch übernommen oder abgehakt), gibt es 409 statt
    /// stillschweigend fremde Änderungen zu überschreiben.
    stand: Option<DateTime<Utc>>,
}

async fn aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Aendern>,
) -> AppResult<Json<AufgabeDto>> {
    let ich = user.id();
    /*
     * Erst lesen, dann sperren und vergleichen: Ein gleichzeitiges Ändern oder
     * „Übernehmen“ (sperrt dieselbe Zeile) läuft so nacheinander statt mit
     * veralteten Werten darüber. Hat sich die Zeile dazwischen bewegt, noch
     * einmal von vorn – unter der Sperre zu lesen bräuchte eine zweite
     * Verbindung, und darauf warten bei kleinem Vorrat alle.
     */
    let mut versuche = 0;
    let (mut tx, alt) = loop {
        let alt = sichtbar(&state, id, ich).await?;
        let mut tx = state.pool.begin().await?;
        let stand: Option<DateTime<Utc>> =
            sqlx::query_scalar("select updated_at from aufgaben where id = $1 for update")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
        match stand {
            None => return Err(AppError::not_found("Aufgabe nicht gefunden")),
            Some(stand) if stand == alt.updated_at => break (tx, alt),
            Some(_) if versuche >= 5 => {
                return Err(AppError::conflict(
                    "Die Aufgabe wird gerade geändert. Bitte gleich nochmal versuchen.",
                ))
            }
            Some(_) => versuche += 1,
        }
    };
    if e.stand.is_some_and(|stand| stand != alt.updated_at) {
        return Err(AppError::conflict(
            "Die Aufgabe wurde inzwischen geändert. Bitte neu öffnen und nochmal versuchen.",
        ));
    }
    if !dienst::rechte_von(&mut *tx, &alt, ich).await?.bearbeiten {
        return Err(AppError::forbidden(
            "Ändern dürfen Ersteller, Zuständige und Admins.",
        ));
    }
    let titel = e.titel.as_deref().map(str::trim).map(str::to_string);
    let beschreibung = e.beschreibung.map(clean);
    felder_pruefen(
        titel.as_deref(),
        beschreibung.clone().flatten().as_deref(),
        e.erinnern_min.flatten(),
        e.prioritaet.flatten(),
    )?;
    let zustaendig = e.zustaendig.as_deref().map(eindeutig);
    if let Some(z) = &zustaendig {
        dienst::zustaendige_pruefen(&mut *tx, alt.conversation_id, z).await?;
    }
    let mut frist = e.frist.unwrap_or(alt.frist);
    let event_id = e.event_id.unwrap_or(alt.event_id);
    if let Some(Some(termin)) = e.event_id {
        if Some(termin) != alt.event_id {
            let beginn = termin_pruefen(&state, termin, ich).await?;
            if e.frist.is_none() && frist.is_none() {
                frist = Some(beginn);
            }
        }
    }
    let erinnern_min = e.erinnern_min.unwrap_or(alt.erinnern_min);
    if erinnern_min.is_some() && frist.is_none() {
        return Err(AppError::bad_request("Eine Erinnerung braucht eine Frist."));
    }
    let neu_zust = zustaendig.clone().unwrap_or_else(|| alt.zustaendig.clone());
    let wer_will = e.wer_will.unwrap_or(alt.wer_will) && neu_zust.is_empty();

    sqlx::query(
        "update aufgaben set titel = coalesce($2, titel), beschreibung = $3, wer_will = $4,
                frist = $5, event_id = $6, erinnern_min = $7, prioritaet = $8, updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(&titel)
    .bind(beschreibung.unwrap_or(alt.beschreibung.clone()))
    .bind(wer_will)
    .bind(frist)
    .bind(event_id)
    .bind(erinnern_min)
    .bind(e.prioritaet.unwrap_or(alt.prioritaet))
    .execute(&mut *tx)
    .await?;
    if let Some(z) = &zustaendig {
        sqlx::query("delete from aufgabe_zustaendige where aufgabe_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "insert into aufgabe_zustaendige (aufgabe_id, user_id) select $1, unnest($2::uuid[])",
        )
        .bind(id)
        .bind(z)
        .execute(&mut *tx)
        .await?;
    }
    let titel_neu = titel.as_ref().filter(|t| **t != alt.titel);
    if let (Some(t), Some(nachricht)) = (titel_neu, alt.message_id) {
        sqlx::query("update messages set body = $2 where id = $1")
            .bind(nachricht)
            .bind(kartentext(t))
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    if titel_neu.is_some() {
        crate::services::messages::republish_message(&state, alt.message_id, ich).await?;
    }
    let a = dienst::dto(&state.pool, id).await?;
    dienst::melden(&state, &a).await;
    let hinzu: Vec<Uuid> = a
        .zustaendig
        .iter()
        .copied()
        .filter(|p| !alt.zustaendig.contains(p))
        .collect();
    dienst::zuweisung_melden(&state, &a, &hinzu, ich).await;
    Ok(Json(
        dienst::fuer(&state.pool, vec![a], ich).await?.remove(0),
    ))
}

async fn loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let ich = user.id();
    let a = sichtbar(&state, id, ich).await?;
    if !dienst::rechte_von(&state.pool, &a, ich).await?.loeschen {
        return Err(AppError::forbidden(
            "Löschen dürfen der Ersteller und Admins.",
        ));
    }
    sqlx::query("delete from aufgaben where id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    // Die Karte bleibt als Hinweis stehen, zeigt aber „gelöscht“ (die App
    // bekommt 404 beim Laden und `aufgabe.deleted` live).
    dienst::geloescht_melden(&state, a.conversation_id, id).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn uebernehmen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<AufgabeDto>> {
    let ich = user.id();
    let a = sichtbar(&state, id, ich).await?;
    let mut tx = state.pool.begin().await?;
    // Unter Sperre: Zwei, die gleichzeitig übernehmen, sind nicht beide allein
    // zuständig – der Zweite sieht die vergebene Aufgabe.
    let zeile = sqlx::query_as::<_, AufgabeRow>("select * from aufgaben where id = $1 for update")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("Aufgabe nicht gefunden"))?;
    let zust: Vec<Uuid> =
        sqlx::query_scalar("select user_id from aufgabe_zustaendige where aufgabe_id = $1")
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    let admin = dienst::mitglied(&mut *tx, a.conversation_id, ich).await?;
    let r = dienst::rechte(
        ich,
        zeile.created_by,
        admin,
        zeile.wer_will,
        &zust,
        zeile.erledigt_at.is_some(),
    );
    if !r.uebernehmen {
        return Err(AppError::conflict(if zust.contains(&ich) {
            "Du bist schon zuständig."
        } else {
            "Die Aufgabe ist schon vergeben."
        }));
    }
    sqlx::query("insert into aufgabe_zustaendige (aufgabe_id, user_id) values ($1, $2)")
        .bind(id)
        .bind(ich)
        .execute(&mut *tx)
        .await?;
    sqlx::query("update aufgaben set wer_will = false, updated_at = now() where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let a = dienst::dto(&state.pool, id).await?;
    dienst::melden(&state, &a).await;
    Ok(Json(
        dienst::fuer(&state.pool, vec![a], ich).await?.remove(0),
    ))
}

/// Der Stand, den der Client sah (`updatedAt`), als Kopfzeile – von Änderungen,
/// die offline entstanden und jetzt nachgespielt werden (`lib/warteschlange.ts`).
pub const STAND_KOPF: &str = "x-initiative-stand";

fn gesehener_stand(kopf: &HeaderMap) -> AppResult<Option<DateTime<Utc>>> {
    let Some(wert) = kopf.get(STAND_KOPF) else {
        return Ok(None);
    };
    wert.to_str()
        .ok()
        .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
        .map(|t| Some(t.with_timezone(&Utc)))
        .ok_or_else(|| AppError::bad_request("Ungültiger Stand"))
}

/// Abhaken oder wieder öffnen – genau einmal wirksam.
///
/// Die Änderung ist EINE bedingte Anweisung: Sie trifft nur, wenn die Aufgabe
/// nicht schon so steht (und, mit `stand`, seither niemand sie geändert hat).
/// Ein zweites Nachspielen derselben Absicht – Antwort verloren, App
/// abgestürzt – trifft nichts mehr: kein zweites `erledigt_at`, keine zweite
/// Mitteilung. Ob sie traf, sagt die Anweisung selbst (`rows_affected`), nicht
/// ein Lesen davor, das ein gleichzeitiger Aufruf überholen könnte.
async fn erledigt_setzen(
    state: &AppState,
    id: Uuid,
    ich: Uuid,
    erledigt: bool,
    stand: Option<DateTime<Utc>>,
) -> AppResult<AufgabeDto> {
    let a = sichtbar(state, id, ich).await?;
    if !dienst::rechte_von(&state.pool, &a, ich).await?.abhaken {
        return Err(AppError::forbidden(
            "Abhaken dürfen Zuständige, Ersteller und Admins.",
        ));
    }
    // Millisekunden: So genau trägt der Client den Stand zurück.
    let getroffen = sqlx::query(
        "update aufgaben
            set erledigt_at = case when $2 then now() end,
                erledigt_von = case when $2 then $3 end,
                updated_at = now()
          where id = $1
            and (erledigt_at is not null) <> $2
            and ($4::timestamptz is null
                 or date_trunc('milliseconds', updated_at) <= date_trunc('milliseconds', $4))",
    )
    .bind(id)
    .bind(erledigt)
    .bind(ich)
    .bind(stand)
    .execute(&state.pool)
    .await?
    .rows_affected()
        == 1;
    if !getroffen {
        // Steht sie schon so, ist das kein Fehler (Wiederholung). Sonst hat
        // jemand sie inzwischen geändert – dessen Stand gilt.
        let jetzt: Option<bool> =
            sqlx::query_scalar("select erledigt_at is not null from aufgaben where id = $1")
                .bind(id)
                .fetch_optional(&state.pool)
                .await?;
        match jetzt {
            None => return Err(AppError::not_found("Aufgabe nicht gefunden")),
            Some(steht) if steht != erledigt => {
                return Err(AppError::conflict("Die Aufgabe wurde inzwischen geändert"))
            }
            Some(_) => {}
        }
    }
    let neu = dienst::dto(&state.pool, id).await?;
    if getroffen {
        dienst::melden(state, &neu).await;
    }
    if erledigt && getroffen {
        // Der Ersteller erfährt, dass seine Aufgabe erledigt ist.
        if let Some(ersteller) = neu.created_by.filter(|e| *e != ich) {
            let name = dienst::anzeigename(&state.pool, ich).await;
            dienst::mitteilen(
                state,
                Some(neu.conversation_id),
                &[ersteller],
                format!("aufgabe:{id}"),
                dienst::ziel(&neu),
                &format!("{name} hat „{}“ erledigt", neu.titel),
                "Eine Aufgabe wurde erledigt",
            )
            .await;
        }
    }
    Ok(dienst::fuer(&state.pool, vec![neu], ich).await?.remove(0))
}

async fn abhaken(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    kopf: HeaderMap,
) -> AppResult<Json<AufgabeDto>> {
    let stand = gesehener_stand(&kopf)?;
    Ok(Json(
        erledigt_setzen(&state, id, user.id(), true, stand).await?,
    ))
}

async fn oeffnen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    kopf: HeaderMap,
) -> AppResult<Json<AufgabeDto>> {
    let stand = gesehener_stand(&kopf)?;
    Ok(Json(
        erledigt_setzen(&state, id, user.id(), false, stand).await?,
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Filter {
    /// `offen`, `erledigt` oder `alle` (Vorgabe).
    status: Option<String>,
    #[serde(default)]
    meine: bool,
}

const LISTE_MAX: i64 = 500;

async fn im_chat(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
    Query(f): Query<Filter>,
) -> AppResult<Json<ListResult<AufgabeDto>>> {
    let ich = user.id();
    dienst::mitglied(&state.pool, chat, ich).await?;
    let zeilen = sqlx::query_as::<_, AufgabeRow>(
        "select a.* from aufgaben a
          where a.conversation_id = $1
            and ($2 = 'alle' or ($2 = 'offen') = (a.erledigt_at is null))
            and (not $3 or exists (select 1 from aufgabe_zustaendige z
                                    where z.aufgabe_id = a.id and z.user_id = $4))
          order by a.erledigt_at is not null, a.frist nulls last, a.created_at desc
          limit $5",
    )
    .bind(chat)
    .bind(f.status.as_deref().unwrap_or("alle"))
    .bind(f.meine)
    .bind(ich)
    .bind(LISTE_MAX)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult {
        items: dienst::fuer(
            &state.pool,
            dienst::zu_dtos(&state.pool, &zeilen).await?,
            ich,
        )
        .await?,
        next_cursor: None,
    }))
}

/// Über alle Chats: was mir zugewiesen ist – nur aus Chats, in denen ich noch
/// bin. Erledigtes der letzten 30 Tage, damit „abgehakt“ nicht sofort verschwindet.
async fn meine(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<ListResult<AufgabeDto>>> {
    let ich = user.id();
    let zeilen = sqlx::query_as::<_, AufgabeRow>(
        "select a.* from aufgaben a
          join aufgabe_zustaendige z on z.aufgabe_id = a.id and z.user_id = $1
          join conversation_members cm on cm.conversation_id = a.conversation_id
                                      and cm.user_id = $1
          where a.erledigt_at is null or a.erledigt_at > now() - interval '30 days'
          order by a.erledigt_at is not null, a.frist nulls last, a.created_at desc
          limit $2",
    )
    .bind(user.id())
    .bind(LISTE_MAX)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult {
        items: dienst::fuer(
            &state.pool,
            dienst::zu_dtos(&state.pool, &zeilen).await?,
            ich,
        )
        .await?,
        next_cursor: None,
    }))
}

/// Die Aufgaben am Termin – für Eingeladene, und davon nur die aus Chats, in
/// denen sie Mitglied sind.
async fn am_termin(
    State(state): State<AppState>,
    user: AuthUser,
    Path(termin): Path<Uuid>,
) -> AppResult<Json<ListResult<AufgabeDto>>> {
    let ich = user.id();
    termin_pruefen(&state, termin, ich).await?;
    let zeilen = sqlx::query_as::<_, AufgabeRow>(
        "select a.* from aufgaben a
          join conversation_members cm on cm.conversation_id = a.conversation_id
                                      and cm.user_id = $2
          where a.event_id = $1
          order by a.erledigt_at is not null, a.frist nulls last, a.created_at
          limit $3",
    )
    .bind(termin)
    .bind(ich)
    .bind(LISTE_MAX)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult {
        items: dienst::fuer(
            &state.pool,
            dienst::zu_dtos(&state.pool, &zeilen).await?,
            ich,
        )
        .await?,
        next_cursor: None,
    }))
}
