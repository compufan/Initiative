//! Anmelden mit Face ID, Fingerabdruck oder Geräte-PIN (WebAuthn/Passkeys).
//!
//! Der private Schlüssel bleibt im Gerät – in der Secure Enclave beim iPhone,
//! im Keystore bei Android. Der Server bekommt nur den öffentlichen Teil und
//! prüft damit die Signatur. Das ersetzt die Passworteingabe, ohne dass hier
//! ein zusätzliches Geheimnis liegt.
//!
//! Die Prüfung selbst übernimmt `webauthn-rs`; Signaturprüfung, COSE-Parsing
//! und Zählerstände sind nichts, was man selbst schreiben sollte.

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;
use webauthn_rs::prelude::*;

use crate::auth::AuthUser;
use crate::db::UserRow;
use crate::drossel::{regeln, Absender};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// So lange darf zwischen Anfrage und Antwort des Geräts liegen.
const STATE_TTL_SECONDS: i64 = 300;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/passkeys", get(list))
        .route(
            "/passkeys/{id}",
            axum::routing::delete(remove).patch(umbenennen),
        )
        .route("/passkeys/register/start", post(register_start))
        .route("/passkeys/register/finish", post(register_finish))
        .route("/passkeys/login/start", post(login_start))
        .route("/passkeys/login/finish", post(login_finish))
}

/// Baut die WebAuthn-Konfiguration aus der öffentlichen Adresse der App.
///
/**
 * Die „Relying Party ID“ ist der nackte Hostname – ohne Schema und Port.
 * Passt sie nicht zur Adresse im Browser, lehnt das Gerät ab.
 *
 * `WEBAUTHN_RP_ID` darf sie auf eine übergeordnete Ebene setzen: Wer unter
 * `app.beispiel.de` läuft und `beispiel.de` einträgt, kann später umziehen,
 * ohne dass jemand seinen Schlüssel verliert. Ein Passkey gilt für genau den
 * Namen, unter dem er angelegt wurde – diese Entscheidung fällt einmal und ist
 * danach nicht mehr zu korrigieren.
 */
fn webauthn(state: &AppState) -> AppResult<Webauthn> {
    let origin = Url::parse(&state.config.public_app_url).map_err(|error| {
        AppError::config(format!("PUBLIC_APP_URL ist keine gültige URL: {error}"))
    })?;
    let host = origin
        .host_str()
        .ok_or_else(|| AppError::config("PUBLIC_APP_URL hat keinen Hostnamen"))?
        .to_string();

    let rp_id = match state.config.webauthn_rp_id.as_deref() {
        None => host,
        Some(gewuenscht) => {
            // Der Name muss zum Hostnamen passen, sonst lehnt jedes Gerät ab –
            // und zwar erst, wenn jemand den ersten Schlüssel anlegen will.
            // Lieber hier scheitern, wo es in der Einrichtung auffällt.
            if host != gewuenscht && !host.ends_with(&format!(".{gewuenscht}")) {
                return Err(AppError::config(format!(
                    "WEBAUTHN_RP_ID=\"{gewuenscht}\" passt nicht zu PUBLIC_APP_URL (\"{host}\"). Erlaubt ist der Hostname selbst oder eine seiner übergeordneten Ebenen."
                )));
            }
            // Eine nackte Endung („de“) passt formal zu jedem Hostnamen
            // darunter, aber kein Browser nimmt eine öffentliche Endung als
            // Relying Party an.
            if !gewuenscht.contains('.') && gewuenscht != "localhost" {
                return Err(AppError::config(format!(
                    "WEBAUTHN_RP_ID=\"{gewuenscht}\" ist nur eine Endung. Bitte den Domainnamen eintragen, z. B. \"{host}\"."
                )));
            }
            gewuenscht.to_string()
        }
    };

    WebauthnBuilder::new(&rp_id, &origin)
        .and_then(|builder| builder.rp_name("Initiative").build())
        .map_err(|error| AppError::config(format!("WebAuthn-Konfiguration: {error}")))
}

