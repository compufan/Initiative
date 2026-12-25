//! Gruppenanrufe (Video/Sprache) über einen LiveKit-Medienserver.
//!
//! # Wer was tut
//!
//! Ab drei Personen schickt nicht mehr jedes Gerät jedem anderen sein Bild
//! (das trägt kein Telefon), sondern einmal an LiveKit (SFU), und LiveKit
//! verteilt es weiter – je Empfänger in der Auflösung, die dessen Netz und
//! Bildschirm gerade tragen (Simulcast). Dieser Server tut dreierlei:
//!
//! * **Zutritt**: Er stellt kurzlebige Zugangsschlüssel (JWT, HS256 mit
//!   `LIVEKIT_API_SECRET`) aus – nur für aktuelle Mitglieder des Chats und
//!   für Dazugeholte (`services::konferenz`), nie für Entfernte. Jeder Anruf
//!   hat seinen eigenen Raum (`anruf-{id}`), Identität = Nutzer-ID.
//!   LiveKit prüft nur die Unterschrift; wer hinein darf, entscheidet allein
//!   diese Stelle.
//! * **Buch führen**: wer wann dabei war – für die Karte im Chat
//!   („Gruppenanruf, 12:03 · 4 Teilnehmer“) und das Beitreten-Banner. Die
//!   Geräte melden sich alle 15 s (`puls`); ein Anruf ohne Lebenszeichen
//!   schliesst `abraeumen` ab.
//! * **Moderation**: Admins können jemanden stummschalten oder entfernen
//!   (LiveKit-Server-API). Wer entfernt wurde, bekommt für diesen Anruf
//!   keinen Schlüssel mehr; wer den Chat verlässt, fliegt sofort
//!   (`mitglied_weg`; `abgleichen` fragt alle 15 s bei LiveKit nach).
//!
//! In einem Ende-zu-Ende-verschlüsselten Chat verschlüsseln die Geräte Bild
//! und Ton selbst (LiveKit-E2EE, Schlüssel aus dem Epochenschlüssel des Chats
//! abgeleitet). Der Server – und LiveKit – sehen dann nur Rauschen; hier
//! steht lediglich, welche Epoche gilt.
//!
//! Ohne `LIVEKIT_*` gibt es keine Gruppenanrufe: `status` sagt das, die App
//! zeigt einen Hinweis. 1:1-Anrufe (`anrufe`) sind davon unabhängig.

use std::time::Duration;

use base64::Engine;
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use serde::Serialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::config::LivekitConfig;
use crate::dto::PushPayload;
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::conversations::{assert_membership, member_ids, require_conversation};
use crate::services::messages::{
    ausliefern, nachricht_anlegen, republish_message, Angelegt, NewMessage,
};
use crate::state::AppState;

/// So oft melden sich die Geräte (`POST /gruppenanrufe/{id}/puls`).
pub const PULS: Duration = Duration::from_secs(15);
/// Ohne Lebenszeichen so lange gilt jemand als gegangen.
pub const WEG_NACH: Duration = Duration::from_secs(45);
/// Ein neuer Anruf hat so lange Zeit, bis sein erster Teilnehmer verbunden ist.
pub const START_GNADE: Duration = Duration::from_secs(60);
/// Kein Anruf läuft länger (liegengebliebene Zeilen).
pub const HOECHSTENS: Duration = Duration::from_secs(12 * 3600);
/// So lange gilt ein Zugangsschlüssel. Er wird nur beim Verbinden geprüft;
/// danach erneuert LiveKit ihn selbst. Kurz, damit ein Entfernter mit einem
/// alten Schlüssel nicht wieder hereinkommt.
pub const TOKEN_GUELTIG: Duration = Duration::from_secs(5 * 60);

pub const NICHT_EINGERICHTET: &str =
    "Gruppenanrufe sind auf diesem Server noch nicht eingerichtet. Ein Admin muss dafür den Medienserver (LiveKit) einschalten.";

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct AnrufZeile {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub gestartet_von: Option<Uuid>,
    pub video: bool,
    pub e2e_epoche: Option<i32>,
    pub begonnen_at: DateTime<Utc>,
    pub beendet_at: Option<DateTime<Utc>>,
    pub nachricht_id: Option<Uuid>,
    /// Aus einem Anruf zu zweit gewachsen (siehe `services::konferenz`).
    pub konferenz: bool,
    /// Der Raum beim Medienserver; leer nur bei Anrufen aus der Zeit davor.
    pub raum: Option<String>,
    /// Verschlüsselt mit einem eigens gewürfelten Schlüssel statt mit dem des
    /// Chats – sobald Gäste dabei sind.
    pub eigener_schluessel: bool,
}

impl AnrufZeile {
    pub fn raum_name(&self) -> String {
        self.raum
            .clone()
            .unwrap_or_else(|| format!("chat-{}", self.conversation_id))
    }
}

/// Jemand, bei dem es gerade klingelt, weil er dazugeholt wurde.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct KlingeltBeiDto {
    pub user_id: Uuid,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct TeilnehmerDto {
    pub user_id: Uuid,
    pub beigetreten_at: DateTime<Utc>,
}

/// Ein laufender Anruf, wie ihn die Mitglieder des Chats sehen.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GruppenanrufDto {
    pub id: Uuid,
    /// Fehlt für Gäste: Der Chat geht sie nichts an.
    pub conversation_id: Option<Uuid>,
    pub gestartet_von: Option<Uuid>,
    pub video: bool,
    /// Gesetzt: Die Medien sind Ende-zu-Ende verschlüsselt, Schlüssel aus
    /// dieser Epoche des Chats.
    pub e2e_epoche: Option<i32>,
    /// Gesetzt: Die Medien sind verschlüsselt, der Schlüssel liegt je Person
    /// verpackt bereit (`GET /gruppenanrufe/{id}/schluessel`).
    pub eigener_schluessel: bool,
    pub konferenz: bool,
    pub begonnen_at: DateTime<Utc>,
    /// Wer gerade dabei ist.
    pub teilnehmer: Vec<TeilnehmerDto>,
    /// Bei wem es noch klingelt (nur Dazugeholte).
    pub klingelt: Vec<KlingeltBeiDto>,
}

impl GruppenanrufDto {
    /// Die Fassung für Gäste – ohne den Chat.
    pub fn fuer_gast(mut self) -> Self {
        self.conversation_id = None;
        self
    }
}

/// Was ein Gerät zum Verbinden braucht.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZugangDto {
    pub url: String,
    pub token: String,
    pub raum: String,
    pub identitaet: Uuid,
    /// Eigener TURN-Server (coturn) als Rückfall, wenn UDP gesperrt ist.
    pub ice_servers: Value,
    pub puls_s: u64,
}

/// Jeder Anruf hat seinen eigenen Raum: Ein Zugang gilt nur für ihn.
pub fn neuer_raum(anruf_id: Uuid) -> String {
    format!("anruf-{anruf_id}")
}

/* ---------- Zugangsschlüssel (JWT nach LiveKit) --------------------------- */

fn b64(daten: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(daten)
}

