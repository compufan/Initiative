//! Geräteliste: angemeldete Sitzungen ansehen und beenden.
//!
//! Eine Sitzung ist eine Kette von Erneuerungs-Tokens (`refresh_tokens.sitzung_id`,
//! Migration 0039): Bei jeder Erneuerung entsteht eine neue Zeile, die Kette
//! bleibt. Lebendig ist eine Sitzung, solange ein Glied weder widerrufen noch
//! abgelaufen ist.
//!
//! Beenden heisst: alle Glieder widerrufen – dann scheitert die nächste
//! Erneuerung –, das Zugriffstoken sofort abweisen und die Echtzeit-Leitung
//! schliessen (`auth::sitzungen`). Sonst läse ein abgemeldetes Gerät noch eine
//! Viertelstunde lang jede neue Nachricht mit.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Serialize;
use uuid::Uuid;

use crate::auth::{sitzungen, AktuelleSitzung};
use crate::dto::ListResult;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/auth/sitzungen", get(liste))
        .route("/auth/sitzungen/andere", post(andere_beenden))
        .route("/auth/sitzungen/{id}", delete(beenden))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct SitzungDto {
    id: Uuid,
    /// Roh – die Oberfläche macht daraus „Firefox auf Linux“.
    user_agent: Option<String>,
    angemeldet_at: Option<chrono::DateTime<chrono::Utc>>,
    zuletzt_aktiv: Option<chrono::DateTime<chrono::Utc>>,
    #[sqlx(skip)]
    aktuell: bool,
}

async fn liste(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
) -> AppResult<Json<ListResult<SitzungDto>>> {
    // Die Geräteliste gilt für alle Instanzen – sie liegt in der Heimat.
    let state = state.heimat(ich.user).await?;
    let mut liste = sqlx::query_as::<_, SitzungDto>(
        "select coalesce(sitzung_id, id) as id,
                max(user_agent) as user_agent,
                min(coalesce(angemeldet_at, created_at)) as angemeldet_at,
                max(coalesce(zuletzt_aktiv, created_at)) as zuletzt_aktiv
           from refresh_tokens
          where user_id = $1 and revoked_at is null and expires_at > now()
          group by coalesce(sitzung_id, id)
          order by max(coalesce(zuletzt_aktiv, created_at)) desc",
    )
    .bind(ich.user)
    .fetch_all(&state.pool)
    .await?;
    for sitzung in &mut liste {
        sitzung.aktuell = Some(sitzung.id) == ich.sitzung;
    }
    // Das aktuelle Gerät zuerst – dort sucht man es.
    liste.sort_by_key(|sitzung| !sitzung.aktuell);
    Ok(Json(ListResult::new(liste)))
}

/// Alle Glieder dieser Sitzungen entfernen; danach die Tokens im Speicher
/// sperren und die Leitungen schliessen.
///
/// # Löschen statt widerrufen
///
/// Ein widerrufener Token, der noch einmal vorgelegt wird, gilt der Erneuerung
/// als Diebstahl – und beendet ALLE Sitzungen des Kontos (siehe
/// `modules::auth::refresh`). Das abgemeldete Gerät erneuert aber genau das
/// nach seinem nächsten 401, und risse damit das Gerät mit, das es gerade
/// abgemeldet hat. Gelöschte Glieder kennt die Erneuerung nicht: Sie
/// antwortet schlicht „Sitzung abgelaufen“.
pub(crate) async fn widerrufen(
    state: &AppState,
    user: Uuid,
    sitzungen_ids: &[Uuid],
) -> AppResult<()> {
    widerrufen_samt(state, user, sitzungen_ids, Weg::Diese(sitzungen_ids)).await
}

/// Wie [`widerrufen`]; `weg` sagt, welche Push-Abos mitgehen.
async fn widerrufen_samt(
    state: &AppState,
    user: Uuid,
    sitzungen_ids: &[Uuid],
    weg: Weg<'_>,
) -> AppResult<()> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "delete from refresh_tokens
          where user_id = $1 and coalesce(sitzung_id, id) = any($2)",
    )
    .bind(user)
    .bind(sitzungen_ids)
    .execute(&mut *tx)
    .await?;
    push_loesen(&mut tx, user, weg).await?;
    tx.commit().await?;
    nach_dem_ende(state, user, sitzungen_ids, weg).await;
    Ok(())
}

/// Welche Sitzungen eines Kontos enden.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Weg<'a> {
    Diese(&'a [Uuid]),
    /// Auch, was keine Sitzung kennt (Abos von vor Migration 0127).
    Alle,
    AlleAusser(Uuid),
}

/// Die Push-Abos beendeter Sitzungen löschen – in der Transaktion, die die
/// Sitzungen beendet. Sonst bekäme ein verlorenes Telefon weiter Mitteilungen.
pub(crate) async fn push_loesen(
    conn: &mut sqlx::PgConnection,
    user: Uuid,
    weg: Weg<'_>,
) -> AppResult<()> {
    let (diese, ausser) = match weg {
        Weg::Diese(ids) => (Some(ids), None),
        Weg::Alle => (None, None),
        Weg::AlleAusser(id) => (None, Some(id)),
    };
    sqlx::query(
        "delete from push_subscriptions
          where user_id = $1
            and ($2::uuid[] is null or sitzung_id = any($2))
            and ($3::uuid is null or sitzung_id is distinct from $3)",
    )
    .bind(user)
    .bind(diese)
    .bind(ausser)
    .execute(conn)
    .await?;
    Ok(())
}

