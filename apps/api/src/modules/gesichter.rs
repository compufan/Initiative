//! Personen auf Fotos und in Videos – Einwilligung, Bestätigen, Markieren.
//!
//! Das Erkennen selbst steht in `services::inhalt::gesicht`, die Regeln zum
//! Speichern in Migration 0122. Hier gilt:
//!
//!   * Ohne eigene Einwilligung (`PUT /gesichter/ich`) wird zu einem Konto
//!     nichts Biometrisches gespeichert; Widerruf löscht alles sofort.
//!   * „Das bin ich“ sagt nur jede Person über sich selbst. Wer es gesondert
//!     erlaubt hat (`durch_andere_at`), den dürfen andere zuordnen – als
//!     Vorschlag; eine Vorlage wird es erst mit dem eigenen Ja.
//!   * Private Gruppen gibt es nur, wenn der Admin sie erlaubt; sehen kann sie
//!     nur, wer sie angelegt hat.
//!   * Markierungen von Hand sind keine Biometrie und immer möglich; das
//!     markierte Mitglied nimmt sich selbst heraus, und dabei bleibt es.
//!   * Jeder Weg prüft, ob die Person die Datei öffnen darf.

use std::time::Duration;

use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::auth::{AdminUser, AuthUser, GlobalAdmin};
use crate::db::AttachmentRow;
use crate::drossel::Regel;
use crate::dto::AttachmentDto;
use crate::error::{AppError, AppResult};
use crate::services::attachments::{darf_anhang_sehen, to_attachment_dto};
use crate::services::inhalt::gesicht::{self, Gesicht, Kasten};
use crate::state::AppState;

/// Ein Foto zum Zeigen (nicht zum Aufheben).
const FOTO_MAX: usize = 25 * 1024 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/gesichter/ich", get(ich).put(ich_setzen))
        .route(
            "/gesichter/ich/foto",
            post(foto_zeigen).layer(DefaultBodyLimit::max(FOTO_MAX)),
        )
        .route("/gesichter/ich/funde", get(meine_funde))
        .route(
            "/gesichter/funde/{id}",
            put(entscheiden).delete(zuordnung_zuruecknehmen),
        )
        .route("/gesichter/markierungen", get(meine_markierungen))
        .route("/gesichter/privat/{id}", delete(privat_loeschen))
        .route("/dateien/{id}/personen", get(personen).post(markieren))
        .route("/dateien/{id}/gesichter", get(auswahl).post(benennen))
        .route("/dateien/personen/{id}", delete(markierung_loeschen))
        .route("/admin/gesichter", put(admin_setzen))
        .route("/admin/gesichter/modell", put(modell_setzen))
}

fn beschaeftigt() -> AppError {
    AppError::conflict("Gerade wird aufgeräumt. Versuch es gleich noch einmal.")
}

async fn schreiben(conn: &mut PgConnection) -> AppResult<()> {
    if gesicht::schreiben_beginnen(conn).await? {
        Ok(())
    } else {
        Err(beschaeftigt())
    }
}

/// Die Familie eines Anhangs, den die Person öffnen darf (sonst 404 – ob es
/// ihn gibt, geht sie nichts an).
async fn familie(state: &AppState, anhang: Uuid, ich: Uuid) -> AppResult<Uuid> {
    let nicht_da = || AppError::not_found("Datei nicht gefunden");
    if !darf_anhang_sehen(&state.pool, anhang, ich).await? {
        return Err(nicht_da());
    }
    sqlx::query_scalar(
        "select coalesce(wurzel_id, id) from attachments where id = $1 and status = 'ready'",
    )
    .bind(anhang)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(nicht_da)
}

fn gebremst(state: &AppState, ich: Uuid) -> AppResult<()> {
    if state.drossel.erlaubt(
        &format!("gesichter:{ich}"),
        Regel::neu(30, Duration::from_secs(300)),
    ) {
        Ok(())
    } else {
        Err(AppError::too_many(
            "Das war gerade oft. Warte ein paar Minuten.",
        ))
    }
}

async fn konto_person(conn: &mut PgConnection, ich: Uuid) -> AppResult<Uuid> {
    // Gesperrt bis zum Ende: Ein Widerruf gleichzeitig räumt danach alles ab.
    sqlx::query_scalar(
        "select id from gesicht_personen where user_id = $1 and art = 'konto' for key share",
    )
    .bind(ich)
    .fetch_optional(conn)
    .await?
    .ok_or_else(|| {
        AppError::forbidden(
            "Dafür brauchst du zuerst deine Einwilligung (Einstellungen → „Ich auf Fotos“).",
        )
    })
}

async fn privat_erlaubt(state: &AppState) -> AppResult<bool> {
    Ok(
        sqlx::query_scalar("select private_gruppen from gesicht_einstellungen")
            .fetch_optional(&state.pool)
            .await?
            .unwrap_or(false),
    )
}

fn kasten_pruefen(k: &Kasten) -> AppResult<()> {
    let gut =
        k.iter().all(|w| w.is_finite() && (0.0..=1.0).contains(w)) && k[2] > 0.0 && k[3] > 0.0;
    if gut {
        Ok(())
    } else {
        Err(AppError::bad_request("Ungültiger Ausschnitt"))
    }
}

