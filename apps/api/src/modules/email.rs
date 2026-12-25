//! E-Mail-Adresse des eigenen Kontos, Bestätigungslink und Passwort-Reset.
//!
//! * Adresse setzen/ändern: Ist die bisherige bestätigt, wird die neue nur
//!   vorgemerkt (`email_neu`) und erst mit ihrem Link aktiv; die alte bekommt
//!   einen Hinweis. Dafür braucht es das Passwort – sonst könnte eine gekaperte
//!   Sitzung den Reset auf eine fremde Adresse umleiten.
//! * Reset anfordern: Antwort immer gleich, ob es die Adresse gibt oder nicht.
//!   Links gehen nur an bestätigte Adressen.
//! * Reset einlösen: Token einmalig, eine Stunde gültig; danach sind alle
//!   Sitzungen beendet, und es geht eine Hinweis-Mail raus.

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use uuid::Uuid;

use crate::auth::password::{hash_password_async, sha256_hex, verify_password_async};
use crate::auth::AuthUser;
use crate::drossel::{Absender, Regel};
use crate::dto::SelfUserDto;
use crate::error::{AppError, AppResult};
use crate::mail::{
    self, eindeutig_verletzt, email_normalisieren, maskieren, MailModus, NeueMail,
    BESTAETIGEN_STUNDEN, ZURUECKSETZEN_STUNDEN,
};
use crate::modules::sitzungen::{nach_dem_ende, push_loesen, Weg};
use crate::services::users::{load_user, to_self_user_dto};
use crate::state::AppState;
use crate::validate::check_password;

/// Reset anfordern: je Adresse wenige Male in der Viertelstunde …
const ANFORDERN_ADRESSE: Regel = Regel::neu(3, Duration::from_secs(900));
/// … und je Absender etwas mehr (mehrere Mitglieder hinter einem Router).
const ANFORDERN_ABSENDER: Regel = Regel::neu(10, Duration::from_secs(900));
/// Bestätigungsmail erneut senden oder Adresse ändern.
const ADRESSE_KONTO: Regel = Regel::neu(5, Duration::from_secs(3600));
/// Links einlösen: Tokens haben 256 Bit, die Bremse hält nur Lärm fern.
const EINLOESEN: Regel = Regel::neu(30, Duration::from_secs(900));

fn zu_schnell() -> AppError {
    AppError::too_many("Zu viele Versuche. Warte einen Moment und versuch es dann noch einmal.")
}

fn link_ungueltig() -> AppError {
    AppError::bad_request("Der Link ist ungültig oder abgelaufen. Fordere bitte einen neuen an.")
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/auth/email", post(adresse_setzen))
        .route("/auth/email/erneut", post(erneut_senden))
        .route("/auth/email/spaeter", post(spaeter_erinnern))
        .route(
            "/auth/email/neu",
            axum::routing::delete(aenderung_verwerfen),
        )
        .route("/auth/email/bestaetigen", post(bestaetigen))
        .route("/auth/passwort-vergessen", post(passwort_vergessen))
        .route("/auth/passwort-neu", post(passwort_neu))
        .route("/test/mails", get(senke_lesen))
        .route("/auth/registrierung", get(registrierung))
        .merge(crate::mail::betrieb::router())
}

/// Was das Registrierungsformular verlangt – öffentlich, damit die
/// Anmeldeseite Pflichtfelder richtig markiert.
async fn registrierung(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "mailPflicht": state.config.mail.pflicht,
        "einladung": state.config.registration_mode == crate::config::RegistrationMode::Invite,
    }))
}

/// Bestätigungsmail für `adresse` einreihen – in der Transaktion des Aufrufers.
pub(crate) async fn bestaetigung_einreihen(
    conn: &mut sqlx::PgConnection,
    state: &AppState,
    user_id: Uuid,
    name: &str,
    adresse: &str,
) -> AppResult<()> {
    if !state.config.mail.aktiv() {
        return Ok(());
    }
    let token =
        mail::token_anlegen(conn, user_id, "bestaetigen", adresse, BESTAETIGEN_STUNDEN).await?;
    mail::einreihen(
        conn,
        &state.config.mail,
        NeueMail {
            user_id: Some(user_id),
            an: adresse,
            vorlage: "bestaetigen",
            werte: json!({ "name": name }),
            token_id: Some(token),
            anhaenge: Vec::new(),
        },
    )
    .await?;
    Ok(())
}

