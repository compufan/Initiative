//! Ausleihe und Inventar je Chat – die Regeln stehen in
//! [`crate::services::ausleihe`].

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::dto::ListResult;
use crate::error::{AppError, AppResult};
use crate::modules::double_option;
use crate::services::ausleihe::{
    self as dienst, bezeichnung, AusleiheDto, AusleiheRow, GegenstandDto, GegenstandRow,
    AUSLEIHE_SPALTEN, KURZ_MAX, MENGE_MAX, NAME_MAX, TEXT_MAX,
};
use crate::state::AppState;
use crate::validate::{clean, Validator};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/inventar", post(anlegen))
        .route("/inventar/meine", get(meine))
        .route(
            "/inventar/{id}",
            get(einzeln).patch(aendern).delete(loeschen),
        )
        .route("/inventar/{id}/ausleihen", post(ausleihen))
        .route("/conversations/{id}/inventar", get(im_chat))
        .route("/ausleihen/{id}", patch(ausleihe_aendern))
        .route("/ausleihen/{id}/bestaetigen", post(bestaetigen))
        .route("/ausleihen/{id}/ablehnen", post(ablehnen))
        .route("/ausleihen/{id}/stornieren", post(stornieren))
        .route("/ausleihen/{id}/uebergeben", post(uebergeben))
        .route("/ausleihen/{id}/zurueckgeben", post(zurueckgeben))
        .route("/ausleihen/{id}/empfangen", post(empfangen))
        .route("/ausleihen/{id}/zurueckfordern", post(zurueckfordern))
}

/// Ein Zeitpunkt „jetzt“ für alle Prüfungen einer Anfrage – aus der
/// Datenbank, damit er zu `now()` in den Abfragen passt.
async fn jetzt(state: &AppState) -> DateTime<Utc> {
    sqlx::query_scalar("select now()")
        .fetch_one(&state.pool)
        .await
        .unwrap_or_else(|_| Utc::now())
}

/// Ab wann eine Ausleihe als Reservierung gilt: Beginn deutlich in der Zukunft.
fn in_zukunft(von: DateTime<Utc>, jetzt: DateTime<Utc>) -> bool {
    von > jetzt + chrono::Duration::minutes(5)
}