/* ---------- Ich ---------- */

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct PrivatePerson {
    id: Uuid,
    name: String,
    anzahl: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Ich {
    /// Gibt es auf diesem Server einen Inhaltsdienst?
    dienst: bool,
    /// Seit wann eingewilligt ist (sonst leer).
    zugestimmt_at: Option<DateTime<Utc>>,
    /// Dürfen andere Mitglieder mich auf Fotos zuordnen?
    durch_andere: bool,
    /// Wie viele Vorlagen meines Gesichts es gibt (auch noch rechnende).
    vorlagen: i64,
    bestaetigt: i64,
    privat_erlaubt: bool,
    privat: Vec<PrivatePerson>,
}

async fn ich(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Ich>> {
    let (zugestimmt_at, durch_andere, vorlagen, bestaetigt): (
        Option<DateTime<Utc>>,
        bool,
        i64,
        i64,
    ) = sqlx::query_as(
        "select (select erstellt_at from gesicht_personen where user_id = $1 and art = 'konto'),
                exists (select 1 from gesicht_personen where user_id = $1 and art = 'konto'
                           and durch_andere_at is not null),
                (select count(*) from gesicht_vorlagen v join gesicht_personen p on p.id = v.person_id
                  where p.user_id = $1 and p.art = 'konto'),
                (select count(*) from gesicht_funde f join gesicht_personen p on p.id = f.person_id
                  where p.user_id = $1 and p.art = 'konto' and f.zustand = 'bestaetigt')",
    )
    .bind(user.id())
    .fetch_one(&state.pool)
    .await?;
    let privat = sqlx::query_as(
        "select p.id, p.name,
                (select count(*) from gesicht_funde f
                  where f.person_id = p.id and f.zustand <> 'abgelehnt') as anzahl
           from gesicht_personen p
          where p.user_id = $1 and p.art = 'privat' order by lower(p.name)",
    )
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(Ich {
        dienst: !state.config.inhalt_url.is_empty(),
        zugestimmt_at,
        durch_andere,
        vorlagen,
        bestaetigt,
        privat_erlaubt: privat_erlaubt(&state).await?,
        privat,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Einwilligung {
    /// Gesichtserkennung für mein Konto. Leer: bleibt, wie sie ist.
    an: Option<bool>,
    /// Andere dürfen mich zuordnen – nur mit der ersten Einwilligung.
    durch_andere: Option<bool>,
}

/// PUT /gesichter/ich – einwilligen oder widerrufen. Der Widerruf löscht
/// Vorlagen und Funde mit (Kaskade), in derselben Transaktion.
async fn ich_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(e): Json<Einwilligung>,
) -> AppResult<Json<Ich>> {
    let mut tx = state.pool.begin().await?;
    if e.an == Some(true) {
        sqlx::query(
            "insert into gesicht_personen (id, art, user_id, fassung) values ($1, 'konto', $2, $3)
             on conflict (user_id) where art = 'konto' do nothing",
        )
        .bind(Uuid::now_v7())
        .bind(user.id())
        .bind(gesicht::FASSUNG)
        .execute(&mut *tx)
        .await?;
    } else if e.an == Some(false) {
        sqlx::query("delete from gesicht_personen where user_id = $1 and art = 'konto'")
            .bind(user.id())
            .execute(&mut *tx)
            .await?;
        gesicht::leere_auftraege(&mut tx).await?;
    }
    if let (Some(durch_andere), true) = (e.durch_andere, e.an != Some(false)) {
        let person = konto_person(&mut tx, user.id()).await?;
        sqlx::query(
            "update gesicht_personen
                set durch_andere_at = case when $2 then coalesce(durch_andere_at, now()) end,
                    durch_andere_fassung = case when $2 then coalesce(durch_andere_fassung, $3) end
              where id = $1",
        )
        .bind(person)
        .bind(durch_andere)
        .bind(gesicht::FASSUNG_DURCH_ANDERE)
        .execute(&mut *tx)
        .await?;
        if !durch_andere {
            // Mit der Erlaubnis geht, was andere zugeordnet haben und noch
            // niemand bestätigt hat.
            sqlx::query(
                "delete from gesicht_funde
                  where person_id = $1 and zustand = 'vorschlag' and von_id is not null",
            )
            .bind(person)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;
    ich(State(state), user).await
}

#[derive(Deserialize)]
struct FotoFrage {
    /// `x,y,breite,höhe` des gewählten Gesichts; ohne: nur die Auswahl.
    kasten: Option<String>,
}

fn kasten_lesen(text: &str) -> AppResult<Kasten> {
    let werte: Vec<f32> = text
        .split(',')
        .filter_map(|w| w.trim().parse().ok())
        .collect();
    if werte.len() != 4 {
        return Err(AppError::bad_request("Ungültiger Ausschnitt"));
    }
    let k = gesicht::als_kasten(&werte);
    kasten_pruefen(&k)?;
    Ok(k)
}

/// POST /gesichter/ich/foto – ein Foto von sich zeigen. Das Foto wird nie
/// gespeichert; mit `kasten` bleibt die Beschreibung dieses einen Gesichts.
async fn foto_zeigen(
    State(state): State<AppState>,
    user: AuthUser,
    Query(frage): Query<FotoFrage>,
    foto: Bytes,
) -> AppResult<Json<Value>> {
    gebremst(&state, user.id())?;
    {
        let mut conn = state.pool.acquire().await?;
        konto_person(&mut conn, user.id()).await?;
    }
    let modell = gesicht::modell(&state.pool).await?;
    let Some(kasten) = frage.kasten.as_deref().map(kasten_lesen).transpose()? else {
        let gesichter = gesicht::auswahl_foto(&state, foto, &modell, true).await?;
        return Ok(Json(json!({ "gesichter": gesichter })));
    };
    let gewaehlt = gesicht::auswahl_foto(&state, foto, &modell, false)
        .await?
        .into_iter()
        .map(|g| (gesicht::ueberdeckung(&g.kasten, &kasten), g))
        .filter(|(u, _)| *u > 0.5)
        .max_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, g)| g)
        .ok_or_else(|| AppError::bad_request("Dieses Gesicht ist nicht mehr zu finden."))?;
    let mut tx = state.pool.begin().await?;
    schreiben(&mut tx).await?;
    let person = konto_person(&mut tx, user.id()).await?;
    let (anzahl, noch): (i64, bool) = sqlx::query_as(
        "select (select count(*) from gesicht_vorlagen where person_id = $1),
                (select modell from gesicht_einstellungen) = $2",
    )
    .bind(person)
    .bind(&modell)
    .fetch_one(&mut *tx)
    .await?;
    if !noch {
        return Err(beschaeftigt());
    }
    if anzahl >= gesicht::MAX_VORLAGEN {
        return Err(AppError::bad_request(
            "Das genügt – mehr Fotos braucht es nicht.",
        ));
    }
    gesicht::vorlage_ablegen(&mut tx, person, &modell, &gewaehlt.vektor).await?;
    tx.commit().await?;
    Ok(Json(json!({ "gespeichert": true })))
}

#[derive(sqlx::FromRow)]
struct FundZeile {
    id: Uuid,
    anhang_id: Option<Uuid>,
    von: Option<String>,
    zustand: String,
    stelle_ms: Option<i32>,
    kasten: Vec<f32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MeinFund {
    id: Uuid,
    /// Leer: Jemand hat mich in einer Datei zugeordnet, die ich nicht öffnen
    /// darf – ablehnen geht trotzdem.
    attachment: Option<AttachmentDto>,
    /// Wer mich zugeordnet hat (leer: der Server vermutet es).
    von: Option<String>,
    zustand: String,
    stelle_ms: Option<i32>,
    kasten: Vec<f32>,
}

/// GET /gesichter/ich/funde – wo ich vermutlich zu sehen bin (Vermutungen
/// zuerst). Dateien, die ich nicht öffnen darf, nur wenn mich dort jemand von
/// Hand zugeordnet hat, und ohne Angaben zur Datei.
async fn meine_funde(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let zeilen: Vec<FundZeile> = sqlx::query_as(
        "select f.id, d.id as anhang_id, v.display_name as von, f.zustand, f.stelle_ms, f.kasten
           from gesicht_funde f
           join gesicht_personen p on p.id = f.person_id and p.art = 'konto' and p.user_id = $1
           left join users v on v.id = f.von_id
           left join lateral (select a.id from attachments a
                          where a.wurzel_id = f.wurzel_id and a.status = 'ready'
                            and (a.besitzer_id = $1 or darf_anhang_sehen(a.id, $1))
                          order by a.created_at limit 1) d on true
          where f.zustand <> 'abgelehnt' and (d.id is not null or f.von_id is not null)
          order by (f.zustand = 'vorschlag') desc, f.erstellt_at desc
          limit 60",
    )
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    let ids: Vec<Uuid> = zeilen.iter().filter_map(|z| z.anhang_id).collect();
    let anhaenge: Vec<AttachmentRow> =
        sqlx::query_as("select * from attachments where id = any($1)")
            .bind(&ids)
            .fetch_all(&state.pool)
            .await?;
    let items: Vec<MeinFund> = zeilen
        .into_iter()
        .map(|z| MeinFund {
            id: z.id,
            attachment: anhaenge
                .iter()
                .find(|a| Some(a.id) == z.anhang_id)
                .map(|a| to_attachment_dto(a, &state.config)),
            von: z.von,
            zustand: z.zustand,
            stelle_ms: z.stelle_ms,
            kasten: z.kasten,
        })
        .collect();
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
struct Entscheidung {
    ja: bool,
}

/// PUT /gesichter/funde/{id} – „Das bin ich“ / „Das bin ich nicht“ (bzw. für
/// eine eigene private Gruppe: gehört dazu oder nicht). Ein Nein bleibt.
async fn entscheiden(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Entscheidung>,
) -> AppResult<StatusCode> {
    let mut tx = state.pool.begin().await?;
    schreiben(&mut tx).await?;
    let fund: Option<(Uuid, Uuid, Option<i32>, Vec<f32>)> = sqlx::query_as(
        "select f.person_id, f.wurzel_id, f.stelle_ms, f.kasten
           from gesicht_funde f join gesicht_personen p on p.id = f.person_id
          where f.id = $1 and p.user_id = $2
            -- Ablehnen, was andere zugeordnet haben, geht auch ohne Zugriff.
            and ((f.von_id is not null and not $3)
                 or exists (select 1 from attachments a
                             where a.wurzel_id = f.wurzel_id and a.status = 'ready'
                               and (a.besitzer_id = $2 or darf_anhang_sehen(a.id, $2))))
            for update of f",
    )
    .bind(id)
    .bind(user.id())
    .bind(e.ja)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((person, wurzel, stelle, kasten)) = fund else {
        andere_beurteilen(&mut tx, user.id(), id, e.ja).await?;
        tx.commit().await?;
        return Ok(StatusCode::NO_CONTENT);
    };
    if e.ja {
        // Nach einem Nein doch: Eine andere Vermutung im selben Bild weicht.
        sqlx::query(
            "delete from gesicht_funde
              where person_id = $1 and wurzel_id = $2 and id <> $3 and zustand <> 'abgelehnt'",
        )
        .bind(person)
        .bind(wurzel)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query("delete from gesicht_vorlagen where person_id = $1 and wurzel_id = $2")
            .bind(person)
            .bind(wurzel)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "update gesicht_funde
            set zustand = $2, entschieden_at = now(), entschieden_von = null where id = $1",
    )
    .bind(id)
    .bind(if e.ja { "bestaetigt" } else { "abgelehnt" })
    .execute(&mut *tx)
    .await?;
    if e.ja && stelle.is_none() {
        gesicht::vorlage_vormerken(&mut tx, person, wurzel, &gesicht::als_kasten(&kasten)).await?;
    }
    tx.commit().await?;
    if e.ja {
        gesicht::vorlagen_gleich(&state);
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Eine Vermutung des Servers über ein ANDERES Mitglied: Wer das Bild sieht,
/// sagt „stimmt“ (nur mit dessen Erlaubnis; es bleibt ein Vorschlag, jetzt mit
/// Namen dessen, der es sagt) oder „stimmt nicht“ (dann vermutet der Server
/// dieses Gesicht hier nicht mehr). Eine Vorlage entsteht nie – die gibt es
/// nur, wenn die Person selbst bestätigt.
async fn andere_beurteilen(
    conn: &mut PgConnection,
    ich: Uuid,
    id: Uuid,
    ja: bool,
) -> AppResult<()> {
    let fund: Option<(Uuid, Uuid, Vec<f32>, bool)> = sqlx::query_as(
        "select f.person_id, f.wurzel_id, f.kasten, p.durch_andere_at is not null
           from gesicht_funde f join gesicht_personen p on p.id = f.person_id
          where f.id = $1 and p.art = 'konto' and p.user_id <> $2
            and f.zustand = 'vorschlag' and f.von_id is null
            and exists (select 1 from attachments a
                         where a.wurzel_id = f.wurzel_id and a.status = 'ready'
                           and (a.besitzer_id = $2 or darf_anhang_sehen(a.id, $2)))
            for update of f for share of p",
    )
    .bind(id)
    .bind(ich)
    .fetch_optional(&mut *conn)
    .await?;
    let (person, wurzel, kasten, erlaubt) =
        fund.ok_or_else(|| AppError::not_found("Nicht gefunden"))?;
    if !ja {
        sqlx::query(
            "update gesicht_funde
                set zustand = 'abgelehnt', entschieden_at = now(), entschieden_von = $2
              where id = $1",
        )
        .bind(id)
        .bind(ich)
        .execute(conn)
        .await?;
        return Ok(());
    }
    if !erlaubt {
        return Err(AppError::forbidden(
            "Diese Person hat nicht erlaubt, dass andere sie zuordnen.",
        ));
    }
    gesicht_frei(conn, wurzel, person, &gesicht::als_kasten(&kasten)).await?;
    sqlx::query("update gesicht_funde set von_id = $2 where id = $1")
        .bind(id)
        .bind(ich)
        .execute(conn)
        .await?;
    Ok(())
}

/// DELETE /gesichter/funde/{id} – eine eigene Zuordnung zurücknehmen, solange
/// die Person sie nicht bestätigt hat, oder ein eigenes „stimmt nicht“ zu
/// jemand anderem.
async fn zuordnung_zuruecknehmen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let mut tx = state.pool.begin().await?;
    // Wie jede Änderung hier: nicht neben dem Erfassen her.
    schreiben(&mut tx).await?;
    let weg = sqlx::query(
        "delete from gesicht_funde where id = $1 and von_id = $2 and zustand = 'vorschlag'",
    )
    .bind(id)
    .bind(user.id())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if weg == 0 {
        // Das eigene „stimmt nicht“: wieder eine Vermutung – ausser die Person
        // ist inzwischen an anderer Stelle im Bild eingetragen.
        let zurueck = sqlx::query(
            "update gesicht_funde f
                set zustand = 'vorschlag', entschieden_at = null, entschieden_von = null
              where f.id = $1 and f.entschieden_von = $2 and f.zustand = 'abgelehnt'
                and not exists (select 1 from gesicht_funde g
                                 where g.person_id = f.person_id and g.wurzel_id = f.wurzel_id
                                   and g.zustand <> 'abgelehnt')",
        )
        .bind(id)
        .bind(user.id())
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if zurueck == 0 {
            return Err(AppError::not_found("Nicht gefunden"));
        }
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Eine Datei ---------- */

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Markierung {
    id: Uuid,
    name: String,
    user_id: Option<Uuid>,
    /// Darf ich sie wegnehmen?
    loeschbar: bool,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct FundHier {
    id: Uuid,
    name: String,
    user_id: Option<Uuid>,
    zustand: String,
    stelle_ms: Option<i32>,
    kasten: Vec<f32>,
    /// Nur ich sehe das (eigene private Gruppe).
    privat: bool,
    /// Darf ich Ja oder Nein dazu sagen?
    meins: bool,
    /// Wer das zugeordnet hat (leer: der Server vermutet es).
    von: Option<String>,
    /// Habe ich es zugeordnet und darf es zurücknehmen?
    von_mir: bool,
    /// Eine Vermutung über jemand anderen, zu der ich etwas sagen darf …
    beurteilbar: bool,
    /// … auch „stimmt“ (die Person hat es erlaubt).
    zustimmbar: bool,
    /// Ich habe „stimmt nicht“ gesagt und kann es zurücknehmen.
    von_mir_abgelehnt: bool,
}

#[derive(Serialize, sqlx::FromRow)]
struct Zuordenbar {
    id: Uuid,
    name: String,
}

/// Mitglieder, die erlaubt haben, dass andere sie zuordnen – ohne mich.
async fn zuordenbare(state: &AppState, ich: Uuid) -> AppResult<Vec<Zuordenbar>> {
    Ok(sqlx::query_as(
        "select u.id, u.display_name as name
           from gesicht_personen p join users u on u.id = p.user_id
          where p.art = 'konto' and p.durch_andere_at is not null and u.id <> $1
          order by lower(u.display_name)",
    )
    .bind(ich)
    .fetch_all(&state.pool)
    .await?)
}

/// GET /dateien/{id}/personen – wer hier zu sehen ist.
async fn personen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let wurzel = familie(&state, id, user.id()).await?;
    let markierungen: Vec<Markierung> = sqlx::query_as(
        "select m.id, coalesce(u.display_name, m.name) as name, m.user_id,
                (m.user_id is not distinct from $2 or m.von_id is not distinct from $2
                 or exists (select 1 from attachments a
                             where a.wurzel_id = $1 and a.besitzer_id = $2)) as loeschbar
           from personen_markierungen m left join users u on u.id = m.user_id
          where m.wurzel_id = $1 and not m.entfernt
          order by m.erstellt_at",
    )
    .bind(wurzel)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    let funde: Vec<FundHier> = sqlx::query_as(
        "select f.id, coalesce(p.name, u.display_name) as name,
                case when p.art = 'konto' then p.user_id end as user_id,
                f.zustand, f.stelle_ms, f.kasten, p.art = 'privat' as privat,
                p.user_id = $2 as meins, v.display_name as von,
                f.von_id is not distinct from $2 and f.zustand = 'vorschlag' as von_mir,
                p.art = 'konto' and p.user_id <> $2 and f.zustand = 'vorschlag'
                  and f.von_id is null as beurteilbar,
                p.art = 'konto' and p.user_id <> $2 and f.zustand = 'vorschlag'
                  and f.von_id is null and p.durch_andere_at is not null as zustimmbar,
                f.zustand = 'abgelehnt' as von_mir_abgelehnt
           from gesicht_funde f
           join gesicht_personen p on p.id = f.person_id
           join users u on u.id = p.user_id
           left join users v on v.id = f.von_id
          where f.wurzel_id = $1
            and (f.zustand <> 'abgelehnt' or f.entschieden_von = $2)
            and (p.art = 'konto' or p.user_id = $2)
          order by f.zustand, f.erstellt_at",
    )
    .bind(wurzel)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    let (zugestimmt, privat): (bool, bool) = sqlx::query_as(
        "select exists (select 1 from gesicht_personen where user_id = $1 and art = 'konto'),
                (select private_gruppen from gesicht_einstellungen)",
    )
    .bind(user.id())
    .fetch_one(&state.pool)
    .await?;
    let zuordenbar = zuordenbare(&state, user.id()).await?;
    let mut conn = state.pool.acquire().await?;
    let lesbar = gesicht::datei_erlaubt(&mut conn, wurzel).await?;
    Ok(Json(json!({
        "markierungen": markierungen,
        "funde": funde,
        // Kann der Server hier Gesichter zeigen – und wofür?
        "gesichter": lesbar && !state.config.inhalt_url.is_empty()
            && (zugestimmt || privat || !zuordenbar.is_empty()),
        "zugestimmt": zugestimmt,
        "privatErlaubt": privat,
        "zuordenbar": zuordenbar,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Markieren {
    user_id: Option<Uuid>,
    name: Option<String>,
}

fn name_pruefen(name: &str) -> AppResult<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::bad_request("Ein Name hat 1 bis 80 Zeichen."));
    }
    Ok(name)
}

/// POST /dateien/{id}/personen – von Hand: „Anna ist auf diesem Bild“.
async fn markieren(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Markieren>,
) -> AppResult<StatusCode> {
    let wurzel = familie(&state, id, user.id()).await?;
    let mut tx = state.pool.begin().await?;
    schreiben(&mut tx).await?;
    // Was der Server nicht lesen darf, bekommt auch keine Namen im Klartext;
    // nur „von der Suche ausgenommen“ steht dem nicht entgegen.
    let geht: bool = sqlx::query_scalar(
        "select exists (select 1 from attachments where wurzel_id = $1 and status = 'ready'
                           and not im_tresor
                           and not (mime = 'application/octet-stream'
                                    and file_name = 'verschluesselt.bin'))
            and not exists (select 1 from e2e_dateien where wurzel_id = $1)",
    )
    .bind(wurzel)
    .fetch_one(&mut *tx)
    .await?;
    if !geht {
        return Err(AppError::bad_request(
            "Verschlüsselte Dateien lassen sich nicht markieren – der Name stünde sonst lesbar auf dem Server.",
        ));
    }
    match (e.user_id, e.name) {
        (Some(wer), None) => {
            let da: bool = sqlx::query_scalar("select exists (select 1 from users where id = $1)")
                .bind(wer)
                .fetch_one(&mut *tx)
                .await?;
            if !da {
                return Err(AppError::not_found("Diese Person gibt es hier nicht."));
            }
            // Wer sich entfernt hat, kommt nur durch sich selbst zurück.
            let entfernt: bool = sqlx::query_scalar(
                "insert into personen_markierungen as m (id, wurzel_id, user_id, von_id)
                 values ($1, $2, $3, $4)
                 on conflict (user_id, wurzel_id) where user_id is not null do update
                   set entfernt = m.entfernt and $3 <> $4
                 returning entfernt",
            )
            .bind(Uuid::now_v7())
            .bind(wurzel)
            .bind(wer)
            .bind(user.id())
            .fetch_one(&mut *tx)
            .await?;
            if entfernt {
                return Err(AppError::forbidden(
                    "Diese Person möchte hier nicht markiert sein.",
                ));
            }
        }
        (None, Some(name)) => {
            sqlx::query(
                "insert into personen_markierungen (id, wurzel_id, name, von_id)
                 values ($1, $2, $3, $4)
                 on conflict (wurzel_id, lower(name)) where name is not null do nothing",
            )
            .bind(Uuid::now_v7())
            .bind(wurzel)
            .bind(name_pruefen(&name)?)
            .bind(user.id())
            .execute(&mut *tx)
            .await?;
        }
        _ => return Err(AppError::bad_request("Wer ist zu sehen?")),
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /dateien/personen/{id} – die markierte Person selbst (auch ohne
/// Zugriff auf die Datei), wer markiert hat, oder wem die Datei gehört.
async fn markierung_loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let selbst = sqlx::query(
        "update personen_markierungen set entfernt = true where id = $1 and user_id = $2",
    )
    .bind(id)
    .bind(user.id())
    .execute(&state.pool)
    .await?
    .rows_affected();
    if selbst == 0 {
        let weg = sqlx::query(
            "delete from personen_markierungen m
              where m.id = $1 and not m.entfernt
                and (m.von_id = $2
                     or exists (select 1 from attachments a
                                 where a.wurzel_id = m.wurzel_id and a.besitzer_id = $2))",
        )
        .bind(id)
        .bind(user.id())
        .execute(&state.pool)
        .await?
        .rows_affected();
        if weg == 0 {
            return Err(AppError::not_found("Markierung nicht gefunden"));
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

/// GET /dateien/{id}/gesichter – kleine Ausschnitte zum Auswählen.
async fn auswahl(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let wurzel = familie(&state, id, user.id()).await?;
    if !privat_erlaubt(&state).await? && zuordenbare(&state, user.id()).await?.is_empty() {
        let mut conn = state.pool.acquire().await?;
        konto_person(&mut conn, user.id()).await?;
    }
    gebremst(&state, user.id())?;
    let gesichter: Vec<Gesicht> = gesicht::auswahl_datei(&state, wurzel).await?;
    Ok(Json(json!({ "gesichter": gesichter })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Benennen {
    kasten: Kasten,
    /// Eine private Gruppe mit diesem Namen.
    name: Option<String>,
    /// Ein anderes Mitglied, das es erlaubt hat. Beides leer: „Das bin ich“.
    user_id: Option<Uuid>,
}

/// Niemand nimmt ein Gesicht, das ein anderes Mitglied schon als seines
/// bestätigt hat.
async fn gesicht_frei(
    conn: &mut PgConnection,
    wurzel: Uuid,
    person: Uuid,
    kasten: &Kasten,
) -> AppResult<()> {
    let fremde: Vec<Vec<f32>> = sqlx::query_scalar(
        "select f.kasten from gesicht_funde f join gesicht_personen p on p.id = f.person_id
          where f.wurzel_id = $1 and f.zustand = 'bestaetigt' and p.art = 'konto'
            and p.id <> $2 and f.stelle_ms is null",
    )
    .bind(wurzel)
    .bind(person)
    .fetch_all(conn)
    .await?;
    if fremde.iter().any(|k| deckt_sich(k, kasten)) {
        return Err(AppError::conflict(
            "Dieses Gesicht hat schon jemand anderes als sich selbst bestätigt.",
        ));
    }
    Ok(())
}

fn deckt_sich(a: &[f32], b: &Kasten) -> bool {
    gesicht::ueberdeckung(&gesicht::als_kasten(a), b) > 0.3
}

/// Ein anderes Mitglied zuordnen: nur mit dessen Erlaubnis, nur als Vorschlag
/// und ohne Vorlage. Ein Nein der Person gilt.
async fn andere_zuordnen(
    conn: &mut PgConnection,
    ich: Uuid,
    wer: Uuid,
    wurzel: Uuid,
    kasten: &Kasten,
) -> AppResult<()> {
    // Gesperrt bis zum Ende: Ein Widerruf gleichzeitig räumt danach alles ab.
    let person: Uuid = sqlx::query_scalar(
        "select id from gesicht_personen
          where user_id = $1 and art = 'konto' and durch_andere_at is not null for share",
    )
    .bind(wer)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| {
        AppError::forbidden("Diese Person hat nicht erlaubt, dass andere sie zuordnen.")
    })?;
    gesicht_frei(conn, wurzel, person, kasten).await?;
    let schon: Vec<(String, Vec<f32>)> = sqlx::query_as(
        "select zustand, kasten from gesicht_funde
          where person_id = $1 and wurzel_id = $2 and entschieden_von is null",
    )
    .bind(person)
    .bind(wurzel)
    .fetch_all(&mut *conn)
    .await?;
    if schon.iter().any(|(z, _)| z == "bestaetigt") {
        return Err(AppError::conflict(
            "Diese Person hat sich auf diesem Bild schon selbst bestätigt.",
        ));
    }
    if schon
        .iter()
        .any(|(z, k)| z == "abgelehnt" && deckt_sich(k, kasten))
    {
        return Err(AppError::forbidden(
            "Diese Person hat gesagt, dass sie das nicht ist.",
        ));
    }
    sqlx::query(
        "delete from gesicht_funde
          where person_id = $1 and wurzel_id = $2
            and (zustand = 'vorschlag' or entschieden_von is not null)",
    )
    .bind(person)
    .bind(wurzel)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "insert into gesicht_funde (id, person_id, wurzel_id, zustand, kasten, modell, von_id)
         select $1, $2, $3, 'vorschlag', $4, modell, $5 from gesicht_einstellungen",
    )
    .bind(Uuid::now_v7())
    .bind(person)
    .bind(wurzel)
    .bind(&kasten[..])
    .bind(ich)
    .execute(conn)
    .await?;
    Ok(())
}

/// POST /dateien/{id}/gesichter – dieses Gesicht bin ich bzw. ist (nur für
/// mich) „Oma“.
async fn benennen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Benennen>,
) -> AppResult<StatusCode> {
    kasten_pruefen(&e.kasten)?;
    let wurzel = familie(&state, id, user.id()).await?;
    let mut tx = state.pool.begin().await?;
    schreiben(&mut tx).await?;
    if !gesicht::datei_erlaubt(&mut tx, wurzel).await? {
        return Err(AppError::bad_request(
            "Diese Datei ist verschlüsselt oder von der Suche nach Inhalt ausgenommen.",
        ));
    }
    if let Some(wer) = e.user_id.filter(|wer| *wer != user.id()) {
        if e.name.is_some() {
            return Err(AppError::bad_request("Wer ist zu sehen?"));
        }
        andere_zuordnen(&mut tx, user.id(), wer, wurzel, &e.kasten).await?;
        tx.commit().await?;
        return Ok(StatusCode::NO_CONTENT);
    }
    let person = match e.name {
        None => {
            let person = konto_person(&mut tx, user.id()).await?;
            gesicht_frei(&mut tx, wurzel, person, &e.kasten).await?;
            person
        }
        Some(name) => {
            let name = name_pruefen(&name)?;
            // Gesperrt: Schaltet der Admin gleichzeitig ab, räumt er danach auf.
            let erlaubt: bool =
                sqlx::query_scalar("select private_gruppen from gesicht_einstellungen for share")
                    .fetch_one(&mut *tx)
                    .await?;
            if !erlaubt {
                return Err(AppError::forbidden(
                    "Private Gesichtergruppen sind hier nicht erlaubt.",
                ));
            }
            let da: Option<Uuid> = sqlx::query_scalar(
                "select id from gesicht_personen
                  where user_id = $1 and art = 'privat' and lower(name) = lower($2) for key share",
            )
            .bind(user.id())
            .bind(&name)
            .fetch_optional(&mut *tx)
            .await?;
            match da {
                Some(id) => id,
                None => {
                    let id = Uuid::now_v7();
                    sqlx::query(
                        "insert into gesicht_personen (id, art, user_id, name)
                         values ($1, 'privat', $2, $3)",
                    )
                    .bind(id)
                    .bind(user.id())
                    .bind(&name)
                    .execute(&mut *tx)
                    .await?;
                    id
                }
            }
        }
    };
    sqlx::query("delete from gesicht_funde where person_id = $1 and wurzel_id = $2")
        .bind(person)
        .bind(wurzel)
        .execute(&mut *tx)
        .await?;
    sqlx::query("delete from gesicht_vorlagen where person_id = $1 and wurzel_id = $2")
        .bind(person)
        .bind(wurzel)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "insert into gesicht_funde (id, person_id, wurzel_id, zustand, kasten, modell, entschieden_at)
         select $1, $2, $3, 'bestaetigt', $4, modell, now() from gesicht_einstellungen",
    )
    .bind(Uuid::now_v7())
    .bind(person)
    .bind(wurzel)
    .bind(&e.kasten[..])
    .execute(&mut *tx)
    .await?;
    gesicht::vorlage_vormerken(&mut tx, person, wurzel, &e.kasten).await?;
    tx.commit().await?;
    gesicht::vorlagen_gleich(&state);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct MeineMarkierung {
    id: Uuid,
    /// Leer: Diese Datei darf ich nicht öffnen – austragen geht trotzdem.
    file_name: Option<String>,
    von: Option<String>,
    erstellt_at: DateTime<Utc>,
}

/// GET /gesichter/markierungen – wo mich jemand von Hand markiert hat.
async fn meine_markierungen(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let items: Vec<MeineMarkierung> = sqlx::query_as(
        "select m.id, m.erstellt_at, v.display_name as von,
                (select coalesce(a.file_name, 'Datei') from attachments a
                  where a.wurzel_id = m.wurzel_id and a.status = 'ready'
                    and (a.besitzer_id = $1 or darf_anhang_sehen(a.id, $1))
                  order by a.created_at limit 1) as file_name
           from personen_markierungen m left join users v on v.id = m.von_id
          where m.user_id = $1 and not m.entfernt
          order by m.erstellt_at desc limit 200",
    )
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({ "items": items })))
}

/// DELETE /gesichter/privat/{id} – eine eigene private Gruppe samt Vorlagen.
async fn privat_loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let mut tx = state.pool.begin().await?;
    let weg = sqlx::query(
        "delete from gesicht_personen where id = $1 and user_id = $2 and art = 'privat'",
    )
    .bind(id)
    .bind(user.id())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if weg == 0 {
        return Err(AppError::not_found("Gruppe nicht gefunden"));
    }
    gesicht::leere_auftraege(&mut tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Verwaltung ---------- */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdminSetzen {
    private_gruppen: bool,
}

/// PUT /admin/gesichter – private Gesichtergruppen erlauben. Aus: alle weg.
async fn admin_setzen(
    State(state): State<AppState>,
    _admin: AdminUser,
    Json(e): Json<AdminSetzen>,
) -> AppResult<StatusCode> {
    let mut tx = state.pool.begin().await?;
    sqlx::query("update gesicht_einstellungen set private_gruppen = $1, geaendert_at = now()")
        .bind(e.private_gruppen)
        .execute(&mut *tx)
        .await?;
    if !e.private_gruppen {
        sqlx::query("delete from gesicht_personen where art = 'privat'")
            .execute(&mut *tx)
            .await?;
        gesicht::leere_auftraege(&mut tx).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModellSetzen {
    modell: String,
    #[serde(default)]
    lizenz_bestaetigt: bool,
}

/// PUT /admin/gesichter/modell – nur globale Admins. `buffalo_l` nur mit
/// bestätigtem Lizenzhinweis; erst danach holt es der Inhaltsdienst.
async fn modell_setzen(
    State(state): State<AppState>,
    admin: GlobalAdmin,
    Json(e): Json<ModellSetzen>,
) -> AppResult<StatusCode> {
    if !matches!(e.modell.as_str(), "sface" | "buffalo_l") {
        return Err(AppError::bad_request("Unbekanntes Modell"));
    }
    let fremd = e.modell == "buffalo_l";
    if fremd && !e.lizenz_bestaetigt {
        return Err(AppError::bad_request(
            "Dieses Modell braucht die Bestätigung des Lizenzhinweises.",
        ));
    }
    let mut tx = state.pool.begin().await?;
    schreiben(&mut tx).await?;
    let bisher: String = sqlx::query_scalar("select modell from gesicht_einstellungen for update")
        .fetch_one(&mut *tx)
        .await?;
    if bisher != e.modell {
        gesicht::modell_wechseln(&mut tx, &e.modell).await?;
    }
    // Ein globaler Admin hat nicht in jeder Instanz ein Profil.
    sqlx::query(
        "update gesicht_einstellungen
            set lizenz_von = case when $1 then (select id from users where id = $2) end,
                lizenz_at = case when $1 then now() end",
    )
    .bind(fremd)
    .bind(admin.id())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    gesicht::vorlagen_gleich(&state);
    Ok(StatusCode::NO_CONTENT)
}
