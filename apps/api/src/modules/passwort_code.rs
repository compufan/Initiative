//! Passwort zurücksetzen über einen Einmal-Code vom Admin – der NOTFALLWEG.
//!
//! Der reguläre Weg ist der Link per E-Mail (`modules::email`). Dieser hier
//! ist für Mitglieder, die keinen Zugriff mehr auf ihre Adresse haben: Ein
//! Admin prüft persönlich, wer vor ihm steht, erzeugt mit einer Begründung
//! (Pflicht, protokolliert) einen Code, sieht ihn genau einmal und gibt ihn
//! persönlich weiter. Hat das Konto eine Adresse, geht dorthin ein Hinweis –
//! wer den Code erschlichen hat, fällt so auf. Das Mitglied löst ihn am Anmeldebildschirm mit
//! Benutzername und neuem Passwort ein. Der Admin erfährt das neue Passwort
//! nie; die Datenbank kennt nur den Hash des Codes (Migration 0049).
//!
//! Ein eingeschalteter zweiter Faktor (Authenticator-App) wird beim Einlösen
//! mit abgeschaltet – das Mitglied richtet ihn danach neu ein. Der Link per
//! E-Mail tut das bewusst NICHT: Wer nur das Postfach übernommen hat, soll am
//! zweiten Faktor scheitern.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::password::{hash_password_async, random_bytes, sha256_hex};
use crate::auth::{jwt::constant_time_eq, GlobalAdmin};
use crate::drossel::{regeln, Absender};
use crate::error::{AppError, AppResult};
use crate::modules::sitzungen::{nach_dem_ende, push_loesen, Weg};
use crate::state::AppState;
use crate::validate::check_password;

/// So lange gilt ein Code. Ein Tag reicht, um ihn persönlich weiterzugeben,
/// und ist kurz genug, dass ein vergessener Code nicht ewig herumliegt.
const GUELTIG_STUNDEN: i64 = 24;

/// Ohne 0/O und 1/I: Der Code wird abgelesen und abgetippt. Genau 32 Zeichen,
/// damit `byte % 32` jedes Zeichen gleich wahrscheinlich macht.
const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/admin/members/{id}/passwort-code",
            post(erzeugen).delete(zurueckziehen),
        )
        .route("/auth/passwort-code", post(einloesen))
}