/// Ein HS256-JWT – mehr kann LiveKit nicht, mehr braucht es nicht.
pub fn jwt(geheimnis: &str, claims: &Value) -> String {
    let kopf = b64(br#"{"alg":"HS256","typ":"JWT"}"#);
    let rumpf = b64(claims.to_string().as_bytes());
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(geheimnis.as_bytes())
        .expect("HMAC nimmt Schlüssel jeder Länge");
    mac.update(format!("{kopf}.{rumpf}").as_bytes());
    let unterschrift = b64(&mac.finalize().into_bytes());
    format!("{kopf}.{rumpf}.{unterschrift}")
}

/// Zutritt zu genau einem Raum: senden, empfangen, Daten (Reaktionen).
pub fn zugangs_token(
    lk: &LivekitConfig,
    raum: &str,
    identitaet: Uuid,
    name: &str,
    jetzt_unix: i64,
) -> String {
    jwt(
        &lk.api_secret,
        &json!({
            "iss": lk.api_key,
            "sub": identitaet.to_string(),
            "name": name,
            "nbf": jetzt_unix - 10,
            "exp": jetzt_unix + TOKEN_GUELTIG.as_secs() as i64,
            "video": {
                "room": raum,
                "roomJoin": true,
                "canPublish": true,
                "canSubscribe": true,
                "canPublishData": true,
            },
        }),
    )
}

/// Für die Server-API (Stummschalten, Entfernen, Raum schliessen).
fn admin_token(lk: &LivekitConfig, raum: &str) -> String {
    let jetzt = Utc::now().timestamp();
    jwt(
        &lk.api_secret,
        &json!({
            "iss": lk.api_key,
            "sub": "initiative-api",
            "nbf": jetzt - 10,
            "exp": jetzt + 60,
            "video": { "room": raum, "roomAdmin": true, "roomCreate": true },
        }),
    )
}

/// Ein Aufruf der LiveKit-Server-API (Twirp, JSON).
async fn livekit_aufruf(
    lk: &LivekitConfig,
    raum: &str,
    methode: &str,
    body: Value,
) -> AppResult<Value> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|_| AppError::internal("HTTP-Client"))?;
    let antwort = client
        .post(format!(
            "{}/twirp/livekit.RoomService/{methode}",
            lk.api_url
        ))
        .bearer_auth(admin_token(lk, raum))
        .json(&body)
        .send()
        .await
        .map_err(|fehler| {
            tracing::warn!(%fehler, methode, "LiveKit nicht erreichbar");
            AppError::upstream("Der Medienserver antwortet gerade nicht.")
        })?;
    let status = antwort.status();
    // 404: Die Person (oder der Raum) ist schon weg – Ziel erreicht.
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(Value::Null);
    }
    if status.is_success() {
        return Ok(antwort.json().await.unwrap_or(Value::Null));
    }
    let text = antwort.text().await.unwrap_or_default();
    tracing::warn!(%status, methode, text = %text.chars().take(300).collect::<String>(), "LiveKit lehnt ab");
    Err(AppError::upstream("Der Medienserver hat abgelehnt."))
}

/* ---------- Lesen ---------------------------------------------------------- */

async fn laufender(state: &AppState, chat: Uuid) -> AppResult<Option<AnrufZeile>> {
    Ok(sqlx::query_as::<_, AnrufZeile>(
        "select * from gruppenanrufe where conversation_id = $1 and beendet_at is null",
    )
    .bind(chat)
    .fetch_optional(&state.pool)
    .await?)
}

pub(super) async fn zeile(state: &AppState, anruf_id: Uuid) -> AppResult<AnrufZeile> {
    sqlx::query_as::<_, AnrufZeile>("select * from gruppenanrufe where id = $1")
        .bind(anruf_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("Anruf nicht gefunden"))
}

async fn anwesende(state: &AppState, anruf_id: Uuid) -> AppResult<Vec<TeilnehmerDto>> {
    Ok(sqlx::query_as::<_, TeilnehmerDto>(
        "select user_id, beigetreten_at from gruppenanruf_teilnehmer
          where anruf_id = $1 and verlassen_at is null and not entfernt
            and zuletzt_da > now() - make_interval(secs => $2)
          order by beigetreten_at",
    )
    .bind(anruf_id)
    .bind(WEG_NACH.as_secs_f64())
    .fetch_all(&state.pool)
    .await?)
}

pub(super) async fn dto(state: &AppState, zeile: &AnrufZeile) -> AppResult<GruppenanrufDto> {
    let klingelt = sqlx::query_as::<_, KlingeltBeiDto>(
        "select e.user_id, u.display_name as name from gruppenanruf_einladungen e
           join users u on u.id = e.user_id
          where e.anruf_id = $1 and e.persoenlich and e.status = 'klingelt'
            and e.klingelt_bis > now()
          order by e.erstellt_at",
    )
    .bind(zeile.id)
    .fetch_all(&state.pool)
    .await?;
    Ok(GruppenanrufDto {
        id: zeile.id,
        conversation_id: Some(zeile.conversation_id),
        gestartet_von: zeile.gestartet_von,
        video: zeile.video,
        e2e_epoche: zeile.e2e_epoche,
        eigener_schluessel: zeile.eigener_schluessel,
        konferenz: zeile.konferenz,
        begonnen_at: zeile.begonnen_at,
        teilnehmer: anwesende(state, zeile.id).await?,
        klingelt,
    })
}

/// Ein Anruf, dessen Chat diese Person (noch) angehört.
async fn fuer_mitglied(state: &AppState, anruf_id: Uuid, ich: Uuid) -> AppResult<AnrufZeile> {
    let zeile = zeile(state, anruf_id).await?;
    if crate::services::conversations::get_membership(&state.pool, zeile.conversation_id, ich)
        .await?
        .is_none()
    {
        // Ob es den Anruf gibt, geht Aussenstehende nichts an.
        return Err(AppError::not_found("Anruf nicht gefunden"));
    }
    Ok(zeile)
}

