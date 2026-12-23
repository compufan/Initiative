//! Admin-Modus: Einladungscodes verwalten und Mitglieder entfernen.
//!
//! Der Modus wird pro Konto mit einem Passwort freigeschaltet, das
//! ausschließlich serverseitig als `ADMIN_PASSWORD` liegt. Freigeschaltet wird
//! damit die Spalte `users.is_admin` – der Status hängt also an der Datenbank
//! und nicht an einem Schalter im Browser, den man einfach umlegen könnte.

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::auth::{AdminUser, AuthUser};
use crate::drossel::regeln;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/admin/status", get(status))
        .route("/admin/unlock", post(unlock))
        .route("/admin/lock", post(lock))
        .route("/admin/invites", get(list_invites).post(create_invite))
        .route(
            "/admin/invites/{code}",
            axum::routing::delete(revoke_invite),
        )
        .route("/admin/members", get(list_members))
        .route("/admin/members/{id}", axum::routing::delete(remove_member))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AdminStatus {
    /// Ob überhaupt ein Admin-Passwort hinterlegt ist.
    available: bool,
    is_admin: bool,
    /// Nur mit Instanzen: Admin mit dem Admin-Passwort (alles) oder nur
    /// Admin dieser Instanz (ohne das Sicherheitskritische).
    #[serde(skip_serializing_if = "Option::is_none")]
    global: Option<bool>,
}

/// Mit Instanzen: ist das Konto globaler Admin? Ohne Schalter `None` – die
/// Antwort sieht dann aus wie bisher.
async fn global_feld(state: &AppState, konto: uuid::Uuid) -> AppResult<Option<bool>> {
    if !state.instanzen.an {
        return Ok(None);
    }
    Ok(Some(
        crate::instanzen::konten::ist_global_admin(&state.pool, konto).await,
    ))
}

