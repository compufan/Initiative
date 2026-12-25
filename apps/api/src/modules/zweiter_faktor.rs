//! Zweiter Faktor per Authenticator-App (TOTP, RFC 6238) – freiwillig.
//!
//! # Was das ist
//!
//! Wer ihn einschaltet, braucht bei der Anmeldung **mit Passwort** zusätzlich
//! einen sechsstelligen Code aus einer Authenticator-App (Aegis, 2FAS, Google
//! Authenticator, die Passwortverwaltung von iOS …). Kein Fremddienst ist
//! beteiligt: Das Geheimnis entsteht hier, der QR-Code wird hier gezeichnet,
//! und die App rechnet offline.
//!
//! Die Anmeldung mit Passkey fragt nicht nach dem Code. Ein Passkey ist schon
//! zwei Faktoren in einem (Besitz des Geräts plus Fingerabdruck oder PIN).
//!
//! # Wie das Geheimnis liegt
//!
//! 160 Bit Zufall, mit AES-256-GCM verschlüsselt. Der Schlüssel wird mit HKDF
//! aus einem vorhandenen Server-Schlüssel abgeleitet: aus `MEDIA_KEY`, wenn
//! gesetzt (der darf ohnehin nie verloren gehen), sonst aus `JWT_SECRET`. Das
//! erste Byte merkt sich, welcher es war – wer später `MEDIA_KEY` setzt,
//! verliert dadurch nichts. Wird `JWT_SECRET` gewechselt, sind damit
//! verschlüsselte Geheimnisse unlesbar; dann helfen die Ersatzcodes oder der
//! Notfall-Code vom Admin.
//!
//! # Schutz vor Raten und Wiederholen
//!
//! * eine Anfrage zwischen Passwort und Code gilt fünf Minuten und fünf
//!   Versuche;
//! * die Drossel zählt je Konto über alle Anfragen hinweg;
//! * angenommen werden der aktuelle Zeitschritt und je einer davor und danach
//!   (Uhren gehen nach), aber nur, wenn er nach dem zuletzt benutzten liegt.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration, Utc};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::Sha256;
use uuid::Uuid;

use crate::auth::jwt::constant_time_eq;
use crate::auth::password::{hash_password_async, random_bytes, verify_password_async};
use crate::auth::{AdminUser, AuthUser, GlobalAdmin};
use crate::db::UserRow;
use crate::drossel::{Absender, Regel};
use crate::error::{AppError, AppResult};
use crate::services::users::load_user;
use crate::state::AppState;

/// Sekunden je Zeitschritt – was alle Apps annehmen.
const SCHRITT: i64 = 30;
/// So lange gilt die Anfrage zwischen Passwort und Code.
const ANFRAGE_MINUTEN: i64 = 5;
/// So oft darf man sich innerhalb einer Anfrage vertippen.
const ANFRAGE_VERSUCHE: i32 = 5;
const ERSATZCODES: usize = 10;
/// Ohne 0/O und 1/I – Ersatzcodes werden vom Papier abgetippt.
const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * Codes je Konto, über alle Anfragen hinweg: zehn je Viertelstunde.
 *
 * Die fünf Versuche je Anfrage allein bremsen nicht – wer das Passwort kennt,
 * holt sich einfach die nächste Anfrage. Mit drei gültigen Codes je Versuch
 * (±1 Schritt) unter einer Million braucht ein Rater so im Mittel ein Jahr.
 */
const REGEL_CODE: Regel = Regel::neu(10, std::time::Duration::from_secs(900));
/// Einrichten, Abschalten, neue Ersatzcodes: Passwort raten aus einer
/// offenen Sitzung heraus.
const REGEL_VERWALTEN: Regel = Regel::neu(10, std::time::Duration::from_secs(900));

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/zweiter-faktor", get(stand))
        .route("/zweiter-faktor/einrichten", post(einrichten))
        .route("/zweiter-faktor/aktivieren", post(aktivieren))
        .route("/zweiter-faktor/ersatzcodes", post(ersatzcodes_neu))
        .route("/zweiter-faktor/aus", post(abschalten))
        .route("/auth/login/zweiter-faktor", post(anmelden))
        .route("/admin/zweiter-faktor", get(admin_lesen).put(admin_setzen))
}

fn zu_schnell() -> AppError {
    AppError::too_many("Zu viele Versuche. Warte einen Moment und versuch es dann noch einmal.")
}