/// Mitglied des Chats oder Gast in genau diesem Anruf?
///
/// Gast ist, wen jemand dazugeholt hat und wer angenommen hat bzw. bei wem es
/// noch klingelt. Wer ablehnt, auflegt oder nicht rechtzeitig abhebt, braucht
/// eine neue Einladung. Läuft auf jeder Verbindung – auch in einer Transaktion.
pub(super) async fn beteiligt<'e, E>(
    executor: E,
    anruf: &AnrufZeile,
    ich: Uuid,
) -> AppResult<Option<Rolle>>
where
    E: sqlx::PgExecutor<'e>,
{
    let (mitglied, gast): (bool, bool) = sqlx::query_as(
        "select exists (select 1 from conversation_members
                         where conversation_id = $1 and user_id = $3),
                exists (select 1 from gruppenanruf_einladungen
                         where anruf_id = $2 and user_id = $3 and gast
                           and (status = 'angenommen'
                                or (status = 'klingelt' and klingelt_bis > now())))",
    )
    .bind(anruf.conversation_id)
    .bind(anruf.id)
    .bind(ich)
    .fetch_one(executor)
    .await?;
    Ok(if mitglied {
        Some(Rolle::Mitglied)
    } else if gast {
        Some(Rolle::Gast)
    } else {
        None
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rolle {
    Mitglied,
    Gast,
}

/// Ein Anruf, an dem diese Person beteiligt ist (Mitglied oder Gast).
pub(super) async fn fuer_beteiligte(
    state: &AppState,
    anruf_id: Uuid,
    ich: Uuid,
) -> AppResult<(AnrufZeile, Rolle)> {
    let zeile = zeile(state, anruf_id).await?;
    match beteiligt(&state.pool, &zeile, ich).await? {
        Some(rolle) => Ok((zeile, rolle)),
        None => Err(AppError::not_found("Anruf nicht gefunden")),
    }
}

/// `GET /conversations/{id}/gruppenanruf`: eingerichtet? läuft einer?
pub async fn status(state: &AppState, chat: Uuid, ich: Uuid) -> AppResult<Value> {
    assert_membership(&state.pool, chat, ich).await?;
    let anruf = match laufender(state, chat).await? {
        Some(zeile) => Some(dto(state, &zeile).await?),
        None => None,
    };
    let eingerichtet = state.config.livekit.is_some();
    Ok(json!({
        "eingerichtet": eingerichtet,
        "hinweis": if eingerichtet { Value::Null } else { json!(NICHT_EINGERICHTET) },
        "anruf": anruf,
    }))
}

/* ---------- Beitreten (und dabei starten) ---------------------------------- */

/// Starten oder beitreten – läuft schon einer, tritt man ihm bei.
///
/// `e2e_epoche`: Nur beim Start eines Anrufs in einem verschlüsselten Chat –
/// die Epoche, aus der das startende Gerät den Medienschlüssel ableitet. Wer
/// später beitritt, bekommt sie vom Server und nimmt dieselbe.
pub async fn beitreten(
    state: &AppState,
    chat: Uuid,
    ich: Uuid,
    video: bool,
    e2e_epoche: Option<i32>,
) -> AppResult<(GruppenanrufDto, ZugangDto)> {
    let gespraech = require_conversation(&state.pool, chat).await?;
    assert_membership(&state.pool, chat, ich).await?;
    if gespraech.r#type == "direct" {
        // Aus dem Anruf zu zweit ist eine Konferenz geworden: Ihr treten beide
        // bei wie einem Gruppenanruf. Starten lässt sie sich hier nicht.
        return match laufender(state, chat).await? {
            Some(konferenz) if konferenz.konferenz => anruf_beitreten(state, konferenz.id, ich)
                .await
                .map(|(dto, zugang, _)| (dto, zugang)),
            _ => Err(AppError::bad_request(
                "Im Einzelchat gibt es den gewöhnlichen Anruf.",
            )),
        };
    }
    if state.config.livekit.is_none() {
        return Err(AppError::nicht_verfuegbar(NICHT_EINGERICHTET));
    }

    let verschluesselt: Option<i32> =
        sqlx::query_scalar("select epoche from e2e_chats where conversation_id = $1 and an")
            .bind(chat)
            .fetch_optional(&state.pool)
            .await?;

    let mut neu = false;
    let mut tx = state.pool.begin().await?;
    let mut anruf = sqlx::query_as::<_, AnrufZeile>(
        "select * from gruppenanrufe where conversation_id = $1 and beendet_at is null for update",
    )
    .bind(chat)
    .fetch_optional(&mut *tx)
    .await?;
    if anruf.is_none() {
        if !state.drossel.erlaubt(
            &format!("gruppenanruf:{ich}"),
            crate::drossel::regeln::ANRUF,
        ) {
            return Err(AppError::too_many(
                "Zu viele Anrufe – bitte später noch einmal",
            ));
        }
        let epoche = match verschluesselt {
            None => None,
            Some(_) => {
                let Some(epoche) = e2e_epoche else {
                    return Err(AppError::bad_request(
                        "Dieser Chat ist verschlüsselt – der Anruf braucht den Schlüssel des Chats. Bitte die App neu laden.",
                    ));
                };
                let bekannt: bool = sqlx::query_scalar(
                    "select exists (select 1 from e2e_epochen
                                     where conversation_id = $1 and epoche = $2)",
                )
                .bind(chat)
                .bind(epoche)
                .fetch_one(&mut *tx)
                .await?;
                if !bekannt {
                    return Err(AppError::bad_request("Unbekannte Schlüssel-Epoche"));
                }
                Some(epoche)
            }
        };
        let id = Uuid::now_v7();
        // `on conflict do nothing`: Starten zwei Geräte gleichzeitig, gewinnt
        // eines; das andere tritt dessen Anruf bei (Teilindex: ein laufender
        // je Chat).
        let angelegt = sqlx::query_as::<_, AnrufZeile>(
            "insert into gruppenanrufe (id, conversation_id, gestartet_von, video, e2e_epoche, raum)
             values ($1, $2, $3, $4, $5, $6)
             on conflict do nothing
             returning *",
        )
        .bind(id)
        .bind(chat)
        .bind(ich)
        .bind(video)
        .bind(epoche)
        .bind(neuer_raum(id))
        .fetch_optional(&mut *tx)
        .await?;
        anruf =
            match angelegt {
                Some(zeile) => {
                    neu = true;
                    Some(zeile)
                }
                None => sqlx::query_as::<_, AnrufZeile>(
                    "select * from gruppenanrufe where conversation_id = $1 and beendet_at is null",
                )
                .bind(chat)
                .fetch_optional(&mut *tx)
                .await?,
            };
    }
    let Some(mut anruf) = anruf else {
        return Err(AppError::conflict("Bitte noch einmal versuchen"));
    };

    let ruhe = eintreten(&mut tx, &anruf, ich).await?;

    let mut angelegt = None;
    if neu {
        angelegt = Some(karte_anlegen(&mut tx, &mut anruf, ich).await?);
        // Bei allen anderen klingelt es – ausser wer die Gruppe stumm hat.
        super::konferenz::gruppe_klingeln(&mut tx, &anruf, ich).await?;
    }
    tx.commit().await?;

    if let Some(zeile) = angelegt {
        if let Err(fehler) = ausliefern(state, zeile).await {
            tracing::warn!(%fehler, "Gruppenanruf: Karte festgeschrieben, Meldung gescheitert");
        }
        super::konferenz::klingeln_starten(state, anruf.id).await;
    } else {
        karte_auffrischen(state, &anruf, ich).await;
    }
    if ruhe {
        super::konferenz::klingeln_aus(state, &anruf, ich, "angenommen").await;
    }
    let dto = dto(state, &anruf).await?;
    melden(state, &anruf, Some(&dto)).await;
    let zugang = zugang_fuer(state, &anruf, ich).await?;
    Ok((dto, zugang))
}

/// Einem laufenden Anruf beitreten, den man an seiner Kennung kennt – als
/// Mitglied des Chats oder als Gast. Der dritte Wert sagt, als was.
pub async fn anruf_beitreten(
    state: &AppState,
    anruf_id: Uuid,
    ich: Uuid,
) -> AppResult<(GruppenanrufDto, ZugangDto, Rolle)> {
    if state.config.livekit.is_none() {
        return Err(AppError::nicht_verfuegbar(NICHT_EINGERICHTET));
    }
    let mut tx = state.pool.begin().await?;
    // Die Sperre hält das Ende auf (`abschliessen_wenn_leer`): Wer hier
    // hineinkommt, dessen Anruf ist danach nicht schon vorbei.
    let anruf =
        sqlx::query_as::<_, AnrufZeile>("select * from gruppenanrufe where id = $1 for update")
            .bind(anruf_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("Anruf nicht gefunden"))?;
    let Some(rolle) = beteiligt(&mut *tx, &anruf, ich).await? else {
        let war_eingeladen: bool = sqlx::query_scalar(
            "select exists (select 1 from gruppenanruf_einladungen where anruf_id = $1 and user_id = $2)",
        )
        .bind(anruf_id)
        .bind(ich)
        .fetch_one(&mut *tx)
        .await?;
        return Err(if war_eingeladen {
            AppError::gone("Diese Einladung gilt nicht mehr – lass dich noch einmal dazuholen.")
        } else {
            AppError::not_found("Anruf nicht gefunden")
        });
    };
    if anruf.beendet_at.is_some() {
        return Err(AppError::gone("Der Anruf ist vorbei."));
    }
    let ruhe = eintreten(&mut tx, &anruf, ich).await?;
    tx.commit().await?;

    karte_auffrischen(state, &anruf, anruf.gestartet_von.unwrap_or(ich)).await;
    if ruhe {
        super::konferenz::klingeln_aus(state, &anruf, ich, "angenommen").await;
    }
    let dto = dto(state, &anruf).await?;
    melden(state, &anruf, Some(&dto)).await;
    let zugang = zugang_fuer(state, &anruf, ich).await?;
    let dto = if rolle == Rolle::Gast {
        dto.fuer_gast()
    } else {
        dto
    };
    Ok((dto, zugang, rolle))
}