/// 12 Zeichen in drei Vierergruppen, z. B. `K7QX-M3ZA-9PTR` (60 Bit).
fn neuer_code() -> String {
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

/// Gross, ohne Trenner und Leerzeichen – so wie er gehasht wurde. Wer `o`
/// statt `0` tippt, landet ohnehin nicht im Alphabet; verwechselbare Zeichen
/// gibt es dort nicht.
fn normalisieren(eingabe: &str) -> String {
    eingabe
        .chars()
        .filter(|zeichen| zeichen.is_ascii_alphanumeric())
        .map(|zeichen| zeichen.to_ascii_uppercase())
        .collect()
}

fn code_hash(code: &str) -> String {
    sha256_hex(&format!("passwort-code:{}", normalisieren(code)))
}

async fn protokollieren<'e, E>(
    executor: E,
    user_id: Uuid,
    admin_id: Option<Uuid>,
    aktion: &str,
    begruendung: Option<&str>,
) -> AppResult<()>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    sqlx::query(
        "insert into passwort_code_protokoll
           (id, user_id, admin_id, aktion, begruendung, identitaet_geprueft)
         values ($1, $2, $3, $4, $5, $5 is not null)",
    )
    .bind(Uuid::now_v7())
    .bind(user_id)
    .bind(admin_id)
    .bind(aktion)
    .bind(begruendung)
    .execute(executor)
    .await?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ErzeugtDto {
    /// Klartext – nur in dieser einen Antwort.
    code: String,
    gueltig_bis: DateTime<Utc>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ErzeugenInput {
    /// Pflicht: der Admin bestätigt, die Identität persönlich geprüft zu
    /// haben (Gespräch, Rückfrage über einen bekannten Kontakt).
    #[serde(default)]
    identitaet_geprueft: bool,
    /// Pflicht: wie die Identität geprüft wurde und warum der E-Mail-Weg nicht
    /// geht. Landet im Protokoll.
    #[serde(default)]
    begruendung: String,
}

async fn erzeugen(
    State(state): State<AppState>,
    admin: GlobalAdmin,
    Path(id): Path<Uuid>,
    Json(input): Json<ErzeugenInput>,
) -> AppResult<Json<ErzeugtDto>> {
    // Nur nach persönlicher Prüfung und nachvollziehbar (Art. 32 DSGVO):
    // Wer den Code hat, übernimmt das Konto.
    if !input.identitaet_geprueft {
        return Err(AppError::validation(vec![(
            "identitaetGeprueft",
            "Bitte bestätige, dass du die Identität persönlich geprüft hast.".to_string(),
        )]));
    }
    let begruendung = input.begruendung.trim();
    if begruendung.chars().count() < 10 || begruendung.chars().count() > 500 {
        return Err(AppError::validation(vec![(
            "begruendung",
            "Bitte kurz begründen (10 bis 500 Zeichen): wie die Identität geprüft wurde und warum der E-Mail-Weg nicht geht.".to_string(),
        )]));
    }
    // Ein übernommenes Admin-Konto soll nicht im Sekundentakt Codes für alle
    // Mitglieder ausstellen können.
    if !state.drossel.erlaubt(
        &format!("pwcode:admin:{}", admin.id()),
        regeln::PASSWORT_CODE_ERZEUGEN,
    ) {
        return Err(AppError::too_many(
            "Zu viele Codes in kurzer Zeit. Warte einen Moment.",
        ));
    }
    let code = neuer_code();
    let gueltig_bis = Utc::now() + Duration::hours(GUELTIG_STUNDEN);
    // Das Passwort gilt für alle Instanzen – der Code liegt in der Heimat.
    let state = state.heimat(id).await?;

    let mut tx = state.pool.begin().await?;
    let konto: Option<(Option<String>, String)> =
        sqlx::query_as("select email, display_name from users where id = $1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((adresse, name)) = konto else {
        return Err(AppError::not_found("Konto nicht gefunden"));
    };
    // Ein Code je Konto: Der neue ersetzt den alten im selben Schritt.
    sqlx::query(
        "insert into passwort_codes (user_id, code_hash, erstellt_von, erstellt_at, gueltig_bis)
         values ($1, $2, $3, now(), $4)
         on conflict (user_id) do update
           set code_hash = excluded.code_hash, erstellt_von = excluded.erstellt_von,
               erstellt_at = now(), gueltig_bis = excluded.gueltig_bis",
    )
    .bind(id)
    .bind(code_hash(&code))
    .bind(admin.id())
    .bind(gueltig_bis)
    .execute(&mut *tx)
    .await?;
    protokollieren(&mut *tx, id, Some(admin.id()), "erzeugt", Some(begruendung)).await?;
    // Auch an eine unbestätigte Adresse: Es ist nur ein Hinweis ohne Link.
    if let Some(adresse) = adresse {
        crate::mail::einreihen(
            &mut tx,
            &state.config.mail,
            crate::mail::NeueMail {
                user_id: Some(id),
                an: &adresse,
                vorlage: "notfall_code",
                werte: serde_json::json!({ "name": name }),
                token_id: None,
                anhaenge: Vec::new(),
            },
        )
        .await?;
    }
    tx.commit().await?;

    tracing::info!(by = %admin.id(), fuer = %id, "Passwort-Code erzeugt");
    Ok(Json(ErzeugtDto { code, gueltig_bis }))
}

async fn zurueckziehen(
    State(state): State<AppState>,
    admin: GlobalAdmin,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let state = state.heimat(id).await?;
    let mut tx = state.pool.begin().await?;
    let weg = sqlx::query("delete from passwort_codes where user_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if weg == 0 {
        return Err(AppError::not_found("Für dieses Konto gibt es keinen Code."));
    }
    protokollieren(&mut *tx, id, Some(admin.id()), "zurueckgezogen", None).await?;
    tx.commit().await?;
    tracing::info!(by = %admin.id(), fuer = %id, "Passwort-Code zurückgezogen");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EinloesenInput {
    username: String,
    code: String,
    new_password: String,
}

/// Immer derselbe Satz – ob es das Konto gibt, ob ein Code besteht, ob er
/// abgelaufen ist, darf die Antwort nicht verraten.
fn passt_nicht() -> AppError {
    AppError::unauthorized("Benutzername oder Code stimmt nicht, oder der Code ist abgelaufen.")
}

async fn einloesen(
    State(state): State<AppState>,
    absender: Absender,
    Json(input): Json<EinloesenInput>,
) -> AppResult<StatusCode> {
    let username = input.username.trim().to_lowercase();
    // Zwei Zähler wie an der Anmeldung: viele Konten von einer Adresse, ein
    // Konto von vielen Adressen.
    let von = format!("pwcode:ip:{absender}");
    let konto = format!("pwcode:konto:{username}");
    let zu_schnell = || {
        AppError::too_many("Zu viele Versuche. Warte einen Moment und versuch es dann noch einmal.")
    };
    if !state.drossel.erlaubt(&von, regeln::ANMELDEN_ADRESSE) {
        return Err(zu_schnell());
    }
    // Vor dem zweiten Zähler – siehe `modules::auth::login`.
    if username.len() > crate::modules::auth::ANMELDENAME_MAX {
        return Err(passt_nicht());
    }
    if !state.drossel.erlaubt(&konto, regeln::ANMELDEN) {
        return Err(zu_schnell());
    }
    // Vor dem Nachschlagen: verrät nichts über das Konto.
    check_password(&input.new_password)?;
    // Mit Instanzen: das Konto in seiner Heimat (das Verzeichnis weiss sie).
    let state = crate::instanzen::konten::heimat_fuer_name(&state, &username).await?;

    let gespeichert: Option<(Uuid, String)> = sqlx::query_as(
        "select c.user_id, c.code_hash
           from passwort_codes c join users u on u.id = c.user_id
          where u.username = $1 and c.gueltig_bis > now()",
    )
    .bind(&username)
    .fetch_optional(&state.pool)
    .await?;
    let vorgelegt = code_hash(&input.code);
    let Some((user_id, hash)) =
        gespeichert.filter(|(_, hash)| constant_time_eq(hash.as_bytes(), vorgelegt.as_bytes()))
    else {
        return Err(passt_nicht());
    };

    // Argon2 erst nach dem Treffer – sonst rechnete jeder Fehlversuch eine
    // halbe Sekunde.
    let password_hash = hash_password_async(input.new_password).await?;

    let mut tx = state.pool.begin().await?;
    // Der Code wird im selben Schritt verbraucht, in dem er geprüft wird: Zwei
    // gleichzeitige Einlösungen setzen nicht beide ein Passwort.
    let verbraucht = sqlx::query(
        "delete from passwort_codes where user_id = $1 and code_hash = $2 and gueltig_bis > now()",
    )
    .bind(user_id)
    .bind(&hash)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if verbraucht == 0 {
        return Err(passt_nicht());
    }
    sqlx::query(
        "update users set password_hash = $1, passwort_code_hinweis = now(), updated_at = now()
          where id = $2",
    )
    .bind(password_hash)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    // Alle Geräte abmelden: Wer das alte Passwort kannte oder ein Gerät
    // in der Hand hat, soll nach der Rücksetzung draussen sein.
    let ketten: Vec<Uuid> = sqlx::query_scalar(
        "delete from refresh_tokens where user_id = $1 returning coalesce(sitzung_id, id)",
    )
    .bind(user_id)
    .fetch_all(&mut *tx)
    .await?;
    push_loesen(&mut tx, user_id, Weg::Alle).await?;
    protokollieren(&mut *tx, user_id, None, "eingeloest", None).await?;
    // Der Notfallweg ersetzt auch den zweiten Faktor: Wer hier landet, hat
    // meist mit dem Handy auch die Authenticator-App verloren. Die Mail weiter
    // unten und das Protokoll machen das sichtbar.
    let faktor_weg = crate::modules::zweiter_faktor::zuruecksetzen(&mut tx, user_id).await?;
    crate::modules::email::passwort_geaendert_einreihen(
        &mut tx,
        &state,
        user_id,
        if faktor_weg {
            "mit einem Notfall-Code vom Admin; der zweite Faktor wurde dabei abgeschaltet"
        } else {
            "mit einem Notfall-Code vom Admin"
        },
    )
    .await?;
    if faktor_weg {
        crate::mail::arten::an_konto(
            &mut tx,
            &state.config.mail,
            user_id,
            "zweiter_faktor_aus",
            serde_json::json!({
                "wie": "mit einem Notfall-Code vom Admin",
                "pfad": "/profil/einstellungen#zweiter-faktor",
            }),
            None,
        )
        .await?;
    }
    tx.commit().await?;

    nach_dem_ende(&state, user_id, &ketten, Weg::Alle).await;
    state.drossel.zuruecksetzen(&konto);
    tracing::info!(user = %user_id, "Passwort per Admin-Code zurückgesetzt");
    Ok(StatusCode::NO_CONTENT)
}

/// Den Hinweis auf eine Rücksetzung per Admin-Code einmal abholen – die
/// Anmeldung gibt ihn dem Konto mit und leert ihn im selben Schritt.
pub(crate) async fn hinweis_abholen(pool: &sqlx::PgPool, user_id: Uuid) -> Option<DateTime<Utc>> {
    sqlx::query_scalar::<_, Option<DateTime<Utc>>>(
        "with alt as (select passwort_code_hinweis as wann from users where id = $1 for update)
         update users set passwort_code_hinweis = null
           from alt
          where users.id = $1 and alt.wann is not null
         returning alt.wann",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .flatten()
}

/// Ablaufzeitpunkt eines offenen Codes je Konto – für die Mitgliederliste.
pub(crate) async fn offene_codes(
    pool: &sqlx::PgPool,
) -> AppResult<std::collections::HashMap<Uuid, DateTime<Utc>>> {
    let zeilen: Vec<(Uuid, DateTime<Utc>)> =
        sqlx::query_as("select user_id, gueltig_bis from passwort_codes where gueltig_bis > now()")
            .fetch_all(pool)
            .await?;
    Ok(zeilen.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_ist_eintippbar() {
        for _ in 0..200 {
            let code = neuer_code();
            assert_eq!(code.len(), 14);
            assert_eq!(code.matches('-').count(), 2);
            for verwechselbar in ['0', 'O', '1', 'I'] {
                assert!(!code.contains(verwechselbar), "{code}");
            }
        }
        assert_ne!(neuer_code(), neuer_code());
    }

    #[test]
    fn eingabe_wird_vereinheitlicht() {
        assert_eq!(code_hash("k7qx m3za-9ptr"), code_hash("K7QX-M3ZA-9PTR"));
        assert_ne!(code_hash("K7QX-M3ZA-9PTR"), code_hash("K7QX-M3ZA-9PTS"));
    }
}