/// „Dein Passwort wurde geändert“ – an die bestätigte Adresse, falls es eine
/// gibt. `wie` sagt, auf welchem Weg.
pub(crate) async fn passwort_geaendert_einreihen(
    conn: &mut sqlx::PgConnection,
    state: &AppState,
    user_id: Uuid,
    wie: &str,
) -> AppResult<()> {
    // Ein Sicherheitshinweis wie alle anderen (`mail::arten`): nur an die
    // bestätigte Adresse, mit Ortszeit und Link zur Geräteliste.
    mail::arten::an_konto(
        conn,
        &state.config.mail,
        user_id,
        "passwort_geaendert",
        json!({ "wie": wie, "pfad": "/profil/einstellungen#geraete" }),
        None,
    )
    .await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdresseInput {
    email: String,
    /// Nur nötig, wenn schon eine bestätigte Adresse besteht.
    passwort: Option<String>,
}

async fn adresse_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<AdresseInput>,
) -> AppResult<Json<SelfUserDto>> {
    if !state
        .drossel
        .erlaubt(&format!("email:konto:{}", user.id()), ADRESSE_KONTO)
    {
        return Err(zu_schnell());
    }
    let adresse = email_normalisieren(&input.email)?;
    // Die Adresse ist Anmeldedatum und gilt für alle Instanzen – sie liegt in
    // der Heimat des Kontos; zurück kommt das Profil dieser Instanz.
    let ort = state.clone();
    let state = state.heimat(user.id()).await?;
    let konto = load_user(&state.pool, user.id()).await?;
    let bestaetigt = konto.email.is_some() && konto.email_bestaetigt_at.is_some();

    if konto.email.as_deref() == Some(adresse.as_str()) {
        // Dieselbe Adresse noch einmal: höchstens eine vorgemerkte Änderung
        // verwerfen, sonst nichts zu tun.
        sqlx::query("update users set email_neu = null where id = $1")
            .bind(konto.id)
            .execute(&state.pool)
            .await?;
        return Ok(Json(selbst(&ort, &state, konto.id).await?));
    }

    // Das Passwort VOR der Transaktion prüfen: Argon2 rechnet eine halbe
    // Sekunde, so lange soll keine Verbindung offen herumstehen.
    if bestaetigt {
        let passwort = input.passwort.unwrap_or_default();
        if !verify_password_async(passwort, konto.password_hash.clone()).await {
            return Err(AppError::unauthorized("Das Passwort stimmt nicht."));
        }
    }
    let mut tx = state.pool.begin().await?;
    if bestaetigt {
        let vergeben: bool =
            sqlx::query_scalar("select exists (select 1 from users where email = $1)")
                .bind(&adresse)
                .fetch_one(&mut *tx)
                .await?
                || (state.instanzen.an
                    && crate::instanzen::konten::adresse_vergeben(&mut *tx, &adresse).await?);
        if vergeben {
            return Err(AppError::conflict(
                "Diese E-Mail-Adresse gehört schon zu einem anderen Konto.",
            ));
        }
        sqlx::query("update users set email_neu = $2, updated_at = now() where id = $1")
            .bind(konto.id)
            .bind(&adresse)
            .execute(&mut *tx)
            .await?;
        bestaetigung_einreihen(&mut tx, &state, konto.id, &konto.display_name, &adresse).await?;
        if let Some(alt) = konto.email.as_deref() {
            mail::einreihen(
                &mut tx,
                &state.config.mail,
                NeueMail {
                    user_id: Some(konto.id),
                    an: alt,
                    vorlage: "adresse_aendern_hinweis",
                    werte: json!({ "name": konto.display_name, "neu": maskieren(&adresse) }),
                    token_id: None,
                    anhaenge: Vec::new(),
                },
            )
            .await?;
        }
    } else {
        // Noch keine bestätigte Adresse: Die neue ersetzt die alte sofort –
        // eine unbestätigte taugt ohnehin nicht für den Reset.
        let gesetzt = sqlx::query(
            "update users set email = $2, email_bestaetigt_at = null, email_neu = null,
                    updated_at = now()
              where id = $1",
        )
        .bind(konto.id)
        .bind(&adresse)
        .execute(&mut *tx)
        .await;
        match gesetzt {
            Err(fehler) if eindeutig_verletzt(&fehler) => {
                return Err(AppError::conflict(
                    "Diese E-Mail-Adresse gehört schon zu einem anderen Konto.",
                ))
            }
            other => {
                other?;
            }
        }
        if state.instanzen.an {
            crate::instanzen::konten::adresse_eintragen(&mut tx, konto.id, Some(&adresse)).await?;
        }
        bestaetigung_einreihen(&mut tx, &state, konto.id, &konto.display_name, &adresse).await?;
    }
    tx.commit().await?;
    crate::instanzen::konten::adresse_spiegeln(&state, konto.id).await;
    Ok(Json(selbst(&ort, &state, konto.id).await?))
}

