//! Rundmail: eine Ankündigung der Gruppe per E-Mail an ihre Mitglieder.
//!
//! # Wer darf
//!
//! Admins der Gruppe (Rolle `owner`/`admin`) und Server-Admins, solange sie
//! Mitglied sind. Nur in Gruppen.
//!
//! # Wer bekommt sie
//!
//! Mitglieder mit BESTÄTIGTER Adresse – ausser dem Absender, wer Rundmails
//! dieses Chats abbestellt hat (`rundmail_abmeldungen`, Link in der Mail oder
//! Mitteilungen des Chats) und wer sie für alle Gruppen abgeschaltet hat
//! (`settings.mail.rundmails`). Die Bremse je Empfänger und Stunde gilt wie
//! für jede Mail (`mail::einreihen`); gezählt wird, was wirklich eingereiht ist.
//!
//! # Bremse und Protokoll
//!
//! Höchstens [`JE_TAG`] Rundmails je Chat in 24 Stunden – gezählt in
//! `rundmails` unter einer Sperre je Chat, damit zwei gleichzeitige nicht
//! beide durchrutschen. Dieselbe Tabelle ist das Protokoll für die Admins.
//! Ein Neuversuch mit derselben Kennung (`id`) verschickt nichts zweimal.
//!
//! # Verschlüsselte Chats
//!
//! Dort steht sonst nichts im Klartext beim Server. Eine Rundmail geht nur mit
//! ausdrücklicher Bestätigung (`klartextBestaetigt`), dass der Text dann im
//! Klartext an den Server und per Mail hinausgeht – und nie zusätzlich als
//! Klartext-Nachricht in den Chat.

use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::jwt;
use crate::auth::AuthUser;
use crate::constants::ANGEHEFTET_MAX;
use crate::error::{AppError, AppResult};
use crate::mail::arten;
use crate::services::conversations::{assert_membership, require_conversation};
use crate::services::messages::{ausliefern, nachricht_anlegen, NewMessage};
use crate::sprache::Sprache;
use crate::state::AppState;

/// Höchstens so viele Rundmails je Chat in 24 Stunden.
pub const JE_TAG: i64 = 3;
pub const BETREFF_MAX: usize = 150;
pub const TEXT_MAX: usize = 5000;
/// Zweck des Abmelde-Tokens (HS256 mit dem Server-Geheimnis, siehe `auth::jwt`).
const TOKEN_ZWECK: &str = "rundmail_abbestellen";
/// So lange gilt der Link in einer Rundmail.
const TOKEN_SEKUNDEN: i64 = 400 * 24 * 3600;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/conversations/{id}/rundmails",
            get(uebersicht).post(senden),
        )
        .route("/conversations/{id}/rundmails/vorschau", post(vorschau))
        .route(
            "/conversations/{id}/rundmail-abo",
            get(abo_lesen).put(abo_setzen),
        )
        .route(
            "/rundmail/abbestellen",
            get(abbestellen_seite).post(abbestellen),
        )
}

/// Darf diese Person in diesem Chat eine Rundmail schicken?
async fn darf_rundmail(state: &AppState, chat: Uuid, person: Uuid) -> AppResult<String> {
    let mitglied = assert_membership(&state.pool, chat, person).await?;
    let gespraech = require_conversation(&state.pool, chat).await?;
    if gespraech.r#type != "group" {
        return Err(AppError::bad_request("Rundmails gibt es nur in Gruppen"));
    }
    if mitglied.role == "member" {
        let server_admin: bool = sqlx::query_scalar(
            "select coalesce((select is_admin from users where id = $1), false)",
        )
        .bind(person)
        .fetch_one(&state.pool)
        .await?;
        if !server_admin {
            return Err(AppError::forbidden(
                "Rundmails schicken nur die Admins der Gruppe",
            ));
        }
    }
    Ok(gespraech.title.unwrap_or_else(|| "Gruppe".into()))
}