/// Die Person als anwesend eintragen (in der Transaktion, die den Anruf
/// sperrt). `true`: Bei ihr klingelte es bis eben, oder die Mitteilung steht
/// noch auf ihren Geräten.
async fn eintreten(tx: &mut sqlx::PgConnection, anruf: &AnrufZeile, ich: Uuid) -> AppResult<bool> {
    let entfernt: Option<bool> = sqlx::query_scalar(
        "select entfernt from gruppenanruf_teilnehmer where anruf_id = $1 and user_id = $2",
    )
    .bind(anruf.id)
    .bind(ich)
    .fetch_optional(&mut *tx)
    .await?;
    if entfernt == Some(true) {
        return Err(AppError::forbidden(
            "Ein Admin hat dich aus diesem Anruf entfernt.",
        ));
    }
    sqlx::query(
        "insert into gruppenanruf_teilnehmer (anruf_id, user_id) values ($1, $2)
         on conflict (anruf_id, user_id)
         do update set zuletzt_da = now(), verlassen_at = null",
    )
    .bind(anruf.id)
    .bind(ich)
    .execute(&mut *tx)
    .await?;
    let ruhe = sqlx::query(
        "update gruppenanruf_einladungen set status = 'angenommen'
          where anruf_id = $1 and user_id = $2 and status <> 'angenommen'",
    )
    .bind(anruf.id)
    .bind(ich)
    .execute(&mut *tx)
    .await?;
    Ok(ruhe.rows_affected() > 0)
}

/// Der kurzlebige Zugang zum Raum dieses Anrufs.
async fn zugang_fuer(state: &AppState, anruf: &AnrufZeile, ich: Uuid) -> AppResult<ZugangDto> {
    let Some(lk) = state.config.livekit.as_ref() else {
        return Err(AppError::nicht_verfuegbar(NICHT_EINGERICHTET));
    };
    let name: String = sqlx::query_scalar("select display_name from users where id = $1")
        .bind(ich)
        .fetch_optional(&state.pool)
        .await?
        .unwrap_or_else(|| "Jemand".to_string());
    let raum = anruf.raum_name();
    Ok(ZugangDto {
        url: lk.url.clone(),
        token: zugangs_token(lk, &raum, ich, &name, Utc::now().timestamp()),
        raum,
        identitaet: ich,
        ice_servers: crate::services::anrufe::ice_server(&state.config, ich)["iceServers"].clone(),
        puls_s: PULS.as_secs(),
    })
}

/// Die Karte des Anrufs in den Chat schreiben – in der Transaktion, die ihn
/// anlegt.
pub(super) async fn karte_anlegen(
    tx: &mut sqlx::PgConnection,
    anruf: &mut AnrufZeile,
    ich: Uuid,
) -> AppResult<Angelegt> {
    let mut nachricht = NewMessage::system(anruf.conversation_id, ich, "gruppenanruf", Vec::new());
    nachricht.body = Some(art(anruf.konferenz, anruf.video).to_string());
    nachricht.client_id = Some(format!("gruppenanruf:{}", anruf.id));
    if let Some(objekt) = nachricht.metadata.as_object_mut() {
        objekt.insert(
            "gruppenanruf".to_string(),
            karte(anruf, "laeuft", None, &[ich], &json!([])),
        );
    }
    let zeile = nachricht_anlegen(&mut *tx, nachricht).await?;
    sqlx::query("update gruppenanrufe set nachricht_id = $2 where id = $1")
        .bind(anruf.id)
        .bind(zeile.id())
        .execute(&mut *tx)
        .await?;
    anruf.nachricht_id = Some(zeile.id());
    Ok(zeile)
}

/// Die Angaben der Karte im Chat (`metadata.gruppenanruf`).
fn karte(
    anruf: &AnrufZeile,
    status: &str,
    dauer_s: Option<i64>,
    teilnehmer: &[Uuid],
    gaeste: &Value,
) -> Value {
    json!({
        "id": anruf.id,
        "status": status,
        "video": anruf.video,
        "verschluesselt": anruf.e2e_epoche.is_some() || anruf.eigener_schluessel,
        "konferenz": anruf.konferenz,
        "gestartetVon": anruf.gestartet_von,
        "begonnenAt": anruf.begonnen_at,
        "beendetAt": anruf.beendet_at,
        "dauerS": dauer_s,
        "teilnehmer": teilnehmer,
        "gaeste": gaeste,
    })
}

/// Name der Gäste, die dabei waren: Der Chat kennt sie nicht als Mitglieder.
async fn gaeste<'e, E>(executor: E, anruf_id: Uuid) -> AppResult<Value>
where
    E: sqlx::PgExecutor<'e>,
{
    let liste: Vec<(Uuid, String)> = sqlx::query_as(
        "select t.user_id, u.display_name from gruppenanruf_teilnehmer t
           join gruppenanruf_einladungen e on e.anruf_id = t.anruf_id and e.user_id = t.user_id
           join users u on u.id = t.user_id
          where t.anruf_id = $1 and e.gast order by t.beigetreten_at",
    )
    .bind(anruf_id)
    .fetch_all(executor)
    .await?;
    Ok(liste
        .into_iter()
        .map(|(id, name)| json!({ "id": id, "name": name }))
        .collect())
}

