//! Bots: „Wenn – dann“-Regeln, die im Chat Nachrichten schicken, Umfragen
//! anlegen, filtern und zählen – ohne beliebigen Code.
//!
//! # Ablauf
//!
//! * **Ereignisse** kommen aus drei Quellen: nach dem Commit einer Nachricht
//!   (`messages::ausliefern` → [`nach_nachricht_starten`]: Befehle, Muster,
//!   Spam, Beitritt/Austritt, offene Gesprächsschritte), aus dem Dienst
//!   ([`dienst::durchgang`]: Zeitpläne, Monatsende, Geburtstage, und durch
//!   Nachsehen gefundene Ereignisse wie „Termin angelegt“ oder „Umfrage
//!   beendet“) und vom Webhook (`modules::bots`).
//! * **Eine Regel, eine Transaktion.** Was die Regel schreibt (Nachrichten,
//!   Umfrage samt Karte, Variablen, Listen, Protokoll) und was sie
//!   beansprucht (Zeitplan vorrücken, „schon angesagt“), steht zusammen in
//!   einer Transaktion; gemeldet wird nach dem Commit. Scheitert etwas, rollt
//!   alles zurück – und eine zweite, kleine Transaktion bucht nur den Fehler
//!   und rückt trotzdem vor, damit eine kaputte Regel nicht alle zwanzig
//!   Sekunden erneut feuert.
//! * **Wortfilter** laufen nicht hier, sondern VOR dem Speichern in
//!   `messages::nachricht_anlegen` – in derselben Transaktion wie die
//!   Nachricht ([`wortfilter_anwenden`]).
//!
//! # Schutz
//!
//! * Bot-Nachrichten lösen keine Nachrichten-Auslöser aus (keine Kaskaden):
//!   Der Haken in `ausliefern` greift nur bei menschlichen Absendern.
//! * Höchstens [`SCHRITTE_MAX`] Schritte und [`NACHRICHTEN_JE_LAUF`]
//!   Nachrichten je Lauf, [`BREMSE_JE_MINUTE`] Nachrichten je Bot und Minute,
//!   [`LAUFZEIT`] je Lauf; nach [`FEHLER_MAX`] Fehlern in Folge schaltet sich
//!   der Bot ab.
//! * Aufrufe nach aussen nur an Hosts aus `BOT_HTTP_FREIGABE`, durch denselben
//!   SSRF-Schutz wie die Link-Vorschau.
//! * Ein Bot schreibt nur, solange sein Ersteller im Chat schreiben dürfte
//!   (Mitglied, „Nur Admins senden“, Sperre im Einzelchat).

pub mod dienst;
pub mod fluss;
pub mod regeln;
pub mod text;

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use chrono::{DateTime, NaiveDateTime, Utc};
use rand::Rng;
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::dto::MessageDto;
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::state::AppState;

use self::regeln::{
    Aktion, AktionArt, Ausloeser, Bedingung, Bereich, BotRegeln, FilterAktion, JedenQuelle, Kante,
    ListeTun, MailAn, Quelle, Regel, Teilablauf, ZaehlerVergleich,
};
use super::messages::{ausliefern, nachricht_anlegen, Angelegt, NewMessage};