/* ---------- Gegenstände ----------------------------------------------------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Anlegen {
    conversation_id: Uuid,
    name: String,
    beschreibung: Option<String>,
    kategorie: Option<String>,
    menge: Option<i32>,
    lagerort: Option<String>,
    /// Fehlt: ich. `gruppe: true`: der Gruppe.
    besitzer_id: Option<Uuid>,
    #[serde(default)]
    gruppe: bool,
    zustand: Option<String>,
    foto_id: Option<Uuid>,
}

struct Felder<'a> {
    name: Option<&'a str>,
    beschreibung: Option<&'a str>,
    kategorie: Option<&'a str>,
    lagerort: Option<&'a str>,
    zustand: Option<&'a str>,
    menge: Option<i32>,
}

fn felder_pruefen(f: Felder<'_>) -> AppResult<()> {
    let mut v = Validator::new();
    if let Some(n) = f.name {
        v.length("name", n, 1, NAME_MAX);
    }
    for (feld, wert, max) in [
        ("beschreibung", f.beschreibung, TEXT_MAX),
        ("kategorie", f.kategorie, KURZ_MAX),
        ("lagerort", f.lagerort, KURZ_MAX),
        ("zustand", f.zustand, TEXT_MAX),
    ] {
        if let Some(w) = wert {
            v.length(feld, w, 0, max);
        }
    }
    if let Some(m) = f.menge {
        v.require("menge", (1..=MENGE_MAX).contains(&m), "zwischen 1 und 9999");
    }
    v.finish()
}

/// Ein Bild muss der Person gehören, die es setzt: Über das Inventar sehen es
/// alle Mitglieder, und den Kreis eines fremden Bildes zu erweitern, darf nur
/// sein Besitzer (wie beim Beleg in der Kasse, `services::zugriff`).
async fn foto_pruefen(state: &AppState, foto: Uuid, ich: Uuid) -> AppResult<()> {
    let zeile: Option<(Option<Uuid>, String)> = sqlx::query_as(
        "select besitzer_id, kind from attachments where id = $1 and status = 'ready'",
    )
    .bind(foto)
    .fetch_optional(&state.pool)
    .await?;
    match zeile {
        None => Err(AppError::not_found(
            "Bild nicht gefunden oder noch nicht fertig",
        )),
        Some((b, _)) if b != Some(ich) => Err(AppError::forbidden(
            "Als Bild geht nur eines, das du selbst hochgeladen hast",
        )),
        Some((_, kind)) if kind != "image" => Err(AppError::bad_request("Das ist kein Bild")),
        Some(_) => Ok(()),
    }
}

/// Wem der Gegenstand gehören soll. Sich selbst darf jedes Mitglied eintragen;
/// die Gruppe auch der Inventarwart (Amt mit dem Bündel „inventar“), ein
/// anderes Mitglied nur Admins.
async fn besitzer_pruefen(
    state: &AppState,
    chat: Uuid,
    ich: Uuid,
    admin: bool,
    besitzer: Option<Uuid>,
) -> AppResult<()> {
    if besitzer == Some(ich) {
        return Ok(());
    }
    if besitzer.is_none() && dienst::inventarwart(&state.pool, chat, ich).await? {
        return Ok(());
    }
    if !admin {
        return Err(AppError::forbidden(
            "Für die Gruppe oder für andere eintragen dürfen nur Admins.",
        ));
    }
    if let Some(b) = besitzer {
        if !dienst::ist_mitglied(&state.pool, chat, b).await? {
            return Err(AppError::bad_request(
                "Besitzer kann nur ein Mitglied des Chats sein.",
            ));
        }
    }
    Ok(())
}

async fn anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(e): Json<Anlegen>,
) -> AppResult<(StatusCode, Json<GegenstandDto>)> {
    let ich = user.id();
    let mitglied =
        crate::services::conversations::senden_erlaubt(&state.pool, e.conversation_id, ich, None)
            .await?;
    let admin = mitglied.role != "member";
    let name = e.name.trim().to_string();
    let (beschreibung, kategorie, lagerort, zustand) = (
        clean(e.beschreibung),
        clean(e.kategorie),
        clean(e.lagerort),
        clean(e.zustand),
    );
    felder_pruefen(Felder {
        name: Some(&name),
        beschreibung: beschreibung.as_deref(),
        kategorie: kategorie.as_deref(),
        lagerort: lagerort.as_deref(),
        zustand: zustand.as_deref(),
        menge: e.menge,
    })?;
    let besitzer = if e.gruppe {
        None
    } else {
        Some(e.besitzer_id.unwrap_or(ich))
    };
    besitzer_pruefen(&state, e.conversation_id, ich, admin, besitzer).await?;
    if let Some(f) = e.foto_id {
        foto_pruefen(&state, f, ich).await?;
    }
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into inventar_gegenstaende (id, conversation_id, name, beschreibung, kategorie,
                menge, lagerort, besitzer_id, zustand, foto_id, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    )
    .bind(id)
    .bind(e.conversation_id)
    .bind(&name)
    .bind(&beschreibung)
    .bind(&kategorie)
    .bind(e.menge.unwrap_or(1))
    .bind(&lagerort)
    .bind(besitzer)
    .bind(&zustand)
    .bind(e.foto_id)
    .bind(ich)
    .execute(&state.pool)
    .await?;
    dienst::melden(&state, e.conversation_id, id).await;
    Ok((
        StatusCode::CREATED,
        Json(dienst::dto(&state, id, ich).await?),
    ))
}

/// Gegenstand laden und Mitgliedschaft prüfen (sonst 404).
async fn sichtbar(state: &AppState, id: Uuid, ich: Uuid) -> AppResult<GegenstandRow> {
    let g = dienst::gegenstand(&state.pool, id).await?;
    dienst::mitglied(&state.pool, g.conversation_id, ich).await?;
    Ok(g)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Einzeln {
    #[serde(flatten)]
    gegenstand: GegenstandDto,
    /// Abgeschlossene Ausleihen, neueste zuerst.
    verlauf: Vec<AusleiheDto>,
}

const VERLAUF_MAX: i64 = 100;

async fn einzeln(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Einzeln>> {
    let ich = user.id();
    let g = sichtbar(&state, id, ich).await?;
    let gegenstand = dienst::zu_dtos(&state, std::slice::from_ref(&g), ich)
        .await?
        .remove(0);
    let verlauf = dienst::ausleihen_dtos(&state.pool, &[id], false, VERLAUF_MAX).await?;
    Ok(Json(Einzeln {
        gegenstand,
        verlauf,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Aendern {
    name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    beschreibung: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    kategorie: Option<Option<String>>,
    menge: Option<i32>,
    #[serde(default, deserialize_with = "double_option")]
    lagerort: Option<Option<String>>,
    /// `null` = der Gruppe.
    #[serde(default, deserialize_with = "double_option")]
    besitzer_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "double_option")]
    zustand: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    foto_id: Option<Option<Uuid>>,
}

async fn aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Aendern>,
) -> AppResult<Json<GegenstandDto>> {
    let ich = user.id();
    let alt = sichtbar(&state, id, ich).await?;
    let admin = dienst::mitglied(&state.pool, alt.conversation_id, ich).await?;
    if !dienst::rechte_von(&state.pool, &alt, ich).await?.verwalten {
        return Err(AppError::forbidden(
            "Ändern dürfen der Besitzer und die Admins.",
        ));
    }
    let name = e.name.as_deref().map(str::trim).map(str::to_string);
    let beschreibung = e.beschreibung.map(clean);
    let kategorie = e.kategorie.map(clean);
    let lagerort = e.lagerort.map(clean);
    let zustand = e.zustand.map(clean);
    felder_pruefen(Felder {
        name: name.as_deref(),
        beschreibung: beschreibung.clone().flatten().as_deref(),
        kategorie: kategorie.clone().flatten().as_deref(),
        lagerort: lagerort.clone().flatten().as_deref(),
        zustand: zustand.clone().flatten().as_deref(),
        menge: e.menge,
    })?;
    if let Some(neu) = e.besitzer_id {
        if neu != alt.besitzer_id {
            // Der Inventarwart verwaltet Gruppeneigentum, verschenkt es aber
            // nicht – auch nicht an sich selbst.
            if !admin && alt.besitzer_id != Some(ich) && neu.is_some() {
                return Err(AppError::forbidden(
                    "Eigentum der Gruppe übertragen dürfen nur Admins.",
                ));
            }
            // Eigentum übertragen (an andere oder an die Gruppe) nur Admins.
            besitzer_pruefen(&state, alt.conversation_id, ich, admin, neu).await?;
        }
    }
    if let Some(Some(f)) = e.foto_id {
        if Some(f) != alt.foto_id {
            foto_pruefen(&state, f, ich).await?;
        }
    }
    let mut tx = state.pool.begin().await?;
    let g = sqlx::query_as::<_, GegenstandRow>(
        "select * from inventar_gegenstaende where id = $1 for update",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if let Some(m) = e.menge.filter(|m| *m < g.menge) {
        // Weniger Stück als von jetzt an belegt sind, gibt es nicht.
        let jetzt = jetzt(&state).await;
        let frei = dienst::frei_im_zeitraum(&mut tx, &g, jetzt, None, None, jetzt).await?;
        let belegt = g.menge - frei;
        if m < belegt {
            return Err(AppError::conflict(format!(
                "Es sind gerade {belegt} ausgeliehen oder reserviert."
            )));
        }
    }
    sqlx::query(
        "update inventar_gegenstaende set
            name = coalesce($2, name),
            beschreibung = case when $3 then $4 else beschreibung end,
            kategorie = case when $5 then $6 else kategorie end,
            menge = coalesce($7, menge),
            lagerort = case when $8 then $9 else lagerort end,
            besitzer_id = case when $10 then $11 else besitzer_id end,
            zustand = case when $12 then $13 else zustand end,
            foto_id = case when $14 then $15 else foto_id end,
            updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(&name)
    .bind(beschreibung.is_some())
    .bind(beschreibung.flatten())
    .bind(kategorie.is_some())
    .bind(kategorie.flatten())
    .bind(e.menge)
    .bind(lagerort.is_some())
    .bind(lagerort.flatten())
    .bind(e.besitzer_id.is_some())
    .bind(e.besitzer_id.flatten())
    .bind(zustand.is_some())
    .bind(zustand.flatten())
    .bind(e.foto_id.is_some())
    .bind(e.foto_id.flatten())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    dienst::melden(&state, alt.conversation_id, id).await;
    Ok(Json(dienst::dto(&state, id, ich).await?))
}

async fn loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let ich = user.id();
    let g = sichtbar(&state, id, ich).await?;
    if !dienst::rechte_von(&state.pool, &g, ich).await?.verwalten {
        return Err(AppError::forbidden(
            "Löschen dürfen der Besitzer und die Admins.",
        ));
    }
    let mut tx = state.pool.begin().await?;
    sqlx::query("select 1 from inventar_gegenstaende where id = $1 for update")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let unterwegs: bool = sqlx::query_scalar(
        "select exists (select 1 from inventar_ausleihen
                         where gegenstand_id = $1 and status in ('ausgeliehen', 'rueckgabe'))",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if unterwegs {
        return Err(AppError::conflict(
            "Noch ausgeliehen – erst die Rückgabe bestätigen.",
        ));
    }
    sqlx::query("delete from inventar_gegenstaende where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    dienst::melden(&state, g.conversation_id, id).await;
    Ok(StatusCode::NO_CONTENT)
}

const LISTE_MAX: i64 = 1000;

async fn im_chat(
    State(state): State<AppState>,
    user: AuthUser,
    Path(chat): Path<Uuid>,
) -> AppResult<Json<ListResult<GegenstandDto>>> {
    let ich = user.id();
    dienst::mitglied(&state.pool, chat, ich).await?;
    let zeilen = sqlx::query_as::<_, GegenstandRow>(
        "select * from inventar_gegenstaende where conversation_id = $1
          order by lower(coalesce(kategorie, '')), lower(name), id limit $2",
    )
    .bind(chat)
    .bind(LISTE_MAX)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult {
        items: dienst::zu_dtos(&state, &zeilen, ich).await?,
        next_cursor: None,
    }))
}

/// „Was habe ich“ über alle Chats, in denen ich noch bin: Gegenstände mit
/// einer offenen Ausleihe auf mich.
async fn meine(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<ListResult<GegenstandDto>>> {
    let ich = user.id();
    let zeilen = sqlx::query_as::<_, GegenstandRow>(
        "select g.* from inventar_gegenstaende g
          join conversation_members cm on cm.conversation_id = g.conversation_id
                                      and cm.user_id = $1
          where exists (select 1 from inventar_ausleihen a
                         where a.gegenstand_id = g.id and a.entleiher_id = $1
                           and a.status in ('angefragt', 'reserviert', 'ausgeliehen', 'rueckgabe'))
          order by lower(g.name), g.id limit $2",
    )
    .bind(ich)
    .bind(LISTE_MAX)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult {
        items: dienst::zu_dtos(&state, &zeilen, ich).await?,
        next_cursor: None,
    }))
}

/* ---------- Ausleihen ------------------------------------------------------- */