/// Die Empfänger: Mitglieder ausser mir mit bestätigter Adresse, die
/// Rundmails weder für diesen Chat noch für alle abbestellt haben.
async fn empfaenger(
    conn: &mut sqlx::PgConnection,
    chat: Uuid,
    absender: Uuid,
) -> AppResult<Vec<arten::Empfaenger>> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select cm.user_id from conversation_members cm
          where cm.conversation_id = $1 and cm.user_id <> $2
            and not exists (select 1 from rundmail_abmeldungen a
                             where a.conversation_id = cm.conversation_id
                               and a.user_id = cm.user_id)",
    )
    .bind(chat)
    .bind(absender)
    .fetch_all(&mut *conn)
    .await?;
    Ok(arten::empfaenger(conn, &ids)
        .await?
        .into_iter()
        .filter(|ziel| ziel.schalter("rundmails"))
        .collect())
}

/// Wie viele Rundmails dieser Chat in den letzten 24 Stunden verschickt hat.
async fn heute(conn: &mut sqlx::PgConnection, chat: Uuid) -> AppResult<i64> {
    Ok(sqlx::query_scalar(
        "select count(*) from rundmails
          where conversation_id = $1 and created_at > now() - interval '24 hours'",
    )
    .bind(chat)
    .fetch_one(conn)
    .await?)
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Eintrag {
    id: Uuid,
    absender_id: Option<Uuid>,
    betreff: String,
    text: String,
    empfaenger: i32,
    message_id: Option<Uuid>,
    klartext_bestaetigt: bool,
    created_at: chrono::DateTime<chrono::Utc>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Uebersicht {
    /// Ob auf diesem Server überhaupt Mails gehen.
    mail_aktiv: bool,
    verschluesselt: bool,
    /// Wer sie heute bekäme.
    empfaenger: usize,
    /// Mitglieder ohne bestätigte Adresse oder mit Abmeldung – nur die Zahl.
    nicht_erreichbar: usize,
    verbleibend: i64,
    je_tag: i64,
    protokoll: Vec<Eintrag>,
}

async fn uebersicht(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Uebersicht>> {
    darf_rundmail(&state, id, user.id()).await?;
    let mut conn = state.pool.acquire().await?;
    let ziele = empfaenger(&mut conn, id, user.id()).await?;
    let mitglieder: i64 = sqlx::query_scalar(
        "select count(*) from conversation_members where conversation_id = $1 and user_id <> $2",
    )
    .bind(id)
    .bind(user.id())
    .fetch_one(&mut *conn)
    .await?;
    let schon = heute(&mut conn, id).await?;
    let protokoll = sqlx::query_as::<_, Eintrag>(
        "select id, absender_id, betreff, text, empfaenger, message_id, klartext_bestaetigt,
                created_at
           from rundmails where conversation_id = $1
          order by created_at desc limit 50",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Json(Uebersicht {
        mail_aktiv: state.config.mail.aktiv(),
        verschluesselt: crate::services::verschluesselung::chat_verschluesselt(&state.pool, id)
            .await?,
        empfaenger: ziele.len(),
        nicht_erreichbar: (mitglieder.max(0) as usize).saturating_sub(ziele.len()),
        verbleibend: (JE_TAG - schon).max(0),
        je_tag: JE_TAG,
        protokoll,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Eingabe {
    /// Wiederholungsschlüssel: Ein zweiter Versuch mit derselben Kennung
    /// verschickt nichts zweimal.
    id: Option<Uuid>,
    betreff: String,
    text: String,
    /// Zusätzlich als angeheftete Nachricht in den Chat (nicht in
    /// verschlüsselten Chats).
    #[serde(default)]
    als_nachricht: bool,
    /// Verschlüsselter Chat: „Ja, der Text geht im Klartext hinaus.“
    #[serde(default)]
    klartext_bestaetigt: bool,
}

/// Getrimmt und in den Grenzen – oder ein Feldfehler.
pub fn eingabe_pruefen(betreff: &str, text: &str) -> AppResult<(String, String)> {
    let betreff = betreff.trim().to_string();
    let text = text.trim().to_string();
    let mut fehler = Vec::new();
    if betreff.is_empty() {
        fehler.push(("betreff", "Bitte einen Betreff angeben".to_string()));
    } else if betreff.chars().count() > BETREFF_MAX {
        fehler.push(("betreff", format!("höchstens {BETREFF_MAX} Zeichen")));
    } else if betreff.chars().any(char::is_control) {
        fehler.push(("betreff", "Der Betreff passt in eine Zeile".to_string()));
    }
    if text.is_empty() {
        fehler.push(("text", "Bitte einen Text angeben".to_string()));
    } else if text.chars().count() > TEXT_MAX {
        fehler.push(("text", format!("höchstens {TEXT_MAX} Zeichen")));
    }
    if fehler.is_empty() {
        Ok((betreff, text))
    } else {
        Err(AppError::validation(fehler))
    }
}

/// Der Link „Keine Rundmails mehr aus dieser Gruppe“ – signiert, ohne
/// Anmeldung nutzbar, nur für genau diese Person und diesen Chat.
pub fn abmelde_token(geheimnis: &str, person: Uuid, chat: Uuid) -> String {
    jwt::encode(
        &format!("{person}:{chat}"),
        TOKEN_ZWECK,
        geheimnis,
        TOKEN_SEKUNDEN,
    )
}

/// Person und Chat aus einem Abmelde-Token – `None`, wenn es nicht passt.
pub fn abmelde_token_lesen(geheimnis: &str, token: &str) -> Option<(Uuid, Uuid)> {
    let claims = jwt::decode(token, geheimnis)?;
    if claims.typ != TOKEN_ZWECK {
        return None;
    }
    let (person, chat) = claims.sub.split_once(':')?;
    Some((Uuid::parse_str(person).ok()?, Uuid::parse_str(chat).ok()?))
}

fn werte_fuer(
    state: &AppState,
    gruppe: &str,
    absender: &str,
    betreff: &str,
    text: &str,
    chat: Uuid,
    person: Option<Uuid>,
) -> Value {
    let abmelden = match person {
        Some(person) => state.config.mit_instanz(format!(
            "{}/api/v1/rundmail/abbestellen?t={}",
            state.config.public_api_url,
            abmelde_token(&state.config.jwt_secret, person, chat)
        )),
        None => format!(
            "{}/api/v1/rundmail/abbestellen?t=…",
            state.config.public_api_url
        ),
    };
    json!({
        "betreff": betreff,
        "text": text,
        "gruppe": gruppe,
        "absender": absender,
        "abmelden": abmelden,
        "abmelden_url": abmelden,
        // Absendername der Mail: der Name der Gruppe (Adresse wie immer die
        // eingestellte, siehe `mail::dienst::brevo_senden`).
        "absender_name": gruppe,
        "pfad": format!("/chats/{chat}"),
    })
}

async fn anzeigename(state: &AppState, person: Uuid) -> AppResult<String> {
    Ok(
        sqlx::query_scalar::<_, String>("select display_name from users where id = $1")
            .bind(person)
            .fetch_optional(&state.pool)
            .await?
            .unwrap_or_else(|| "Ein Admin".into()),
    )
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Vorschau {
    betreff: String,
    text: String,
    html: String,
    empfaenger: usize,
    verbleibend: i64,
    verschluesselt: bool,
    mail_aktiv: bool,
}

async fn vorschau(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<Eingabe>,
) -> AppResult<Json<Vorschau>> {
    let gruppe = darf_rundmail(&state, id, user.id()).await?;
    let (betreff, text) = eingabe_pruefen(&eingabe.betreff, &eingabe.text)?;
    let ich = anzeigename(&state, user.id()).await?;
    let mut werte = werte_fuer(&state, &gruppe, &ich, &betreff, &text, id, None);
    werte["name"] = json!("Vorname");
    werte["app_url"] = json!(state.config.public_app_url);
    if let Some(slug) = &state.config.instanz_marke {
        werte["instanz"] = json!(slug);
    }
    werte["app_name"] = json!(crate::instanzen::name_von(&state));
    let link = state.config.app_link(&format!("/chats/{id}"));
    let mail = crate::mail::vorlagen::rendern("rundmail", &werte, Some(&link))
        .ok_or_else(|| AppError::internal("Vorlage „rundmail“ fehlt"))?;
    let mut conn = state.pool.acquire().await?;
    let ziele = empfaenger(&mut conn, id, user.id()).await?;
    let schon = heute(&mut conn, id).await?;
    Ok(Json(Vorschau {
        betreff: mail.betreff,
        text: mail.text,
        html: mail.html,
        empfaenger: ziele.len(),
        verbleibend: (JE_TAG - schon).max(0),
        verschluesselt: crate::services::verschluesselung::chat_verschluesselt(&state.pool, id)
            .await?,
        mail_aktiv: state.config.mail.aktiv(),
    }))
}

async fn senden(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<Eingabe>,
) -> AppResult<(StatusCode, Json<Eintrag>)> {
    let gruppe = darf_rundmail(&state, id, user.id()).await?;
    let (betreff, text) = eingabe_pruefen(&eingabe.betreff, &eingabe.text)?;
    if !state.config.mail.aktiv() {
        return Err(AppError::conflict(
            "Auf diesem Server ist der Mailversand nicht eingerichtet",
        ));
    }
    let verschluesselt =
        crate::services::verschluesselung::chat_verschluesselt(&state.pool, id).await?;
    if verschluesselt && !eingabe.klartext_bestaetigt {
        return Err(crate::services::verschluesselung::konflikt(
            "e2e_klartext",
            "Dieser Chat ist verschlüsselt – die Rundmail geht im Klartext an den Server und per Mail. Bitte ausdrücklich bestätigen.",
        ));
    }
    if verschluesselt && eingabe.als_nachricht {
        return Err(AppError::bad_request(
            "In verschlüsselten Chats geht die Rundmail nicht zusätzlich als Nachricht – schreib sie dort bitte selbst",
        ));
    }
    let rundmail_id = eingabe.id.unwrap_or_else(Uuid::now_v7);
    let ich = anzeigename(&state, user.id()).await?;

    let mut tx = state.pool.begin().await?;
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('rundmail:' || $1::text, 0))")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    // Ein Neuversuch: Was unter dieser Kennung schon steht, kommt zurück –
    // aber nur dem, der sie in diesem Chat geschickt hat.
    let schon: Option<(Uuid, Option<Uuid>)> =
        sqlx::query_as("select conversation_id, absender_id from rundmails where id = $1")
            .bind(rundmail_id)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some((chat, absender)) = schon {
        if chat != id || absender != Some(user.id()) {
            return Err(AppError::conflict("Diese Kennung ist schon vergeben"));
        }
        let eintrag = sqlx::query_as::<_, Eintrag>(
            "select id, absender_id, betreff, text, empfaenger, message_id, klartext_bestaetigt,
                    created_at
               from rundmails where id = $1",
        )
        .bind(rundmail_id)
        .fetch_one(&mut *tx)
        .await?;
        tx.rollback().await?;
        return Ok((StatusCode::OK, Json(eintrag)));
    }
    if heute(&mut tx, id).await? >= JE_TAG {
        return Err(AppError::too_many(format!(
            "Höchstens {JE_TAG} Rundmails je Gruppe und Tag – morgen geht es wieder"
        )));
    }

    let mut zahl: i32 = 0;
    for ziel in empfaenger(&mut tx, id, user.id()).await? {
        let werte = werte_fuer(
            &state,
            &gruppe,
            &ich,
            &betreff,
            &text,
            id,
            Some(ziel.user_id),
        );
        if arten::an(&mut tx, &state.config.mail, &ziel, "rundmail", werte, None).await? {
            zahl += 1;
        }
    }

    // Auf Wunsch auch im Chat – als Nachricht des Admins, angeheftet.
    let mut angelegt = Vec::new();
    let mut nachricht_id = None;
    if eingabe.als_nachricht {
        let mut nachricht = NewMessage::text(id, user.id(), format!("📣 *{betreff}*\n\n{text}"));
        nachricht.metadata = json!({ "rundmail": { "id": rundmail_id } });
        let karte = nachricht_anlegen(&mut tx, nachricht).await?;
        let mid = karte.id();
        nachricht_id = Some(mid);
        angelegt.push(karte);
        sqlx::query("select pg_advisory_xact_lock(hashtextextended('anheften:' || $1::text, 0))")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "insert into conversation_pins (conversation_id, message_id, pinned_by)
             values ($1, $2, $3) on conflict do nothing",
        )
        .bind(id)
        .bind(mid)
        .bind(user.id())
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "delete from conversation_pins
              where conversation_id = $1
                and message_id in (
                  select message_id from conversation_pins
                   where conversation_id = $1
                   order by pinned_at desc, message_id desc
                   offset $2)",
        )
        .bind(id)
        .bind(ANGEHEFTET_MAX)
        .execute(&mut *tx)
        .await?;
        let mut zeile = NewMessage::system(id, user.id(), "message.pinned", Vec::new());
        zeile.metadata["system"]["value"] = json!(mid.to_string());
        angelegt.push(nachricht_anlegen(&mut tx, zeile).await?);
    }

    let eintrag = sqlx::query_as::<_, Eintrag>(
        "insert into rundmails (id, conversation_id, absender_id, betreff, text, empfaenger,
                                message_id, klartext_bestaetigt)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         returning id, absender_id, betreff, text, empfaenger, message_id, klartext_bestaetigt,
                   created_at",
    )
    .bind(rundmail_id)
    .bind(id)
    .bind(user.id())
    .bind(&betreff)
    .bind(&text)
    .bind(zahl)
    .bind(nachricht_id)
    .bind(verschluesselt && eingabe.klartext_bestaetigt)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;

    let war_nachricht = !angelegt.is_empty();
    for karte in angelegt {
        ausliefern(&state, karte).await?;
    }
    if war_nachricht {
        super::anheften::angeheftet_melden(&state, id).await;
    }
    tracing::info!(rundmail = %eintrag.id, empfaenger = zahl, "Rundmail eingereiht");
    Ok((StatusCode::CREATED, Json(eintrag)))
}

#[derive(Debug, Serialize, Deserialize)]
struct Abo {
    an: bool,
}

async fn abo_lesen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Abo>> {
    assert_membership(&state.pool, id, user.id()).await?;
    let ab: bool = sqlx::query_scalar(
        "select exists (select 1 from rundmail_abmeldungen
                         where conversation_id = $1 and user_id = $2)",
    )
    .bind(id)
    .bind(user.id())
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(Abo { an: !ab }))
}