pub const SCHRITTE_MAX: usize = 30;
/// Kästchen-Ausführungen je Lauf mit Verbindungen – Schleifen und
/// Teilabläufe zählen jedes Kästchen jedes Durchgangs.
pub const OPERATIONEN_MAX: usize = 5000;
/// Aufrufe nach aussen, Termine, Erinnerungen und Mails je Lauf (auch in
/// Schleifen – kein Massenversand über „Für jeden“).
pub const TEURE_JE_LAUF: usize = 10;
/// So viele Schritte stehen höchstens im Protokoll eines Laufs.
pub const PROTOKOLL_SCHRITTE: usize = 60;
pub const NACHRICHTEN_JE_LAUF: usize = 5;
pub const BREMSE_JE_MINUTE: i64 = 20;
pub const FEHLER_MAX: i32 = 5;
pub const LAUFZEIT: Duration = Duration::from_secs(15);
pub const PROTOKOLL_MAX: i64 = 50;
pub const WERTE_MAX: i64 = 500;
/// „E-Mail senden“: höchstens so viele Bot-Mails je Bot und Tag …
pub const MAILS_JE_BOT_TAG: i64 = 10;
/// … und je Empfänger und Tag (über alle Bots), zusätzlich zur Mail-Bremse.
pub const MAILS_JE_EMPFAENGER_TAG: i64 = 3;

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct BotRow {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub created_by: Option<Uuid>,
    pub name: String,
    pub vorlage: Option<String>,
    pub regeln: Value,
    pub arten: Vec<String>,
    pub aktiv: bool,
    pub pausiert_grund: Option<String>,
    pub fehler_in_folge: i32,
    pub webhook_geheimnis: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl BotRow {
    pub fn regelwerk(&self) -> BotRegeln {
        serde_json::from_value(self.regeln.clone()).unwrap_or_default()
    }

    /// Der Hinweis an jeder Nachricht dieses Bots (`metadata.bot`).
    pub fn kennzeichen(&self) -> Value {
        json!({ "id": self.id, "name": self.name })
    }
}

/// Was einen Lauf ausgelöst hat – samt allem, was Platzhalter brauchen.
#[derive(Debug, Clone, Default)]
pub struct Ereignis {
    pub art: String,
    pub chat: Uuid,
    pub person: Option<Uuid>,
    pub nachricht_id: Option<Uuid>,
    pub text: Option<String>,
    pub args: Vec<String>,
    pub daten: HashMap<String, String>,
    pub webhook: Option<Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Modus {
    Echt,
    /// Probelauf: nichts wird gesendet, alles zurückgerollt.
    Test,
}

/// Was vor den Aktionen in derselben Transaktion beansprucht wird.
#[derive(Debug, Clone)]
pub enum Vorab {
    Nichts,
    /// „Schon angesagt“ – ein zweiter Lauf mit demselben Schlüssel tut nichts.
    Erledigt(String),
    /// Den Zeitplan von `alt` auf `neu` rücken (oder die Zeile löschen).
    Zeitplan {
        alt: DateTime<Utc>,
        neu: Option<DateTime<Utc>>,
    },
    /// Einen offenen Gesprächsschritt verbrauchen.
    Warten {
        person: Uuid,
    },
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ergebnis {
    pub ausgefuehrt: bool,
    pub schritte: Vec<String>,
    /// Kennungen der durchlaufenen Knoten (für die Hervorhebung im
    /// Knoten-Editor nach dem Probelauf).
    pub pfad: Vec<String>,
    pub nachrichten: Vec<String>,
    pub fehler: Option<String>,
}

/* ---------- Laden ---------------------------------------------------------- */

pub async fn bots_mit_art(
    conn: &mut PgConnection,
    chat: Uuid,
    arten: &[&str],
) -> AppResult<Vec<BotRow>> {
    let arten: Vec<String> = arten.iter().map(|a| a.to_string()).collect();
    Ok(sqlx::query_as::<_, BotRow>(
        "select * from bots where conversation_id = $1 and aktiv and arten && $2 order by created_at",
    )
    .bind(chat)
    .bind(&arten)
    .fetch_all(conn)
    .await?)
}

pub async fn bot_laden(pool: impl sqlx::PgExecutor<'_>, id: Uuid) -> AppResult<BotRow> {
    sqlx::query_as::<_, BotRow>("select * from bots where id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("Bot nicht gefunden"))
}

/// Die lokale Zeit in einer Zeitzone – von Postgres umgerechnet (es gibt
/// keine Zeitzonen-Bibliothek im Projekt, Postgres kennt alle).
pub async fn zeit_lokal(conn: &mut PgConnection, zone: &str) -> AppResult<NaiveDateTime> {
    Ok(
        sqlx::query_scalar::<_, NaiveDateTime>("select (now() at time zone $1)::timestamp")
            .bind(zone)
            .fetch_one(conn)
            .await?,
    )
}

/// Eine lokale Zeit in UTC.
pub async fn nach_utc(
    conn: &mut PgConnection,
    lokal: NaiveDateTime,
    zone: &str,
) -> AppResult<DateTime<Utc>> {
    Ok(
        sqlx::query_scalar::<_, DateTime<Utc>>("select ($1::timestamp at time zone $2)")
            .bind(lokal)
            .bind(zone)
            .fetch_one(conn)
            .await?,
    )
}

/// Den Zeitplan eines Bots neu aufsetzen (beim Anlegen und Ändern).
pub async fn zeitplan_setzen(conn: &mut PgConnection, bot: &BotRow) -> AppResult<()> {
    sqlx::query("delete from bot_zeitplan where bot_id = $1")
        .bind(bot.id)
        .execute(&mut *conn)
        .await?;
    if !bot.aktiv {
        return Ok(());
    }
    for regel in bot.regelwerk().regeln {
        if !regel.aktiv {
            continue;
        }
        let Some(ausloeser) = regel.zeit_ausloeser() else {
            continue;
        };
        let zone = text::zeitzone_von(ausloeser).to_string();
        let jetzt = zeit_lokal(conn, &zone).await?;
        if let Some(lokal) = text::naechster_lokal(ausloeser, jetzt) {
            let utc = nach_utc(conn, lokal, &zone).await?;
            sqlx::query(
                "insert into bot_zeitplan (bot_id, regel_id, naechster) values ($1, $2, $3)",
            )
            .bind(bot.id)
            .bind(&regel.id)
            .bind(utc)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

/* ---------- Wortfilter vor dem Speichern ----------------------------------- */

/// Wendet die Wortfilter aller Bots des Chats auf einen Text an – in der
/// Transaktion der Nachricht.
///
/// * `blockieren` → Fehler, die Nachricht entsteht nicht.
/// * `ausblenden` → der Text wird durch einen Hinweis ersetzt.
/// * `markieren` → bleibt, `metadata.botFilter.art = "markiert"`.
/// * `ersetzen` → umgeschrieben, `metadata.botFilter.art = "ersetzt"`
///   („bearbeitet durch Bot-Filter“ an der Blase).
///
/// Das Protokoll des Bots bekommt einen Eintrag in derselben Transaktion:
/// Rollt die Nachricht zurück, verschwindet auch er.
pub async fn wortfilter_anwenden(
    conn: &mut PgConnection,
    chat: Uuid,
    body: Option<String>,
    metadata: &mut Value,
) -> AppResult<Option<String>> {
    let Some(text_ein) = body else {
        return Ok(None);
    };
    let bots = bots_mit_art(conn, chat, &["wortfilter"]).await?;
    let mut text_aus = text_ein;
    for bot in bots {
        let werk = bot.regelwerk();
        let g = text::filtern(&text_aus, &werk.wortfilter, werk.schimpfwoerter.as_ref());
        let Some(aktion) = g.aktion else { continue };
        let art = match aktion {
            FilterAktion::Blockieren => {
                return Err(AppError::bad_request(format!(
                    "Diese Nachricht enthält einen gesperrten Ausdruck (Bot „{}“).",
                    bot.name
                )));
            }
            FilterAktion::Ausblenden => {
                text_aus = format!("🚫 Vom Bot-Filter „{}“ ausgeblendet.", bot.name);
                "ausgeblendet"
            }
            FilterAktion::Markieren => {
                text_aus = g.text;
                "markiert"
            }
            FilterAktion::Ersetzen => {
                text_aus = g.text;
                "ersetzt"
            }
        };
        if let Some(felder) = metadata.as_object_mut() {
            felder.insert(
                "botFilter".into(),
                json!({ "id": bot.id, "name": bot.name, "art": art }),
            );
        }
        protokoll(
            conn,
            bot.id,
            None,
            "wortfilter",
            "ok",
            Some(&format!("Wortfilter: {art} ({})", g.treffer.join(", "))),
        )
        .await?;
        if aktion == FilterAktion::Ausblenden {
            break;
        }
    }
    Ok(Some(text_aus))
}

async fn protokoll(
    conn: &mut PgConnection,
    bot: Uuid,
    regel: Option<&str>,
    ausloeser: &str,
    ergebnis: &str,
    meldung: Option<&str>,
) -> AppResult<()> {
    let meldung = meldung.map(|m| m.chars().take(500).collect::<String>());
    sqlx::query(
        "insert into bot_laeufe (id, bot_id, regel_id, ausloeser, ergebnis, meldung)
         values ($1, $2, $3, $4, $5, $6)",
    )
    .bind(Uuid::now_v7())
    .bind(bot)
    .bind(regel)
    .bind(ausloeser)
    .bind(ergebnis)
    .bind(meldung)
    .execute(&mut *conn)
    .await?;
    // Nur die letzten Einträge behalten.
    sqlx::query(
        "delete from bot_laeufe where bot_id = $1 and id not in (
           select id from bot_laeufe where bot_id = $1 order by created_at desc, id desc limit $2)",
    )
    .bind(bot)
    .bind(PROTOKOLL_MAX)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/* ---------- Ereignisse aus Nachrichten ------------------------------------ */

type Kasten = Pin<Box<dyn Future<Output = ()> + Send + 'static>>;

/// Der Haken in `ausliefern`: im Hintergrund, damit das Senden nicht auf
/// Bots wartet.
///
/// Der Rückgabetyp ist ein ausdrücklicher Kasten: `ausliefern` ruft das hier,
/// und die Bots rufen `ausliefern` – ohne den benannten Typ müsste der
/// Compiler beide Zukünfte ineinander verschachteln.
pub fn nach_nachricht_starten(state: &AppState, message: &MessageDto) {
    // Keine Kaskaden: Nur Menschen lösen aus.
    if message.sender_id.is_none() || message.metadata.get("bot").is_some() {
        return;
    }
    let lauf: Kasten = Box::pin(nach_nachricht(state.clone(), message.clone()));
    tokio::spawn(lauf);
}

fn mitglieder_ereignis(message: &MessageDto) -> Option<(&'static str, Vec<Uuid>)> {
    let system = message.metadata.get("system")?;
    let art = system.get("kind")?.as_str()?;
    let ziele: Vec<Uuid> = system
        .get("targetIds")
        .and_then(Value::as_array)
        .map(|l| {
            l.iter()
                .filter_map(|v| v.as_str().and_then(|s| Uuid::parse_str(s).ok()))
                .collect()
        })
        .unwrap_or_default();
    match art {
        "members.added" | "member.approved" => Some(("mitglied_neu", ziele)),
        "member.joined" => Some(("mitglied_neu", message.sender_id.into_iter().collect())),
        "member.left" | "member.removed" => Some(("mitglied_weg", ziele)),
        _ => None,
    }
}

async fn nach_nachricht(state: AppState, message: MessageDto) {
    if let Err(fehler) = nach_nachricht_innen(&state, &message).await {
        tracing::warn!(%fehler, message_id = %message.id, "Bots: Ereignis gescheitert");
    }
}

async fn nach_nachricht_innen(state: &AppState, message: &MessageDto) -> AppResult<()> {
    let chat = message.conversation_id;
    // Keine Verbindung über die Läufe hinweg halten: Jeder `starten` braucht
    // selbst eine (bis zu 15 s). Eine hier festgehaltene hiesse unter Last
    // zwei je Nachricht – und ein ausgeschöpfter Pool, in dem alle warten.

    if message.r#type == "system" {
        let Some((art, personen)) = mitglieder_ereignis(message) else {
            return Ok(());
        };
        let bots = bots_mit_art(&mut *state.pool.acquire().await?, chat, &[art]).await?;
        for bot in bots {
            for person in &personen {
                let ereignis = Ereignis {
                    art: art.into(),
                    chat,
                    person: Some(*person),
                    ..Default::default()
                };
                for regel in passende_regeln(&bot, &ereignis) {
                    starten(
                        state,
                        &bot,
                        &regel,
                        &ereignis,
                        Modus::Echt,
                        None,
                        Vorab::Nichts,
                    )
                    .await;
                }
            }
        }
        return Ok(());
    }

    if message.r#type != "text" {
        return Ok(());
    }
    // Verschlüsselter Chat: Der Bot liest mit seinem eigenen Schlüssel.
    let body = match (message.body.clone(), message.metadata.get("e2e")) {
        (None, Some(e2e)) => crate::services::verschluesselung::bots::entschluesseln(
            &mut *state.pool.acquire().await?,
            chat,
            message.sender_id,
            e2e,
        )
        .await
        .and_then(|v| v.get("body").and_then(Value::as_str).map(str::to_string)),
        (body, _) => body,
    };
    let (Some(person), Some(body)) = (message.sender_id, body) else {
        return Ok(());
    };

    // Zuerst: offene Gesprächsschritte dieser Person – die Antwort gehört
    // dem Fragebogen, nicht den übrigen Auslösern.
    let wartend: Vec<(Uuid, String, String, String)> = sqlx::query_as(
        "select w.bot_id, w.regel_id, w.knoten_id, w.variable from bot_warten w
           join bots b on b.id = w.bot_id and b.aktiv
          where w.conversation_id = $1 and w.user_id = $2 and w.bis > now()",
    )
    .bind(chat)
    .bind(person)
    .fetch_all(&state.pool)
    .await?;
    let mut beantwortet: Vec<Uuid> = Vec::new();
    for (bot_id, regel_id, knoten, variable) in wartend {
        let Ok(bot) = bot_laden(&state.pool, bot_id).await else {
            continue;
        };
        let Some(regel) = bot
            .regelwerk()
            .regeln
            .into_iter()
            .find(|r| r.id == regel_id)
        else {
            continue;
        };
        let mut ereignis = Ereignis {
            art: "antwort".into(),
            chat,
            person: Some(person),
            nachricht_id: Some(message.id),
            text: Some(body.clone()),
            ..Default::default()
        };
        ereignis
            .daten
            .insert(format!("antwort:{variable}"), body.clone());
        strang_merken(message, &mut ereignis);
        // WARUM immer `Some`: War das Warten der letzte Knoten, ist `knoten`
        // leer – dann ist nach dem Merken der Antwort Schluss. `None` hiesse
        // „von vorn“ und stellte dieselbe Frage erneut.
        let start = Some(knoten);
        starten(
            state,
            &bot,
            &regel,
            &ereignis,
            Modus::Echt,
            start,
            Vorab::Warten { person },
        )
        .await;
        beantwortet.push(bot_id);
    }

    let bots = bots_mit_art(
        &mut *state.pool.acquire().await?,
        chat,
        &["befehl", "nachricht", "spam"],
    )
    .await?;
    let befehl = body.trim().strip_prefix('/').map(|rest| {
        let mut teile = rest.split_whitespace();
        let name = regeln::befehl_normal(teile.next().unwrap_or(""));
        (name, teile.map(String::from).collect::<Vec<_>>())
    });
    for bot in bots {
        if beantwortet.contains(&bot.id) {
            continue;
        }
        for regel in bot.regelwerk().regeln {
            if !regel.aktiv {
                continue;
            }
            // Mehrere Auslöser: Der erste, der passt, startet die Regel (einmal).
            for ausloeser in regel.alle_ausloeser() {
                let mut ereignis = Ereignis {
                    art: ausloeser.art().into(),
                    chat,
                    person: Some(person),
                    nachricht_id: Some(message.id),
                    text: Some(body.clone()),
                    ..Default::default()
                };
                strang_merken(message, &mut ereignis);
                let mut vorab = Vorab::Nichts;
                let passt = match ausloeser {
                    Ausloeser::Befehl { befehl: b } => match &befehl {
                        Some((name, args)) if *name == regeln::befehl_normal(b) => {
                            ereignis.args = args.clone();
                            true
                        }
                        _ => false,
                    },
                    Ausloeser::Nachricht {
                        muster,
                        modus,
                        gross_klein,
                    } => text::nachricht_passt(muster, *modus, *gross_klein, &body),
                    Ausloeser::Spam { anzahl, sekunden } => {
                        let zahl: i64 = sqlx::query_scalar(
                            "select count(*) from messages
                          where conversation_id = $1 and sender_id = $2
                            and created_at > now() - make_interval(secs => $3)",
                        )
                        .bind(chat)
                        .bind(person)
                        .bind(f64::from(*sekunden))
                        .fetch_one(&state.pool)
                        .await?;
                        if zahl >= i64::from(*anzahl) {
                            // Je Person und Zeitfenster nur einmal.
                            let fenster = Utc::now().timestamp() / i64::from((*sekunden).max(1));
                            vorab = Vorab::Erledigt(format!("spam:{person}:{fenster}"));
                            true
                        } else {
                            false
                        }
                    }
                    _ => false,
                };
                if passt {
                    starten(state, &bot, &regel, &ereignis, Modus::Echt, None, vorab).await;
                    break;
                }
            }
        }
    }
    Ok(())
}

/// Kam die Nachricht aus einem Antwortstrang, merkt sich das Ereignis dessen
/// Wurzel (`strang`, auch als Platzhalter `{strang}`). Was der Bot dann
/// sendet, geht in denselben Strang (`bot_senden_mit`) – nicht in den Verlauf.
fn strang_merken(message: &MessageDto, ereignis: &mut Ereignis) {
    if let Some(wurzel) = message.strang_id.filter(|_| message.nur_im_strang) {
        ereignis.daten.insert("strang".into(), wurzel.to_string());
    }
}

/// Die Wurzel, in deren Strang ein Lauf antwortet (siehe [`strang_merken`]).
fn strang_des_laufs(lauf: &Lauf<'_>) -> Option<crate::services::messages::strang::StrangZiel> {
    let wurzel = Uuid::parse_str(lauf.ereignis.daten.get("strang")?).ok()?;
    Some(crate::services::messages::strang::StrangZiel {
        wurzel,
        auch_im_chat: false,
    })
}

/// Die aktiven Regeln eines Bots, die auf diese Art hören.
pub fn passende_regeln(bot: &BotRow, ereignis: &Ereignis) -> Vec<Regel> {
    bot.regelwerk()
        .regeln
        .into_iter()
        .filter(|r| r.aktiv && r.hoert_auf(&ereignis.art))
        .collect()
}

/// Jemand hat einen Knopf unter einer Nachricht dieses Bots gedrückt:
/// Zuerst beantwortet das eine offene „Fragen und warten“ der Person, dann
/// starten die Regeln mit dem Auslöser „Knopf gedrückt“ (passende
/// Beschriftung oder leer = jeder Knopf). Gibt die Zahl der Läufe zurück.
pub async fn knopf_gedrueckt(
    state: &AppState,
    bot: &BotRow,
    nachricht: Uuid,
    person: Uuid,
    knopf: &str,
) -> AppResult<usize> {
    let chat = bot.conversation_id;
    let mut zahl = 0;
    let wartend: Option<(String, String, String)> = sqlx::query_as(
        "select regel_id, knoten_id, variable from bot_warten
          where bot_id = $1 and conversation_id = $2 and user_id = $3 and bis > now()",
    )
    .bind(bot.id)
    .bind(chat)
    .bind(person)
    .fetch_optional(&state.pool)
    .await?;
    let werk = bot.regelwerk();
    if let Some((regel_id, knoten, variable)) = wartend {
        if let Some(regel) = werk.regeln.iter().find(|r| r.id == regel_id) {
            let mut ereignis = Ereignis {
                art: "antwort".into(),
                chat,
                person: Some(person),
                nachricht_id: Some(nachricht),
                text: Some(knopf.to_string()),
                ..Default::default()
            };
            ereignis
                .daten
                .insert(format!("antwort:{variable}"), knopf.to_string());
            ereignis.daten.insert("knopf".into(), knopf.to_string());
            starten(
                state,
                bot,
                regel,
                &ereignis,
                Modus::Echt,
                Some(knoten),
                Vorab::Warten { person },
            )
            .await;
            zahl += 1;
        }
    }
    let mut ereignis = Ereignis {
        art: "knopf".into(),
        chat,
        person: Some(person),
        nachricht_id: Some(nachricht),
        text: Some(knopf.to_string()),
        ..Default::default()
    };
    ereignis.daten.insert("knopf".into(), knopf.to_string());
    let gleich =
        |a: &str| a.trim().is_empty() || a.trim().to_lowercase() == knopf.trim().to_lowercase();
    for regel in werk.regeln.iter().filter(|r| r.aktiv) {
        let passt = regel
            .alle_ausloeser()
            .any(|a| matches!(a, Ausloeser::Knopf { knopf } if gleich(knopf)));
        if passt {
            starten(
                state,
                bot,
                regel,
                &ereignis,
                Modus::Echt,
                None,
                Vorab::Nichts,
            )
            .await;
            zahl += 1;
        }
    }
    Ok(zahl)
}

/* ---------- Ein Lauf ------------------------------------------------------- */

struct Lauf<'a> {
    state: &'a AppState,
    bot: &'a BotRow,
    regel: &'a Regel,
    ereignis: &'a Ereignis,
    modus: Modus,
    werte: HashMap<String, String>,
    chat_werte: HashMap<String, Value>,
    person_werte: HashMap<String, Value>,
    angelegt: Vec<Angelegt>,
    neu_ausspielen: Vec<Uuid>,
    geloescht: Vec<Uuid>,
    schritte: Vec<String>,
    pfad: Vec<String>,
    nachrichten: Vec<String>,
    gesendet: usize,
    /// Fester Schlüssel des Laufs (für die Wiederholbarkeit von Terminen).
    schluessel: String,
    /// Werte nur für diesen Lauf (Bereich `lauf`).
    lauf_werte: HashMap<String, Value>,
    /// Ausgeführte Kästchen (Grenze [`OPERATIONEN_MAX`]).
    operationen: usize,
    /// Teure Schritte (Grenze [`TEURE_JE_LAUF`]).
    teure: usize,
    /// Wie tief in Teilabläufen.
    tiefe: usize,
    teile: std::sync::Arc<Vec<Teilablauf>>,
    /// Schlüssel des laufenden Zeitraums: Stunde, Tag, Woche, Monat.
    zeitraeume: [String; 4],
    /// Der aktuelle Eintrag von „Für jeden“ (für `{eintrag.feld}`).
    eintrag: Option<Value>,
}

/// Startet eine Regel und bucht Erfolg oder Fehler. Gibt zurück, was
/// geschah (für den Probelauf und den Webhook).
pub async fn starten(
    state: &AppState,
    bot: &BotRow,
    regel: &Regel,
    ereignis: &Ereignis,
    modus: Modus,
    start: Option<String>,
    vorab: Vorab,
) -> Ergebnis {
    let schluessel = match &vorab {
        Vorab::Erledigt(s) => format!("bot:{}:{s}", bot.id),
        Vorab::Zeitplan { alt, .. } => format!("bot:{}:{}:{}", bot.id, regel.id, alt.timestamp()),
        _ => format!("bot:{}:{}", bot.id, Uuid::now_v7()),
    };
    let lauf = tokio::time::timeout(
        LAUFZEIT,
        lauf_innen(
            state,
            bot,
            regel,
            ereignis,
            modus,
            start,
            vorab.clone(),
            schluessel,
        ),
    )
    .await
    .unwrap_or_else(|_| {
        Err(format!(
            "Zeitlimit von {} s überschritten",
            LAUFZEIT.as_secs()
        ))
    });
    match lauf {
        Ok(ergebnis) => ergebnis,
        Err(meldung) => {
            if modus == Modus::Echt {
                if let Err(fehler) =
                    fehler_buchen(state, bot, regel, ereignis, &vorab, &meldung).await
                {
                    tracing::warn!(%fehler, bot = %bot.id, "Bots: Fehler nicht gebucht");
                }
            }
            Ergebnis {
                ausgefuehrt: false,
                fehler: Some(meldung),
                ..Default::default()
            }
        }
    }
}

fn text_fehler(fehler: impl std::fmt::Display) -> String {
    fehler.to_string()
}

/// Vorab-Anspruch in der Transaktion. `false`: schon erledigt, nichts tun.
async fn vorab_buchen(
    conn: &mut PgConnection,
    bot: &BotRow,
    regel: &Regel,
    vorab: &Vorab,
) -> AppResult<bool> {
    Ok(match vorab {
        Vorab::Nichts => true,
        Vorab::Erledigt(schluessel) => {
            sqlx::query(
                "insert into bot_erledigt (bot_id, schluessel) values ($1, $2)
                 on conflict do nothing",
            )
            .bind(bot.id)
            .bind(schluessel)
            .execute(&mut *conn)
            .await?
            .rows_affected()
                == 1
        }
        Vorab::Zeitplan { alt, neu } => {
            let betroffen = match neu {
                Some(neu) => sqlx::query(
                    "update bot_zeitplan set naechster = $4
                      where bot_id = $1 and regel_id = $2 and naechster = $3",
                )
                .bind(bot.id)
                .bind(&regel.id)
                .bind(alt)
                .bind(neu)
                .execute(&mut *conn)
                .await?
                .rows_affected(),
                None => sqlx::query(
                    "delete from bot_zeitplan where bot_id = $1 and regel_id = $2 and naechster = $3",
                )
                .bind(bot.id)
                .bind(&regel.id)
                .bind(alt)
                .execute(&mut *conn)
                .await?
                .rows_affected(),
            };
            betroffen == 1
        }
        Vorab::Warten { person } => {
            sqlx::query(
                "delete from bot_warten
                  where bot_id = $1 and conversation_id = $2 and user_id = $3 and bis > now()",
            )
            .bind(bot.id)
            .bind(bot.conversation_id)
            .bind(person)
            .execute(&mut *conn)
            .await?
            .rows_affected()
                == 1
        }
    })
}

async fn fehler_buchen(
    state: &AppState,
    bot: &BotRow,
    regel: &Regel,
    ereignis: &Ereignis,
    vorab: &Vorab,
    meldung: &str,
) -> AppResult<()> {
    let mut tx = state.pool.begin().await?;
    // Trotzdem vorrücken bzw. als erledigt buchen – sonst feuert eine kaputte
    // Regel bei jedem Durchgang wieder.
    vorab_buchen(&mut tx, bot, regel, vorab).await?;
    protokoll(
        &mut tx,
        bot.id,
        Some(&regel.id),
        &ereignis.art,
        "fehler",
        Some(meldung),
    )
    .await?;
    let (aktiv,): (bool,) = sqlx::query_as(
        "update bots set fehler_in_folge = fehler_in_folge + 1,
                aktiv = case when fehler_in_folge + 1 >= $2 then false else aktiv end,
                pausiert_grund = case when fehler_in_folge + 1 >= $2
                                      then $3 else pausiert_grund end,
                updated_at = now()
          where id = $1
          returning aktiv",
    )
    .bind(bot.id)
    .bind(FEHLER_MAX)
    .bind(format!(
        "Nach {FEHLER_MAX} Fehlern in Folge angehalten: {meldung}"
    ))
    .fetch_one(&mut *tx)
    .await?;
    if !aktiv {
        sqlx::query("delete from bot_zeitplan where bot_id = $1")
            .bind(bot.id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    if !aktiv {
        melden(state, bot.conversation_id).await;
    }
    Ok(())
}

/// Den Mitgliedern sagen, dass sich die Bots des Chats geändert haben.
pub async fn melden(state: &AppState, chat: Uuid) {
    if let Ok(ids) = super::conversations::member_ids(&state.pool, chat).await {
        state
            .hub
            .publish(
                ids,
                Event::new("bots.updated", json!({ "conversationId": chat })),
            )
            .await;
    }
}

#[allow(clippy::too_many_arguments)]
async fn lauf_innen(
    state: &AppState,
    bot: &BotRow,
    regel: &Regel,
    ereignis: &Ereignis,
    modus: Modus,
    start: Option<String>,
    vorab: Vorab,
    schluessel: String,
) -> Result<Ergebnis, String> {
    let mut tx = state.pool.begin().await.map_err(text_fehler)?;
    if !vorab_buchen(&mut tx, bot, regel, &vorab)
        .await
        .map_err(text_fehler)?
    {
        tx.rollback().await.map_err(text_fehler)?;
        return Ok(Ergebnis::default());
    }

    let mut lauf = Lauf {
        state,
        bot,
        regel,
        ereignis,
        modus,
        werte: HashMap::new(),
        chat_werte: HashMap::new(),
        person_werte: HashMap::new(),
        angelegt: Vec::new(),
        neu_ausspielen: Vec::new(),
        geloescht: Vec::new(),
        schritte: Vec::new(),
        pfad: Vec::new(),
        nachrichten: Vec::new(),
        gesendet: 0,
        schluessel,
        lauf_werte: HashMap::new(),
        operationen: 0,
        teure: 0,
        tiefe: 0,
        teile: std::sync::Arc::new(bot.regelwerk().teilablaeufe),
        zeitraeume: Default::default(),
        eintrag: None,
    };
    vorbereiten(&mut lauf, &mut tx).await.map_err(text_fehler)?;

    // Bedingungen (bei einem fortgesetzten Gesprächsschritt galten sie schon).
    let erfuellt = if start.is_some() {
        true
    } else {
        let mut alle = true;
        for b in &regel.bedingungen {
            if !bedingung_gilt(&mut lauf, &mut tx, b)
                .await
                .map_err(text_fehler)?
            {
                alle = false;
                break;
            }
        }
        alle
    };
    // Ein Geburtstags-Lauf ohne Geburtstagskind ist wie eine nicht erfüllte
    // Bedingung: vorrücken, nichts senden.
    let leer_geburtstag = ereignis.art == "geburtstag"
        && lauf
            .werte
            .get("geburtstagskinder")
            .is_none_or(String::is_empty);

    if !erfuellt || leer_geburtstag {
        lauf.schritte
            .push("Bedingung nicht erfüllt – nichts zu tun".into());
        if modus == Modus::Test {
            tx.rollback().await.map_err(text_fehler)?;
        } else {
            tx.commit().await.map_err(text_fehler)?;
        }
        return Ok(Ergebnis {
            ausgefuehrt: false,
            schritte: lauf.schritte,
            ..Default::default()
        });
    }

    if modus == Modus::Echt {
        darf_senden(&mut tx, bot).await?;
    }
    aktionen(&mut lauf, &mut tx, start).await?;

    if modus == Modus::Test {
        tx.rollback().await.map_err(text_fehler)?;
        schritte_kuerzen(&mut lauf.schritte);
        lauf.pfad.truncate(500);
        return Ok(Ergebnis {
            ausgefuehrt: true,
            schritte: lauf.schritte,
            pfad: lauf.pfad,
            nachrichten: lauf.nachrichten,
            fehler: None,
        });
    }

    schritte_kuerzen(&mut lauf.schritte);
    protokoll(
        &mut tx,
        bot.id,
        Some(&regel.id),
        &ereignis.art,
        "ok",
        Some(&lauf.schritte.join(" · ")),
    )
    .await
    .map_err(text_fehler)?;
    sqlx::query("update bots set fehler_in_folge = 0 where id = $1 and fehler_in_folge <> 0")
        .bind(bot.id)
        .execute(&mut *tx)
        .await
        .map_err(text_fehler)?;
    tx.commit().await.map_err(text_fehler)?;

    // Nach dem Commit melden – was nie festgeschrieben wurde, wird nie gemeldet.
    let Lauf {
        angelegt,
        neu_ausspielen,
        geloescht,
        schritte,
        pfad,
        nachrichten,
        ..
    } = lauf;
    for a in angelegt {
        let id = a.id();
        if let Err(fehler) = ausliefern(state, a).await {
            tracing::warn!(%fehler, message_id = %id, "Bot-Nachricht festgeschrieben, Meldung gescheitert");
        }
    }
    for id in neu_ausspielen {
        neu_melden(state, id).await;
    }
    for id in geloescht {
        if let Ok(empfaenger) = super::verlauf::empfaenger_fuer_nachricht(&state.pool, id).await {
            state
                .hub
                .publish(empfaenger, Event::message_deleted(bot.conversation_id, id))
                .await;
        }
    }
    Ok(Ergebnis {
        ausgefuehrt: true,
        schritte,
        pfad,
        nachrichten,
        fehler: None,
    })
}

/// Ein Lauf mit Schleife hat schnell Hunderte Schritte – ins Protokoll
/// kommen die ersten [`PROTOKOLL_SCHRITTE`] und ein Hinweis auf den Rest.
fn schritte_kuerzen(schritte: &mut Vec<String>) {
    if schritte.len() > PROTOKOLL_SCHRITTE {
        let rest = schritte.len() - PROTOKOLL_SCHRITTE;
        schritte.truncate(PROTOKOLL_SCHRITTE);
        schritte.push(format!("… und {rest} weitere Schritte"));
    }
}

async fn neu_melden(state: &AppState, id: Uuid) {
    let Ok(zeile) = super::messages::require_message(&state.pool, id).await else {
        return;
    };
    let betrachter = zeile.sender_id.unwrap_or_else(Uuid::nil);
    if let Ok(Some(dto)) = super::messages::hydrate_messages(state, vec![zeile], betrachter)
        .await
        .map(|l| l.into_iter().next())
    {
        let _ = super::messages::publish_message_update(state, &dto).await;
    }
}

/// Darf der Bot hier schreiben? Er spricht für seinen Ersteller – also nur,
/// solange der es selbst dürfte.
async fn darf_senden(conn: &mut PgConnection, bot: &BotRow) -> Result<(), String> {
    let Some(ersteller) = bot.created_by else {
        return Err("Der Ersteller des Bots gibt es nicht mehr".into());
    };
    let zeile: Option<(String, String, Value)> = sqlx::query_as(
        "select cm.role, c.type, c.settings from conversation_members cm
           join conversations c on c.id = cm.conversation_id
          where cm.conversation_id = $1 and cm.user_id = $2",
    )
    .bind(bot.conversation_id)
    .bind(ersteller)
    .fetch_optional(&mut *conn)
    .await
    .map_err(text_fehler)?;
    let Some((rolle, art, settings)) = zeile else {
        return Err("Der Ersteller des Bots ist nicht mehr im Chat".into());
    };
    if art == "direct" {
        let gesperrt: bool = sqlx::query_scalar(
            "select exists (
               select 1 from conversation_members cm
                 join user_blocks b on (b.blocker_id = cm.user_id and b.blocked_id = $2)
                                    or (b.blocker_id = $2 and b.blocked_id = cm.user_id)
                where cm.conversation_id = $1 and cm.user_id <> $2)",
        )
        .bind(bot.conversation_id)
        .bind(ersteller)
        .fetch_one(&mut *conn)
        .await
        .map_err(text_fehler)?;
        if gesperrt {
            return Err("Im Einzelchat besteht eine Sperre".into());
        }
    } else {
        let einstellungen = crate::dto::GruppenEinstellungen::aus(&settings);
        if einstellungen.nur_admins_senden && rolle == "member" {
            return Err("In der Gruppe dürfen nur Admins schreiben".into());
        }
    }
    Ok(())
}

/// Werte, Namen und Zeit für die Platzhalter laden.
async fn vorbereiten(lauf: &mut Lauf<'_>, conn: &mut PgConnection) -> AppResult<()> {
    let regel = lauf.regel;
    let zone = text::zeitzone_von(regel.zeit_ausloeser().unwrap_or(&regel.ausloeser));
    let zone = if zone == "UTC" { "Europe/Berlin" } else { zone };
    #[allow(clippy::type_complexity)]
    let (datum, uhrzeit, tag, monat, stunde, heute, woche, monat_id): (
        String,
        String,
        i32,
        String,
        String,
        String,
        String,
        String,
    ) = sqlx::query_as(
        "select to_char(now() at time zone $1, 'DD.MM.YYYY'),
                to_char(now() at time zone $1, 'HH24:MI'),
                extract(isodow from now() at time zone $1)::int,
                to_char(now() at time zone $1, 'MM.YYYY'),
                to_char(now() at time zone $1, 'YYYY-MM-DD HH24'),
                to_char(now() at time zone $1, 'YYYY-MM-DD'),
                to_char(now() at time zone $1, 'IYYY IW'),
                to_char(now() at time zone $1, 'YYYY-MM')",
    )
    .bind(zone)
    .fetch_one(&mut *conn)
    .await?;
    lauf.zeitraeume = [stunde, heute, woche, monat_id];
    const TAGE: [&str; 7] = [
        "Montag",
        "Dienstag",
        "Mittwoch",
        "Donnerstag",
        "Freitag",
        "Samstag",
        "Sonntag",
    ];
    let w = &mut lauf.werte;
    w.insert("datum".into(), datum);
    w.insert("uhrzeit".into(), uhrzeit);
    w.insert("monat".into(), monat);
    w.insert(
        "wochentag".into(),
        TAGE[((tag - 1).clamp(0, 6)) as usize].to_string(),
    );
    w.insert("bot".into(), lauf.bot.name.clone());
    for (k, v) in &lauf.ereignis.daten {
        w.insert(k.clone(), v.clone());
    }
    if !lauf.ereignis.args.is_empty() {
        w.insert("args".into(), lauf.ereignis.args.join(" "));
        for (i, a) in lauf.ereignis.args.iter().enumerate().take(9) {
            w.insert(format!("arg{}", i + 1), a.clone());
        }
    } else {
        w.insert("args".into(), String::new());
    }
    if let Some(t) = &lauf.ereignis.text {
        w.insert("text".into(), t.clone());
    }
    let titel: Option<String> =
        sqlx::query_scalar("select coalesce(title, '') from conversations where id = $1")
            .bind(lauf.bot.conversation_id)
            .fetch_optional(&mut *conn)
            .await?;
    w.insert("chat".into(), titel.unwrap_or_default());
    // Mitgliedsbeiträge: nur, wenn der Chat eine Kasse mit Regel hat (sonst
    // eine einzige kleine Abfrage).
    if let Some(offen) =
        crate::services::kasse::offene_beitraege_text(&mut *conn, lauf.bot.conversation_id).await?
    {
        lauf.werte.insert("offene_beitraege".into(), offen);
    }
    if let Some(person) = lauf.ereignis.person {
        let name: Option<String> = sqlx::query_scalar(
            "select coalesce(nullif(cm.nickname, ''), u.display_name) from users u
               left join conversation_members cm on cm.user_id = u.id and cm.conversation_id = $2
              where u.id = $1",
        )
        .bind(person)
        .bind(lauf.bot.conversation_id)
        .fetch_optional(&mut *conn)
        .await?;
        lauf.werte.insert("name".into(), name.unwrap_or_default());
    }
    // Geburtstagskinder des (lokalen) Tages.
    if lauf.ereignis.art == "geburtstag" {
        let namen: Vec<String> = sqlx::query_scalar(
            "select coalesce(nullif(cm.nickname, ''), u.display_name) from conversation_members cm
               join users u on u.id = cm.user_id
              where cm.conversation_id = $1
                and u.geburtstag = to_char(now() at time zone $2, 'MM-DD')
                -- Wer seinen Geburtstag auf „Niemand“ gestellt hat, wird
                -- auch vom Bot nicht verraten.
                and coalesce(u.settings->'privacy'->>'geburtstag', '') <> 'niemand'
              order by 1",
        )
        .bind(lauf.bot.conversation_id)
        .bind(zone)
        .fetch_all(&mut *conn)
        .await?;
        lauf.werte
            .insert("geburtstagskinder".into(), namen_verbinden(&namen));
    }
    // Variablen des Bots: Chat und (falls es eine gibt) die Person –
    // abgelaufene Werte („läuft ab nach“) gelten nicht mehr und gehen weg.
    if lauf.modus == Modus::Echt {
        sqlx::query("delete from bot_werte where bot_id = $1 and ablauf <= now()")
            .bind(lauf.bot.id)
            .execute(&mut *conn)
            .await?;
    }
    let zeilen: Vec<(String, String, Value)> = sqlx::query_as(
        "select bereich, schluessel, wert from bot_werte
          where bot_id = $1 and (bereich = 'chat' or bereich = $2)
            and (ablauf is null or ablauf > now())",
    )
    .bind(lauf.bot.id)
    .bind(
        lauf.ereignis
            .person
            .map(|p| p.to_string())
            .unwrap_or_default(),
    )
    .fetch_all(&mut *conn)
    .await?;
    for (bereich, schluessel, wert) in zeilen {
        if bereich == "chat" {
            lauf.chat_werte.insert(schluessel, wert);
        } else {
            lauf.person_werte.insert(schluessel, wert);
        }
    }
    // Die Antwort aus einem Gesprächsschritt gehört der Person.
    for (k, v) in &lauf.ereignis.daten {
        if let Some(variable) = k.strip_prefix("antwort:") {
            lauf.person_werte
                .insert(variable.to_string(), Value::String(v.clone()));
            if let Some(person) = lauf.ereignis.person {
                wert_schreiben(
                    conn,
                    lauf.bot.id,
                    &person.to_string(),
                    variable,
                    &json!(v),
                    None,
                )
                .await?;
            }
        }
    }
    Ok(())
}

fn namen_verbinden(namen: &[String]) -> String {
    match namen {
        [] => String::new(),
        [eins] => eins.clone(),
        [vorne @ .., letzter] => format!("{} und {letzter}", vorne.join(", ")),
    }
}

fn wert_als_text(wert: &Value) -> String {
    match wert {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Array(liste) => liste_text(liste),
        // „Zähler je Zeitraum“ speichert {z: Zeitraum, n: Anzahl}.
        Value::Object(map) if map.contains_key("z") && map.contains_key("n") => {
            map.get("n").map(|n| n.to_string()).unwrap_or_default()
        }
        Value::Object(_) => wert.to_string().chars().take(500).collect(),
        Value::Null => String::new(),
    }
}

fn liste_text(liste: &[Value]) -> String {
    if liste.is_empty() {
        return "(niemand)".into();
    }
    liste
        .iter()
        .enumerate()
        .map(|(i, e)| {
            let name = e
                .get("name")
                .and_then(Value::as_str)
                .map(String::from)
                .unwrap_or_else(|| wert_als_text(e));
            format!("{}. {name}", i + 1)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

impl Lauf<'_> {
    fn rendern(&self, vorlage: &str) -> String {
        let nachschlagen = |schluessel: &str| -> Option<String> {
            if let Some(pfad) = schluessel.strip_prefix("eintrag.") {
                return self
                    .eintrag
                    .as_ref()
                    .map(|w| text::json_feld(w, pfad).unwrap_or_default());
            }
            if let Some(name) = schluessel.strip_prefix("wert:") {
                return Some(
                    self.lauf_werte
                        .get(name)
                        .or_else(|| self.person_werte.get(name))
                        .or_else(|| self.chat_werte.get(name))
                        .map(wert_als_text)
                        .unwrap_or_default(),
                );
            }
            if let Some(name) = schluessel.strip_prefix("liste:") {
                return Some(
                    self.chat_werte
                        .get(name)
                        .and_then(Value::as_array)
                        .map(|l| liste_text(l))
                        .unwrap_or_else(|| "(niemand)".into()),
                );
            }
            if let Some(pfad) = schluessel.strip_prefix("webhook.") {
                return self
                    .ereignis
                    .webhook
                    .as_ref()
                    .map(|w| text::json_feld(w, pfad).unwrap_or_default());
            }
            self.werte.get(schluessel).cloned()
        };
        let mut rng = rand::rng();
        let mut zufall = |n: usize| rng.random_range(0..n.max(1));
        text::rendern(
            vorlage,
            &nachschlagen,
            &mut zufall,
            crate::constants::MESSAGE_BODY_MAX,
        )
    }

    /// Eine Variable schreiben – im Probelauf nur im Speicher (der Bot des
    /// Probelaufs steht womöglich noch gar nicht in der Datenbank).
    async fn schreiben(
        &self,
        tx: &mut PgConnection,
        bereich: &str,
        name: &str,
        wert: &Value,
    ) -> Result<(), String> {
        if self.modus == Modus::Test {
            return Ok(());
        }
        wert_schreiben(tx, self.bot.id, bereich, name, wert, None)
            .await
            .map_err(text_fehler)
    }

    fn bereich(&self, bereich: Bereich) -> String {
        match (bereich, self.ereignis.person) {
            (Bereich::Person, Some(p)) => p.to_string(),
            _ => "chat".into(),
        }
    }

    /// Eine Variable lesen: `lauf`, die Person (falls es eine gibt) oder der Chat.
    fn wert(&self, bereich: Bereich, name: &str) -> Option<&Value> {
        match (bereich, self.ereignis.person) {
            (Bereich::Lauf, _) => self.lauf_werte.get(name),
            (Bereich::Person, Some(_)) => self.person_werte.get(name),
            _ => self.chat_werte.get(name),
        }
    }

    /// Eine Variable setzen – `lauf` nur im Speicher, sonst auch in der
    /// Datenbank (mit Ablauf in Sekunden, falls gegeben).
    async fn setzen(
        &mut self,
        tx: &mut PgConnection,
        bereich: Bereich,
        name: &str,
        wert: Value,
        ablauf: Option<u64>,
    ) -> Result<(), String> {
        if wert
            .as_str()
            .is_some_and(|t| t.chars().count() > WERT_TEXT_MAX)
        {
            return Err(format!(
                "„{name}“: höchstens {WERT_TEXT_MAX} Zeichen je Wert"
            ));
        }
        if bereich != Bereich::Lauf && !wert.is_string() && wert.to_string().len() > WERT_JSON_MAX {
            return Err(format!(
                "„{name}“ ist zu groß zum Speichern – Bereich „nur dieser Lauf“ nehmen"
            ));
        }
        if bereich == Bereich::Lauf {
            self.lauf_werte.insert(name.to_string(), wert);
            return Ok(());
        }
        let wo = self.bereich(bereich);
        if self.modus == Modus::Echt {
            wert_schreiben(tx, self.bot.id, &wo, name, &wert, ablauf)
                .await
                .map_err(text_fehler)?;
        }
        if wo == "chat" {
            self.chat_werte.insert(name.to_string(), wert);
        } else {
            self.person_werte.insert(name.to_string(), wert);
        }
        Ok(())
    }

    /// Ein Rechen-Eingang: Zahl, Platzhalter oder Name einer Variable.
    fn operand(&self, roh: &str) -> Result<f64, String> {
        let text = self.rendern(roh);
        let text = text.trim();
        if let Some(z) = text::zahl_lesen(text) {
            return Ok(z);
        }
        let als_variable = self
            .lauf_werte
            .get(text)
            .or_else(|| self.person_werte.get(text))
            .or_else(|| self.chat_werte.get(text))
            .map(wert_als_text);
        match als_variable.as_deref().map(str::trim) {
            Some("") => Ok(0.0),
            Some(w) => text::zahl_lesen(w).ok_or_else(|| format!("„{text}“ ist keine Zahl ({w})")),
            None if text.is_empty() => Ok(0.0),
            None => Err(format!("„{text}“ ist keine Zahl")),
        }
    }

    /// Ein teurer Schritt mehr (Aufruf nach aussen, Termin, Mail …).
    fn teuer(&mut self) -> Result<(), String> {
        self.teure += 1;
        if self.teure > TEURE_JE_LAUF {
            return Err(format!(
                "Mehr als {TEURE_JE_LAUF} Aufrufe, Termine, Erinnerungen oder Mails in einem Lauf"
            ));
        }
        Ok(())
    }
}

/// So lang darf ein gemerkter Text werden (z. B. beim Anhängen in einer Schleife).
pub const WERT_TEXT_MAX: usize = 4000;
/// So groß darf eine gespeicherte Liste/ein Objekt (als JSON) werden.
pub const WERT_JSON_MAX: usize = 16 * 1024;

async fn wert_schreiben(
    conn: &mut PgConnection,
    bot: Uuid,
    bereich: &str,
    name: &str,
    wert: &Value,
    ablauf_sekunden: Option<u64>,
) -> AppResult<()> {
    let anzahl: i64 = sqlx::query_scalar(
        "select count(*) from bot_werte where bot_id = $1 and (ablauf is null or ablauf > now())",
    )
    .bind(bot)
    .fetch_one(&mut *conn)
    .await?;
    sqlx::query(
        "insert into bot_werte (bot_id, bereich, schluessel, wert, ablauf)
         select $1, $2, $3, $4, now() + make_interval(secs => $6::float8)
          where $5 or exists (select 1 from bot_werte
                               where bot_id = $1 and bereich = $2 and schluessel = $3)
         on conflict (bot_id, bereich, schluessel)
           do update set wert = excluded.wert, ablauf = excluded.ablauf, updated_at = now()",
    )
    .bind(bot)
    .bind(bereich)
    .bind(name)
    .bind(wert)
    .bind(anzahl < WERTE_MAX)
    .bind(ablauf_sekunden.map(|s| s as f64))
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn bedingung_gilt(
    lauf: &mut Lauf<'_>,
    conn: &mut PgConnection,
    b: &Bedingung,
) -> AppResult<bool> {
    Ok(match b {
        Bedingung::AbsenderAdmin { ist } => {
            let admin = match lauf.ereignis.person {
                Some(p) => {
                    sqlx::query_scalar::<_, bool>(
                        "select exists (select 1 from conversation_members
                                     where conversation_id = $1 and user_id = $2
                                       and role in ('owner', 'admin'))",
                    )
                    .bind(lauf.bot.conversation_id)
                    .bind(p)
                    .fetch_one(&mut *conn)
                    .await?
                }
                None => false,
            };
            admin == *ist
        }
        Bedingung::Uhrzeit { von, bis, zeitzone } => {
            let jetzt = zeit_lokal(conn, zeitzone).await?;
            let minuten = chrono::Timelike::hour(&jetzt) * 60 + chrono::Timelike::minute(&jetzt);
            match (regeln::uhrzeit_lesen(von), regeln::uhrzeit_lesen(bis)) {
                (Some(v), Some(b)) => text::im_fenster(v, b, minuten),
                _ => false,
            }
        }
        Bedingung::Wochentag { tage, zeitzone } => {
            let jetzt = zeit_lokal(conn, zeitzone).await?;
            let tag = chrono::Datelike::weekday(&jetzt).number_from_monday() as u8;
            tage.contains(&tag)
        }
        Bedingung::Variable {
            name,
            gleich,
            bereich,
        } => {
            let wert = match bereich {
                Bereich::Person => lauf.person_werte.get(name),
                Bereich::Chat => lauf.chat_werte.get(name),
                Bereich::Lauf => lauf.lauf_werte.get(name),
            };
            wert.map(wert_als_text).unwrap_or_default() == *gleich
        }
        Bedingung::Zufall { prozent } => rand::rng().random_range(0..100u8) < *prozent,
        Bedingung::Nachricht {
            muster,
            modus,
            gross_klein,
        } => lauf
            .ereignis
            .text
            .as_deref()
            .is_some_and(|t| text::nachricht_passt(muster, *modus, *gross_klein, t)),
        Bedingung::Vergleich {
            quelle,
            name,
            bereich,
            op,
            wert,
            bis,
            gross_klein,
        } => {
            let name = name.trim();
            let links = match quelle {
                Quelle::Text => lauf.ereignis.text.clone().unwrap_or_default(),
                Quelle::Args => lauf.ereignis.args.join(" "),
                Quelle::Arg => name
                    .parse::<usize>()
                    .ok()
                    .and_then(|n| lauf.ereignis.args.get(n.saturating_sub(1)).cloned())
                    .unwrap_or_default(),
                Quelle::Variable => match bereich {
                    Bereich::Person => lauf.person_werte.get(name),
                    Bereich::Chat => lauf.chat_werte.get(name),
                    Bereich::Lauf => lauf.lauf_werte.get(name),
                }
                .map(wert_als_text)
                .unwrap_or_default(),
                Quelle::Antwort => lauf
                    .ereignis
                    .daten
                    .get(&format!("antwort:{name}"))
                    .cloned()
                    .or_else(|| {
                        lauf.person_werte
                            .get(name)
                            .or_else(|| lauf.chat_werte.get(name))
                            .map(wert_als_text)
                    })
                    .unwrap_or_default(),
                Quelle::Vorlage => lauf.rendern(name),
            };
            let wert = lauf.rendern(wert);
            let bis = lauf.rendern(bis);
            text::vergleich_gilt(*op, &links, &wert, &bis, *gross_klein)
        }
        Bedingung::Zaehler {
            name,
            zeitraum,
            op,
            anzahl,
            bereich,
        } => {
            let n = zaehler_stand(lauf, *bereich, name, *zeitraum);
            let anzahl = i64::from(*anzahl);
            match op {
                ZaehlerVergleich::Mindestens => n >= anzahl,
                ZaehlerVergleich::Hoechstens => n <= anzahl,
                ZaehlerVergleich::Gleich => n == anzahl,
            }
        }
    })
}

fn zeitraum_schluessel(lauf: &Lauf<'_>, z: regeln::Zeitraum) -> String {
    let i = match z {
        regeln::Zeitraum::Stunde => 0,
        regeln::Zeitraum::Tag => 1,
        regeln::Zeitraum::Woche => 2,
        regeln::Zeitraum::Monat => 3,
    };
    format!("{}:{}", i, lauf.zeitraeume[i])
}

/// Stand eines „Zähler je Zeitraum“ – 0, wenn er zuletzt in einem anderen
/// Zeitraum gezählt hat.
fn zaehler_stand(lauf: &Lauf<'_>, bereich: Bereich, name: &str, z: regeln::Zeitraum) -> i64 {
    let schluessel = zeitraum_schluessel(lauf, z);
    lauf.wert(bereich, name)
        .filter(|w| w.get("z").and_then(Value::as_str) == Some(schluessel.as_str()))
        .and_then(|w| w.get("n").and_then(Value::as_i64))
        .unwrap_or(0)
}

/// Der Knoten nach `i`: `weiter` oder der nächste der Liste (nicht nach
/// `ende`). Für `verzweigen` entscheidet `aktion_ausfuehren`.
fn naechster(aktionen: &[Aktion], i: usize) -> Option<usize> {
    aktionen[i].nachfolger(aktionen, i).first().copied()
}

async fn aktionen(
    lauf: &mut Lauf<'_>,
    tx: &mut PgConnection,
    start: Option<String>,
) -> Result<(), String> {
    if lauf.regel.kanten.is_some() {
        return fluss_ausfuehren(lauf, tx, start).await;
    }
    let liste = &lauf.regel.aktionen;
    let mut i = match start {
        Some(id) => liste.iter().position(|a| a.id == id),
        None => (!liste.is_empty()).then_some(0),
    };
    let mut schritte = 0;
    while let Some(index) = i {
        schritte += 1;
        if schritte > SCHRITTE_MAX {
            return Err(format!("Mehr als {SCHRITTE_MAX} Schritte – Schleife?"));
        }
        let aktion = &liste[index];
        lauf.pfad.push(aktion.id.clone());
        let weiter = aktion_ausfuehren(lauf, tx, liste, &[], index).await?;
        i = match weiter {
            Weiter::Normal => naechster(liste, index),
            Weiter::Bedingung(gilt) => {
                let ziel = match &aktion.art {
                    AktionArt::Verzweigen { dann, sonst, .. } => {
                        if gilt {
                            dann.clone()
                        } else {
                            sonst.clone()
                        }
                    }
                    _ => None,
                };
                ziel.and_then(|id| liste.iter().position(|a| a.id == id))
            }
            _ => None,
        };
    }
    Ok(())
}

/// Ein Lauf einer Regel mit Verbindungen – Reihenfolge und Zusammenflüsse
/// plant [`fluss::Plan`], hier wird nur ausgeführt.
async fn fluss_ausfuehren(
    lauf: &mut Lauf<'_>,
    tx: &mut PgConnection,
    start: Option<String>,
) -> Result<(), String> {
    let regel = lauf.regel;
    fluss_lauf(
        lauf,
        tx,
        &regel.aktionen,
        regel.kanten.as_deref().unwrap_or_default(),
        start,
    )
    .await
}

type Unterlauf<'a> = Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>>;

/// Führt Kästchen mit Verbindungen aus – die Regel selbst, den Rumpf einer
/// Schleife (`aus:<id>:jeder`) oder einen Teilablauf. Jedes Kästchen zählt
/// gegen [`OPERATIONEN_MAX`]; so begrenzt auch eine Schleife in einer
/// Schleife den ganzen Lauf.
fn fluss_lauf<'a, 'b: 'a>(
    lauf: &'a mut Lauf<'b>,
    tx: &'a mut PgConnection,
    liste: &'a [Aktion],
    kanten: &'a [Kante],
    start: Option<String>,
) -> Unterlauf<'a> {
    Box::pin(async move {
        let mut plan = fluss::Plan::mit(liste, kanten, start.as_deref());
        while let Some(index) = plan.naechster() {
            lauf.operationen += 1;
            if lauf.operationen > OPERATIONEN_MAX {
                return Err(format!(
                    "Mehr als {OPERATIONEN_MAX} Schritte in einem Lauf – Schleife zu groß?"
                ));
            }
            if lauf.pfad.len() < 500 {
                lauf.pfad.push(liste[index].id.clone());
            }
            let ausgang = match aktion_ausfuehren(lauf, tx, liste, kanten, index).await? {
                Weiter::Normal => fluss::Ausgang::Weiter,
                Weiter::Bedingung(true) => fluss::Ausgang::Ja,
                Weiter::Bedingung(false) => fluss::Ausgang::Nein,
                Weiter::Halt => fluss::Ausgang::Halt,
                Weiter::Zweig(n) => fluss::Ausgang::Zweig(n),
                Weiter::Fertig => fluss::Ausgang::Fertig,
            };
            plan.ergebnis(index, ausgang);
        }
        Ok(())
    })
}

/// Wo es nach einer Pause (Warten, Verzögerung) weitergeht: mit Verbindungen
/// hinter diesem Kästchen, sonst beim nächsten Knoten (leer: Schluss).
fn fortsetzung(lauf: &Lauf<'_>, liste: &[Aktion], index: usize) -> String {
    if lauf.regel.kanten.is_some() {
        return format!("nach:{}", liste[index].id);
    }
    naechster(liste, index)
        .map(|i| liste[i].id.clone())
        .unwrap_or_default()
}

enum Weiter {
    Normal,
    /// Eine Bedingung („verzweigen“) – schon mit „nicht“ verrechnet.
    Bedingung(bool),
    Halt,
    /// Zufallsweiche: dieser Weg.
    Zweig(u8),
    /// „Für jeden“ ist durch.
    Fertig,
}

async fn bot_senden(
    lauf: &mut Lauf<'_>,
    tx: &mut PgConnection,
    body: String,
    antwort_auf: Option<Uuid>,
) -> Result<Option<Uuid>, String> {
    let metadata = json!({ "bot": lauf.bot.kennzeichen() });
    bot_senden_mit(lauf, tx, body, antwort_auf, metadata).await
}

async fn bot_senden_mit(
    lauf: &mut Lauf<'_>,
    tx: &mut PgConnection,
    body: String,
    antwort_auf: Option<Uuid>,
    metadata: Value,
) -> Result<Option<Uuid>, String> {
    let body = body.trim().to_string();
    if body.is_empty() {
        lauf.schritte.push("Leerer Text – nichts gesendet".into());
        return Ok(None);
    }
    if lauf.gesendet >= NACHRICHTEN_JE_LAUF {
        return Err(format!(
            "Mehr als {NACHRICHTEN_JE_LAUF} Nachrichten in einem Lauf"
        ));
    }
    lauf.gesendet += 1;
    lauf.nachrichten.push(body.clone());
    if lauf.modus == Modus::Test {
        return Ok(None);
    }
    bremse(lauf, tx).await?;
    // Verschlüsselter Chat: verschlüsselt senden – nie im Klartext.
    let mut metadata = metadata;
    let (body, suchindex) = crate::services::verschluesselung::bots::bot_nachricht(
        tx,
        lauf.bot.conversation_id,
        lauf.bot.id,
        body,
        &mut metadata,
    )
    .await?;
    let strang = strang_des_laufs(lauf);
    let angelegt = crate::services::messages::nachricht_anlegen_im_strang(
        tx,
        NewMessage {
            conversation_id: lauf.bot.conversation_id,
            sender_id: None,
            r#type: "text".into(),
            body,
            attachment_ids: Vec::new(),
            reply_to_id: antwort_auf,
            client_id: None,
            metadata,
            silent: false,
        },
        strang,
    )
    .await
    .map_err(text_fehler)?;
    let id = angelegt.id();
    sqlx::query("update messages set bot_id = $1 where id = $2")
        .bind(lauf.bot.id)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(text_fehler)?;
    if let Some(token) = suchindex {
        crate::services::verschluesselung::bots::suchindex_ablegen(tx, id, &token)
            .await
            .map_err(text_fehler)?;
    }
    lauf.angelegt.push(angelegt);
    Ok(Some(id))
}

/// Höchstens [`BREMSE_JE_MINUTE`] Nachrichten je Bot (und damit Chat) und
/// Minute – gezählt in der Datenbank, also über alle Instanzen.
async fn bremse(lauf: &Lauf<'_>, tx: &mut PgConnection) -> Result<(), String> {
    let zahl: i64 = sqlx::query_scalar(
        "select count(*) from messages where bot_id = $1 and created_at > now() - interval '1 minute'",
    )
    .bind(lauf.bot.id)
    .fetch_one(&mut *tx)
    .await
    .map_err(text_fehler)?;
    if zahl + 1 > BREMSE_JE_MINUTE {
        return Err(format!(
            "Bremse: höchstens {BREMSE_JE_MINUTE} Nachrichten je Minute"
        ));
    }
    Ok(())
}

async fn metadaten_ergaenzen(
    tx: &mut PgConnection,
    nachricht: Uuid,
    chat: Uuid,
    schluessel: &str,
    eintrag: Value,
    als_liste: bool,
) -> Result<bool, String> {
    let sql = if als_liste {
        "update messages
            set metadata = jsonb_set(metadata, array[$3::text],
                                     coalesce(metadata -> $3, '[]'::jsonb) || $4::jsonb)
          where id = $1 and conversation_id = $2 and deleted_at is null"
    } else {
        "update messages set metadata = jsonb_set(metadata, array[$3::text], $4::jsonb)
          where id = $1 and conversation_id = $2 and deleted_at is null"
    };
    let n = sqlx::query(sql)
        .bind(nachricht)
        .bind(chat)
        .bind(schluessel)
        .bind(if als_liste { json!([eintrag]) } else { eintrag })
        .execute(&mut *tx)
        .await
        .map_err(text_fehler)?
        .rows_affected();
    Ok(n == 1)
}

async fn aktion_ausfuehren(
    lauf: &mut Lauf<'_>,
    tx: &mut PgConnection,
    liste: &[Aktion],
    kanten: &[Kante],
    index: usize,
) -> Result<Weiter, String> {
    let aktion = &liste[index];
    let chat = lauf.bot.conversation_id;
    match &aktion.art {
        AktionArt::Senden { text } => {
            let body = lauf.rendern(text);
            bot_senden(lauf, tx, body, None).await?;
            lauf.schritte.push("Nachricht gesendet".into());
        }
        AktionArt::Antworten { text } => {
            let body = lauf.rendern(text);
            let bezug = lauf.ereignis.nachricht_id;
            bot_senden(lauf, tx, body, bezug).await?;
            lauf.schritte.push("Geantwortet".into());
        }
        AktionArt::Reagieren { emoji } => {
            if let Some(id) = lauf.ereignis.nachricht_id {
                if lauf.modus == Modus::Echt
                    && metadaten_ergaenzen(
                        tx,
                        id,
                        chat,
                        "botReaktionen",
                        json!({ "emoji": emoji, "bot": lauf.bot.kennzeichen() }),
                        true,
                    )
                    .await?
                {
                    lauf.neu_ausspielen.push(id);
                }
                lauf.schritte.push(format!("Mit {emoji} reagiert"));
            }
        }
        AktionArt::Markieren { grund } => {
            if let Some(id) = lauf.ereignis.nachricht_id {
                let grund = grund.as_deref().map(|g| lauf.rendern(g));
                if lauf.modus == Modus::Echt
                    && metadaten_ergaenzen(
                        tx,
                        id,
                        chat,
                        "botMarkiert",
                        json!({ "id": lauf.bot.id, "name": lauf.bot.name, "grund": grund }),
                        false,
                    )
                    .await?
                {
                    lauf.neu_ausspielen.push(id);
                }
                lauf.schritte.push("Nachricht markiert".into());
            }
        }
        AktionArt::Ausblenden => {
            if let Some(id) = lauf.ereignis.nachricht_id {
                if lauf.modus == Modus::Echt {
                    let n = sqlx::query(
                        "update messages set deleted_at = now(), body = null,
                                metadata = jsonb_build_object('botAusgeblendet', $3::jsonb)
                          where id = $1 and conversation_id = $2 and deleted_at is null",
                    )
                    .bind(id)
                    .bind(chat)
                    .bind(lauf.bot.kennzeichen())
                    .execute(&mut *tx)
                    .await
                    .map_err(text_fehler)?
                    .rows_affected();
                    if n == 1 {
                        lauf.geloescht.push(id);
                    }
                }
                lauf.schritte.push("Nachricht ausgeblendet".into());
            }
        }
        AktionArt::Umfrage {
            frage,
            optionen,
            mehrfach,
            endet_nach_stunden,
        } => {
            let frage = lauf.rendern(frage);
            lauf.nachrichten.push(format!("📊 {frage}"));
            lauf.schritte.push("Umfrage angelegt".into());
            if lauf.modus == Modus::Echt {
                umfrage_anlegen(lauf, tx, &frage, optionen, *mehrfach, *endet_nach_stunden).await?;
            }
        }
        AktionArt::Termin {
            titel,
            in_tagen,
            uhrzeit,
            dauer_minuten,
            zeitzone,
        } => {
            lauf.teuer()?;
            let titel = lauf.rendern(titel);
            lauf.schritte.push(format!("Termin „{titel}“ angelegt"));
            if lauf.modus == Modus::Echt {
                termin_anlegen(
                    lauf,
                    tx,
                    &titel,
                    *in_tagen,
                    uhrzeit,
                    *dauer_minuten,
                    zeitzone,
                    &aktion.id,
                )
                .await?;
            }
        }
        AktionArt::Erinnern { text, in_minuten } => {
            lauf.teuer()?;
            let body = lauf.rendern(text);
            lauf.schritte
                .push(format!("Erinnerung in {in_minuten} min vorgemerkt"));
            if lauf.modus == Modus::Echt {
                sqlx::query(
                    "insert into bot_auftraege (id, bot_id, conversation_id, faellig, text)
                     values ($1, $2, $3, now() + make_interval(mins => $4), $5)",
                )
                .bind(Uuid::now_v7())
                .bind(lauf.bot.id)
                .bind(chat)
                .bind(*in_minuten as i32)
                .bind(body)
                .execute(&mut *tx)
                .await
                .map_err(text_fehler)?;
            }
        }
        AktionArt::LangsamerModus { sekunden, minuten } => {
            lauf.schritte
                .push(format!("Langsamer Modus {sekunden} s für {minuten} min"));
            if lauf.modus == Modus::Test {
                return Ok(Weiter::Normal);
            }
            sqlx::query(
                "update conversations
                    set bot_langsam_s = $2, bot_langsam_bis = now() + make_interval(mins => $3)
                  where id = $1",
            )
            .bind(chat)
            .bind(*sekunden as i32)
            .bind(*minuten as i32)
            .execute(&mut *tx)
            .await
            .map_err(text_fehler)?;
            // Wer den Spam ausgelöst hat, wartet sofort – nicht erst nach
            // seiner nächsten Nachricht.
            if let Some(person) = lauf.ereignis.person {
                sqlx::query(
                    "update conversation_members set zuletzt_gesendet = now()
                      where conversation_id = $1 and user_id = $2",
                )
                .bind(chat)
                .bind(person)
                .execute(&mut *tx)
                .await
                .map_err(text_fehler)?;
            }
        }
        AktionArt::Warten {
            frage,
            variable,
            sekunden,
        } => {
            let body = lauf.rendern(frage);
            let bezug = lauf.ereignis.nachricht_id;
            bot_senden(lauf, tx, body, bezug).await?;
            let Some(person) = lauf.ereignis.person else {
                lauf.schritte
                    .push("Frage gestellt (ohne Person – keine Antwort erwartet)".into());
                return Ok(Weiter::Halt);
            };
            let folgt = fortsetzung(lauf, liste, index);
            if lauf.modus == Modus::Test {
                lauf.schritte
                    .push(format!("Würde {sekunden} s auf die Antwort warten"));
                return Ok(Weiter::Halt);
            }
            sqlx::query(
                "insert into bot_warten (bot_id, conversation_id, user_id, regel_id, knoten_id,
                                         variable, bis)
                 values ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))
                 on conflict (bot_id, conversation_id, user_id)
                   do update set regel_id = excluded.regel_id, knoten_id = excluded.knoten_id,
                                 variable = excluded.variable, bis = excluded.bis",
            )
            .bind(lauf.bot.id)
            .bind(chat)
            .bind(person)
            .bind(&lauf.regel.id)
            .bind(folgt)
            .bind(variable)
            .bind(f64::from(*sekunden))
            .execute(&mut *tx)
            .await
            .map_err(text_fehler)?;
            lauf.schritte
                .push(format!("Frage gestellt, wartet {sekunden} s auf Antwort"));
            return Ok(Weiter::Halt);
        }
        AktionArt::Merken {
            name,
            wert,
            bereich,
            ablauf,
        } => {
            let wert = lauf.rendern(wert);
            let sekunden = ablauf.map(|a| u64::from(a.dauer) * a.einheit.sekunden());
            lauf.setzen(tx, *bereich, name, json!(wert), sekunden)
                .await?;
            lauf.schritte.push(match sekunden {
                Some(s) => format!("„{name}“ gemerkt (läuft nach {s} s ab)"),
                None => format!("„{name}“ gemerkt"),
            });
        }
        AktionArt::Zaehlen { name, um, bereich } => {
            let bisher = lauf
                .wert(*bereich, name)
                .and_then(|w| {
                    w.as_i64()
                        .or_else(|| w.as_str().and_then(|s| s.trim().parse().ok()))
                })
                .unwrap_or(0);
            let neu = bisher.saturating_add(*um);
            lauf.setzen(tx, *bereich, name, json!(neu), None).await?;
            lauf.werte.insert("ergebnis".into(), neu.to_string());
            lauf.schritte.push(format!("„{name}“ = {neu}"));
        }
        AktionArt::Liste { name, tun } => {
            let mut eintraege: Vec<Value> = lauf
                .chat_werte
                .get(name)
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let person = lauf.ereignis.person.map(|p| p.to_string());
            let personenname = lauf.werte.get("name").cloned().unwrap_or_default();
            let drin = |l: &[Value], p: &str| {
                l.iter()
                    .any(|e| e.get("id").and_then(Value::as_str) == Some(p))
            };
            match (tun, &person) {
                (ListeTun::Eintragen, Some(p)) if !drin(&eintraege, p) => {
                    if eintraege.len() >= 200 {
                        return Err("Liste ist voll (200)".into());
                    }
                    eintraege.push(json!({ "id": p, "name": personenname }));
                }
                (ListeTun::Austragen, Some(p)) => {
                    eintraege.retain(|e| e.get("id").and_then(Value::as_str) != Some(p.as_str()));
                }
                (ListeTun::Leeren, _) => eintraege.clear(),
                _ => {}
            }
            if !matches!(tun, ListeTun::Zeigen) {
                lauf.schreiben(tx, "chat", name, &Value::Array(eintraege.clone()))
                    .await?;
                lauf.chat_werte
                    .insert(name.clone(), Value::Array(eintraege.clone()));
            }
            lauf.werte.insert("liste".into(), liste_text(&eintraege));
            lauf.werte
                .insert("anzahl".into(), eintraege.len().to_string());
            lauf.schritte
                .push(format!("Liste „{name}“: {} Einträge", eintraege.len()));
        }
        AktionArt::Wuerfeln { seiten, text } => {
            let zahl = rand::rng().random_range(1..=*seiten);
            lauf.werte.insert("ergebnis".into(), zahl.to_string());
            lauf.schritte.push(format!("Gewürfelt: {zahl}"));
            if let Some(t) = text {
                let body = lauf.rendern(t);
                bot_senden(lauf, tx, body, None).await?;
            }
        }
        AktionArt::Zufall { optionen, text } => {
            let auswahl: Vec<String> = if optionen.is_empty() {
                sqlx::query_scalar(
                    "select coalesce(nullif(cm.nickname, ''), u.display_name)
                       from conversation_members cm join users u on u.id = cm.user_id
                      where cm.conversation_id = $1",
                )
                .bind(chat)
                .fetch_all(&mut *tx)
                .await
                .map_err(text_fehler)?
            } else {
                optionen.iter().map(|o| lauf.rendern(o)).collect()
            };
            let ergebnis = if auswahl.is_empty() {
                String::new()
            } else {
                auswahl[rand::rng().random_range(0..auswahl.len())].clone()
            };
            lauf.schritte.push(format!("Zufällig gewählt: {ergebnis}"));
            lauf.werte.insert("ergebnis".into(), ergebnis);
            if let Some(t) = text {
                let body = lauf.rendern(t);
                bot_senden(lauf, tx, body, None).await?;
            }
        }
        AktionArt::Ausgaben { text } => {
            ausgaben_zusammenfassen(lauf, tx).await?;
            let vorlage = text.clone().unwrap_or_else(|| {
                "💶 Ausgaben im {monat}: {summe} in {anzahl} Posten.\n{ausgaben}".into()
            });
            let body = lauf.rendern(&vorlage);
            bot_senden(lauf, tx, body, None).await?;
            lauf.schritte.push("Ausgaben zusammengefasst".into());
        }
        AktionArt::Http { url, text } => {
            lauf.teuer()?;
            crate::services::verschluesselung::bots::nach_aussen_gesperrt(
                tx,
                lauf.bot.conversation_id,
            )
            .await?;
            let body = text.as_deref().map(|t| lauf.rendern(t)).unwrap_or_default();
            if lauf.modus == Modus::Test {
                lauf.schritte.push(format!("Würde {url} aufrufen"));
            } else {
                let status = http_aufrufen(url, lauf.bot, &body).await?;
                lauf.werte.insert("ergebnis".into(), status.to_string());
                lauf.schritte.push(format!("{url} aufgerufen: {status}"));
            }
        }
        AktionArt::Email {
            betreff,
            text,
            an,
            mitglieder,
        } => {
            lauf.teuer()?;
            crate::services::verschluesselung::bots::nach_aussen_gesperrt(
                tx,
                lauf.bot.conversation_id,
            )
            .await?;
            let betreff = lauf.rendern(betreff);
            let text = lauf.rendern(text);
            mail_senden(lauf, tx, &betreff, &text, *an, mitglieder).await?;
        }
        AktionArt::Verzoegern { dauer, einheit } => {
            let sekunden = u64::from(*dauer) * einheit.sekunden();
            if lauf.modus == Modus::Test {
                lauf.schritte
                    .push(format!("Würde {sekunden} s warten und dann weitermachen"));
                return Ok(Weiter::Halt);
            }
            let kontext = json!({
                "art": lauf.ereignis.art,
                "person": lauf.ereignis.person,
                "nachrichtId": lauf.ereignis.nachricht_id,
                "text": lauf.ereignis.text,
                "args": lauf.ereignis.args,
                "daten": lauf.ereignis.daten,
            });
            sqlx::query(
                "insert into bot_auftraege (id, bot_id, conversation_id, faellig, text,
                                            regel_id, knoten_id, kontext)
                 values ($1, $2, $3, now() + make_interval(secs => $4), '', $5, $6, $7)",
            )
            .bind(Uuid::now_v7())
            .bind(lauf.bot.id)
            .bind(chat)
            .bind(sekunden as f64)
            .bind(&lauf.regel.id)
            .bind(fortsetzung(lauf, liste, index))
            .bind(kontext)
            .execute(&mut *tx)
            .await
            .map_err(text_fehler)?;
            lauf.schritte
                .push(format!("Wartet {sekunden} s, dann geht es weiter"));
            return Ok(Weiter::Halt);
        }
        AktionArt::Knoepfe {
            text,
            knoepfe,
            einmal,
        } => {
            let body = lauf.rendern(text);
            let beschriftungen: Vec<String> = knoepfe
                .iter()
                .map(|k| {
                    lauf.rendern(k)
                        .trim()
                        .chars()
                        .take(regeln::KNOPF_TEXT_MAX)
                        .collect()
                })
                .collect();
            let metadata = json!({
                "bot": lauf.bot.kennzeichen(),
                "botKnoepfe": { "knoepfe": beschriftungen, "einmal": einmal },
            });
            bot_senden_mit(lauf, tx, body, None, metadata).await?;
            lauf.schritte
                .push(format!("Nachricht mit {} Knöpfen gesendet", knoepfe.len()));
        }
        AktionArt::Rechnen {
            a,
            op,
            b,
            stellen,
            variable,
            bereich,
        } => {
            let x = lauf.operand(a)?;
            let y = if op.zweistellig() {
                lauf.operand(b)?
            } else {
                0.0
            };
            let (z, feste) = text::rechnen(*op, x, y, *stellen)?;
            let ergebnis = text::zahl_text(z, feste);
            if let Some(v) = variable {
                lauf.setzen(tx, *bereich, v, json!(ergebnis), None).await?;
            }
            lauf.schritte.push(format!("Gerechnet: {ergebnis}"));
            lauf.werte.insert("ergebnis".into(), ergebnis);
        }
        AktionArt::Abrufen {
            url,
            pfad,
            variable,
            bereich,
        } => {
            lauf.teuer()?;
            crate::services::verschluesselung::bots::nach_aussen_gesperrt(
                tx,
                lauf.bot.conversation_id,
            )
            .await?;
            let adresse = url_rendern(lauf, url);
            let (status, wert) = abrufen(&adresse, pfad.as_deref()).await?;
            lauf.setzen(tx, *bereich, variable, wert, None).await?;
            lauf.werte.insert("ergebnis".into(), status.to_string());
            lauf.schritte
                .push(format!("Daten abgerufen ({status}) → „{variable}“"));
        }
        AktionArt::TextBearbeiten {
            op,
            text: vorlage,
            variable,
            bereich,
            suche,
            ersatz,
            trenner,
            von,
            bis,
        } => {
            let eingabe = lauf.rendern(vorlage);
            let suche = lauf.rendern(suche);
            let ersatz = lauf.rendern(ersatz);
            let ergebnis = if *op == regeln::TextArt::Anhaengen {
                let alt = variable
                    .as_deref()
                    .and_then(|v| lauf.wert(*bereich, v))
                    .map(wert_als_text)
                    .unwrap_or_default();
                let trenner = trenner.clone().unwrap_or_else(|| "\n".into());
                text::TextErgebnis::Text(if alt.is_empty() {
                    eingabe
                } else {
                    format!("{alt}{trenner}{eingabe}")
                })
            } else {
                text::bearbeiten(
                    *op,
                    &eingabe,
                    &suche,
                    &ersatz,
                    trenner.as_deref(),
                    *von,
                    *bis,
                )
            };
            let (wert, anzeige) = match ergebnis {
                text::TextErgebnis::Text(t) => (json!(t), t),
                text::TextErgebnis::Liste(l) => {
                    let n = l.len().to_string();
                    lauf.werte.insert("anzahl".into(), n.clone());
                    (json!(l), n)
                }
            };
            if let Some(v) = variable {
                lauf.setzen(tx, *bereich, v, wert, None).await?;
            }
            lauf.schritte.push("Text bearbeitet".into());
            lauf.werte.insert("ergebnis".into(), anzeige);
        }
        AktionArt::Zaehler {
            name,
            zeitraum,
            bereich,
        } => {
            let n = zaehler_stand(lauf, *bereich, name, *zeitraum) + 1;
            let schluessel = zeitraum_schluessel(lauf, *zeitraum);
            lauf.setzen(tx, *bereich, name, json!({ "z": schluessel, "n": n }), None)
                .await?;
            lauf.werte.insert("ergebnis".into(), n.to_string());
            lauf.schritte
                .push(format!("„{name}“: {n}. Mal im Zeitraum"));
        }
        AktionArt::Zufallsweiche { gewichte } => {
            let summe: u32 = gewichte.iter().sum();
            let mut wurf = rand::rng().random_range(0..summe.max(1));
            let mut weg = 0usize;
            for (i, g) in gewichte.iter().enumerate() {
                if wurf < *g {
                    weg = i;
                    break;
                }
                wurf -= g;
            }
            lauf.schritte
                .push(format!("Zufallsweiche: Weg {}", weg + 1));
            return Ok(Weiter::Zweig(weg as u8));
        }
        AktionArt::FuerJeden {
            quelle,
            name,
            trenner,
            bereich,
            teilablauf,
            max,
        } => {
            let eintraege = eintraege_holen(
                lauf,
                tx,
                *quelle,
                name.as_deref(),
                trenner.as_deref(),
                *bereich,
            )
            .await?;
            let grenze = max
                .unwrap_or(regeln::DURCHGAENGE_MAX)
                .min(regeln::DURCHGAENGE_MAX) as usize;
            let gesamt = eintraege.len();
            let teil = match teilablauf {
                Some(t) => Some(teil_finden(lauf, t)?),
                None => None,
            };
            let vorher = (
                lauf.werte.get("eintrag").cloned(),
                lauf.werte.get("nr").cloned(),
                lauf.eintrag.take(),
            );
            lauf.werte
                .insert("anzahl".into(), gesamt.min(grenze).to_string());
            for (i, e) in eintraege.into_iter().take(grenze).enumerate() {
                let text = e
                    .get("name")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .unwrap_or_else(|| wert_als_text(&e));
                lauf.werte.insert("eintrag".into(), text);
                lauf.werte.insert("nr".into(), (i + 1).to_string());
                lauf.eintrag = Some(e);
                fluss_lauf(
                    lauf,
                    tx,
                    liste,
                    kanten,
                    Some(format!("aus:{}:jeder", liste[index].id)),
                )
                .await?;
                if let Some(t) = &teil {
                    teil_ausfuehren(lauf, tx, t).await?;
                }
            }
            let (e, n, w) = vorher;
            for (k, v) in [("eintrag", e), ("nr", n)] {
                match v {
                    Some(v) => lauf.werte.insert(k.into(), v),
                    None => lauf.werte.remove(k),
                };
            }
            lauf.eintrag = w;
            lauf.schritte.push(if gesamt > grenze {
                format!("Für jeden: {grenze} von {gesamt} Einträgen (Grenze)")
            } else {
                format!("Für jeden: {gesamt} Einträge")
            });
            return Ok(Weiter::Fertig);
        }
        AktionArt::Teilablauf { teilablauf } => {
            let t = teil_finden(lauf, teilablauf)?;
            lauf.schritte.push(format!("Teilablauf „{}“", t.name));
            teil_ausfuehren(lauf, tx, &t).await?;
        }
        AktionArt::Verzweigen {
            bedingung, nicht, ..
        } => {
            let gilt = bedingung_gilt(lauf, tx, bedingung)
                .await
                .map_err(text_fehler)?
                != *nicht;
            lauf.schritte.push(
                if gilt {
                    "Bedingung: ja"
                } else {
                    "Bedingung: nein"
                }
                .into(),
            );
            return Ok(Weiter::Bedingung(gilt));
        }
    }
    Ok(Weiter::Normal)
}

/// Einen Teilablauf (geteilt, ohne Kopie der Kästchen) nach Kennung.
fn teil_finden(lauf: &Lauf<'_>, id: &str) -> Result<TeilRef, String> {
    let teile = lauf.teile.clone();
    let i = teile
        .iter()
        .position(|t| t.id == id)
        .ok_or_else(|| format!("Unbekannter Teilablauf „{id}“"))?;
    Ok(TeilRef { teile, i })
}

/// Ein Teilablauf aus dem geteilten Regelwerk des Laufs.
struct TeilRef {
    teile: std::sync::Arc<Vec<Teilablauf>>,
    i: usize,
}

impl std::ops::Deref for TeilRef {
    type Target = Teilablauf;
    fn deref(&self) -> &Teilablauf {
        &self.teile[self.i]
    }
}

/// Führt einen Teilablauf aus – höchstens [`regeln::TEIL_TIEFE`] tief, mit
/// demselben Budget wie der ganze Lauf.
async fn teil_ausfuehren(
    lauf: &mut Lauf<'_>,
    tx: &mut PgConnection,
    t: &Teilablauf,
) -> Result<(), String> {
    if lauf.tiefe >= regeln::TEIL_TIEFE {
        return Err(format!(
            "Teilabläufe höchstens {} Ebenen tief",
            regeln::TEIL_TIEFE
        ));
    }
    lauf.tiefe += 1;
    let ergebnis = fluss_lauf(lauf, tx, &t.aktionen, &t.kanten, None).await;
    lauf.tiefe -= 1;
    ergebnis
}

/// Die Einträge für „Für jeden“: Anmeldeliste, Variable (JSON-Liste oder
/// Text mit Trenner) oder die Mitglieder des Chats.
async fn eintraege_holen(
    lauf: &Lauf<'_>,
    tx: &mut PgConnection,
    quelle: JedenQuelle,
    name: Option<&str>,
    trenner: Option<&str>,
    bereich: Bereich,
) -> Result<Vec<Value>, String> {
    let name = name.unwrap_or_default();
    Ok(match quelle {
        JedenQuelle::Liste => lauf
            .chat_werte
            .get(name)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        JedenQuelle::Variable => match lauf.wert(bereich, name) {
            Some(Value::Array(l)) => l.clone(),
            Some(w) => {
                let trenner = trenner.filter(|t| !t.is_empty()).unwrap_or(",");
                wert_als_text(w)
                    .split(trenner)
                    .map(str::trim)
                    .filter(|t| !t.is_empty())
                    .map(|t| json!(t))
                    .collect()
            }
            None => Vec::new(),
        },
        JedenQuelle::Mitglieder => {
            let zeilen: Vec<(Uuid, String)> = sqlx::query_as(
                "select u.id, coalesce(nullif(cm.nickname, ''), u.display_name)
                   from conversation_members cm join users u on u.id = cm.user_id
                  where cm.conversation_id = $1
                  order by 2 limit $2",
            )
            .bind(lauf.bot.conversation_id)
            .bind(i64::from(regeln::DURCHGAENGE_MAX) + 1)
            .fetch_all(&mut *tx)
            .await
            .map_err(text_fehler)?;
            zeilen
                .into_iter()
                .map(|(id, name)| json!({ "id": id, "name": name }))
                .collect()
        }
    })
}

/// Die Adresse von „Daten abrufen“ mit eingesetzten Platzhaltern – die
/// eingesetzten Werte URL-kodiert, damit sie Pfad und Host nicht verändern.
fn url_rendern(lauf: &Lauf<'_>, vorlage: &str) -> String {
    let mut aus = String::new();
    let mut rest = vorlage;
    while let Some(a) = rest.find('{') {
        let Some(e) = rest[a..].find('}') else {
            break;
        };
        aus.push_str(&rest[..a]);
        let roh = &rest[a..=a + e];
        let wert = lauf.rendern(roh);
        aus.extend(url::form_urlencoded::byte_serialize(wert.as_bytes()));
        rest = &rest[a + e + 1..];
    }
    aus.push_str(rest);
    aus
}

/// GET an eine freigegebene Adresse: das Feld `pfad` aus der JSON-Antwort
/// (Listen und Objekte bleiben JSON) oder der Text (höchstens 2000 Zeichen).
async fn abrufen(adresse: &str, pfad: Option<&str>) -> Result<(u16, Value), String> {
    let url = url::Url::parse(adresse).map_err(|_| "Adresse ungültig".to_string())?;
    if !http_erlaubt(&url, &http_freigabe()) {
        return Err(format!(
            "Ziel „{}“ ist nicht freigegeben (BOT_HTTP_FREIGABE)",
            url.host_str().unwrap_or("?")
        ));
    }
    let (status, bytes) = super::messages::linkvorschau::daten_holen(url)
        .await
        .map_err(|f| match f {
            super::messages::linkvorschau::Fehler::Verboten(grund) => grund.to_string(),
            super::messages::linkvorschau::Fehler::NichtErreichbar(grund) => grund,
        })?;
    let wert = match pfad.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => {
            let json: Value =
                serde_json::from_slice(&bytes).map_err(|_| "Antwort ist kein JSON".to_string())?;
            match text::json_pfad(&json, p) {
                Some(Value::String(s)) => json!(s.chars().take(2000).collect::<String>()),
                Some(Value::Array(l)) => Value::Array(
                    l.iter()
                        .take(regeln::DURCHGAENGE_MAX as usize)
                        .cloned()
                        .collect(),
                ),
                Some(w) => w.clone(),
                None => json!(""),
            }
        }
        None => json!(String::from_utf8_lossy(&bytes)
            .chars()
            .take(2000)
            .collect::<String>()),
    };
    Ok((status, wert))
}