// ---------------------------------------------------------------------------
// TOTP (RFC 6238 / RFC 4226)
// ---------------------------------------------------------------------------

/// Der Code eines Zeitschritts: HMAC-SHA1, dynamisch gekürzt, sechs Stellen.
pub fn code_fuer(geheimnis: &[u8], schritt: u64, stellen: u32) -> String {
    let mut mac =
        <Hmac<sha1::Sha1> as Mac>::new_from_slice(geheimnis).expect("HMAC nimmt jede Länge");
    mac.update(&schritt.to_be_bytes());
    let summe = mac.finalize().into_bytes();
    let versatz = (summe[19] & 0x0f) as usize;
    let zahl = u32::from_be_bytes([
        summe[versatz] & 0x7f,
        summe[versatz + 1],
        summe[versatz + 2],
        summe[versatz + 3],
    ]);
    let code = zahl % 10u32.pow(stellen);
    format!("{code:0width$}", width = stellen as usize)
}

/// Welcher Schritt (aktuell ±1) zu `code` passt – oder keiner.
fn passender_schritt(geheimnis: &[u8], code: &str, jetzt: i64) -> Option<i64> {
    let aktuell = jetzt.div_euclid(SCHRITT);
    let mut treffer = None;
    // Alle drei prüfen, auch nach einem Treffer: gleiche Laufzeit.
    for schritt in [aktuell - 1, aktuell, aktuell + 1] {
        let erwartet = code_fuer(geheimnis, schritt as u64, 6);
        if constant_time_eq(erwartet.as_bytes(), code.as_bytes()) {
            treffer = Some(schritt);
        }
    }
    treffer
}