/// Ist die Person zum Termin eingeladen (wie bei den Aufgaben)?
async fn termin_pruefen(state: &AppState, termin: Uuid, person: Uuid) -> AppResult<()> {
    let row = crate::services::calendar::require_event(state, termin).await?;
    crate::services::events::assert_attendee(&state.pool, &row, person).await?;
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ausleihen {
    menge: Option<i32>,
    /// Fehlt oder vorbei: ab jetzt. In der Zukunft: eine Reservierung.
    von: Option<DateTime<Utc>>,
    bis: Option<DateTime<Utc>>,
    notiz: Option<String>,
    event_id: Option<Uuid>,
    /// Direkt an jemand anderen verleihen (nur wer verwaltet).
    entleiher_id: Option<Uuid>,
}

async fn gesperrt(conn: &mut sqlx::PgConnection, id: Uuid) -> AppResult<GegenstandRow> {
    sqlx::query_as::<_, GegenstandRow>(
        "select * from inventar_gegenstaende where id = $1 for update",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::not_found("Gegenstand nicht gefunden"))
}

async fn ausleihen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Ausleihen>,
) -> AppResult<(StatusCode, Json<GegenstandDto>)> {
    let ich = user.id();
    let g = sichtbar(&state, id, ich).await?;
    let rechte = dienst::rechte_von(&state.pool, &g, ich).await?;
    let entleiher = e.entleiher_id.unwrap_or(ich);
    if entleiher != ich {
        if !rechte.verwalten {
            return Err(AppError::forbidden(
                "An andere verleihen dürfen der Besitzer und die Admins.",
            ));
        }
        if !dienst::ist_mitglied(&state.pool, g.conversation_id, entleiher).await? {
            return Err(AppError::bad_request(
                "Ausleihen können nur Mitglieder des Chats.",
            ));
        }
    }
    if g.besitzer_id == Some(entleiher) {
        return Err(AppError::bad_request("Das gehört schon dir."));
    }
    let menge = e.menge.unwrap_or(1);
    let notiz = clean(e.notiz);
    let mut v = Validator::new();
    v.require(
        "menge",
        (1..=MENGE_MAX).contains(&menge),
        "zwischen 1 und 9999",
    );
    if let Some(n) = &notiz {
        v.length("notiz", n, 0, TEXT_MAX);
    }
    v.finish()?;
    if let Some(t) = e.event_id {
        termin_pruefen(&state, t, ich).await?;
    }
    let jetzt = jetzt(&state).await;
    let von = e.von.filter(|v| *v > jetzt).unwrap_or(jetzt);
    let zukunft = in_zukunft(von, jetzt);
    if e.bis.is_some_and(|b| b <= von) {
        return Err(AppError::bad_request(
            "Das Rückgabedatum muss nach dem Beginn liegen.",
        ));
    }
    if zukunft && e.bis.is_none() {
        return Err(AppError::bad_request(
            "Eine Reservierung braucht ein Rückgabedatum.",
        ));
    }
    // Wer verwaltet, verleiht direkt; alle anderen fragen an.
    let status = match (rechte.verwalten, zukunft) {
        (true, true) => "reserviert",
        (true, false) => "ausgeliehen",
        (false, _) => "angefragt",
    };
    let mut tx = state.pool.begin().await?;
    let g = gesperrt(&mut tx, id).await?;
    dienst::frei_pruefen(&mut tx, &g, menge, von, e.bis, None, jetzt).await?;
    let neu = Uuid::now_v7();
    sqlx::query(
        "insert into inventar_ausleihen (id, gegenstand_id, entleiher_id, menge, status, von, bis,
                notiz, event_id, angelegt_von, bestaetigt_von, bestaetigt_at, ausgegeben_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 case when $5 <> 'angefragt' then $10 end,
                 case when $5 <> 'angefragt' then $11 end,
                 case when $5 = 'ausgeliehen' then $11 end)",
    )
    .bind(neu)
    .bind(id)
    .bind(entleiher)
    .bind(menge)
    .bind(status)
    .bind(von)
    .bind(e.bis)
    .bind(&notiz)
    .bind(e.event_id)
    .bind(ich)
    .bind(jetzt)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let was = bezeichnung(&g.name, menge);
    let name = dienst::name_von(&state, ich).await;
    if status == "angefragt" {
        let an = dienst::verantwortliche(&state.pool, &g).await?;
        let art = if zukunft { "reservieren" } else { "ausleihen" };
        dienst::mitteilung(
            &state,
            &g,
            &an,
            Some(ich),
            &format!("{name} möchte {was} {art}"),
            "Neue Anfrage zum Ausleihen",
        )
        .await;
    } else if entleiher != ich {
        let art = if zukunft {
            "für dich reserviert"
        } else {
            "an dich verliehen"
        };
        dienst::mitteilung(
            &state,
            &g,
            &[entleiher],
            Some(ich),
            &format!("{name} hat {was} {art}"),
            "Neues zu einer Ausleihe",
        )
        .await;
    }
    dienst::melden(&state, g.conversation_id, id).await;
    Ok((
        StatusCode::CREATED,
        Json(dienst::dto(&state, id, ich).await?),
    ))
}