/// „E-Mail senden“: nur an Mitglieder des Chats mit BESTÄTIGTER Adresse, die
/// „E-Mails von Bots“ nicht abgeschaltet haben (`settings.mail.bots`,
/// Standard an), gebremst je Bot und je Empfänger. Eingereiht in der
/// Transaktion des Laufs – rollt der Lauf zurück, geht auch keine Mail raus.
async fn mail_senden(
    lauf: &mut Lauf<'_>,
    tx: &mut PgConnection,
    betreff: &str,
    text: &str,
    an: MailAn,
    mitglieder: &[Uuid],
) -> Result<(), String> {
    let chat = lauf.bot.conversation_id;
    let ids: Vec<Uuid> = match an {
        MailAn::Ausloeser => lauf.ereignis.person.into_iter().collect(),
        MailAn::Mitglieder => mitglieder.to_vec(),
        MailAn::Alle => Vec::new(),
    };
    if an != MailAn::Alle && ids.is_empty() {
        lauf.schritte
            .push("Keine Person zum Anschreiben – keine E-Mail".into());
        return Ok(());
    }
    // WARUM die Mitgliedschaft hier statt beim Speichern: Wer den Chat
    // verlassen hat, bekommt ab sofort nichts mehr – auch wenn die Regel ihn
    // noch nennt.
    let ziele: Vec<(Uuid, String, String)> = sqlx::query_as(
        "select u.id, u.email, u.display_name from users u
           join conversation_members m on m.user_id = u.id and m.conversation_id = $1
          where ($2 or u.id = any($3))
            and u.email is not null and u.email_bestaetigt_at is not null
            and coalesce((u.settings -> 'mail' ->> 'bots')::boolean, true)
          order by u.id
          limit 200",
    )
    .bind(chat)
    .bind(an == MailAn::Alle)
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(text_fehler)?;
    if ziele.is_empty() {
        lauf.schritte
            .push("Niemand mit bestätigter Adresse – keine E-Mail".into());
        return Ok(());
    }
    if lauf.modus == Modus::Test {
        lauf.schritte.push(format!(
            "Würde eine E-Mail an {} Person(en) schicken",
            ziele.len()
        ));
        return Ok(());
    }
    sqlx::query("delete from bot_mails where created_at < now() - interval '2 days'")
        .execute(&mut *tx)
        .await
        .map_err(text_fehler)?;
    let mut heute: i64 = sqlx::query_scalar(
        "select count(*) from bot_mails where bot_id = $1 and created_at > now() - interval '1 day'",
    )
    .bind(lauf.bot.id)
    .fetch_one(&mut *tx)
    .await
    .map_err(text_fehler)?;
    let chat_name = lauf.rendern("{chat}");
    let mut gesendet = 0;
    let mut gebremst = 0;
    for (id, email, name) in ziele {
        if heute >= MAILS_JE_BOT_TAG {
            gebremst += 1;
            continue;
        }
        let empfaenger_heute: i64 = sqlx::query_scalar(
            "select count(*) from bot_mails where user_id = $1 and created_at > now() - interval '1 day'",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(text_fehler)?;
        if empfaenger_heute >= MAILS_JE_EMPFAENGER_TAG {
            gebremst += 1;
            continue;
        }
        let eingereiht = crate::mail::einreihen(
            tx,
            &lauf.state.config.mail,
            crate::mail::NeueMail {
                user_id: Some(id),
                an: &email,
                vorlage: "bot_nachricht",
                werte: json!({
                    "name": name,
                    "betreff": betreff,
                    "text": text,
                    "bot": lauf.bot.name,
                    "chat": chat_name,
                    "pfad": format!("/chats/{chat}"),
                }),
                token_id: None,
                anhaenge: Vec::new(),
            },
        )
        .await
        .map_err(text_fehler)?;
        if !eingereiht {
            gebremst += 1;
            continue;
        }
        sqlx::query("insert into bot_mails (id, bot_id, user_id) values ($1, $2, $3)")
            .bind(Uuid::now_v7())
            .bind(lauf.bot.id)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(text_fehler)?;
        heute += 1;
        gesendet += 1;
    }
    lauf.schritte.push(if gebremst > 0 {
        format!("E-Mail an {gesendet} Person(en), {gebremst} ausgelassen (Grenze)")
    } else {
        format!("E-Mail an {gesendet} Person(en)")
    });
    Ok(())
}

/// Eine Umfrage samt Karte in der Transaktion des Laufs. Wie
/// `polls::create_poll`, nur mit dem Bot als Absender der Karte; die Umfrage
/// selbst gehört dem Ersteller des Bots (er kann sie schliessen).
async fn umfrage_anlegen(
    lauf: &mut Lauf<'_>,
    tx: &mut PgConnection,
    frage: &str,
    optionen: &[String],
    mehrfach: bool,
    endet_nach_stunden: Option<u32>,
) -> Result<(), String> {
    if lauf.gesendet >= NACHRICHTEN_JE_LAUF {
        return Err(format!(
            "Mehr als {NACHRICHTEN_JE_LAUF} Nachrichten in einem Lauf"
        ));
    }
    lauf.gesendet += 1;
    bremse(lauf, tx).await?;
    let poll_id = Uuid::now_v7();
    sqlx::query(
        "insert into polls (id, conversation_id, created_by, kind, question, multiple, closes_at)
         values ($1, $2, $3, 'choice', $4, $5,
                 case when $6::int is null then null else now() + make_interval(hours => $6) end)",
    )
    .bind(poll_id)
    .bind(lauf.bot.conversation_id)
    .bind(lauf.bot.created_by)
    .bind(frage)
    .bind(mehrfach)
    .bind(endet_nach_stunden.map(|h| h as i32))
    .execute(&mut *tx)
    .await
    .map_err(text_fehler)?;
    for (position, option) in optionen.iter().enumerate() {
        sqlx::query(
            "insert into poll_options (id, poll_id, label, position, created_by)
             values ($1, $2, $3, $4, $5)",
        )
        .bind(Uuid::now_v7())
        .bind(poll_id)
        .bind(lauf.rendern(option))
        .bind(position as i32)
        .bind(lauf.bot.created_by)
        .execute(&mut *tx)
        .await
        .map_err(text_fehler)?;
    }
    let karte = nachricht_anlegen(
        tx,
        NewMessage {
            conversation_id: lauf.bot.conversation_id,
            sender_id: None,
            r#type: "poll".into(),
            body: None,
            attachment_ids: Vec::new(),
            reply_to_id: None,
            client_id: None,
            metadata: json!({ "pollId": poll_id, "bot": lauf.bot.kennzeichen() }),
            silent: false,
        },
    )
    .await
    .map_err(text_fehler)?;
    sqlx::query("update messages set bot_id = $1 where id = $2")
        .bind(lauf.bot.id)
        .bind(karte.id())
        .execute(&mut *tx)
        .await
        .map_err(text_fehler)?;
    sqlx::query("update polls set message_id = $1 where id = $2")
        .bind(karte.id())
        .bind(poll_id)
        .execute(&mut *tx)
        .await
        .map_err(text_fehler)?;
    lauf.angelegt.push(karte);
    Ok(())
}

/// Einen Termin über das Kalender-Modul anlegen.
///
/// Das Kalender-Modul hat seine eigene, zweiphasige Transaktion; der Termin
/// steht also nicht in der des Laufs. Damit ein wiederholter Lauf (Absturz,
/// Neuversuch des Zeitplans) keinen zweiten Termin anlegt, trägt er einen
/// festen Wiederholungsschlüssel aus Lauf und Schritt.
#[allow(clippy::too_many_arguments)]
async fn termin_anlegen(
    lauf: &mut Lauf<'_>,
    tx: &mut PgConnection,
    titel: &str,
    in_tagen: u32,
    uhrzeit: &str,
    dauer_minuten: u32,
    zeitzone: &str,
    knoten: &str,
) -> Result<(), String> {
    let ersteller = lauf
        .bot
        .created_by
        .ok_or_else(|| "Der Ersteller des Bots gibt es nicht mehr".to_string())?;
    let minuten = regeln::uhrzeit_lesen(uhrzeit).unwrap_or(0);
    let heute = zeit_lokal(tx, zeitzone).await.map_err(text_fehler)?.date();
    let lokal = (heute + chrono::Duration::days(i64::from(in_tagen)))
        .and_hms_opt(minuten / 60, minuten % 60, 0)
        .ok_or("Uhrzeit ungültig")?;
    let beginn = nach_utc(tx, lokal, zeitzone).await.map_err(text_fehler)?;
    let ende = beginn + chrono::Duration::minutes(i64::from(dauer_minuten));
    super::calendar::create_event(
        lauf.state,
        super::calendar::NewEvent {
            conversation_id: Some(lauf.bot.conversation_id),
            created_by: ersteller,
            title: titel.to_string(),
            description: Some(format!("Angelegt vom Bot „{}“", lauf.bot.name)),
            location: None,
            starts_at: beginn,
            ends_at: ende,
            all_day: false,
            rrule: None,
            zeitzone: None,
            color: None,
            reminder_minutes: Vec::new(),
            source_poll_id: None,
            status: "confirmed".into(),
            poll_id: None,
            attendee_ids: Vec::new(),
            attendee_statuses: HashMap::new(),
            announce: Some(true),
            zustellung: None,
            client_id: Some(format!("{}:{knoten}", lauf.schluessel)),
            erinnern: None,
        },
    )
    .await
    .map_err(text_fehler)?;
    Ok(())
}

async fn ausgaben_zusammenfassen(lauf: &mut Lauf<'_>, tx: &mut PgConnection) -> Result<(), String> {
    // Je Person UND Währung: Euro und Dollar zusammenzuzählen ergäbe eine
    // Zahl, die nichts bedeutet.
    let zeilen: Vec<(String, String, i64, i64)> = sqlx::query_as(
        "select coalesce(u.display_name, 'Unbekannt'), e.currency,
                sum(e.amount_cents)::bigint, count(*)
           from expenses e left join users u on u.id = e.paid_by
          where e.conversation_id = $1 and e.visibility = 'conversation'
            and e.deleted_at is null
            and e.spent_at >= (date_trunc('month', now() at time zone 'Europe/Berlin')
                               at time zone 'Europe/Berlin')
          group by 1, 2 order by 3 desc",
    )
    .bind(lauf.bot.conversation_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(text_fehler)?;
    let summen = crate::services::expenses::summen_je_waehrung(
        zeilen
            .iter()
            .map(|(_, code, cent, _)| (code.as_str(), *cent)),
    );
    let anzahl: i64 = zeilen.iter().map(|z| z.3).sum();
    let liste = zeilen
        .iter()
        .map(|(name, code, cent, _)| {
            format!(
                "• {name} hat {} bezahlt",
                crate::services::expenses::format_betrag(*cent, code)
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    lauf.werte.insert(
        "summe".into(),
        if summen.is_empty() {
            text::euro(0)
        } else {
            crate::services::expenses::format_summen(&summen)
        },
    );
    lauf.werte.insert("anzahl".into(), anzahl.to_string());
    lauf.werte.insert("ausgaben".into(), liste);
    Ok(())
}

/// Die Hosts, die Bots aufrufen dürfen – vom Betreiber in
/// `BOT_HTTP_FREIGABE` (durch Komma getrennt). Leer: gar keine.
pub fn http_freigabe() -> Vec<String> {
    std::env::var("BOT_HTTP_FREIGABE")
        .unwrap_or_default()
        .split(',')
        .map(|h| h.trim().to_ascii_lowercase())
        .filter(|h| !h.is_empty())
        .collect()
}

/// Ist diese Adresse freigegeben? Genau der Host (keine Unterdomänen von
/// selbst – wer `*.example.org` will, trägt die Namen einzeln ein).
pub fn http_erlaubt(url: &url::Url, freigabe: &[String]) -> bool {
    url.host_str()
        .map(|h| h.to_ascii_lowercase())
        .is_some_and(|h| freigabe.contains(&h))
}

async fn http_aufrufen(url: &str, bot: &BotRow, text: &str) -> Result<u16, String> {
    let adresse = url::Url::parse(url).map_err(|_| "Adresse ungültig".to_string())?;
    if !http_erlaubt(&adresse, &http_freigabe()) {
        return Err(format!(
            "Ziel „{}“ ist nicht freigegeben (BOT_HTTP_FREIGABE)",
            adresse.host_str().unwrap_or("?")
        ));
    }
    super::messages::linkvorschau::json_senden(
        adresse,
        &json!({ "bot": bot.name, "chat": bot.conversation_id, "text": text }),
    )
    .await
    .map_err(|f| match f {
        super::messages::linkvorschau::Fehler::Verboten(grund) => grund.to_string(),
        super::messages::linkvorschau::Fehler::NichtErreichbar(grund) => grund,
    })
}

/// Ereignisdaten einer Umfrage für die Platzhalter.
pub async fn umfrage_daten(
    conn: &mut PgConnection,
    poll: Uuid,
) -> AppResult<HashMap<String, String>> {
    let (frage,): (String,) = sqlx::query_as("select question from polls where id = $1")
        .bind(poll)
        .fetch_one(&mut *conn)
        .await?;
    let zeilen: Vec<(String, i64)> = sqlx::query_as(
        "select coalesce(o.label, to_char(o.starts_at at time zone 'Europe/Berlin', 'DD.MM. HH24:MI')),
                count(v.user_id)
           from poll_options o left join poll_votes v on v.option_id = o.id and v.value = 'yes'
          where o.poll_id = $1
          group by o.id, o.position order by o.position",
    )
    .bind(poll)
    .fetch_all(&mut *conn)
    .await?;
    let ergebnis = zeilen
        .iter()
        .map(|(l, n)| format!("{l}: {n}"))
        .collect::<Vec<_>>()
        .join(", ");
    let hoechst = zeilen.iter().map(|z| z.1).max().unwrap_or(0);
    let gewinner: Vec<String> = zeilen
        .iter()
        .filter(|z| z.1 == hoechst && hoechst > 0)
        .map(|z| z.0.clone())
        .collect();
    let mut d = HashMap::new();
    d.insert("umfrage.frage".into(), frage);
    d.insert("umfrage.ergebnis".into(), ergebnis);
    d.insert("umfrage.gewinner".into(), namen_verbinden(&gewinner));
    Ok(d)
}

/// Der Webhook eines Bots: alle Webhook-Regeln mit dem JSON als Ereignis.
pub async fn webhook_ausloesen(state: &AppState, bot: &BotRow, daten: Value) -> usize {
    let ereignis = Ereignis {
        art: "webhook".into(),
        chat: bot.conversation_id,
        text: daten.get("text").and_then(Value::as_str).map(String::from),
        webhook: Some(daten),
        ..Default::default()
    };
    let mut zahl = 0;
    for regel in passende_regeln(bot, &ereignis) {
        if starten(
            state,
            bot,
            &regel,
            &ereignis,
            Modus::Echt,
            None,
            Vorab::Nichts,
        )
        .await
        .ausgefuehrt
        {
            zahl += 1;
        }
    }
    zahl
}

/// Ein neues Webhook-Geheimnis: 32 zufällige Bytes, URL-tauglich.
pub fn geheimnis_neu() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill(&mut bytes);
    hex::encode(bytes)
}

/// Vergleich in konstanter Zeit (über die Hashes, damit auch die Länge
/// nichts verrät).
pub fn geheimnis_gleich(a: &str, b: &str) -> bool {
    use sha2::{Digest, Sha256};
    let x = Sha256::digest(a.as_bytes());
    let y = Sha256::digest(b.as_bytes());
    x.iter()
        .zip(y.iter())
        .fold(0u8, |acc, (p, q)| acc | (p ^ q))
        == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn freigabe_nur_genaue_hosts() {
        let f = vec!["hooks.example.org".to_string()];
        let ja = url::Url::parse("https://hooks.example.org/x").unwrap();
        let nein = url::Url::parse("https://evil.hooks.example.org/x").unwrap();
        assert!(http_erlaubt(&ja, &f));
        assert!(!http_erlaubt(&nein, &f));
        assert!(!http_erlaubt(&ja, &[]));
    }

    #[test]
    fn geheimnisse() {
        let g = geheimnis_neu();
        assert_eq!(g.len(), 64);
        assert!(geheimnis_gleich(&g, &g.clone()));
        assert!(!geheimnis_gleich(&g, "falsch"));
    }

    #[test]
    fn namen() {
        assert_eq!(namen_verbinden(&["A".into()]), "A");
        assert_eq!(
            namen_verbinden(&["A".into(), "B".into(), "C".into()]),
            "A, B und C"
        );
    }
}