async fn store_state(
    state: &AppState,
    user_id: Option<Uuid>,
    purpose: &str,
    value: serde_json::Value,
) -> AppResult<Uuid> {
    // Beim Anlegen gleich aufraeumen. Abgeholt wird ein Zustand nur im
    // Erfolgsfall (`take_state`); jeder abgebrochene Versuch liesse sonst eine
    // Zeile zurueck, die nie wieder jemand anfasst.
    let _ = sqlx::query("delete from webauthn_states where expires_at < now()")
        .execute(&state.pool)
        .await;

    let id = Uuid::now_v7();
    sqlx::query(
        "insert into webauthn_states (id, user_id, purpose, state, expires_at)
         values ($1, $2, $3, $4, $5)",
    )
    .bind(id)
    .bind(user_id)
    .bind(purpose)
    .bind(value)
    .bind(Utc::now() + Duration::seconds(STATE_TTL_SECONDS))
    .execute(&state.pool)
    .await?;
    Ok(id)
}

/// Holt den Zwischenstand und löscht ihn dabei – jede Anfrage gilt genau einmal.
async fn take_state(
    state: &AppState,
    id: Uuid,
    purpose: &str,
) -> AppResult<(Option<Uuid>, serde_json::Value)> {
    let row: Option<(Option<Uuid>, serde_json::Value, DateTime<Utc>)> = sqlx::query_as(
        "delete from webauthn_states where id = $1 and purpose = $2
         returning user_id, state, expires_at",
    )
    .bind(id)
    .bind(purpose)
    .fetch_optional(&state.pool)
    .await?;

    let Some((user_id, value, expires_at)) = row else {
        return Err(AppError::bad_request(
            "Die Anfrage ist abgelaufen. Bitte noch einmal versuchen.",
        ));
    };
    if expires_at <= Utc::now() {
        return Err(AppError::bad_request(
            "Die Anfrage ist abgelaufen. Bitte noch einmal versuchen.",
        ));
    }
    Ok((user_id, value))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct PasskeyDto {
    id: Uuid,
    label: String,
    last_used_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

async fn list(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Vec<PasskeyDto>>> {
    // Passkeys gelten für alle Instanzen – sie liegen in der Heimat.
    let state = state.heimat(user.id()).await?;
    let rows = sqlx::query_as::<_, PasskeyDto>(
        "select id, label, last_used_at, created_at from passkeys
          where user_id = $1 order by created_at desc",
    )
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

async fn remove(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    // Passkeys gelten für alle Instanzen – sie liegen in der Heimat.
    let state = state.heimat(user.id()).await?;
    let mut tx = state.pool.begin().await?;
    let label: Option<String> =
        sqlx::query_scalar("delete from passkeys where id = $1 and user_id = $2 returning label")
            .bind(id)
            .bind(user.id())
            .fetch_optional(&mut *tx)
            .await?;
    let Some(label) = label else {
        return Err(AppError::not_found("Nicht gefunden"));
    };
    // Sicherheitshinweis – in derselben Transaktion wie das Entfernen.
    crate::mail::arten::an_konto(
        &mut tx,
        &state.config.mail,
        user.id(),
        "passkey_entfernt",
        json!({ "bezeichnung": label, "pfad": "/profil/einstellungen#passkeys" }),
        None,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "removed": true })))
}

#[derive(Deserialize)]
struct UmbenennenInput {
    label: String,
}

/// Neue Bezeichnung – damit man „iPhone“ und „iPhone (alt)“ auseinanderhält.
async fn umbenennen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<UmbenennenInput>,
) -> AppResult<Json<PasskeyDto>> {
    // Passkeys gelten für alle Instanzen – sie liegen in der Heimat.
    let state = state.heimat(user.id()).await?;
    let label = bezeichnung(Some(input.label));
    sqlx::query_as::<_, PasskeyDto>(
        "update passkeys set label = $3 where id = $1 and user_id = $2
         returning id, label, last_used_at, created_at",
    )
    .bind(id)
    .bind(user.id())
    .bind(label)
    .fetch_optional(&state.pool)
    .await?
    .map(Json)
    .ok_or_else(|| AppError::not_found("Nicht gefunden"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StartResponse {
    /// Kennung, die bei „finish“ zurückkommen muss.
    request_id: Uuid,
    options: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct RegisterStartInput {
    passwort: Option<String>,
}

async fn register_start(
    State(state): State<AppState>,
    user: AuthUser,
    input: Option<Json<RegisterStartInput>>,
) -> AppResult<Json<StartResponse>> {
    // Ein Passkey ist ein zweiter Eingang ins Konto: Ein entsperrtes Handy
    // allein darf dafür nicht genügen.
    let passwort = input.and_then(|Json(i)| i.passwort);
    super::zweiter_faktor::passwort_bestaetigen(&state, user.id(), passwort.as_deref()).await?;
    // Passkeys gelten für alle Instanzen – sie liegen in der Heimat.
    let state = state.heimat(user.id()).await?;
    let webauthn = webauthn(&state)?;
    let account = sqlx::query_as::<_, UserRow>("select * from users where id = $1")
        .bind(user.id())
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::unauthorized("Konto nicht gefunden"))?;

    // Bereits hinterlegte Schlüssel ausschliessen, damit dasselbe Gerät nicht
    // zweimal registriert wird.
    let existing: Vec<String> =
        sqlx::query_scalar("select credential_id from passkeys where user_id = $1")
            .bind(user.id())
            .fetch_all(&state.pool)
            .await?;
    let exclude: Vec<CredentialID> = existing
        .iter()
        .filter_map(|id| URL_SAFE_NO_PAD.decode(id).ok())
        .map(CredentialID::from)
        .collect();

    let (options, registration) = webauthn
        .start_passkey_registration(
            account.id,
            &account.username,
            &account.display_name,
            Some(exclude),
        )
        .map_err(|error| AppError::internal(format!("WebAuthn: {error}")))?;

    let request_id = store_state(
        &state,
        Some(user.id()),
        "register",
        serde_json::to_value(&registration)
            .map_err(|error| AppError::internal(format!("WebAuthn-Zustand: {error}")))?,
    )
    .await?;

    Ok(Json(StartResponse {
        request_id,
        options: serde_json::to_value(&options)
            .map_err(|error| AppError::internal(format!("WebAuthn-Optionen: {error}")))?,
    }))
}

/// Die Bezeichnung eines neuen Schlüssels, wie sie gespeichert wird.
///
/// Gekürzt statt abgelehnt: Die Bezeichnung kommt erst NACH der Prüfung des
/// Schlüssels, und eine Absage an dieser Stelle verwürfe einen schon
/// bestätigten Fingerabdruck. Ohne Grenze stand hier beliebig viel Text in
/// jeder Liste der Schlüssel. Nach Zeichen, nicht nach Bytes – ein Schnitt
/// mitten im Umlaut bräche ab.
fn bezeichnung(eingabe: Option<String>) -> String {
    eingabe
        .map(|value| {
            value
                .trim()
                .chars()
                .take(crate::constants::DISPLAY_NAME_MAX)
                .collect::<String>()
                .trim()
                .to_string()
        })
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "Dieses Gerät".to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterFinishInput {
    request_id: Uuid,
    label: Option<String>,
    credential: RegisterPublicKeyCredential,
}

async fn register_finish(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<RegisterFinishInput>,
) -> AppResult<Json<PasskeyDto>> {
    // Passkeys gelten für alle Instanzen – sie liegen in der Heimat.
    let state = state.heimat(user.id()).await?;
    let webauthn = webauthn(&state)?;
    let (owner, value) = take_state(&state, input.request_id, "register").await?;
    if owner != Some(user.id()) {
        return Err(AppError::forbidden("Anfrage gehört zu einem anderen Konto"));
    }

    let registration: PasskeyRegistration = serde_json::from_value(value)
        .map_err(|error| AppError::internal(format!("WebAuthn-Zustand: {error}")))?;

    let passkey = webauthn
        .finish_passkey_registration(&input.credential, &registration)
        .map_err(|error| AppError::bad_request(format!("Schlüssel abgelehnt: {error}")))?;

    let label = bezeichnung(input.label);

    let mut tx = state.pool.begin().await?;
    let row = sqlx::query_as::<_, PasskeyDto>(
        "insert into passkeys (id, user_id, credential_id, passkey, label)
         values ($1, $2, $3, $4, $5)
         returning id, label, last_used_at, created_at",
    )
    .bind(Uuid::now_v7())
    .bind(user.id())
    .bind(URL_SAFE_NO_PAD.encode(passkey.cred_id().as_ref()))
    .bind(
        serde_json::to_value(&passkey)
            .map_err(|error| AppError::internal(format!("Schlüssel: {error}")))?,
    )
    .bind(&label)
    .fetch_one(&mut *tx)
    .await?;
    crate::mail::arten::an_konto(
        &mut tx,
        &state.config.mail,
        user.id(),
        "passkey_hinzugefuegt",
        json!({ "bezeichnung": row.label.clone(), "pfad": "/profil/einstellungen#passkeys" }),
        None,
    )
    .await?;
    tx.commit().await?;

    tracing::info!(user_id = %user.id(), "passkey registered");
    Ok(Json(row))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginStartInput {
    username: String,
}

async fn login_start(
    State(state): State<AppState>,
    absender: Absender,
    Json(input): Json<LoginStartInput>,
) -> AppResult<Json<StartResponse>> {
    // Jeder Aufruf legt - ohne Anmeldung - eine Zeile in `webauthn_states` an.
    // Ohne Bremse ist das eine Schleife, die die Tabelle flutet.
    if !state
        .drossel
        .erlaubt(&format!("passkey:{absender}"), regeln::PASSKEY)
    {
        return Err(AppError::too_many(
            "Zu viele Versuche. Warte einen Moment und versuch es dann noch einmal.",
        ));
    }
    let webauthn = webauthn(&state)?;
    let username = input.username.trim().to_lowercase();
    // Mit Instanzen: Schlüssel und Herausforderung in der Heimat des Kontos.
    let state = crate::instanzen::konten::heimat_fuer_name(&state, &username).await?;

    // Benutzername ODER E-Mail, wie bei der Passwort-Anmeldung – das Feld
    // heisst dort „Benutzername oder E-Mail“. Bisher wurde nur nach dem Namen
    // gesucht: Wer seine Adresse eintrug, bekam die Schein-Kennung und eine
    // Absage, obwohl ein Schlüssel hinterlegt war.
    let spalte = if username.contains('@') {
        "email"
    } else {
        "username"
    };
    let rows: Vec<serde_json::Value> = sqlx::query_scalar(&format!(
        "select p.passkey from passkeys p
           join users u on u.id = p.user_id
          where u.{spalte} = $1"
    ))
    .bind(&username)
    .fetch_all(&state.pool)
    .await?;

    let passkeys: Vec<Passkey> = rows
        .into_iter()
        .filter_map(|value| serde_json::from_value(value).ok())
        .collect();

    let (options, authentication) = webauthn
        .start_passkey_authentication(&passkeys)
        .map_err(|error| AppError::internal(format!("WebAuthn: {error}")))?;
    let mut options = serde_json::to_value(&options)
        .map_err(|error| AppError::internal(format!("WebAuthn-Optionen: {error}")))?;

    /*
     * Eine einheitliche Antwort, ob der Name Schlüssel hat oder nicht.
     *
     * Hier stand vorher ein 401 „Für diesen Namen ist kein Schlüssel
     * hinterlegt“ – und damit eine Abfrage, welche Namen es gibt und wer
     * Passkeys nutzt (das Ziel, bei dem sich Phishing lohnt). Jetzt bekommt
     * jeder Name eine echte Anfrage mit frischer Herausforderung; wo es keinen
     * Schlüssel gibt, steht darin eine Schein-Kennung.
     *
     * Sie ist aus dem Namen und dem Server-Geheimnis abgeleitet, also bei
     * jeder Anfrage dieselbe – wie eine echte. Eine zufällige verriete sich
     * beim zweiten Fragen. Ohne `transports`, weil auch die echten keine
     * tragen (die Oberfläche meldet sie beim Anlegen nicht mit). Der Browser
     * findet zu ihr keinen Schlüssel, und `login/finish` scheitert am
     * gespeicherten Zustand, der keine Schlüssel kennt – mit demselben 401 wie
     * jede andere abgelehnte Anmeldung.
     */
    if passkeys.is_empty() {
        options["publicKey"]["allowCredentials"] = json!([{
            "type": "public-key",
            "id": schein_kennung(&state.config.jwt_secret, &username),
        }]);
    }

    let request_id = store_state(
        &state,
        None,
        "login",
        serde_json::to_value(&authentication)
            .map_err(|error| AppError::internal(format!("WebAuthn-Zustand: {error}")))?,
    )
    .await?;

    Ok(Json(StartResponse {
        request_id,
        options,
    }))
}

/// Die Schein-Kennung für einen Namen ohne Schlüssel – siehe `login_start`.
///
/// 16 Byte wie die Kennungen der verbreitetsten Passkey-Verwalter.
fn schein_kennung(geheimnis: &str, username: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(geheimnis.as_bytes())
        .expect("HMAC nimmt jede Schlüssellänge");
    mac.update(b"passkey-schein:");
    mac.update(username.as_bytes());
    URL_SAFE_NO_PAD.encode(&mac.finalize().into_bytes()[..16])
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginFinishInput {
    request_id: Uuid,
    credential: PublicKeyCredential,
}

async fn login_finish(
    State(state): State<AppState>,
    kopf: axum::http::HeaderMap,
    Json(input): Json<LoginFinishInput>,
) -> AppResult<axum::response::Response> {
    let webauthn = webauthn(&state)?;
    // Die Herausforderung liegt in der Heimat des Kontos (`login_start`).
    let router_state = state.clone();
    let state = crate::instanzen::konten::zustand_mit(
        &state,
        "select exists (select 1 from webauthn_states where id = $1)",
        input.request_id,
    )
    .await?;
    let (_, value) = take_state(&state, input.request_id, "login").await?;

    let authentication: PasskeyAuthentication = serde_json::from_value(value)
        .map_err(|error| AppError::internal(format!("WebAuthn-Zustand: {error}")))?;

    let result = webauthn
        .finish_passkey_authentication(&input.credential, &authentication)
        .map_err(|error| AppError::unauthorized(format!("Anmeldung abgelehnt: {error}")))?;

    let credential_id = URL_SAFE_NO_PAD.encode(result.cred_id().as_ref());
    let row: Option<(Uuid, serde_json::Value)> =
        sqlx::query_as("select id, passkey from passkeys where credential_id = $1")
            .bind(&credential_id)
            .fetch_optional(&state.pool)
            .await?;
    let Some((passkey_id, stored)) = row else {
        return Err(AppError::unauthorized(
            "Schlüssel ist nicht mehr hinterlegt",
        ));
    };

    // Zählerstand fortschreiben: Er verrät geklonte Geräte.
    if result.needs_update() {
        if let Ok(mut passkey) = serde_json::from_value::<Passkey>(stored) {
            passkey.update_credential(&result);
            if let Ok(value) = serde_json::to_value(&passkey) {
                let _ = sqlx::query("update passkeys set passkey = $2 where id = $1")
                    .bind(passkey_id)
                    .bind(value)
                    .execute(&state.pool)
                    .await;
            }
        }
    }

    let user = sqlx::query_as::<_, UserRow>(
        "select u.* from users u join passkeys p on p.user_id = u.id where p.id = $1",
    )
    .bind(passkey_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::unauthorized("Konto nicht gefunden"))?;

    let _ = sqlx::query("update passkeys set last_used_at = now() where id = $1")
        .bind(passkey_id)
        .execute(&state.pool)
        .await;
    let _ = sqlx::query("update users set last_seen_at = now() where id = $1")
        .bind(user.id)
        .execute(&state.pool)
        .await;

    // Kein zweiter Faktor hier, auch wenn er eingeschaltet ist: Ein Passkey
    // ist schon Besitz (das Gerät) plus Wissen oder Körper (PIN, Finger) –
    // die Authenticator-App gilt nur für die Anmeldung mit Passwort.
    tracing::info!(user_id = %user.id, "passkey login");
    // Dieselbe Auslieferung wie bei Passwort-Anmeldung: Medien-Keks und
    // Erneuerungs-Keks. Bisher kam hier nur der Rumpf – wer sich mit einem
    // Passkey anmeldete, sah bis zur ersten Erneuerung keine Bilder.
    crate::modules::auth::anmeldung_abschliessen(&router_state, &state, user, &kopf).await
}

#[cfg(test)]
mod tests {
    use super::bezeichnung;

    #[test]
    fn die_bezeichnung_hat_eine_grenze() {
        let lang = "ä".repeat(5_000);
        let gespeichert = bezeichnung(Some(lang));
        assert_eq!(
            gespeichert.chars().count(),
            crate::constants::DISPLAY_NAME_MAX
        );
        assert_eq!(bezeichnung(Some("  iPhone  ".into())), "iPhone");
        assert_eq!(bezeichnung(Some("   ".into())), "Dieses Gerät");
        assert_eq!(bezeichnung(None), "Dieses Gerät");
    }
}