/// Alle, die je dabei waren (für die Karte), in der Reihenfolge des Beitritts.
async fn alle_teilnehmer(state: &AppState, anruf_id: Uuid) -> Vec<Uuid> {
    sqlx::query_scalar(
        "select user_id from gruppenanruf_teilnehmer where anruf_id = $1 order by beigetreten_at",
    )
    .bind(anruf_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default()
}

/// Die Karte neu schreiben (wer war dabei) und an alle melden.
pub(super) async fn karte_auffrischen(state: &AppState, anruf: &AnrufZeile, betrachter: Uuid) {
    let Some(nachricht) = anruf.nachricht_id else {
        return;
    };
    let teilnehmer = alle_teilnehmer(state, anruf.id).await;
    let gaeste = gaeste(&state.pool, anruf.id).await.unwrap_or_default();
    let ergebnis = sqlx::query(
        "update messages
            set metadata = jsonb_set(jsonb_set(metadata, '{gruppenanruf,teilnehmer}', $2),
                                     '{gruppenanruf,gaeste}', $3)
          where id = $1 and deleted_at is null
            and metadata->'gruppenanruf'->>'status' = 'laeuft'
            and metadata->'gruppenanruf'->'teilnehmer' is distinct from $2",
    )
    .bind(nachricht)
    .bind(json!(teilnehmer))
    .bind(gaeste)
    .execute(&state.pool)
    .await;
    match ergebnis {
        Ok(erg) if erg.rows_affected() > 0 => {
            if let Err(fehler) = republish_message(state, Some(nachricht), betrachter).await {
                tracing::warn!(%fehler, "Gruppenanruf: Karte melden gescheitert");
            }
        }
        Ok(_) => {}
        Err(fehler) => tracing::warn!(%fehler, "Gruppenanruf: Karte schreiben gescheitert"),
    }
}

/// `gruppenanruf.aktualisiert` an alle Mitglieder des Chats – `anruf: null`
/// heisst „vorbei“. Gäste bekommen `gruppenanruf.gast`, ohne den Chat.
pub(super) async fn melden(state: &AppState, anruf: &AnrufZeile, dto: Option<&GruppenanrufDto>) {
    let chat = anruf.conversation_id;
    if let Ok(mitglieder) = member_ids(&state.pool, chat).await {
        state
            .hub
            .publish(
                mitglieder,
                Event::new(
                    "gruppenanruf.aktualisiert",
                    json!({ "conversationId": chat, "anruf": dto }),
                ),
            )
            .await;
    }
    let gaeste: Vec<Uuid> = sqlx::query_scalar(
        "select user_id from gruppenanruf_einladungen e
          where anruf_id = $1 and gast and status = 'angenommen'
            and not exists (select 1 from conversation_members m
                             where m.conversation_id = $2 and m.user_id = e.user_id)",
    )
    .bind(anruf.id)
    .bind(chat)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    state
        .hub
        .publish(
            gaeste,
            Event::new(
                "gruppenanruf.gast",
                json!({
                    "anrufId": anruf.id,
                    "anruf": dto.cloned().map(GruppenanrufDto::fuer_gast),
                }),
            ),
        )
        .await;
}

/* ---------- Lebenszeichen, Verlassen, Ende --------------------------------- */

/// Lebenszeichen eines verbundenen Geräts. Wer nicht mehr Mitglied ist
/// (oder entfernt wurde), fliegt hier aus dem Raum.
pub async fn puls(state: &AppState, anruf_id: Uuid, ich: Uuid) -> AppResult<GruppenanrufDto> {
    let anruf = zeile(state, anruf_id).await?;
    let Some(rolle) = beteiligt(&state.pool, &anruf, ich).await? else {
        // Nur wer wirklich dabei war, muss aus dem Raum – sonst könnte jeder
        // mit einer fremden Kennung Aufrufe an LiveKit auslösen.
        let war_dabei: bool = sqlx::query_scalar(
            "select exists (select 1 from gruppenanruf_teilnehmer
                             where anruf_id = $1 and user_id = $2 and verlassen_at is null)",
        )
        .bind(anruf_id)
        .bind(ich)
        .fetch_one(&state.pool)
        .await?;
        if war_dabei {
            rauswerfen(state, &anruf, ich).await;
        }
        return Err(AppError::not_found("Anruf nicht gefunden"));
    };
    if anruf.beendet_at.is_some() {
        return Err(AppError::gone("Der Anruf ist vorbei."));
    }
    // War die Person zuvor weg (Netz weg, App im Hintergrund), sehen die
    // anderen sie jetzt wieder – nur dann lohnt eine Meldung.
    let war_weg: Option<bool> = sqlx::query_scalar(
        "with alt as (
            select verlassen_at, zuletzt_da from gruppenanruf_teilnehmer
             where anruf_id = $1 and user_id = $2 and not entfernt
             for update)
         update gruppenanruf_teilnehmer t set zuletzt_da = now(), verlassen_at = null
           from alt
          where t.anruf_id = $1 and t.user_id = $2
          returning (alt.verlassen_at is not null
                     or alt.zuletzt_da <= now() - make_interval(secs => $3))",
    )
    .bind(anruf_id)
    .bind(ich)
    .bind(WEG_NACH.as_secs_f64())
    .fetch_optional(&state.pool)
    .await?;
    let Some(war_weg) = war_weg else {
        rauswerfen(state, &anruf, ich).await;
        return Err(AppError::forbidden("Du bist nicht (mehr) in diesem Anruf."));
    };
    let dto = dto(state, &anruf).await?;
    if war_weg {
        melden(state, &anruf, Some(&dto)).await;
    }
    Ok(if rolle == Rolle::Gast {
        dto.fuer_gast()
    } else {
        dto
    })
}

async fn rauswerfen(state: &AppState, anruf: &AnrufZeile, person: Uuid) {
    let _ = sqlx::query(
        "update gruppenanruf_teilnehmer set verlassen_at = coalesce(verlassen_at, now())
          where anruf_id = $1 and user_id = $2",
    )
    .bind(anruf.id)
    .bind(person)
    .execute(&state.pool)
    .await;
    if let Some(lk) = state.config.livekit.as_ref() {
        let raum = anruf.raum_name();
        let _ = livekit_aufruf(
            lk,
            &raum,
            "RemoveParticipant",
            json!({ "room": raum, "identity": person.to_string() }),
        )
        .await;
    }
}

/// Jemand gehört nicht mehr zum Chat (entfernt, ausgetreten, Konto gelöscht):
/// sofort aus dem laufenden Anruf. Auf das nächste Lebenszeichen seines
/// Geräts zu warten hiesse, dass ein veränderter Client einfach keines mehr
/// schickt und weiter zuhört.
pub async fn mitglied_weg(state: &AppState, chat: Uuid, person: Uuid) {
    let ergebnis = async {
        let Some(anruf) = laufender(state, chat).await? else {
            return Ok(());
        };
        rauswerfen(state, &anruf, person).await;
        // Auch als Gast kommt er nicht wieder herein, und es klingelt nicht mehr.
        let klingelte: Option<bool> = sqlx::query_scalar(
            "with alt as (
                select status from gruppenanruf_einladungen
                 where anruf_id = $1 and user_id = $2 for update)
             update gruppenanruf_einladungen e set status = 'gegangen' from alt
              where e.anruf_id = $1 and e.user_id = $2
              returning alt.status = 'klingelt'",
        )
        .bind(anruf.id)
        .bind(person)
        .fetch_optional(&state.pool)
        .await?;
        if klingelte == Some(true) {
            super::konferenz::klingeln_aus(state, &anruf, person, "abgelehnt").await;
        }
        nach_weggang(state, &anruf).await
    };
    if let Err(fehler) = ergebnis.await {
        tracing::warn!(%fehler, %chat, "Gruppenanruf: Entfernen gescheitert");
    }
}

/// Wer laut LiveKit im Raum ist, aber nicht hinein gehört, fliegt. Fängt auf,
/// was [`mitglied_weg`] verpasst: LiveKit war gerade nicht erreichbar, oder
/// jemand verband sich mit seinem noch gültigen Schlüssel neu.
pub async fn abgleichen(state: &AppState) {
    let Some(lk) = state.config.livekit.as_ref() else {
        return;
    };
    let laufende: Vec<AnrufZeile> =
        match sqlx::query_as("select * from gruppenanrufe where beendet_at is null limit 100")
            .fetch_all(&state.pool)
            .await
        {
            Ok(liste) => liste,
            Err(fehler) => {
                tracing::warn!(%fehler, "Gruppenanrufe abgleichen gescheitert");
                return;
            }
        };
    for anruf in laufende {
        let raum = anruf.raum_name();
        // Antwortet LiveKit nicht, hilft auch die nächste Frage nichts.
        let Ok(antwort) =
            livekit_aufruf(lk, &raum, "ListParticipants", json!({ "room": raum })).await
        else {
            return;
        };
        let im_raum: Vec<Uuid> = antwort["participants"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|teilnehmer| teilnehmer["identity"].as_str()?.parse().ok())
            .collect();
        if im_raum.is_empty() {
            continue;
        }
        let fremde: Vec<Uuid> = match sqlx::query_scalar(
            "select person from unnest($1::uuid[]) person
              where (not exists (select 1 from conversation_members
                                  where conversation_id = $2 and user_id = person)
                     and not exists (select 1 from gruppenanruf_einladungen
                                      where anruf_id = $3 and user_id = person and gast
                                        and status = 'angenommen'))
                 or exists (select 1 from gruppenanruf_teilnehmer
                             where anruf_id = $3 and user_id = person and entfernt)",
        )
        .bind(&im_raum)
        .bind(anruf.conversation_id)
        .bind(anruf.id)
        .fetch_all(&state.pool)
        .await
        {
            Ok(liste) => liste,
            Err(fehler) => {
                tracing::warn!(%fehler, "Gruppenanrufe abgleichen gescheitert");
                return;
            }
        };
        for person in fremde {
            rauswerfen(state, &anruf, person).await;
        }
    }
}