async fn abo_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(abo): Json<Abo>,
) -> AppResult<Json<Abo>> {
    assert_membership(&state.pool, id, user.id()).await?;
    abo_schreiben(&state.pool, id, user.id(), abo.an).await?;
    Ok(Json(abo))
}

async fn abo_schreiben(pool: &sqlx::PgPool, chat: Uuid, person: Uuid, an: bool) -> AppResult<()> {
    if an {
        sqlx::query("delete from rundmail_abmeldungen where conversation_id = $1 and user_id = $2")
            .bind(chat)
            .bind(person)
            .execute(pool)
            .await?;
    } else {
        sqlx::query(
            "insert into rundmail_abmeldungen (conversation_id, user_id) values ($1, $2)
             on conflict do nothing",
        )
        .bind(chat)
        .bind(person)
        .execute(pool)
        .await?;
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
struct TokenAnfrage {
    t: Option<String>,
}

fn seite(sprache: Sprache, titel: &str, inhalt: &str, status: StatusCode) -> Response {
    let html = seite_html(titel, inhalt);
    let html = match sprache {
        Sprache::De => html,
        Sprache::En => crate::sprache::seite_englisch(&html).0,
    };
    (
        status,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        Html(html),
    )
        .into_response()
}

fn seite_html(titel: &str, inhalt: &str) -> String {
    format!(
        r##"<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>{titel}</title>
<style>
  :root {{ color-scheme: light dark; }}
  body {{ font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         line-height: 1.6; max-width: 32rem; margin: 0 auto; padding: 3rem 1.25rem; }}
  button {{ font: inherit; padding: .7rem 1.2rem; border-radius: .6rem; border: none;
            background: #5b5bd6; color: #fff; cursor: pointer; }}
  .muted {{ opacity: .75; font-size: .9rem; }}
</style>
</head>
<body>
<h1>{titel}</h1>
{inhalt}
</body>
</html>"##,
        titel = crate::mail::vorlagen::maskieren(titel)
    )
}

async fn gruppenname(state: &AppState, chat: Uuid) -> String {
    sqlx::query_scalar::<_, Option<String>>("select title from conversations where id = $1")
        .bind(chat)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
        .flatten()
        .unwrap_or_else(|| "der Gruppe".into())
}

fn ungueltig(sprache: Sprache) -> Response {
    seite(
        sprache,
        "Link ungültig",
        "<p>Dieser Abmelde-Link ist ungültig oder abgelaufen. Rundmails bestellst du auch in der App ab: im Chat unter Gruppe → Mitteilungen, oder für alle Gruppen unter Einstellungen → E-Mails.</p>",
        StatusCode::BAD_REQUEST,
    )
}

/// Die Seite hinter dem Link: erst bestätigen. Ein GET ändert nichts –
/// Mailprogramme und Virenscanner rufen Links vorab auf.
async fn abbestellen_seite(
    State(state): State<AppState>,
    Query(anfrage): Query<TokenAnfrage>,
    kopf: HeaderMap,
) -> Response {
    let sprache = Sprache::aus_kopf(&kopf);
    let Some(token) = anfrage.t.as_deref() else {
        return ungueltig(sprache);
    };
    let Some((_, chat)) = abmelde_token_lesen(&state.config.jwt_secret, token) else {
        return ungueltig(sprache);
    };
    let gruppe = crate::mail::vorlagen::maskieren(&gruppenname(&state, chat).await);
    let ziel = crate::mail::vorlagen::maskieren(&state.config.mit_instanz(format!(
        "{}/api/v1/rundmail/abbestellen?t={token}",
        state.config.public_api_url
    )));
    seite(
        sprache,
        "Rundmails abbestellen",
        &format!(
            "<p>Keine Rundmails mehr aus „{gruppe}“ bekommen?</p>\
             <form method=\"post\" action=\"{ziel}\"><button type=\"submit\">Abbestellen</button></form>\
             <p class=\"muted\">Rückgängig machen kannst du das jederzeit in der App: Gruppe → Mitteilungen → „Rundmails per E-Mail“.</p>"
        ),
        StatusCode::OK,
    )
}

/// Abbestellen – über das Formular oder „List-Unsubscribe-Post“ (RFC 8058).
async fn abbestellen(
    State(state): State<AppState>,
    Query(anfrage): Query<TokenAnfrage>,
    kopf: HeaderMap,
) -> Response {
    let sprache = Sprache::aus_kopf(&kopf);
    let Some(token) = anfrage.t.as_deref() else {
        return ungueltig(sprache);
    };
    let Some((person, chat)) = abmelde_token_lesen(&state.config.jwt_secret, token) else {
        return ungueltig(sprache);
    };
    // Wer nicht mehr Mitglied ist, bekommt ohnehin nichts – die Zeile schadet
    // nicht und gilt, falls er zurückkommt.
    let bekannt: bool = sqlx::query_scalar(
        "select exists (select 1 from users where id = $1)
            and exists (select 1 from conversations where id = $2)",
    )
    .bind(person)
    .bind(chat)
    .fetch_one(&state.pool)
    .await
    .unwrap_or(false);
    if !bekannt {
        return ungueltig(sprache);
    }
    if let Err(fehler) = abo_schreiben(&state.pool, chat, person, false).await {
        tracing::warn!(%fehler, "Rundmail: Abbestellen gescheitert");
        return seite(
            sprache,
            "Das hat nicht geklappt",
            "<p>Bitte versuch es gleich noch einmal.</p>",
            StatusCode::INTERNAL_SERVER_ERROR,
        );
    }
    let gruppe = crate::mail::vorlagen::maskieren(&gruppenname(&state, chat).await);
    seite(
        sprache,
        "Abbestellt",
        &format!("<p>Du bekommst keine Rundmails mehr aus „{gruppe}“.</p><p class=\"muted\">Wieder einschalten: in der App unter Gruppe → Mitteilungen.</p>"),
        StatusCode::OK,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn das_abmelde_token_gilt_nur_fuer_person_und_chat() {
        let geheim = "ein-geheimnis-fuer-tests";
        let (a, b) = (Uuid::from_u128(1), Uuid::from_u128(2));
        let t = abmelde_token(geheim, a, b);
        assert_eq!(abmelde_token_lesen(geheim, &t), Some((a, b)));
        assert_eq!(abmelde_token_lesen("anderes-geheimnis-xyz", &t), None);
        // Ein Zugriffstoken ist kein Abmelde-Token (und umgekehrt).
        let zugriff = jwt::encode(&a.to_string(), "access", geheim, 60);
        assert_eq!(abmelde_token_lesen(geheim, &zugriff), None);
    }

    #[test]
    fn betreff_und_text_werden_geprueft() {
        assert!(eingabe_pruefen("  Hallo ", " Text ").is_ok());
        assert!(eingabe_pruefen("", "x").is_err());
        assert!(eingabe_pruefen("x", "  ").is_err());
        assert!(eingabe_pruefen("zwei\nzeilen", "x").is_err());
        assert!(eingabe_pruefen(&"b".repeat(BETREFF_MAX + 1), "x").is_err());
        assert!(eingabe_pruefen("x", &"t".repeat(TEXT_MAX + 1)).is_err());
    }
}