/// Base32 ohne Auffüllung (RFC 4648) – so wollen es die Apps im QR-Code.
pub fn base32(daten: &[u8]) -> String {
    const ZEICHEN: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut aus = String::new();
    let mut puffer: u32 = 0;
    let mut bits = 0;
    for byte in daten {
        puffer = (puffer << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            aus.push(ZEICHEN[((puffer >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        aus.push(ZEICHEN[((puffer << (5 - bits)) & 31) as usize] as char);
    }
    aus
}

/// Nur die Ziffern – Leerzeichen aus dem Abtippen fallen weg.
fn ziffern(eingabe: &str) -> String {
    eingabe.chars().filter(char::is_ascii_digit).collect()
}

// ---------------------------------------------------------------------------
// Verschlüsselung des Geheimnisses
// ---------------------------------------------------------------------------

const VON_MEDIA_KEY: u8 = 1;
const VON_JWT_SECRET: u8 = 2;

fn schluessel(state: &AppState, herkunft: u8) -> AppResult<Aes256Gcm> {
    let grund: Vec<u8> = match herkunft {
        VON_MEDIA_KEY => state
            .config
            .media_key
            .ok_or_else(|| {
                AppError::internal("Zweiter Faktor mit MEDIA_KEY verschlüsselt, der fehlt")
            })?
            .to_vec(),
        VON_JWT_SECRET => state.config.jwt_secret.as_bytes().to_vec(),
        _ => return Err(AppError::internal("Unbekannte Schlüsselherkunft")),
    };
    let hkdf = Hkdf::<Sha256>::new(Some(b"initiative-zweiter-faktor"), &grund);
    let mut abgeleitet = [0u8; 32];
    hkdf.expand(b"totp-geheimnis-v1", &mut abgeleitet)
        .map_err(|_| AppError::internal("Schlüsselableitung fehlgeschlagen"))?;
    Aes256Gcm::new_from_slice(&abgeleitet)
        .map_err(|_| AppError::internal("Ungültiger abgeleiteter Schlüssel"))
}

/// `herkunft | nonce (12) | geheimtext`; das Konto steckt als zusätzliche
/// Daten darin – ein Geheimnis lässt sich nicht in ein anderes Konto kopieren.
fn verschluesseln(state: &AppState, user_id: Uuid, klartext: &[u8]) -> AppResult<Vec<u8>> {
    let herkunft = if state.config.media_key.is_some() {
        VON_MEDIA_KEY
    } else {
        VON_JWT_SECRET
    };
    let nonce = random_bytes(12);
    let geheim = schluessel(state, herkunft)?
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: klartext,
                aad: user_id.as_bytes(),
            },
        )
        .map_err(|_| AppError::internal("Verschlüsseln fehlgeschlagen"))?;
    let mut aus = Vec::with_capacity(13 + geheim.len());
    aus.push(herkunft);
    aus.extend_from_slice(&nonce);
    aus.extend_from_slice(&geheim);
    Ok(aus)
}

fn entschluesseln(state: &AppState, user_id: Uuid, daten: &[u8]) -> AppResult<Vec<u8>> {
    if daten.len() < 13 + 16 {
        return Err(AppError::internal("Geheimnis beschädigt"));
    }
    schluessel(state, daten[0])?
        .decrypt(
            Nonce::from_slice(&daten[1..13]),
            Payload {
                msg: &daten[13..],
                aad: user_id.as_bytes(),
            },
        )
        .map_err(|_| AppError::internal("Geheimnis nicht lesbar (Server-Schlüssel gewechselt?)"))
}

// ---------------------------------------------------------------------------
// Ersatzcodes
// ---------------------------------------------------------------------------

/// `K7QX-M3ZA-9PTR`: 60 Bit, abtippbar.
fn neuer_ersatzcode() -> String {
    let zufall = random_bytes(12);
    let mut code = String::with_capacity(14);
    for (stelle, byte) in zufall.iter().enumerate() {
        if stelle > 0 && stelle % 4 == 0 {
            code.push('-');
        }
        code.push(ALPHABET[(*byte as usize) % 32] as char);
    }
    code
}

fn ersatz_normal(eingabe: &str) -> String {
    eingabe
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|zeichen| zeichen.to_ascii_uppercase())
        .collect()
}

/// Ersetzt alle Ersatzcodes eines Kontos und gibt die neuen im Klartext
/// zurück – das einzige Mal, dass es sie so gibt.
async fn ersatzcodes_anlegen(tx: &mut sqlx::PgConnection, user_id: Uuid) -> AppResult<Vec<String>> {
    let codes: Vec<String> = (0..ERSATZCODES).map(|_| neuer_ersatzcode()).collect();
    // Nebeneinander: zehnmal Argon2 hintereinander wäre spürbar.
    let hashes = futures_util::future::try_join_all(
        codes
            .iter()
            .map(|code| hash_password_async(ersatz_normal(code))),
    )
    .await?;
    sqlx::query("delete from zweiter_faktor_ersatzcodes where user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    for (code, hash) in codes.iter().zip(hashes) {
        sqlx::query(
            "insert into zweiter_faktor_ersatzcodes (id, user_id, vorne, code_hash)
             values ($1, $2, $3, $4)",
        )
        .bind(Uuid::now_v7())
        .bind(user_id)
        .bind(&ersatz_normal(code)[..3])
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    }
    Ok(codes)
}

/// Löst einen Ersatzcode ein (verbraucht ihn). `true`, wenn er galt.
async fn ersatzcode_einloesen(state: &AppState, user_id: Uuid, eingabe: &str) -> AppResult<bool> {
    let code = ersatz_normal(eingabe);
    if code.len() != 12 {
        return Ok(false);
    }
    let kandidaten: Vec<(Uuid, String)> = sqlx::query_as(
        "select id, code_hash from zweiter_faktor_ersatzcodes
          where user_id = $1 and vorne = $2 and benutzt_at is null",
    )
    .bind(user_id)
    .bind(&code[..3])
    .fetch_all(&state.pool)
    .await?;
    for (id, hash) in kandidaten {
        if verify_password_async(code.clone(), hash).await {
            // Nur einmal: Wer gleichzeitig denselben Code schickt, verliert.
            let verbraucht = sqlx::query(
                "update zweiter_faktor_ersatzcodes set benutzt_at = now()
                  where id = $1 and benutzt_at is null",
            )
            .bind(id)
            .execute(&state.pool)
            .await?
            .rows_affected();
            return Ok(verbraucht == 1);
        }
    }
    Ok(false)
}

async fn ersatzcodes_offen(state: &AppState, user_id: Uuid) -> AppResult<i64> {
    Ok(sqlx::query_scalar(
        "select count(*) from zweiter_faktor_ersatzcodes where user_id = $1 and benutzt_at is null",
    )
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?)
}

// ---------------------------------------------------------------------------
// Prüfen
// ---------------------------------------------------------------------------

#[derive(Debug, PartialEq, Eq)]
enum Geprueft {
    Code,
    Ersatzcode,
    Falsch,
}

/// Prüft einen TOTP-Code gegen das aktive Geheimnis und merkt sich den
/// Schritt. Ein schon benutzter Schritt gilt nicht noch einmal.
async fn totp_pruefen(state: &AppState, user_id: Uuid, eingabe: &str) -> AppResult<bool> {
    let code = ziffern(eingabe);
    if code.len() != 6 {
        return Ok(false);
    }
    let zeile: Option<Vec<u8>> = sqlx::query_scalar(
        "select geheimnis from zweiter_faktor where user_id = $1 and aktiv_seit is not null",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some(verschluesselt) = zeile else {
        return Ok(false);
    };
    let geheimnis = entschluesseln(state, user_id, &verschluesselt)?;
    let Some(schritt) = passender_schritt(&geheimnis, &code, Utc::now().timestamp()) else {
        return Ok(false);
    };
    // Atomar: Zwei gleichzeitige Anmeldungen mit demselben Code – eine gewinnt.
    let angenommen = sqlx::query(
        "update zweiter_faktor set letzter_schritt = $2
          where user_id = $1 and (letzter_schritt is null or letzter_schritt < $2)",
    )
    .bind(user_id)
    .bind(schritt)
    .execute(&state.pool)
    .await?
    .rows_affected();
    Ok(angenommen == 1)
}

/// Code aus der App oder Ersatzcode – was hereinkommt, entscheidet die Form.
async fn faktor_pruefen(state: &AppState, user_id: Uuid, eingabe: &str) -> AppResult<Geprueft> {
    let nur_ziffern = ziffern(eingabe);
    if nur_ziffern.len() == 6 && ersatz_normal(eingabe).len() == 6 {
        return Ok(if totp_pruefen(state, user_id, eingabe).await? {
            Geprueft::Code
        } else {
            Geprueft::Falsch
        });
    }
    Ok(if ersatzcode_einloesen(state, user_id, eingabe).await? {
        Geprueft::Ersatzcode
    } else {
        Geprueft::Falsch
    })
}

async fn ist_aktiv(pool: &sqlx::PgPool, user_id: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists(select 1 from zweiter_faktor where user_id = $1 and aktiv_seit is not null)",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?)
}

async fn mail(state: &AppState, user_id: Uuid, vorlage: &'static str) -> AppResult<()> {
    let mut conn = state.pool.acquire().await?;
    crate::mail::arten::an_konto(
        &mut conn,
        &state.config.mail,
        user_id,
        vorlage,
        json!({ "pfad": "/profil/einstellungen#zweiter-faktor" }),
        None,
    )
    .await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Anmeldung
// ---------------------------------------------------------------------------

/// Für `auth::login`: Braucht dieses Konto noch einen Code? Dann gibt es eine
/// Anfrage statt einer Sitzung.
pub(crate) async fn anfrage_falls_noetig(
    state: &AppState,
    user_id: Uuid,
) -> AppResult<Option<Response>> {
    if !ist_aktiv(&state.pool, user_id).await? {
        return Ok(None);
    }
    let _ = sqlx::query("delete from zweiter_faktor_anfragen where gueltig_bis < now()")
        .execute(&state.pool)
        .await;
    let id = Uuid::now_v7();
    let gueltig_bis = Utc::now() + Duration::minutes(ANFRAGE_MINUTEN);
    sqlx::query(
        "insert into zweiter_faktor_anfragen (id, user_id, gueltig_bis) values ($1, $2, $3)",
    )
    .bind(id)
    .bind(user_id)
    .bind(gueltig_bis)
    .execute(&state.pool)
    .await?;
    Ok(Some(
        Json(json!({
            "zweiterFaktor": { "anfrage": id, "gueltigBis": gueltig_bis }
        }))
        .into_response(),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnmeldenInput {
    anfrage: Uuid,
    code: String,
}

async fn anmelden(
    State(state): State<AppState>,
    absender: Absender,
    kopf: HeaderMap,
    Json(input): Json<AnmeldenInput>,
) -> AppResult<Response> {
    if !state.drossel.erlaubt(
        &format!("2fa:ip:{absender}"),
        crate::drossel::regeln::ANMELDEN_ADRESSE,
    ) {
        return Err(zu_schnell());
    }
    // Die Anfrage liegt in der Heimat des Kontos – mit Instanzen also
    // vielleicht nicht in der, an die diese Anfrage ging.
    let router_state = state.clone();
    let state = crate::instanzen::konten::zustand_mit(
        &state,
        "select exists (select 1 from zweiter_faktor_anfragen where id = $1)",
        input.anfrage,
    )
    .await?;
    // Ein Versuch wird gezählt, bevor geprüft wird – auch der richtige.
    let zeile: Option<(Uuid, i32)> = sqlx::query_as(
        "update zweiter_faktor_anfragen set versuche = versuche + 1
          where id = $1 and gueltig_bis > now() and versuche < $2
          returning user_id, versuche",
    )
    .bind(input.anfrage)
    .bind(ANFRAGE_VERSUCHE)
    .fetch_optional(&state.pool)
    .await?;
    let Some((user_id, _)) = zeile else {
        return Err(AppError::unauthorized(
            "Die Anmeldung ist abgelaufen. Bitte noch einmal mit Passwort anmelden.",
        ));
    };
    if !state
        .drossel
        .erlaubt(&format!("2fa:konto:{user_id}"), REGEL_CODE)
    {
        return Err(zu_schnell());
    }

    let ergebnis = faktor_pruefen(&state, user_id, &input.code).await?;
    if ergebnis == Geprueft::Falsch {
        return Err(AppError::unauthorized("Der Code stimmt nicht."));
    }
    sqlx::query("delete from zweiter_faktor_anfragen where id = $1")
        .bind(input.anfrage)
        .execute(&state.pool)
        .await?;
    state.drossel.zuruecksetzen(&format!("2fa:konto:{user_id}"));
    // Der Ersatzcode ist hier schon verbraucht: Scheitert nur das Einreihen
    // der Hinweis-Mail, soll die Anmeldung nicht auch noch scheitern – sonst
    // kostet ein Datenbank-Schluckauf einen der zehn Codes.
    if ergebnis == Geprueft::Ersatzcode {
        if let Err(fehler) = mail(&state, user_id, "zweiter_faktor_ersatzcode").await {
            tracing::warn!(%fehler, %user_id, "Hinweis-Mail zum Ersatzcode nicht eingereiht");
        }
    }

    let user = sqlx::query_as::<_, UserRow>("select * from users where id = $1")
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::unauthorized("Konto nicht gefunden"))?;
    let _ = sqlx::query("update users set last_seen_at = now() where id = $1")
        .bind(user.id)
        .execute(&state.pool)
        .await;
    crate::modules::auth::anmeldung_abschliessen(&router_state, &state, user, &kopf).await
}

// ---------------------------------------------------------------------------
// Verwalten (angemeldet)
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StandDto {
    aktiv: bool,
    aktiv_seit: Option<DateTime<Utc>>,
    ersatzcodes_offen: i64,
    /// Die Instanz verlangt ihn von Admins, und dieses Konto ist einer.
    pflicht: bool,
}

async fn admins_pflicht(pool: &sqlx::PgPool) -> AppResult<bool> {
    Ok(
        sqlx::query_scalar::<_, bool>("select zwei_faktor_admins from sicherheit_einstellungen")
            .fetch_optional(pool)
            .await?
            .unwrap_or(false),
    )
}

async fn stand(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<StandDto>> {
    // Der zweite Faktor gilt für alle Instanzen – er liegt in der Heimat.
    let state = state.heimat(user.id()).await?;
    let aktiv_seit: Option<DateTime<Utc>> = sqlx::query_scalar(
        "select aktiv_seit from zweiter_faktor where user_id = $1 and aktiv_seit is not null",
    )
    .bind(user.id())
    .fetch_optional(&state.pool)
    .await?;
    let admin: bool = sqlx::query_scalar("select is_admin from users where id = $1")
        .bind(user.id())
        .fetch_optional(&state.pool)
        .await?
        .unwrap_or(false);
    Ok(Json(StandDto {
        aktiv: aktiv_seit.is_some(),
        aktiv_seit,
        ersatzcodes_offen: ersatzcodes_offen(&state, user.id()).await?,
        pflicht: admin && admins_pflicht(&state.pool).await?,
    }))
}

/// Vor Schritten, die ein Konto dauerhaft übernehmen könnten (Passkey, neue
/// Schlüssel, E-Mail-Adresse): das eigene Passwort. Ältere Fassungen der App
/// schicken keines mit und bekommen gesagt, was zu tun ist.
pub(crate) async fn passwort_bestaetigen(
    state: &AppState,
    user_id: Uuid,
    passwort: Option<&str>,
) -> AppResult<()> {
    let Some(passwort) = passwort.filter(|p| !p.is_empty()) else {
        return Err(AppError::bad_request(
            "Bitte bestätige das mit deinem Passwort. Fragt die App nicht danach, aktualisiere sie zuerst.",
        ));
    };
    let heimat = state.heimat(user_id).await?;
    passwort_pruefen(&heimat, user_id, passwort).await.map(drop)
}

/// Passwort prüfen – mit Bremse, denn eine offene Sitzung ist kein Beweis,
/// dass der Inhaber davor sitzt.
async fn passwort_pruefen(state: &AppState, user_id: Uuid, passwort: &str) -> AppResult<UserRow> {
    if !state
        .drossel
        .erlaubt(&format!("2fa:verwalten:{user_id}"), REGEL_VERWALTEN)
    {
        return Err(zu_schnell());
    }
    let row = load_user(&state.pool, user_id).await?;
    if !verify_password_async(passwort.to_string(), row.password_hash.clone()).await {
        return Err(AppError::unauthorized("Das Passwort stimmt nicht."));
    }
    Ok(row)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PasswortInput {
    passwort: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EinrichtenDto {
    /// Zum Abtippen, in Vierergruppen.
    schluessel: String,
    uri: String,
    /// Der QR-Code als SVG, auf dem Server gezeichnet.
    qr_svg: String,
}

/// Name der Instanz für die App-Liste: „Initiative (beispiel.de)“.
fn aussteller(state: &AppState) -> String {
    match url::Url::parse(&state.config.public_app_url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
    {
        Some(host) if host != "localhost" => format!("Initiative ({host})"),
        _ => "Initiative".to_string(),
    }
}

pub fn otpauth_uri(aussteller: &str, konto: &str, geheimnis_base32: &str) -> String {
    format!(
        "otpauth://totp/{}:{}?secret={}&issuer={}&algorithm=SHA1&digits=6&period=30",
        urlencoding::encode(aussteller),
        urlencoding::encode(konto),
        geheimnis_base32,
        urlencoding::encode(aussteller),
    )
}

async fn einrichten(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<PasswortInput>,
) -> AppResult<Json<EinrichtenDto>> {
    // Der zweite Faktor gilt für alle Instanzen – er liegt in der Heimat.
    let state = state.heimat(user.id()).await?;
    let row = passwort_pruefen(&state, user.id(), &input.passwort).await?;
    if ist_aktiv(&state.pool, user.id()).await? {
        return Err(AppError::conflict(
            "Der zweite Faktor ist schon eingeschaltet.",
        ));
    }
    let geheimnis = random_bytes(20);
    let verschluesselt = verschluesseln(&state, user.id(), &geheimnis)?;
    // Ein neuer Anlauf ersetzt einen abgebrochenen.
    sqlx::query(
        "insert into zweiter_faktor (user_id, geheimnis, aktiv_seit, letzter_schritt, angelegt_at)
         values ($1, $2, null, null, now())
         on conflict (user_id) do update
           set geheimnis = excluded.geheimnis, aktiv_seit = null, letzter_schritt = null,
               angelegt_at = now()
         where zweiter_faktor.aktiv_seit is null",
    )
    .bind(user.id())
    .bind(verschluesselt)
    .execute(&state.pool)
    .await?;

    let klar = base32(&geheimnis);
    let uri = otpauth_uri(&aussteller(&state), &row.username, &klar);
    let qr_svg = qrcode::QrCode::new(uri.as_bytes())
        .map_err(|error| AppError::internal(format!("QR-Code: {error}")))?
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(220, 220)
        .quiet_zone(true)
        .build();
    let schluessel = klar
        .as_bytes()
        .chunks(4)
        .map(|teil| std::str::from_utf8(teil).unwrap_or_default())
        .collect::<Vec<_>>()
        .join(" ");
    Ok(Json(EinrichtenDto {
        schluessel,
        uri,
        qr_svg,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodeInput {
    code: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ErsatzcodesDto {
    /// Klartext – nur in dieser einen Antwort.
    ersatzcodes: Vec<String>,
}

async fn aktivieren(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<CodeInput>,
) -> AppResult<Json<ErsatzcodesDto>> {
    // Der zweite Faktor gilt für alle Instanzen – er liegt in der Heimat.
    let state = state.heimat(user.id()).await?;
    if !state
        .drossel
        .erlaubt(&format!("2fa:verwalten:{}", user.id()), REGEL_VERWALTEN)
    {
        return Err(zu_schnell());
    }
    let zeile: Option<Vec<u8>> = sqlx::query_scalar(
        "select geheimnis from zweiter_faktor where user_id = $1 and aktiv_seit is null",
    )
    .bind(user.id())
    .fetch_optional(&state.pool)
    .await?;
    let Some(verschluesselt) = zeile else {
        return Err(AppError::bad_request(
            "Keine Einrichtung offen. Bitte noch einmal beginnen.",
        ));
    };
    let geheimnis = entschluesseln(&state, user.id(), &verschluesselt)?;
    let Some(schritt) =
        passender_schritt(&geheimnis, &ziffern(&input.code), Utc::now().timestamp())
    else {
        return Err(AppError::bad_request(
            "Der Code stimmt nicht. Prüfe, ob die Uhrzeit auf dem Handy stimmt.",
        ));
    };

    let mut tx = state.pool.begin().await?;
    let an = sqlx::query(
        "update zweiter_faktor set aktiv_seit = now(), letzter_schritt = $2
          where user_id = $1 and aktiv_seit is null",
    )
    .bind(user.id())
    .bind(schritt)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if an == 0 {
        return Err(AppError::conflict(
            "Der zweite Faktor ist schon eingeschaltet.",
        ));
    }
    let ersatzcodes = ersatzcodes_anlegen(&mut tx, user.id()).await?;
    crate::mail::arten::an_konto(
        &mut tx,
        &state.config.mail,
        user.id(),
        "zweiter_faktor_an",
        json!({ "pfad": "/profil/einstellungen#zweiter-faktor" }),
        None,
    )
    .await?;
    tx.commit().await?;
    tracing::info!(user_id = %user.id(), "zweiter Faktor eingeschaltet");
    Ok(Json(ErsatzcodesDto { ersatzcodes }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PasswortCodeInput {
    passwort: String,
    code: String,
}

/// Passwort und ein gültiger Faktor (Code oder Ersatzcode) – für Abschalten
/// und neue Ersatzcodes.
async fn beides_pruefen(
    state: &AppState,
    user_id: Uuid,
    input: &PasswortCodeInput,
) -> AppResult<()> {
    passwort_pruefen(state, user_id, &input.passwort).await?;
    if !ist_aktiv(&state.pool, user_id).await? {
        return Err(AppError::bad_request(
            "Der zweite Faktor ist nicht eingeschaltet.",
        ));
    }
    if faktor_pruefen(state, user_id, &input.code).await? == Geprueft::Falsch {
        return Err(AppError::unauthorized("Der Code stimmt nicht."));
    }
    Ok(())
}

async fn ersatzcodes_neu(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<PasswortCodeInput>,
) -> AppResult<Json<ErsatzcodesDto>> {
    // Der zweite Faktor gilt für alle Instanzen – er liegt in der Heimat.
    let state = state.heimat(user.id()).await?;
    beides_pruefen(&state, user.id(), &input).await?;
    let mut tx = state.pool.begin().await?;
    let ersatzcodes = ersatzcodes_anlegen(&mut tx, user.id()).await?;
    crate::mail::arten::an_konto(
        &mut tx,
        &state.config.mail,
        user.id(),
        "zweiter_faktor_ersatzcodes_neu",
        json!({ "pfad": "/profil/einstellungen#zweiter-faktor" }),
        None,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(ErsatzcodesDto { ersatzcodes }))
}

async fn abschalten(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<PasswortCodeInput>,
) -> AppResult<StatusCode> {
    // Der zweite Faktor gilt für alle Instanzen – er liegt in der Heimat.
    let state = state.heimat(user.id()).await?;
    beides_pruefen(&state, user.id(), &input).await?;
    let mut tx = state.pool.begin().await?;
    if zuruecksetzen(&mut tx, user.id()).await? {
        crate::mail::arten::an_konto(
            &mut tx,
            &state.config.mail,
            user.id(),
            "zweiter_faktor_aus",
            json!({ "wie": "in der App", "pfad": "/profil/einstellungen#zweiter-faktor" }),
            None,
        )
        .await?;
    }
    tx.commit().await?;
    tracing::info!(user_id = %user.id(), "zweiter Faktor abgeschaltet");
    Ok(StatusCode::NO_CONTENT)
}

/// Entfernt den zweiten Faktor eines Kontos ganz – `true`, wenn er an war.
/// Für das Abschalten und den Notfall-Code vom Admin.
pub(crate) async fn zuruecksetzen(conn: &mut sqlx::PgConnection, user_id: Uuid) -> AppResult<bool> {
    let war_aktiv: Option<Option<DateTime<Utc>>> =
        sqlx::query_scalar("delete from zweiter_faktor where user_id = $1 returning aktiv_seit")
            .bind(user_id)
            .fetch_optional(&mut *conn)
            .await?;
    sqlx::query("delete from zweiter_faktor_ersatzcodes where user_id = $1")
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from zweiter_faktor_anfragen where user_id = $1")
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    Ok(matches!(war_aktiv, Some(Some(_))))
}

// ---------------------------------------------------------------------------
// Admin: für Admins verpflichtend?
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdminEinstellung {
    admins_pflicht: bool,
}

async fn admin_lesen(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<AdminEinstellung>> {
    Ok(Json(AdminEinstellung {
        admins_pflicht: admins_pflicht(&state.pool).await?,
    }))
}

async fn admin_setzen(
    State(state): State<AppState>,
    admin: GlobalAdmin,
    Json(input): Json<AdminEinstellung>,
) -> AppResult<Json<AdminEinstellung>> {
    sqlx::query(
        "insert into sicherheit_einstellungen (id, zwei_faktor_admins) values (true, $1)
         on conflict (id) do update set zwei_faktor_admins = excluded.zwei_faktor_admins",
    )
    .bind(input.admins_pflicht)
    .execute(&state.pool)
    .await?;
    tracing::info!(by = %admin.id(), an = input.admins_pflicht, "Zweiter Faktor für Admins");
    Ok(Json(input))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 6238, Anhang B (SHA1, acht Stellen, Geheimnis „12345678901234567890“).
    #[test]
    fn rfc6238_testvektoren() {
        let geheimnis = b"12345678901234567890";
        for (zeit, erwartet) in [
            (59u64, "94287082"),
            (1_111_111_109, "07081804"),
            (1_111_111_111, "14050471"),
            (1_234_567_890, "89005924"),
            (2_000_000_000, "69279037"),
            (20_000_000_000, "65353130"),
        ] {
            assert_eq!(code_fuer(geheimnis, zeit / 30, 8), erwartet, "T={zeit}");
        }
    }

    /// RFC 4226, Anhang D: HOTP-Werte für Zähler 0 bis 9.
    #[test]
    fn rfc4226_testvektoren() {
        let erwartet = [
            "755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583",
            "399871", "520489",
        ];
        for (zaehler, code) in erwartet.iter().enumerate() {
            assert_eq!(&code_fuer(b"12345678901234567890", zaehler as u64, 6), code);
        }
    }

    #[test]
    fn fenster_ist_plus_minus_ein_schritt() {
        let geheimnis = b"12345678901234567890";
        let jetzt = 1_234_567_890i64;
        let schritt = jetzt / 30;
        for versatz in [-1i64, 0, 1] {
            let code = code_fuer(geheimnis, (schritt + versatz) as u64, 6);
            assert_eq!(
                passender_schritt(geheimnis, &code, jetzt),
                Some(schritt + versatz)
            );
        }
        let zu_alt = code_fuer(geheimnis, (schritt - 2) as u64, 6);
        assert_eq!(passender_schritt(geheimnis, &zu_alt, jetzt), None);
    }

    #[test]
    fn base32_wie_rfc4648() {
        assert_eq!(base32(b""), "");
        assert_eq!(base32(b"f"), "MY");
        assert_eq!(base32(b"foobar"), "MZXW6YTBOI");
        assert_eq!(
            base32(b"12345678901234567890"),
            "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
        );
    }

    #[test]
    fn ersatzcode_form() {
        let code = neuer_ersatzcode();
        assert_eq!(code.len(), 14);
        assert_eq!(ersatz_normal(&code.to_lowercase()).len(), 12);
    }
}