/// Aufgelegt: Nur diese Person geht. Ist danach niemand mehr da, ist der
/// Anruf vorbei – eine Konferenz schon, wenn nur noch eine Person übrig ist und
/// es bei niemandem mehr klingelt ([`abschliessen_wenn_leer`]).
pub async fn verlassen(state: &AppState, anruf_id: Uuid, ich: Uuid) -> AppResult<()> {
    let anruf = zeile(state, anruf_id).await?;
    if beteiligt(&state.pool, &anruf, ich).await?.is_none() {
        // Ein Gast, der schon gegangen ist, legt ein zweites Mal auf.
        let war_dabei: bool = sqlx::query_scalar(
            "select exists (select 1 from gruppenanruf_teilnehmer
                             where anruf_id = $1 and user_id = $2)",
        )
        .bind(anruf_id)
        .bind(ich)
        .fetch_one(&state.pool)
        .await?;
        return if war_dabei {
            Ok(())
        } else {
            Err(AppError::not_found("Anruf nicht gefunden"))
        };
    }
    if anruf.beendet_at.is_some() {
        return Ok(());
    }
    sqlx::query(
        "with weg as (
            update gruppenanruf_teilnehmer set verlassen_at = now()
             where anruf_id = $1 and user_id = $2 and verlassen_at is null)
         update gruppenanruf_einladungen set status = 'gegangen'
          where anruf_id = $1 and user_id = $2 and gast and status = 'angenommen'",
    )
    .bind(anruf_id)
    .bind(ich)
    .execute(&state.pool)
    .await?;
    nach_weggang(state, &anruf).await
}

/// Jemand ist weg (aufgelegt, abgelehnt, nicht abgehoben): Ist der Anruf
/// damit vorbei? Sonst den neuen Stand melden.
pub(super) async fn nach_weggang(state: &AppState, anruf: &AnrufZeile) -> AppResult<()> {
    if !abschliessen_wenn_leer(state, anruf.id).await? {
        let anruf = zeile(state, anruf.id).await?;
        if anruf.beendet_at.is_none() {
            let dto = dto(state, &anruf).await?;
            melden(state, &anruf, Some(&dto)).await;
        }
    }
    Ok(())
}

/// Für alle beenden – Admins des Chats und wer den Anruf begonnen hat.
pub async fn beenden(state: &AppState, anruf_id: Uuid, ich: Uuid) -> AppResult<()> {
    let anruf = fuer_mitglied(state, anruf_id, ich).await?;
    if anruf.konferenz {
        return Err(AppError::forbidden(
            "Eine Konferenz endet von selbst, wenn die anderen aufgelegt haben.",
        ));
    }
    if anruf.gestartet_von != Some(ich) {
        crate::services::conversations::assert_can_moderate(
            &state.pool,
            anruf.conversation_id,
            ich,
        )
        .await?;
    }
    abschliessen(state, anruf_id).await?;
    raum_schliessen(state, &anruf).await;
    Ok(())
}

async fn raum_schliessen(state: &AppState, anruf: &AnrufZeile) {
    if let Some(lk) = state.config.livekit.as_ref() {
        let raum = anruf.raum_name();
        let _ = livekit_aufruf(lk, &raum, "DeleteRoom", json!({ "room": raum })).await;
    }
}

/// „12:03“ bzw. „1:02:03“.
pub fn dauer_text(sekunden: i64) -> String {
    crate::services::anrufe::dauer_text(sekunden)
}

fn art(konferenz: bool, video: bool) -> &'static str {
    match (konferenz, video) {
        (true, true) => "Video-Konferenz",
        (true, false) => "Konferenz",
        (false, true) => "Gruppen-Videoanruf",
        (false, false) => "Gruppenanruf",
    }
}

/// Die Zeile im Chat, wenn der Anruf vorbei ist.
pub fn endtext(art: &str, dauer_s: i64, teilnehmer: usize) -> String {
    if teilnehmer <= 1 {
        format!("{art} – niemand ist beigetreten")
    } else {
        format!("{art}, {} · {teilnehmer} Teilnehmer", dauer_text(dauer_s))
    }
}

/**
 * Den Anruf abschliessen – genau einmal (bedingtes Update). Karte im Chat
 * auf „vorbei“ mit Dauer und Teilnehmern, Meldung an alle.
 */
pub async fn abschliessen(state: &AppState, anruf_id: Uuid) -> AppResult<bool> {
    let mut tx = state.pool.begin().await?;
    let Some(ende) = abschliessen_in(&mut tx, anruf_id).await? else {
        return Ok(false);
    };
    tx.commit().await?;
    ende_melden(state, ende).await;
    Ok(true)
}

/**
 * Abschliessen, wenn niemand mehr da ist.
 *
 * Ein Gruppenanruf endet mit der letzten Person. Eine Konferenz (aus einem
 * Anruf zu zweit) endet, sobald weniger als zwei übrig sind und es bei
 * niemandem mehr klingelt – allein telefoniert man nicht.
 *
 * Die Zeile ist dabei gesperrt, wie beim Beitreten: Wer im selben Augenblick
 * hereinkommt, wird mitgezählt oder erfährt, dass der Anruf vorbei ist.
 */
pub async fn abschliessen_wenn_leer(state: &AppState, anruf_id: Uuid) -> AppResult<bool> {
    let mut tx = state.pool.begin().await?;
    let Some(konferenz) = sqlx::query_scalar::<_, bool>(
        "select konferenz from gruppenanrufe where id = $1 and beendet_at is null for update",
    )
    .bind(anruf_id)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(false);
    };
    let (da, klingelt, war_wer): (i64, bool, bool) = sqlx::query_as(
        "select (select count(*) from gruppenanruf_teilnehmer
                  where anruf_id = $1 and verlassen_at is null and not entfernt
                    and zuletzt_da > now() - make_interval(secs => $2)),
                exists (select 1 from gruppenanruf_einladungen
                         where anruf_id = $1 and status = 'klingelt' and klingelt_bis > now()),
                exists (select 1 from gruppenanruf_teilnehmer where anruf_id = $1)",
    )
    .bind(anruf_id)
    .bind(WEG_NACH.as_secs_f64())
    .fetch_one(&mut *tx)
    .await?;
    let vorbei = if konferenz {
        // Sind alle wieder weg, klingelt es niemanden in ein leeres Gespräch.
        da < 2 && (!klingelt || (da == 0 && war_wer))
    } else {
        da == 0
    };
    if !vorbei {
        return Ok(false);
    }
    let Some(ende) = abschliessen_in(&mut tx, anruf_id).await? else {
        return Ok(false);
    };
    tx.commit().await?;
    ende_melden(state, ende).await;
    Ok(true)
}

/// Was nach dem Abschliessen zu melden ist.
struct Ende {
    anruf: AnrufZeile,
    teilnehmer: Vec<Uuid>,
    /// Bei wem es bis eben klingelte: (Person, dazugeholt?).
    verpasst: Vec<(Uuid, bool)>,
    mit_gaesten: bool,
}

