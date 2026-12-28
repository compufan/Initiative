//! Web-Push-Abonnements für Benachrichtigungen.

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::auth::{AktuelleSitzung, AuthUser};
use crate::dto::PushPayload;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/push/public-key", get(public_key))
        .route("/push/subscriptions", post(subscribe).delete(unsubscribe))
        .route("/push/test", post(test))
        .route("/push/protokoll", get(protokoll))
        .route("/push/ungelesen", post(ungelesen))
        .route("/push/klingelt", post(klingelt))
        .route("/push/ablehnen", post(ablehnen))
}

async fn public_key(State(state): State<AppState>) -> Json<serde_json::Value> {
    // Holt das Paar notfalls hier nach: War die Datenbank beim Start noch
    // nicht da, soll das erste Gerät, das fragt, nicht „aus“ hören.
    let enabled = state.push.bereit(&state.pool).await;
    Json(json!({
        "publicKey": state.push.public_key(),
        "enabled": enabled,
    }))
}

#[derive(Debug, Deserialize)]
struct UngelesenInput {
    person: Uuid,
    chat: Uuid,
    nachricht: Uuid,
    nachweis: String,
    /// Welches Gerät fragt (ältere Mitteilungen: ohne).
    abo: Option<Uuid>,
}

/// Fragt der Service Worker, bevor er eine Mitteilung zeigt: Ist sie noch
/// nötig? Push-Dienste stellen verspätet zu, und gelesen wurde vielleicht auf
/// einem anderen Gerät. Ohne Anmeldung, nur mit dem Nachweis aus der
/// Mitteilung – der gilt für genau diese Person und Nachricht.
async fn ungelesen(
    State(state): State<AppState>,
    Json(frage): Json<UngelesenInput>,
) -> AppResult<Json<serde_json::Value>> {
    if !state
        .push
        .nachweis_gilt(frage.person, frage.chat, frage.nachricht, &frage.nachweis)
    {
        return Err(AppError::forbidden("Ungültiger Nachweis"));
    }
    let noch = crate::services::notify::noch_ungelesen(
        &state.pool,
        frage.chat,
        frage.nachricht,
        &[frage.person],
    )
    .await;
    let ungelesen = !noch.is_empty();
    // Die Frage ist zugleich die Empfangsbestätigung.
    if let Some(abo) = frage.abo {
        crate::push::protokoll::angekommen(
            &state.pool,
            frage.nachricht,
            abo,
            frage.person,
            frage.chat,
            ungelesen,
        )
        .await;
    }
    Ok(Json(json!({ "ungelesen": ungelesen })))
}

/// Der Nachweis aus einer Klingel-Mitteilung: genau diese Person, genau
/// dieser Anruf.
#[derive(Debug, Deserialize)]
struct AnrufNachweis {
    person: Uuid,
    anruf: Uuid,
    nachweis: String,
    /// Die Klingel-App nennt sich: Dann schweigt die Web-App daneben.
    geraet: Option<Uuid>,
}

/// Fragt der Service Worker, bevor er klingelt: Klingelt es dort noch? Eine
/// verspätete Mitteilung soll niemanden für einen beendeten Anruf wecken.
async fn klingelt(
    State(state): State<AppState>,
    Json(frage): Json<AnrufNachweis>,
) -> AppResult<Json<serde_json::Value>> {
    anruf_nachweis_pruefen(&state, &frage)?;
    let noch = crate::services::konferenz::klingelt_noch(&state, frage.anruf, frage.person).await?;
    if let Some(geraet) = frage.geraet {
        sqlx::query(
            "update push_subscriptions set klingel_da = $3
              where id = $1 and user_id = $2 and klingel_app",
        )
        .bind(geraet)
        .bind(frage.person)
        .bind(frage.anruf)
        .execute(&state.pool)
        .await?;
    }
    Ok(Json(json!({ "klingelt": noch })))
}