/// Ausleihe, ihr Gegenstand und meine Rechte daran – unter Sperre des
/// Gegenstands, damit zwei Bestätigungen nicht zusammen überbuchen.
struct Griff {
    tx: sqlx::Transaction<'static, sqlx::Postgres>,
    g: GegenstandRow,
    a: AusleiheRow,
    rechte: dienst::Rechte,
    jetzt: DateTime<Utc>,
}

async fn greifen(state: &AppState, id: Uuid, ich: Uuid) -> AppResult<Griff> {
    let vorab = dienst::ausleihe(&state.pool, id).await?;
    let g = sichtbar(state, vorab.gegenstand_id, ich).await?;
    let rechte = dienst::rechte_von(&state.pool, &g, ich).await?;
    let jetzt = jetzt(state).await;
    let mut tx = state.pool.begin().await?;
    let g = gesperrt(&mut tx, g.id).await?;
    let a = sqlx::query_as::<_, AusleiheRow>(&format!(
        "select {AUSLEIHE_SPALTEN} from inventar_ausleihen a where a.id = $1 for update"
    ))
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    Ok(Griff {
        tx,
        g,
        a,
        rechte,
        jetzt,
    })
}

fn nur_verwalten(r: &dienst::Rechte) -> AppResult<()> {
    if r.verwalten {
        Ok(())
    } else {
        Err(AppError::forbidden(
            "Das dürfen der Besitzer und die Admins.",
        ))
    }
}