/// Nach dem Commit: Tokens abweisen, Leitungen schliessen und die Push-Abos
/// in den anderen Instanzen des Kontos löschen.
pub(crate) async fn nach_dem_ende(state: &AppState, user: Uuid, ketten: &[Uuid], weg: Weg<'_>) {
    for sitzung in ketten {
        sitzungen::beenden(*sitzung);
    }
    for dort in andere_instanzen(state, user).await {
        let ergebnis = async {
            let mut conn = dort.pool.acquire().await?;
            push_loesen(&mut conn, user, weg).await
        };
        if let Err(fehler) = ergebnis.await {
            tracing::warn!(%fehler, instanz = dort.instanz.id, "Push-Abos dort nicht gelöscht");
        }
    }
}

/// Das eigene Gerät bekam eine neue Sitzung: Push-Abos und Fernseher mitnehmen.
pub(crate) async fn umhaengen(state: &AppState, user: Uuid, alt: Uuid, neu: Uuid) {
    let mut orte = andere_instanzen(state, user).await;
    orte.push(state.clone());
    for ort in orte {
        for anweisung in [
            "update push_subscriptions set sitzung_id = $3 where user_id = $1 and sitzung_id = $2",
            "update fernsehsitzungen set sitzung_id = $3 where besitzer_id = $1 and sitzung_id = $2",
        ] {
            if let Err(fehler) = sqlx::query(anweisung)
                .bind(user)
                .bind(alt)
                .bind(neu)
                .execute(&ort.pool)
                .await
            {
                tracing::warn!(%fehler, instanz = ort.instanz.id, "Sitzung nicht umgehängt");
            }
        }
    }
}

async fn andere_instanzen(state: &AppState, user: Uuid) -> Vec<AppState> {
    if !state.instanzen.an {
        return Vec::new();
    }
    let ids: Vec<i32> = sqlx::query_scalar(
        "select instanz_id from konten.mitglieder where konto_id = $1 and instanz_id <> $2",
    )
    .bind(user)
    .bind(state.instanz.id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    let mut orte = Vec::with_capacity(ids.len());
    for id in ids {
        match state.instanzen.zustand(id).await {
            Ok(ort) => orte.push(ort),
            Err(fehler) => tracing::warn!(%fehler, instanz = id, "Instanz nicht erreichbar"),
        }
    }
    orte
}

async fn beenden(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    // Die Geräteliste gilt für alle Instanzen – sie liegt in der Heimat.
    let state = state.heimat(ich.user).await?;
    // Nur eigene: Die Abfrage in `widerrufen` hängt am Konto, eine fremde
    // Kennung trifft nichts. Damit die Antwort das nicht verschleiert, erst
    // nachsehen.
    let meine: bool = sqlx::query_scalar(
        "select exists (select 1 from refresh_tokens
                         where user_id = $1 and coalesce(sitzung_id, id) = $2)",
    )
    .bind(ich.user)
    .bind(id)
    .fetch_one(&state.pool)
    .await?;
    if !meine {
        return Err(AppError::not_found("Sitzung nicht gefunden"));
    }
    widerrufen(&state, ich.user, &[id]).await?;
    tracing::info!(user = %ich.user, sitzung = %id, "Sitzung beendet");
    Ok(StatusCode::NO_CONTENT)
}

/// „Alle anderen Geräte abmelden“.
async fn andere_beenden(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
) -> AppResult<Json<serde_json::Value>> {
    // Die Geräteliste gilt für alle Instanzen – sie liegt in der Heimat.
    let state = state.heimat(ich.user).await?;
    let Some(aktuell) = ich.sitzung else {
        // Ein Token von vor der Geräteliste kennt seine Sitzung nicht – und
        // ohne sie würde „alle anderen“ auch dieses Gerät abmelden.
        return Err(AppError::conflict(
            "Dieses Gerät ist noch mit einer älteren Anmeldung unterwegs. Lade die Seite neu und versuch es dann noch einmal.",
        ));
    };
    // Auch die schon widerrufenen Glieder fremder Ketten: Sie sollen beim
    // Vorlegen nicht als Diebstahl gelten (siehe `widerrufen`).
    let andere: Vec<Uuid> = sqlx::query_scalar(
        "select distinct coalesce(sitzung_id, id) from refresh_tokens
          where user_id = $1 and coalesce(sitzung_id, id) <> $2",
    )
    .bind(ich.user)
    .bind(aktuell)
    .fetch_all(&state.pool)
    .await?;
    // Auch Abos, die noch keine Sitzung nennen: Sie könnten vom verlorenen
    // Telefon sein. Das eigene Gerät meldet seines beim nächsten Start neu.
    widerrufen_samt(&state, ich.user, &andere, Weg::AlleAusser(aktuell)).await?;
    tracing::info!(user = %ich.user, anzahl = andere.len(), "andere Sitzungen beendet");
    Ok(Json(serde_json::json!({ "beendet": andere.len() })))
}