async fn abschliessen_in(tx: &mut sqlx::PgConnection, anruf_id: Uuid) -> AppResult<Option<Ende>> {
    let Some(anruf) = sqlx::query_as::<_, AnrufZeile>(
        "update gruppenanrufe set beendet_at = now()
          where id = $1 and beendet_at is null returning *",
    )
    .bind(anruf_id)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(None);
    };
    let verpasst: Vec<(Uuid, bool)> = sqlx::query_as(
        "update gruppenanruf_einladungen set status = 'verpasst'
          where anruf_id = $1 and status = 'klingelt' returning user_id, persoenlich",
    )
    .bind(anruf_id)
    .fetch_all(&mut *tx)
    .await?;
    let gaeste = gaeste(&mut *tx, anruf_id).await?;
    sqlx::query(
        "update gruppenanruf_teilnehmer set verlassen_at = coalesce(verlassen_at, now())
          where anruf_id = $1",
    )
    .bind(anruf_id)
    .execute(&mut *tx)
    .await?;
    let teilnehmer: Vec<Uuid> = sqlx::query_scalar(
        "select user_id from gruppenanruf_teilnehmer where anruf_id = $1 order by beigetreten_at",
    )
    .bind(anruf_id)
    .fetch_all(&mut *tx)
    .await?;
    let dauer = anruf
        .beendet_at
        .map(|ende| (ende - anruf.begonnen_at).num_seconds().max(0))
        .unwrap_or(0);
    if let Some(nachricht) = anruf.nachricht_id {
        sqlx::query(
            "update messages set body = $2, metadata = jsonb_set(metadata, '{gruppenanruf}', $3)
              where id = $1 and deleted_at is null",
        )
        .bind(nachricht)
        .bind(endtext(
            art(anruf.konferenz, anruf.video),
            dauer,
            teilnehmer.len(),
        ))
        .bind(karte(&anruf, "beendet", Some(dauer), &teilnehmer, &gaeste))
        .execute(&mut *tx)
        .await?;
    }
    // Die verpackten Schlüssel braucht niemand mehr.
    sqlx::query("delete from gruppenanruf_schluessel where anruf_id = $1")
        .bind(anruf_id)
        .execute(&mut *tx)
        .await?;
    Ok(Some(Ende {
        mit_gaesten: gaeste.as_array().is_some_and(|liste| !liste.is_empty()),
        anruf,
        teilnehmer,
        verpasst,
    }))
}

/// Nach dem Commit: alle erfahren, dass der Anruf vorbei ist.
async fn ende_melden(state: &AppState, ende: Ende) {
    let Ende {
        anruf,
        teilnehmer,
        verpasst,
        mit_gaesten,
    } = ende;
    melden(state, &anruf, None).await;
    let betrachter: Option<Uuid> = sqlx::query_scalar(
        "select user_id from conversation_members where conversation_id = $1 limit 1",
    )
    .bind(anruf.conversation_id)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();
    if let Some(betrachter) = betrachter {
        if let Err(fehler) = republish_message(state, anruf.nachricht_id, betrachter).await {
            tracing::warn!(%fehler, "Gruppenanruf: Endkarte melden gescheitert");
        }
    }
    super::konferenz::verpasst_melden(state, &anruf, &verpasst).await;
    if !anruf.konferenz {
        let persoenlich = verpasst.iter().filter(|(_, p)| *p).map(|(id, _)| *id);
        let ausser: Vec<Uuid> = teilnehmer.into_iter().chain(persoenlich).collect();
        ende_push(state, &anruf, &ausser).await;
    }
    // Wer noch im Raum steht (die letzte Person einer Konferenz, ein Gast mit
    // gültigem Zugang), soll dort nicht bleiben können.
    if anruf.konferenz || mit_gaesten {
        raum_schliessen(state, &anruf).await;
    }
}

/// Liegengebliebene Anrufe abschliessen: niemand mehr da (alle Geräte weg,
/// ohne Auflegen) oder über `HOECHSTENS`. Sicher bei mehreren Instanzen.
pub async fn abraeumen(state: &AppState) {
    let faellig: Vec<Uuid> = match sqlx::query_scalar(
        "select g.id from gruppenanrufe g
          where g.beendet_at is null
            and (g.begonnen_at < now() - make_interval(secs => $3)
                 or (g.begonnen_at < now() - make_interval(secs => $1)
                     and (select count(*) from gruppenanruf_teilnehmer t
                           where t.anruf_id = g.id and t.verlassen_at is null and not t.entfernt
                             and t.zuletzt_da > now() - make_interval(secs => $2))
                         < case when g.konferenz then 2 else 1 end
                     and not (g.konferenz and exists (
                       select 1 from gruppenanruf_einladungen e
                        where e.anruf_id = g.id and e.status = 'klingelt'
                          and e.klingelt_bis > now()))))
          limit 100",
    )
    .bind(START_GNADE.as_secs_f64())
    .bind(WEG_NACH.as_secs_f64())
    .bind(HOECHSTENS.as_secs_f64())
    .fetch_all(&state.pool)
    .await
    {
        Ok(liste) => liste,
        Err(fehler) => {
            tracing::warn!(%fehler, "Gruppenanrufe aufräumen gescheitert");
            return;
        }
    };
    for id in faellig {
        if let Err(fehler) = abschliessen(state, id).await {
            tracing::warn!(%fehler, anruf = %id, "Gruppenanruf konnte nicht abgeschlossen werden");
        }
    }
}

/// Den Aufräumdienst starten (alle 15 Sekunden).
pub fn starten(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut takt = tokio::time::interval(PULS);
        takt.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            takt.tick().await;
            // Instanz angehalten oder gelöscht (`instanzen::Instanzen::anhalten`).
            if state.pool.is_closed() {
                break;
            }
            // Zuerst das Klingeln: Lief der Anrufer auf einem API-Prozess, der
            // inzwischen neu gestartet ist, klingelt es von hier aus weiter.
            super::konferenz::klingeln_wiederholen(&state, None).await;
            super::konferenz::klingeln_ablaufen(&state, None).await;
            abraeumen(&state).await;
            abgleichen(&state).await;
        }
    })
}

/* ---------- Moderation ------------------------------------------------------ */

fn rang(rolle: &str) -> u8 {
    match rolle {
        "owner" => 2,
        "admin" => 1,
        _ => 0,
    }
}

/// Darf `ich` an `ziel` moderieren? Nur Admins, und nur gegenüber
/// niedrigerem Rang (Besitzer über allen).
async fn moderation(state: &AppState, anruf: &AnrufZeile, ich: Uuid, ziel: Uuid) -> AppResult<()> {
    if ich == ziel {
        return Err(AppError::bad_request("Das geht nur bei anderen."));
    }
    if anruf.konferenz {
        return Err(AppError::forbidden(
            "In einer Konferenz gibt es keine Admins – jeder legt für sich auf.",
        ));
    }
    let meine = crate::services::conversations::assert_can_moderate(
        &state.pool,
        anruf.conversation_id,
        ich,
    )
    .await?;
    let seine =
        crate::services::conversations::get_membership(&state.pool, anruf.conversation_id, ziel)
            .await?
            .map(|m| m.role)
            .unwrap_or_else(|| "member".to_string());
    if rang(&meine.role) <= rang(&seine) {
        return Err(AppError::forbidden(
            "Andere Admins kann nur der Besitzer der Gruppe stummschalten oder entfernen.",
        ));
    }
    Ok(())
}