/// Das eigene Profil aus der Instanz `ort`, die Adressfelder aus der Heimat
/// (dort ändern sie sich zuerst). Ohne Schalter ist beides dasselbe.
async fn selbst(ort: &AppState, heimat: &AppState, konto: Uuid) -> AppResult<SelfUserDto> {
    let aus_heimat = load_user(&heimat.pool, konto).await?;
    if ort.instanz.id == heimat.instanz.id {
        return Ok(to_self_user_dto(&aus_heimat, &ort.config));
    }
    let mut hier = load_user(&ort.pool, konto).await?;
    hier.email = aus_heimat.email;
    hier.email_neu = aus_heimat.email_neu;
    hier.email_bestaetigt_at = aus_heimat.email_bestaetigt_at;
    hier.email_erinnern_ab = aus_heimat.email_erinnern_ab;
    Ok(to_self_user_dto(&hier, &ort.config))
}

async fn erneut_senden(State(state): State<AppState>, user: AuthUser) -> AppResult<StatusCode> {
    if !state
        .drossel
        .erlaubt(&format!("email:konto:{}", user.id()), ADRESSE_KONTO)
    {
        return Err(zu_schnell());
    }
    let state = state.heimat(user.id()).await?;
    let konto = load_user(&state.pool, user.id()).await?;
    let offen = konto.email_neu.clone().or_else(|| {
        konto
            .email
            .clone()
            .filter(|_| konto.email_bestaetigt_at.is_none())
    });
    let Some(adresse) = offen else {
        return Err(AppError::bad_request(
            "Es gibt keine Adresse, die noch bestätigt werden müsste.",
        ));
    };
    let mut tx = state.pool.begin().await?;
    bestaetigung_einreihen(&mut tx, &state, konto.id, &konto.display_name, &adresse).await?;
    tx.commit().await?;
    Ok(StatusCode::ACCEPTED)
}