/// „Ablehnen“ in der Mitteilung, ohne dass die App offen ist. Mehr als
/// ablehnen lässt sich mit dem Nachweis nicht.
async fn ablehnen(
    State(state): State<AppState>,
    Json(frage): Json<AnrufNachweis>,
) -> AppResult<Json<serde_json::Value>> {
    anruf_nachweis_pruefen(&state, &frage)?;
    if crate::services::konferenz::klingelt_noch(&state, frage.anruf, frage.person).await? {
        // Es ist das eine oder das andere; das jeweils falsche trifft nichts.
        crate::services::anrufe::auflegen_klingelnd(&state, frage.person, frage.anruf).await?;
        crate::services::konferenz::ablehnen(&state, frage.anruf, frage.person).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

fn anruf_nachweis_pruefen(state: &AppState, frage: &AnrufNachweis) -> AppResult<()> {
    if state
        .push
        .anruf_nachweis_gilt(frage.person, frage.anruf, &frage.nachweis)
    {
        Ok(())
    } else {
        Err(AppError::forbidden("Ungültiger Nachweis"))
    }
}

#[derive(Debug, Deserialize)]
struct Keys {
    p256dh: String,
    auth: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubscribeInput {
    endpoint: String,
    keys: Keys,
    user_agent: Option<String>,
}

async fn subscribe(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
    Json(input): Json<SubscribeInput>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    // Die Adresse bekommt später POST-Anfragen vom Server – siehe
    // `push::endpunkt_pruefen`, warum dort nicht jede stehen darf.
    crate::push::endpunkt_pruefen(&input.endpoint).map_err(AppError::bad_request)?;
    // Ein P-256-Schlüssel sind 87 Zeichen base64url, das Geheimnis 22. Die
    // Grenzen lassen Luft und halten trotzdem Megabytes aus der Tabelle.
    if input.keys.p256dh.len() > 200 || input.keys.auth.len() > 100 {
        return Err(AppError::bad_request("Push-Schlüssel ist zu lang"));
    }
    // Ein Abo, das sich nicht verschlüsseln lässt, scheiterte bisher erst beim
    // Senden – still. Die App hielt sich für angemeldet, und es kam nie etwas.
    crate::push::ece::abo_schluessel_pruefen(&input.keys.p256dh, &input.keys.auth)
        .map_err(AppError::bad_request)?;
    // Nach Zeichen kürzen, nicht nach Bytes: Ein Schnitt mitten in einem
    // Umlaut liess die Anfrage abstürzen.
    let user_agent: Option<String> = input
        .user_agent
        .as_deref()
        .map(|value| value.chars().take(300).collect());
    /*
     * Gehört die Adresse schon einem ANDEREN Konto, wird sie nicht angefasst.
     *
     * Hier stand `on conflict (endpoint) do update set user_id = ...`: Wer die
     * Adresse eines fremden Abos kannte (sie steht etwa in Protokollen des
     * Push-Dienstes oder auf einem geteilten Gerät), hängte es auf sein Konto
     * um und tauschte die Schlüssel – der andere bekam nichts mehr, und seine
     * Mitteilungen gingen an ein Gerät, das sie nicht mehr entschlüsseln kann.
     *
     * 409 statt stillem Erfolg: Eine Antwort „ok“ ließe den Client glauben, er
     * sei angemeldet, und es käme nie eine Mitteilung. Mit 409 weiß er, dass
     * diese Adresse vergeben ist, löst das Abo im Browser und legt ein neues
     * an (`enablePush`) – mit neuer Adresse, die niemandem sonst gehört. Das
     * ist auch der ehrliche Weg für ein Gerät, auf dem sich das Konto
     * gewechselt hat, ohne dass das alte abgemeldet wurde: Das alte Abo stirbt
     * beim Push-Dienst und fällt beim nächsten Senden weg (410).
     */
    let eigenes: Option<Uuid> = sqlx::query_scalar(
        "insert into push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent, sitzung_id)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (endpoint) do update
         set p256dh = excluded.p256dh,
             auth = excluded.auth,
             user_agent = coalesce(excluded.user_agent, push_subscriptions.user_agent),
             sitzung_id = coalesce(excluded.sitzung_id, push_subscriptions.sitzung_id),
             failure_count = 0
         where push_subscriptions.user_id = excluded.user_id
         returning id",
    )
    .bind(Uuid::now_v7())
    .bind(ich.user)
    .bind(&input.endpoint)
    .bind(&input.keys.p256dh)
    .bind(&input.keys.auth)
    .bind(user_agent)
    // Das Abo endet mit dieser Sitzung (`modules::sitzungen::push_loesen`).
    // Die App meldet es bei jedem Start neu – so bekommen auch Abos von
    // früher ihre Sitzung.
    .bind(ich.sitzung)
    .fetch_optional(&state.pool)
    .await?;
    if eigenes.is_none() {
        return Err(AppError::conflict(
            "Dieses Push-Abo gehört zu einem anderen Konto",
        ));
    }

    Ok((StatusCode::CREATED, Json(json!({ "ok": true }))))
}

#[derive(Debug, Deserialize)]
struct UnsubscribeInput {
    endpoint: String,
}

async fn unsubscribe(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<UnsubscribeInput>,
) -> AppResult<StatusCode> {
    sqlx::query("delete from push_subscriptions where user_id = $1 and endpoint = $2")
        .bind(user.id())
        .bind(&input.endpoint)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Was aus meinen letzten Mitteilungen wurde.
async fn protokoll(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Vec<crate::push::protokoll::Eintrag>>> {
    Ok(Json(
        crate::push::protokoll::liste(&state.pool, user.id()).await?,
    ))
}

async fn test(State(state): State<AppState>, user: AuthUser) -> Json<serde_json::Value> {
    let delivered = state
        .push
        .send_to_users(
            &state.pool,
            &[user.id()],
            &PushPayload {
                title: crate::push::APP_TITEL.to_string(),
                body: "Benachrichtigungen funktionieren 🎉".to_string(),
                tag: None,
                // Zurück zu dem Schalter, der die Probe ausgelöst hat.
                url: "/profil/einstellungen#prf-notifications-title".to_string(),
                conversation_id: None,
                message_id: None,
                kind: "system".to_string(),
            },
        )
        .await;
    Json(json!({ "delivered": delivered }))
}