/// Ein Mikrofon (oder eine Kamera) einer anderen Person stummschalten.
/// Wieder einschalten kann nur sie selbst.
pub async fn stummschalten(
    state: &AppState,
    anruf_id: Uuid,
    ich: Uuid,
    ziel: Uuid,
    track_sid: &str,
) -> AppResult<()> {
    let anruf = fuer_mitglied(state, anruf_id, ich).await?;
    moderation(state, &anruf, ich, ziel).await?;
    if track_sid.is_empty() || track_sid.len() > 64 {
        return Err(AppError::bad_request("Unbekannte Spur"));
    }
    let Some(lk) = state.config.livekit.as_ref() else {
        return Err(AppError::nicht_verfuegbar(NICHT_EINGERICHTET));
    };
    let raum = anruf.raum_name();
    livekit_aufruf(
        lk,
        &raum,
        "MutePublishedTrack",
        json!({ "room": raum, "identity": ziel.to_string(), "track_sid": track_sid, "muted": true }),
    )
    .await?;
    Ok(())
}

/// Jemanden aus dem Anruf entfernen. Er kommt in DIESEN Anruf nicht wieder.
pub async fn entfernen(state: &AppState, anruf_id: Uuid, ich: Uuid, ziel: Uuid) -> AppResult<()> {
    let anruf = fuer_mitglied(state, anruf_id, ich).await?;
    moderation(state, &anruf, ich, ziel).await?;
    if anruf.beendet_at.is_some() {
        return Err(AppError::gone("Der Anruf ist vorbei."));
    }
    sqlx::query(
        "insert into gruppenanruf_teilnehmer (anruf_id, user_id, verlassen_at, entfernt)
         values ($1, $2, now(), true)
         on conflict (anruf_id, user_id)
         do update set entfernt = true, verlassen_at = coalesce(gruppenanruf_teilnehmer.verlassen_at, now())",
    )
    .bind(anruf_id)
    .bind(ziel)
    .execute(&state.pool)
    .await?;
    sqlx::query(
        "update gruppenanruf_einladungen set status = 'gegangen' where anruf_id = $1 and user_id = $2",
    )
    .bind(anruf_id)
    .bind(ziel)
    .execute(&state.pool)
    .await?;
    if let Some(lk) = state.config.livekit.as_ref() {
        let raum = anruf.raum_name();
        livekit_aufruf(
            lk,
            &raum,
            "RemoveParticipant",
            json!({ "room": raum, "identity": ziel.to_string() }),
        )
        .await?;
    }
    let dto = dto(state, &anruf).await?;
    melden(state, &anruf, Some(&dto)).await;
    Ok(())
}

/* ---------- Mitteilungen ---------------------------------------------------- */

/// Wer eine Mitteilung bekommt: Mitglieder ausser dem Anrufer, mit Push an,
/// den Chat nicht stummgeschaltet und nicht auf „Aus“/„Nur Erwähnungen“. Wer
/// abgelehnt hat, hat den Anruf nicht verpasst.
async fn push_ziele(state: &AppState, anruf: &AnrufZeile, ausser: &[Uuid]) -> Vec<Uuid> {
    sqlx::query_scalar(
        "select cm.user_id from conversation_members cm
           join users u on u.id = cm.user_id
          where cm.conversation_id = $1 and not (cm.user_id = any($2))
            and (cm.muted_until is null or cm.muted_until <= now())
            and cm.notify_level not in ('aus', 'erwaehnungen')
            and (u.settings->'notifications'->>'push') is distinct from 'false'
            and not exists (select 1 from gruppenanruf_einladungen e
                             where e.anruf_id = $3 and e.user_id = cm.user_id
                               and e.status in ('abgelehnt', 'gegangen'))",
    )
    .bind(anruf.conversation_id)
    .bind(ausser)
    .bind(anruf.id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default()
}

/// Die „läuft“-Mitteilung ersetzen (gleicher `tag`) – bei allen, die nicht
/// dabei waren: „Verpasster Gruppenanruf“.
async fn ende_push(state: &AppState, anruf: &AnrufZeile, teilnehmer: &[Uuid]) {
    if !state.push.enabled() {
        return;
    }
    let ziele = push_ziele(state, anruf, teilnehmer).await;
    if ziele.is_empty() {
        return;
    }
    let titel: Option<String> = sqlx::query_scalar("select title from conversations where id = $1")
        .bind(anruf.conversation_id)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
        .flatten();
    let payload = PushPayload {
        title: "Verpasster Gruppenanruf".to_string(),
        body: titel.unwrap_or_else(|| "Gruppe".to_string()),
        tag: Some(format!("gruppenanruf:{}", anruf.id)),
        url: format!("/chats/{}", anruf.conversation_id),
        conversation_id: Some(anruf.conversation_id),
        message_id: anruf.nachricht_id,
        kind: "gruppenanruf-ende".to_string(),
    };
    state
        .push
        .im_hintergrund(state.pool.clone(), vec![(ziele, payload)]);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lk() -> LivekitConfig {
        LivekitConfig {
            url: "wss://example.org/livekit".into(),
            api_url: "http://livekit:7880".into(),
            api_key: "APIschluessel".into(),
            api_secret: "geheimnis-geheimnis-geheimnis-geheimnis".into(),
        }
    }

    #[test]
    fn token_traegt_raum_identitaet_und_rechte() {
        let ich = Uuid::from_u128(7);
        let token = zugangs_token(&lk(), "chat-x", ich, "Anna", 1_000_000);
        let teile: Vec<&str> = token.split('.').collect();
        assert_eq!(teile.len(), 3);
        let claims: Value = serde_json::from_slice(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(teile[1])
                .unwrap(),
        )
        .unwrap();
        assert_eq!(claims["iss"], "APIschluessel");
        assert_eq!(claims["sub"], ich.to_string());
        assert_eq!(claims["name"], "Anna");
        assert_eq!(claims["video"]["room"], "chat-x");
        assert_eq!(claims["video"]["roomJoin"], true);
        assert_eq!(claims["video"].get("roomAdmin"), None);
        assert_eq!(claims["exp"], 1_000_000 + TOKEN_GUELTIG.as_secs() as i64);
        // Unterschrift nachrechnen.
        let mut mac = Hmac::<sha2::Sha256>::new_from_slice(lk().api_secret.as_bytes()).unwrap();
        mac.update(format!("{}.{}", teile[0], teile[1]).as_bytes());
        assert_eq!(b64(&mac.finalize().into_bytes()), teile[2]);
    }

    #[test]
    fn endtext_mit_dauer_und_teilnehmern() {
        assert_eq!(
            endtext(art(false, true), 723, 4),
            "Gruppen-Videoanruf, 12:03 · 4 Teilnehmer"
        );
        assert_eq!(
            endtext(art(false, false), 30, 1),
            "Gruppenanruf – niemand ist beigetreten"
        );
    }

    #[test]
    fn unvollstaendige_einrichtung_heisst_keine_gruppenanrufe() {
        let s = |w: &str| Some(w.to_string());
        assert!(LivekitConfig::aus(s("wss://a/livekit"), None, s("k"), None).is_none());
        assert!(LivekitConfig::aus(None, None, s("k"), s("g")).is_none());
        assert!(LivekitConfig::aus(s("wss://a/livekit"), None, s(" "), s("g")).is_none());
        let voll = LivekitConfig::aus(s("wss://a/livekit/"), None, s("k"), s("g")).unwrap();
        assert_eq!(voll.url, "wss://a/livekit");
        assert_eq!(voll.api_url, "https://a/livekit");
    }
}