async fn spaeter_erinnern(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<SelfUserDto>> {
    let ort = state.clone();
    let state = state.heimat(user.id()).await?;
    // Eine Woche Ruhe; der Hinweis in den Einstellungen bleibt trotzdem.
    sqlx::query("update users set email_erinnern_ab = now() + interval '7 days' where id = $1")
        .bind(user.id())
        .execute(&state.pool)
        .await?;
    Ok(Json(selbst(&ort, &state, user.id()).await?))
}

async fn aenderung_verwerfen(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<SelfUserDto>> {
    let ort = state.clone();
    let state = state.heimat(user.id()).await?;
    let mut tx = state.pool.begin().await?;
    sqlx::query("update users set email_neu = null where id = $1")
        .bind(user.id())
        .execute(&mut *tx)
        .await?;
    // Der Link an die verworfene Adresse soll nichts mehr bewirken.
    sqlx::query(
        "update email_tokens set verbraucht_at = now()
          where user_id = $1 and zweck = 'bestaetigen' and verbraucht_at is null
            and email is distinct from (select email from users where id = $1)",
    )
    .bind(user.id())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(selbst(&ort, &state, user.id()).await?))
}

#[derive(Deserialize)]
struct TokenInput {
    token: String,
}

async fn bestaetigen(
    State(state): State<AppState>,
    absender: Absender,
    Json(input): Json<TokenInput>,
) -> AppResult<Json<Value>> {
    if !state
        .drossel
        .erlaubt(&format!("email:einloesen:{absender}"), EINLOESEN)
    {
        return Err(zu_schnell());
    }
    // Der Link gehört zur Heimat des Kontos – mit Instanzen dort suchen.
    let state = crate::instanzen::konten::zustand_mit(
        &state,
        "select exists (select 1 from email_tokens where token_hash = $1)",
        sha256_hex(input.token.trim()),
    )
    .await?;
    let mut tx = state.pool.begin().await?;
    // Prüfen und verbrauchen in EINER Anweisung: Zwei gleichzeitige Klicks
    // auf denselben Link bestätigen nicht zweimal.
    let token: Option<(Uuid, String)> = sqlx::query_as(
        "update email_tokens set verbraucht_at = now()
          where token_hash = $1 and zweck = 'bestaetigen'
            and verbraucht_at is null and gueltig_bis > now()
      returning user_id, email",
    )
    .bind(sha256_hex(input.token.trim()))
    .fetch_optional(&mut *tx)
    .await?;
    let Some((user_id, adresse)) = token else {
        return Err(link_ungueltig());
    };
    let konto: (Option<String>, Option<String>) =
        sqlx::query_as("select email, email_neu from users where id = $1 for update")
            .bind(user_id)
            .fetch_one(&mut *tx)
            .await?;
    if konto.0.as_deref() == Some(adresse.as_str()) {
        sqlx::query(
            "update users set email_bestaetigt_at = coalesce(email_bestaetigt_at, now()),
                    updated_at = now()
              where id = $1",
        )
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    } else if konto.1.as_deref() == Some(adresse.as_str()) {
        // Die bisherige, bestätigte Adresse erfährt, dass sie abgelöst ist –
        // eingereiht vor dem Umstellen, solange sie noch die bestätigte ist.
        if let Some(alt) = konto.0.as_deref() {
            if let Some(ziel) = mail::arten::empfaenger(&mut tx, &[user_id]).await?.pop() {
                if ziel.email == alt {
                    mail::arten::an(
                        &mut tx,
                        &state.config.mail,
                        &ziel,
                        "email_geaendert",
                        json!({ "neu": maskieren(&adresse) }),
                        None,
                    )
                    .await?;
                }
            }
        }
        let umgestellt = sqlx::query(
            "update users set email = email_neu, email_neu = null, email_bestaetigt_at = now(),
                    updated_at = now()
              where id = $1",
        )
        .bind(user_id)
        .execute(&mut *tx)
        .await;
        match umgestellt {
            Err(fehler) if eindeutig_verletzt(&fehler) => {
                return Err(AppError::conflict(
                    "Diese E-Mail-Adresse gehört inzwischen zu einem anderen Konto.",
                ))
            }
            other => {
                other?;
            }
        }
        if state.instanzen.an {
            crate::instanzen::konten::adresse_eintragen(&mut tx, user_id, Some(&adresse)).await?;
        }
    } else {
        // Die Adresse wurde seitdem geändert – der Link gehört zu nichts mehr.
        return Err(link_ungueltig());
    }
    tx.commit().await?;
    crate::instanzen::konten::adresse_spiegeln(&state, user_id).await;
    tracing::info!(user = %user_id, "E-Mail-Adresse bestätigt");
    Ok(Json(json!({ "email": adresse })))
}

#[derive(Deserialize)]
struct VergessenInput {
    email: String,
}

/// Immer dieselbe Antwort – ob es die Adresse gibt, darf sie nicht verraten.
fn vergessen_antwort() -> (StatusCode, Json<Value>) {
    (
        StatusCode::ACCEPTED,
        Json(json!({
            "ok": true,
            "hinweis": "Wenn zu dieser Adresse ein Konto mit bestätigter E-Mail gehört, ist ein Link unterwegs."
        })),
    )
}

async fn passwort_vergessen(
    State(state): State<AppState>,
    absender: Absender,
    Json(input): Json<VergessenInput>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let adresse = email_normalisieren(&input.email)?;
    if !state
        .drossel
        .erlaubt(&format!("vergessen:ip:{absender}"), ANFORDERN_ABSENDER)
        || !state
            .drossel
            .erlaubt(&format!("vergessen:adresse:{adresse}"), ANFORDERN_ADRESSE)
    {
        return Err(zu_schnell());
    }
    // Mit Instanzen: das Konto in seiner Heimat (das Verzeichnis weiss sie).
    let state = crate::instanzen::konten::heimat_fuer_name(&state, &adresse).await?;
    let konto: Option<(Uuid, String)> = sqlx::query_as(
        "select id, display_name from users where email = $1 and email_bestaetigt_at is not null",
    )
    .bind(&adresse)
    .fetch_optional(&state.pool)
    .await?;
    if let Some((user_id, name)) = konto {
        if state.config.mail.aktiv() {
            let mut tx = state.pool.begin().await?;
            let token = mail::token_anlegen(
                &mut tx,
                user_id,
                "zuruecksetzen",
                &adresse,
                ZURUECKSETZEN_STUNDEN,
            )
            .await?;
            mail::einreihen(
                &mut tx,
                &state.config.mail,
                NeueMail {
                    user_id: Some(user_id),
                    an: &adresse,
                    vorlage: "zuruecksetzen",
                    werte: json!({ "name": name }),
                    token_id: Some(token),
                    anhaenge: Vec::new(),
                },
            )
            .await?;
            tx.commit().await?;
        }
    }
    Ok(vergessen_antwort())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PasswortNeuInput {
    token: String,
    new_password: String,
}

async fn passwort_neu(
    State(state): State<AppState>,
    absender: Absender,
    Json(input): Json<PasswortNeuInput>,
) -> AppResult<StatusCode> {
    if !state
        .drossel
        .erlaubt(&format!("email:einloesen:{absender}"), EINLOESEN)
    {
        return Err(zu_schnell());
    }
    check_password(&input.new_password)?;
    let hash = sha256_hex(input.token.trim());
    let state = crate::instanzen::konten::zustand_mit(
        &state,
        "select exists (select 1 from email_tokens where token_hash = $1)",
        hash.clone(),
    )
    .await?;
    let gueltig: Option<Uuid> = sqlx::query_scalar(
        "select user_id from email_tokens
          where token_hash = $1 and zweck = 'zuruecksetzen'
            and verbraucht_at is null and gueltig_bis > now()",
    )
    .bind(&hash)
    .fetch_optional(&state.pool)
    .await?;
    if gueltig.is_none() {
        return Err(link_ungueltig());
    }
    // Argon2 erst nach dem Treffer – sonst rechnete jeder tote Link eine
    // halbe Sekunde.
    let password_hash = hash_password_async(input.new_password).await?;

    let mut tx = state.pool.begin().await?;
    let user_id: Option<Uuid> = sqlx::query_scalar(
        "update email_tokens set verbraucht_at = now()
          where token_hash = $1 and zweck = 'zuruecksetzen'
            and verbraucht_at is null and gueltig_bis > now()
      returning user_id",
    )
    .bind(&hash)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(user_id) = user_id else {
        return Err(link_ungueltig());
    };
    sqlx::query("update users set password_hash = $1, updated_at = now() where id = $2")
        .bind(password_hash)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    let ketten: Vec<Uuid> = sqlx::query_scalar(
        "delete from refresh_tokens where user_id = $1 returning coalesce(sitzung_id, id)",
    )
    .bind(user_id)
    .fetch_all(&mut *tx)
    .await?;
    push_loesen(&mut tx, user_id, Weg::Alle).await?;
    // Ein offener Notfall-Code vom Admin ist jetzt überflüssig.
    sqlx::query("delete from passwort_codes where user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    passwort_geaendert_einreihen(&mut tx, &state, user_id, "über den Link aus der E-Mail").await?;
    tx.commit().await?;

    nach_dem_ende(&state, user_id, &ketten, Weg::Alle).await;
    tracing::info!(user = %user_id, "Passwort per E-Mail-Link zurückgesetzt");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct SenkeQuery {
    an: String,
}

/// Nur Entwicklung/Tests mit Senke: die dort gelandeten Mails an eine
/// Adresse – damit End-to-End-Tests den Bestätigungslink öffnen können. In
/// Produktion gibt es die Senke nicht (Startfehler), und der Pfad antwortet
/// 404.
async fn senke_lesen(
    State(state): State<AppState>,
    Query(abfrage): Query<SenkeQuery>,
) -> AppResult<Json<Value>> {
    if state.config.is_production() || state.config.mail.modus != MailModus::Senke {
        return Err(AppError::not_found("Nicht gefunden"));
    }
    // Erst zustellen, was gerade eingereiht wurde – der Test soll nicht auf
    // den Takt des Dienstes warten müssen.
    crate::mail::dienst::durchgang(&state).await?;
    Ok(Json(json!(mail::senke_abholen(&abfrage.an))))
}