async fn status(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<AdminStatus>> {
    let is_admin: bool = sqlx::query_scalar("select is_admin from users where id = $1")
        .bind(user.id())
        .fetch_optional(&state.pool)
        .await?
        .unwrap_or(false);
    let global = global_feld(&state, user.id()).await?;

    Ok(Json(AdminStatus {
        available: state.config.admin_password.is_some(),
        is_admin: is_admin || global == Some(true),
        global,
    }))
}

#[derive(Deserialize)]
struct UnlockInput {
    password: String,
}

async fn unlock(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<UnlockInput>,
) -> AppResult<Json<AdminStatus>> {
    // Ohne Bremse darf jedes angemeldete Konto das Admin-Passwort unbegrenzt
    // durchprobieren - und die Mindestlaenge sind acht Zeichen. Ein Treffer
    // ist Vollzugriff: Konten loeschen, Einladungscodes anlegen. Das war die
    // gefaehrlichste offene Stelle der ganzen API.
    if !state
        .drossel
        .erlaubt(&format!("admin:{}", user.id()), regeln::ADMIN)
    {
        return Err(AppError::too_many(
            "Zu viele Versuche. Warte einen Moment und versuch es dann noch einmal.",
        ));
    }

    let Some(expected) = state.config.admin_password.as_deref() else {
        return Err(AppError::forbidden(
            "Es ist kein Admin-Passwort hinterlegt (ADMIN_PASSWORD).",
        ));
    };

    // Konstante Laufzeit, damit sich das Passwort nicht zeichenweise erraten lässt.
    if !crate::auth::jwt::constant_time_eq(input.password.as_bytes(), expected.as_bytes()) {
        tracing::warn!(user_id = %user.id(), "failed admin unlock attempt");
        return Err(AppError::forbidden("Falsches Passwort"));
    }

    // Richtig geraten heisst: kein Verdacht mehr. Sonst bremst der Zaehler den
    // Admin selbst aus, der sich einmal vertippt hat.
    state.drossel.zuruecksetzen(&format!("admin:{}", user.id()));

    sqlx::query("update users set is_admin = true, updated_at = now() where id = $1")
        .bind(user.id())
        .execute(&state.pool)
        .await?;
    // Wer das Admin-Passwort kennt, ist globaler Admin – auch schon ohne
    // Schalter vermerkt, damit es beim Einschalten der Instanzen stimmt.
    crate::instanzen::konten::global_setzen(&state, user.id(), true).await?;

    tracing::info!(user_id = %user.id(), "admin mode unlocked");
    Ok(Json(AdminStatus {
        available: true,
        is_admin: true,
        global: global_feld(&state, user.id()).await?,
    }))
}

async fn lock(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<AdminStatus>> {
    sqlx::query("update users set is_admin = false, updated_at = now() where id = $1")
        .bind(user.id())
        .execute(&state.pool)
        .await?;
    crate::instanzen::konten::global_setzen(&state, user.id(), false).await?;

    Ok(Json(AdminStatus {
        available: state.config.admin_password.is_some(),
        is_admin: false,
        global: global_feld(&state, user.id()).await?,
    }))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct InviteDto {
    code: String,
    note: Option<String>,
    max_uses: Option<i32>,
    uses: i32,
    expires_at: Option<DateTime<Utc>>,
    revoked_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    /// Anzeigenamen derer, die ihn eingelöst haben (älteste zuerst) – damit
    /// der Admin sieht, ob „der für Chris“ schon bei Chris angekommen ist.
    eingeloest_von: Vec<String>,
}

/// Spalten eines Codes samt Einlösern – für Liste und Neuanlage gleich.
const INVITE_SPALTEN: &str = "code, note, max_uses, uses, expires_at, revoked_at, created_at,
       array(select u.display_name from invite_redemptions r join users u on u.id = r.user_id
              where r.code = invite_codes.code order by r.redeemed_at) as eingeloest_von";

async fn list_invites(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<Vec<InviteDto>>> {
    let rows = sqlx::query_as::<_, InviteDto>(&format!(
        "select {INVITE_SPALTEN}
           from invite_codes
          order by created_at desc
          limit 200"
    ))
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateInviteInput {
    /// Wofür der Code gedacht ist – reine Gedächtnisstütze.
    note: Option<String>,
    /// Wie oft er eingelöst werden darf – Pflicht, 1 bis 1000. Ein Code ohne
    /// Grenze öffnete den geschlossenen Kreis für jeden, der ihn irgendwo
    /// aufschnappt.
    max_uses: Option<i32>,
    /// Gültig bis. `None` = unbegrenzt.
    expires_at: Option<DateTime<Utc>>,
}

/// Erzeugt einen gut vorlesbaren Code – keine leicht verwechselbaren Zeichen.
fn generate_code() -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    // Rohe Zufallsbytes: 256 ist ein Vielfaches von 32, jedes Zeichen ist
    // gleich wahrscheinlich. Vorher kamen die Bytes aus einem base64-Text –
    // dessen ASCII-Werte modulo 32 trafen nur 27 der 32 Zeichen, ungleich oft.
    let raw = crate::auth::password::random_bytes(12);
    let mut code = String::with_capacity(14);
    for (index, byte) in raw.iter().enumerate() {
        if index > 0 && index % 4 == 0 {
            code.push('-');
        }
        code.push(ALPHABET[*byte as usize % ALPHABET.len()] as char);
    }
    code
}

async fn create_invite(
    State(state): State<AppState>,
    admin: AdminUser,
    Json(input): Json<CreateInviteInput>,
) -> AppResult<Json<InviteDto>> {
    if !input
        .max_uses
        .is_some_and(|wert| (1..=1000).contains(&wert))
    {
        return Err(AppError::validation(vec![(
            "maxUses",
            "Wie oft der Code einlösbar ist: 1 bis 1000".to_string(),
        )]));
    }
    if input.expires_at.is_some_and(|bis| bis <= Utc::now()) {
        return Err(AppError::validation(vec![(
            "expiresAt",
            "Das Ablaufdatum liegt in der Vergangenheit".to_string(),
        )]));
    }

    let row = sqlx::query_as::<_, InviteDto>(&format!(
        "insert into invite_codes (code, note, created_by, max_uses, expires_at)
         values ($1, $2, $3, $4, $5)
         returning {INVITE_SPALTEN}"
    ))
    .bind(generate_code())
    .bind(
        input
            .note
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
    )
    .bind(admin.id())
    .bind(input.max_uses)
    .bind(input.expires_at)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(row))
}

async fn revoke_invite(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(code): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    let result = sqlx::query(
        "update invite_codes set revoked_at = now() where code = $1 and revoked_at is null",
    )
    .bind(&code)
    .execute(&state.pool)
    .await?;

    if result.rows_affected() == 0 {
        return Err(AppError::not_found("Code nicht gefunden"));
    }
    Ok(Json(json!({ "revoked": true })))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct MemberDto {
    id: Uuid,
    username: String,
    display_name: String,
    is_admin: bool,
    last_seen_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    /// `bestaetigt` | `offen` | `keine` – nur der Zustand, nicht die Adresse:
    /// Der Admin braucht ihn, um zu wissen, ob der E-Mail-Weg geht oder nur
    /// der Notfall-Code bleibt.
    email_status: String,
    /// Ablauf eines offenen Passwort-Codes (siehe `passwort_code`).
    #[sqlx(skip)]
    passwort_code_bis: Option<DateTime<Utc>>,
}

async fn list_members(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<Vec<MemberDto>>> {
    let rows = sqlx::query_as::<_, MemberDto>(
        "select id, username, display_name, is_admin, last_seen_at, created_at,
                case when email is null then 'keine'
                     when email_bestaetigt_at is null then 'offen'
                     else 'bestaetigt' end as email_status
           from users
          order by created_at asc",
    )
    .fetch_all(&state.pool)
    .await?;
    let codes = crate::modules::passwort_code::offene_codes(&state.pool).await?;
    let rows: Vec<MemberDto> = rows
        .into_iter()
        .map(|mut zeile| {
            zeile.passwort_code_bis = codes.get(&zeile.id).copied();
            zeile
        })
        .collect();
    Ok(Json(rows))
}

async fn remove_member(
    State(state): State<AppState>,
    admin: AdminUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    if id == admin.id() {
        return Err(AppError::bad_request(
            "Das eigene Konto lässt sich hier nicht entfernen.",
        ));
    }

    // Den letzten verbliebenen Admin zu entfernen würde die Verwaltung
    // aussperren – dann käme man nur noch über die Datenbank wieder hinein.
    let target_is_admin: Option<bool> =
        sqlx::query_scalar("select is_admin from users where id = $1")
            .bind(id)
            .fetch_optional(&state.pool)
            .await?;
    let Some(target_is_admin) = target_is_admin else {
        return Err(AppError::not_found("Konto nicht gefunden"));
    };
    if target_is_admin {
        let admins: i64 = sqlx::query_scalar("select count(*) from users where is_admin")
            .fetch_one(&state.pool)
            .await?;
        if admins <= 1 {
            return Err(AppError::bad_request(
                "Das ist das letzte Konto mit Adminrechten.",
            ));
        }
    }

    // Mit Besitzübergabe in den Gruppen, die dabei ihren Besitzer verlieren.
    // Mit Instanzen nur aus DIESER Instanz – ist das Konto noch woanders
    // Mitglied, bleibt es dort bestehen (`instanzen::austritt`).
    crate::instanzen::austritt::aus_instanz_entfernen(&state, id).await?;

    tracing::info!(by = %admin.id(), removed = %id, "member removed");
    Ok(Json(json!({ "removed": true })))
}

#[cfg(test)]
mod tests {
    use super::generate_code;

    #[test]
    fn codes_are_readable_and_unique() {
        let a = generate_code();
        let b = generate_code();
        assert_ne!(a, b, "zwei Codes duerfen nicht gleich sein");
        assert_eq!(a.len(), 14, "12 Zeichen plus zwei Trenner");
        assert_eq!(a.matches('-').count(), 2);
        // Keine leicht verwechselbaren Zeichen (0/O, 1/I).
        for forbidden in ['0', 'O', '1', 'I'] {
            assert!(
                !a.contains(forbidden),
                "Code {a} enthaelt verwechselbares Zeichen {forbidden}"
            );
        }
    }
}