fn status_noetig(a: &AusleiheRow, erlaubt: &[&str], sonst: &str) -> AppResult<()> {
    if erlaubt.contains(&a.status.as_str()) {
        Ok(())
    } else {
        Err(AppError::conflict(sonst.to_string()))
    }
}

/// Abschluss jeder Aktion: Stand an alle, die neue Fassung an mich.
async fn fertig(state: &AppState, g: &GegenstandRow, ich: Uuid) -> AppResult<Json<GegenstandDto>> {
    dienst::melden(state, g.conversation_id, g.id).await;
    Ok(Json(dienst::dto(state, g.id, ich).await?))
}

async fn bestaetigen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<GegenstandDto>> {
    let ich = user.id();
    let Griff {
        mut tx,
        g,
        a,
        rechte,
        jetzt,
    } = greifen(&state, id, ich).await?;
    nur_verwalten(&rechte)?;
    status_noetig(&a, &["angefragt"], "Die Anfrage ist schon beantwortet.")?;
    let Some(entleiher) = a.entleiher_id else {
        return Err(AppError::conflict("Das Konto gibt es nicht mehr."));
    };
    if !dienst::ist_mitglied(&state.pool, g.conversation_id, entleiher).await? {
        return Err(AppError::conflict("Die Person ist nicht mehr im Chat."));
    }
    let zukunft = in_zukunft(a.von, jetzt);
    let von = if zukunft { a.von } else { jetzt };
    if a.bis.is_some_and(|b| b <= von) {
        return Err(AppError::conflict("Der Zeitraum ist schon vorbei."));
    }
    dienst::frei_pruefen(&mut tx, &g, a.menge, von, a.bis, Some(a.id), jetzt).await?;
    sqlx::query(
        "update inventar_ausleihen set status = $2, von = $3, bestaetigt_von = $4,
                bestaetigt_at = $5, ausgegeben_at = case when $2 = 'ausgeliehen' then $5 end,
                updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(if zukunft { "reserviert" } else { "ausgeliehen" })
    .bind(von)
    .bind(ich)
    .bind(jetzt)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let name = dienst::name_von(&state, ich).await;
    let was = bezeichnung(&g.name, a.menge);
    dienst::mitteilung(
        &state,
        &g,
        &[entleiher],
        Some(ich),
        &if zukunft {
            format!("{name} hat deine Reservierung von {was} bestätigt")
        } else {
            format!("{name} hat dir {was} verliehen")
        },
        "Deine Anfrage wurde bestätigt",
    )
    .await;
    fertig(&state, &g, ich).await
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MitNotiz {
    notiz: Option<String>,
    /// Teilmenge (Rückgabe/Empfang).
    menge: Option<i32>,
    /// Zurückfordern: bis wann (fehlt: sofort).
    bis: Option<DateTime<Utc>>,
}

fn notiz_pruefen(n: Option<String>) -> AppResult<Option<String>> {
    let n = clean(n);
    if let Some(t) = &n {
        let mut v = Validator::new();
        v.length("notiz", t, 0, TEXT_MAX);
        v.finish()?;
    }
    Ok(n)
}

async fn ablehnen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    body: Option<Json<MitNotiz>>,
) -> AppResult<Json<GegenstandDto>> {
    let ich = user.id();
    let grund = notiz_pruefen(body.and_then(|b| b.0.notiz))?;
    let Griff {
        mut tx,
        g,
        a,
        rechte,
        ..
    } = greifen(&state, id, ich).await?;
    nur_verwalten(&rechte)?;
    status_noetig(&a, &["angefragt"], "Die Anfrage ist schon beantwortet.")?;
    sqlx::query(
        "update inventar_ausleihen set status = 'abgelehnt', rueckgabe_notiz = $2,
                bestaetigt_von = $3, bestaetigt_at = now(), updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(&grund)
    .bind(ich)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if let Some(p) = a.entleiher_id {
        let name = dienst::name_von(&state, ich).await;
        let zusatz = grund.map(|g| format!(": {g}")).unwrap_or_default();
        dienst::mitteilung(
            &state,
            &g,
            &[p],
            Some(ich),
            &format!(
                "{name} hat deine Anfrage für {} abgelehnt{zusatz}",
                bezeichnung(&g.name, a.menge)
            ),
            "Deine Anfrage wurde abgelehnt",
        )
        .await;
    }
    fertig(&state, &g, ich).await
}

async fn stornieren(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<GegenstandDto>> {
    let ich = user.id();
    let Griff {
        mut tx,
        g,
        a,
        rechte,
        ..
    } = greifen(&state, id, ich).await?;
    let eigene = a.entleiher_id == Some(ich);
    if !eigene && !rechte.verwalten {
        return Err(AppError::forbidden(
            "Absagen dürfen der Entleiher, der Besitzer und die Admins.",
        ));
    }
    status_noetig(
        &a,
        &["angefragt", "reserviert"],
        "Nur Anfragen und Reservierungen lassen sich absagen.",
    )?;
    sqlx::query(
        "update inventar_ausleihen set status = 'storniert', zurueck_von = $2, updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(ich)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let name = dienst::name_von(&state, ich).await;
    let was = bezeichnung(&g.name, a.menge);
    if eigene {
        if a.status == "reserviert" {
            let an = dienst::verantwortliche(&state.pool, &g).await?;
            dienst::mitteilung(
                &state,
                &g,
                &an,
                Some(ich),
                &format!("{name} hat die Reservierung von {was} abgesagt"),
                "Eine Reservierung wurde abgesagt",
            )
            .await;
        }
    } else if let Some(p) = a.entleiher_id {
        dienst::mitteilung(
            &state,
            &g,
            &[p],
            Some(ich),
            &format!("{name} hat deine Reservierung von {was} abgesagt"),
            "Eine Reservierung wurde abgesagt",
        )
        .await;
    }
    fertig(&state, &g, ich).await
}

/// Eine Reservierung wird zur Ausleihe: Der Besitzer übergibt.
async fn uebergeben(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<GegenstandDto>> {
    let ich = user.id();
    let Griff {
        mut tx,
        g,
        a,
        rechte,
        jetzt,
    } = greifen(&state, id, ich).await?;
    nur_verwalten(&rechte)?;
    status_noetig(&a, &["reserviert"], "Nur Reservierungen werden übergeben.")?;
    if a.bis.is_some_and(|b| b <= jetzt) {
        return Err(AppError::conflict("Der Zeitraum ist schon vorbei."));
    }
    // Früher übergeben belegt früher – das muss noch frei sein.
    let von = a.von.min(jetzt);
    if von < a.von {
        dienst::frei_pruefen(&mut tx, &g, a.menge, von, a.bis, Some(a.id), jetzt).await?;
    }
    sqlx::query(
        "update inventar_ausleihen set status = 'ausgeliehen', von = $2, ausgegeben_at = $3,
                updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(von)
    .bind(jetzt)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    fertig(&state, &g, ich).await
}

/// Eine Teilmenge in eine eigene Zeile abspalten (Rückgabe von 2 der 4
/// Bierbänke): Die neue Zeile bekommt `menge`, die alte behält den Rest.
async fn abspalten(
    conn: &mut sqlx::PgConnection,
    a: &AusleiheRow,
    menge: Option<i32>,
) -> AppResult<Uuid> {
    let Some(m) = menge.filter(|m| *m != a.menge) else {
        return Ok(a.id);
    };
    if m < 1 || m > a.menge {
        return Err(AppError::bad_request(format!(
            "Zwischen 1 und {} Stück.",
            a.menge
        )));
    }
    let neu = Uuid::now_v7();
    sqlx::query(
        "insert into inventar_ausleihen (id, gegenstand_id, entleiher_id, menge, status, von, bis,
                notiz, event_id, angelegt_von, bestaetigt_von, bestaetigt_at, ausgegeben_at,
                zurueckgefordert_at, erinnert_fuer, ueberfaellig_fuer, created_at)
         select $2, gegenstand_id, entleiher_id, $3, status, von, bis, notiz, event_id,
                angelegt_von, bestaetigt_von, bestaetigt_at, ausgegeben_at, zurueckgefordert_at,
                erinnert_fuer, ueberfaellig_fuer, created_at
           from inventar_ausleihen where id = $1",
    )
    .bind(a.id)
    .bind(neu)
    .bind(m)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "update inventar_ausleihen set menge = menge - $2, updated_at = now() where id = $1",
    )
    .bind(a.id)
    .bind(m)
    .execute(&mut *conn)
    .await?;
    Ok(neu)
}

/// Der Entleiher meldet die Rückgabe; wer selbst verwaltet, schliesst gleich ab.
async fn zurueckgeben(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    body: Option<Json<MitNotiz>>,
) -> AppResult<Json<GegenstandDto>> {
    let ich = user.id();
    let body = body.map(|b| b.0).unwrap_or_default();
    let notiz = notiz_pruefen(body.notiz)?;
    let Griff {
        mut tx,
        g,
        a,
        rechte,
        ..
    } = greifen(&state, id, ich).await?;
    if a.entleiher_id != Some(ich) {
        return Err(AppError::forbidden(
            "Zurückgeben kann nur, wer es ausgeliehen hat.",
        ));
    }
    status_noetig(&a, &["ausgeliehen"], "Das ist nicht ausgeliehen.")?;
    let ziel = abspalten(&mut tx, &a, body.menge).await?;
    let menge = body.menge.unwrap_or(a.menge);
    if rechte.verwalten {
        sqlx::query(
            "update inventar_ausleihen set status = 'zurueck', rueckgabe_notiz = $2,
                    rueckgabe_gemeldet_at = now(), zurueck_at = now(), zurueck_von = $3,
                    updated_at = now()
              where id = $1",
        )
        .bind(ziel)
        .bind(&notiz)
        .bind(ich)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
    } else {
        sqlx::query(
            "update inventar_ausleihen set status = 'rueckgabe', rueckgabe_notiz = $2,
                    rueckgabe_gemeldet_at = now(), updated_at = now()
              where id = $1",
        )
        .bind(ziel)
        .bind(&notiz)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        let an = dienst::verantwortliche(&state.pool, &g).await?;
        let name = dienst::name_von(&state, ich).await;
        dienst::mitteilung(
            &state,
            &g,
            &an,
            Some(ich),
            &format!(
                "{name} hat {} zurückgegeben – bitte bestätigen",
                bezeichnung(&g.name, menge)
            ),
            "Eine Rückgabe wartet auf Bestätigung",
        )
        .await;
    }
    fertig(&state, &g, ich).await
}

/// Der Besitzer bestätigt den Empfang – auch ohne Meldung des Entleihers.
async fn empfangen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    body: Option<Json<MitNotiz>>,
) -> AppResult<Json<GegenstandDto>> {
    let ich = user.id();
    let body = body.map(|b| b.0).unwrap_or_default();
    let notiz = notiz_pruefen(body.notiz)?;
    let Griff {
        mut tx,
        g,
        a,
        rechte,
        ..
    } = greifen(&state, id, ich).await?;
    nur_verwalten(&rechte)?;
    status_noetig(
        &a,
        &["ausgeliehen", "rueckgabe"],
        "Das ist nicht ausgeliehen.",
    )?;
    let ziel = abspalten(&mut tx, &a, body.menge).await?;
    let menge = body.menge.unwrap_or(a.menge);
    sqlx::query(
        "update inventar_ausleihen set status = 'zurueck', zurueck_at = now(), zurueck_von = $2,
                rueckgabe_notiz = coalesce($3, rueckgabe_notiz), updated_at = now()
          where id = $1",
    )
    .bind(ziel)
    .bind(ich)
    .bind(&notiz)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if let Some(p) = a.entleiher_id {
        let name = dienst::name_von(&state, ich).await;
        dienst::mitteilung(
            &state,
            &g,
            &[p],
            Some(ich),
            &format!(
                "{name} hat die Rückgabe von {} bestätigt",
                bezeichnung(&g.name, menge)
            ),
            "Eine Rückgabe wurde bestätigt",
        )
        .await;
    }
    fertig(&state, &g, ich).await
}

/// Vor dem Rückgabedatum zurückholen – nur der Besitzer (bei Gruppeneigentum
/// die Admins). Der Entleiher bekommt Bescheid.
async fn zurueckfordern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    body: Option<Json<MitNotiz>>,
) -> AppResult<Json<GegenstandDto>> {
    let ich = user.id();
    let body = body.map(|b| b.0).unwrap_or_default();
    let notiz = notiz_pruefen(body.notiz)?;
    let Griff {
        mut tx,
        g,
        a,
        rechte,
        jetzt,
    } = greifen(&state, id, ich).await?;
    if !rechte.zurueckfordern {
        return Err(AppError::forbidden(
            "Zurückfordern darf nur der Besitzer (bei Gruppeneigentum die Admins).",
        ));
    }
    status_noetig(&a, &["ausgeliehen"], "Das ist nicht ausgeliehen.")?;
    let bis = body.bis.filter(|b| *b > jetzt).unwrap_or(jetzt);
    if a.bis.is_some_and(|alt| alt <= bis) {
        return Err(AppError::conflict("Das Rückgabedatum ist schon früher."));
    }
    // Sofort zurück: Die Aufforderung ersetzt Erinnerung und „überfällig“ –
    // nicht drei Meldungen für denselben Wunsch.
    let sofort = bis <= jetzt;
    sqlx::query(
        "update inventar_ausleihen set bis = greatest($2, von + interval '1 second'),
                zurueckgefordert_at = $3,
                erinnert_fuer = case when $4 then greatest($2, von + interval '1 second')
                                     else erinnert_fuer end,
                ueberfaellig_fuer = case when $4 then greatest($2, von + interval '1 second')
                                         else ueberfaellig_fuer end,
                updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(bis)
    .bind(jetzt)
    .bind(sofort)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if let Some(p) = a.entleiher_id {
        let name = dienst::name_von(&state, ich).await;
        let zusatz = notiz.map(|n| format!(": {n}")).unwrap_or_default();
        let wann = if sofort { "" } else { " bis zum neuen Datum" };
        dienst::mitteilung(
            &state,
            &g,
            &[p],
            Some(ich),
            &format!(
                "{name} braucht {} zurück{wann}{zusatz}",
                bezeichnung(&g.name, a.menge)
            ),
            "Ein Gegenstand wird zurückgefordert",
        )
        .await;
    }
    fertig(&state, &g, ich).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AusleiheAendern {
    #[serde(default, deserialize_with = "double_option")]
    bis: Option<Option<DateTime<Utc>>>,
    #[serde(default, deserialize_with = "double_option")]
    notiz: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    event_id: Option<Option<Uuid>>,
}

/// Verlängern, Notiz, Termin – wer verwaltet; die Notiz auch der Entleiher.
async fn ausleihe_aendern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<AusleiheAendern>,
) -> AppResult<Json<GegenstandDto>> {
    let ich = user.id();
    let notiz = match e.notiz {
        Some(n) => Some(notiz_pruefen(n)?),
        None => None,
    };
    if let Some(Some(t)) = e.event_id {
        termin_pruefen(&state, t, ich).await?;
    }
    let Griff {
        mut tx,
        g,
        a,
        rechte,
        jetzt,
    } = greifen(&state, id, ich).await?;
    let eigene = a.entleiher_id == Some(ich);
    if !rechte.verwalten && !(eigene && e.bis.is_none()) {
        return Err(AppError::forbidden(
            "Das dürfen der Besitzer und die Admins.",
        ));
    }
    if !dienst::OFFEN.contains(&a.status.as_str()) {
        return Err(AppError::conflict("Die Ausleihe ist abgeschlossen."));
    }
    if let Some(bis) = e.bis {
        if bis.is_some_and(|b| b <= a.von.max(jetzt)) {
            return Err(AppError::bad_request(
                "Das Rückgabedatum muss in der Zukunft liegen.",
            ));
        }
        if bis.is_none() && a.status == "reserviert" {
            return Err(AppError::bad_request(
                "Eine Reservierung braucht ein Rückgabedatum.",
            ));
        }
        // Länger belegt nur, was dann noch frei ist.
        if bis.is_none_or(|b| a.bis.is_some_and(|alt| b > alt)) && a.status != "angefragt" {
            dienst::frei_pruefen(&mut tx, &g, a.menge, a.von, bis, Some(a.id), jetzt).await?;
        }
    }
    sqlx::query(
        "update inventar_ausleihen set
            bis = case when $2 then $3 else bis end,
            notiz = case when $4 then $5 else notiz end,
            event_id = case when $6 then $7 else event_id end,
            zurueckgefordert_at = case when $2 then null else zurueckgefordert_at end,
            updated_at = now()
          where id = $1",
    )
    .bind(id)
    .bind(e.bis.is_some())
    .bind(e.bis.flatten())
    .bind(notiz.is_some())
    .bind(notiz.flatten())
    .bind(e.event_id.is_some())
    .bind(e.event_id.flatten())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if let (Some(neu), Some(p)) = (e.bis, a.entleiher_id) {
        if neu != a.bis && p != ich {
            let name = dienst::name_von(&state, ich).await;
            dienst::mitteilung(
                &state,
                &g,
                &[p],
                Some(ich),
                &format!(
                    "{name} hat das Rückgabedatum für {} geändert",
                    bezeichnung(&g.name, a.menge)
                ),
                "Ein Rückgabedatum wurde geändert",
            )
            .await;
        }
    }
    fertig(&state, &g, ich).await
}
