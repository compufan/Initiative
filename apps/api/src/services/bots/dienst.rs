//! Der Bot-Dienst: alles, was nach der Uhr oder durch Nachsehen geschieht.
//!
//! Gebaut nach dem Muster der Erinnerungsdienste (`services::erinnern`,
//! `messages::geplant`):
//!
//! * **Zeitpläne** – fällige Zeilen in `bot_zeitplan` werden in der
//!   Transaktion des Laufs vorgerückt (`Vorab::Zeitplan`, bedingtes Update
//!   auf den alten Zeitpunkt). Zwei Instanzen, die dieselbe Zeile sehen:
//!   Eine gewinnt, die andere findet nichts mehr vor. Bricht der Lauf ab,
//!   bleibt die Zeile fällig und der nächste Durchgang holt sie nach – genau
//!   einmal.
//! * **Nachsehen** – „Termin angelegt/naht“, „Umfrage beendet“, „Ausgabe
//!   angelegt“, „Spiel beendet“: Kandidaten suchen, je Fund ein Lauf mit
//!   `Vorab::Erledigt` (Primärschlüssel in `bot_erledigt`, gleiche
//!   Transaktion wie die Ansage).
//! * **Erinnerungen** (`bot_auftraege`) – Zeile löschen und Nachricht
//!   schreiben in einer Transaktion.

use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::json;
use uuid::Uuid;

use crate::error::AppResult;
use crate::state::AppState;

use super::regeln::Ausloeser;
use super::{bot_laden, starten, text, BotRow, Ereignis, Modus, Vorab};

const TAKT: Duration = Duration::from_secs(20);
const STAPEL: i64 = 50;

/// Ein Durchgang. Liefert die Zahl der Läufe.
pub async fn durchgang(state: &AppState) -> AppResult<usize> {
    let mut zahl = zeitplaene(state).await?;
    zahl += nachsehen(state).await?;
    zahl += auftraege(state).await?;
    sqlx::query("delete from bot_warten where bis < now()")
        .execute(&state.pool)
        .await?;
    Ok(zahl)
}

async fn zeitplaene(state: &AppState) -> AppResult<usize> {
    let faellig: Vec<(Uuid, String, DateTime<Utc>)> = sqlx::query_as(
        "select z.bot_id, z.regel_id, z.naechster from bot_zeitplan z
           join bots b on b.id = z.bot_id and b.aktiv
          where z.naechster <= now()
          order by z.naechster limit $1",
    )
    .bind(STAPEL)
    .fetch_all(&state.pool)
    .await?;
    let mut zahl = 0;
    for (bot_id, regel_id, alt) in faellig {
        let Ok(bot) = bot_laden(&state.pool, bot_id).await else {
            continue;
        };
        let Some(regel) = bot
            .regelwerk()
            .regeln
            .into_iter()
            .find(|r| r.id == regel_id)
        else {
            sqlx::query("delete from bot_zeitplan where bot_id = $1 and regel_id = $2")
                .bind(bot_id)
                .bind(&regel_id)
                .execute(&state.pool)
                .await?;
            continue;
        };
        // Der nächste Zeitpunkt nach dem fälligen – oder nach jetzt, falls
        // der Server lange stand (kein Nachholen einer ganzen Woche).
        let Some(ausloeser) = regel.zeit_ausloeser().cloned() else {
            sqlx::query("delete from bot_zeitplan where bot_id = $1 and regel_id = $2")
                .bind(bot_id)
                .bind(&regel_id)
                .execute(&state.pool)
                .await?;
            continue;
        };
        let zone = text::zeitzone_von(&ausloeser).to_string();
        let mut conn = state.pool.acquire().await?;
        let jetzt = super::zeit_lokal(&mut conn, &zone).await?;
        let neu = match text::naechster_lokal(&ausloeser, jetzt) {
            Some(lokal) => Some(super::nach_utc(&mut conn, lokal, &zone).await?),
            None => None,
        };
        drop(conn);
        let ereignis = Ereignis {
            art: ausloeser.art().into(),
            chat: bot.conversation_id,
            ..Default::default()
        };
        starten(
            state,
            &bot,
            &regel,
            &ereignis,
            Modus::Echt,
            None,
            Vorab::Zeitplan { alt, neu },
        )
        .await;
        zahl += 1;
    }
    Ok(zahl)
}

/// Die Bots, die auf eine der Nachseh-Arten hören.
async fn bots_fuer(state: &AppState, arten: &[&str]) -> AppResult<Vec<BotRow>> {
    let arten: Vec<String> = arten.iter().map(|a| a.to_string()).collect();
    Ok(sqlx::query_as::<_, BotRow>(
        "select * from bots where aktiv and arten && $1 order by created_at limit 500",
    )
    .bind(&arten)
    .fetch_all(&state.pool)
    .await?)
}

async fn nachsehen(state: &AppState) -> AppResult<usize> {
    let bots = bots_fuer(
        state,
        &[
            "termin_angelegt",
            "termin_naht",
            "umfrage_beendet",
            "ausgabe_angelegt",
            "spiel_beendet",
            "aufgabe_erstellt",
            "aufgabe_erledigt",
            "aufgabe_ueberfaellig",
            "ausleihe_ueberfaellig",
            "beitrag_faellig",
            "beitrag_ueberfaellig",
        ],
    )
    .await?;
    let mut zahl = 0;
    for bot in bots {
        for regel in bot.regelwerk().regeln {
            if !regel.aktiv {
                continue;
            }
            for ausloeser in regel.alle_ausloeser() {
                let funde = funde(state, &bot, ausloeser).await?;
                for (schluessel, daten) in funde {
                    let ereignis = Ereignis {
                        art: ausloeser.art().into(),
                        chat: bot.conversation_id,
                        daten,
                        ..Default::default()
                    };
                    let e = starten(
                        state,
                        &bot,
                        &regel,
                        &ereignis,
                        Modus::Echt,
                        None,
                        Vorab::Erledigt(schluessel),
                    )
                    .await;
                    if e.ausgefuehrt {
                        zahl += 1;
                    }
                }
            }
        }
    }
    Ok(zahl)
}

type Fund = (String, std::collections::HashMap<String, String>);

/// Die Vorkommen von Serienterminen, die in den nächsten `minuten` beginnen.
///
/// WARUM in Rust statt SQL: Eine Serie steht als eine Zeile mit `rrule` in
/// der Datenbank, die Vorkommen rechnet `recurrence::expand_occurrences` –
/// dieselbe Logik wie Kalender und Abo. Der Schlüssel trägt die Nummer des
/// Vorkommens, damit jedes Vorkommen genau einmal angesagt wird.
type Serie = (Uuid, String, DateTime<Utc>, DateTime<Utc>, String, String);

async fn serien_naht(state: &AppState, bot: &BotRow, minuten: u32) -> AppResult<Vec<Fund>> {
    let serien: Vec<Serie> = sqlx::query_as(
        "select id, title, starts_at, ends_at, rrule, zeitzone from calendar_events
          where conversation_id = $1 and deleted_at is null
            and rrule is not null and rrule <> '' and starts_at <= now() + make_interval(mins => $2)
          limit 50",
    )
    .bind(bot.conversation_id)
    .bind(minuten as i32)
    .fetch_all(&state.pool)
    .await?;
    let jetzt = Utc::now();
    let bis = jetzt + chrono::Duration::minutes(i64::from(minuten));
    let mut aus = Vec::new();
    for (id, titel, beginn, ende, rrule, zeitzone) in serien {
        let vorkommen = naechstes_vorkommen(beginn, ende, &rrule, &zeitzone, jetzt, bis);
        let Some((index, start)) = vorkommen else {
            continue;
        };
        let schluessel = format!("naht{minuten}:{id}:{index}");
        let (erledigt, text): (bool, String) = sqlx::query_as(
            "select exists (select 1 from bot_erledigt where bot_id = $1 and schluessel = $2),
                    to_char($3::timestamptz at time zone 'Europe/Berlin', 'DD.MM.YYYY HH24:MI')",
        )
        .bind(bot.id)
        .bind(&schluessel)
        .bind(start)
        .fetch_one(&state.pool)
        .await?;
        if erledigt {
            continue;
        }
        let mut d = std::collections::HashMap::new();
        d.insert("termin.titel".into(), titel);
        d.insert("termin.beginn".into(), text);
        aus.push((schluessel, d));
    }
    Ok(aus)
}

/// Das erste Vorkommen, das nach `jetzt` und spätestens `bis` beginnt.
pub fn naechstes_vorkommen(
    beginn: DateTime<Utc>,
    ende: DateTime<Utc>,
    rrule: &str,
    zeitzone: &str,
    jetzt: DateTime<Utc>,
    bis: DateTime<Utc>,
) -> Option<(u32, DateTime<Utc>)> {
    crate::recurrence::expand_occurrences(beginn, ende, Some(rrule), zeitzone, jetzt, bis)
        .into_iter()
        .find(|v| v.starts_at > jetzt && v.starts_at <= bis)
        .map(|v| (v.index, v.starts_at))
}

async fn funde(state: &AppState, bot: &BotRow, ausloeser: &Ausloeser) -> AppResult<Vec<Fund>> {
    let chat = bot.conversation_id;
    let seit = bot.created_at;
    let mut aus: Vec<Fund> = Vec::new();
    match ausloeser {
        Ausloeser::TerminAngelegt | Ausloeser::TerminNaht { .. } => {
            let (praefix, sql) = match ausloeser {
                Ausloeser::TerminNaht { minuten } => (
                    format!("naht{minuten}"),
                    format!(
                        "select e.id, e.title,
                                to_char(e.starts_at at time zone 'Europe/Berlin', 'DD.MM.YYYY HH24:MI')
                           from calendar_events e
                          where e.conversation_id = $1 and e.deleted_at is null
                            and e.rrule is null
                            and e.starts_at > now()
                            and e.starts_at <= now() + make_interval(mins => {minuten})
                            and $2::timestamptz is not null
                            and not exists (select 1 from bot_erledigt x
                                             where x.bot_id = $3
                                               and x.schluessel = 'naht{minuten}:' || e.id)
                          limit 20"
                    ),
                ),
                _ => (
                    "termin".to_string(),
                    "select e.id, e.title,
                            to_char(e.starts_at at time zone 'Europe/Berlin', 'DD.MM.YYYY HH24:MI')
                       from calendar_events e
                      where e.conversation_id = $1 and e.deleted_at is null
                        and e.created_at > $2 and e.created_at > now() - interval '1 day'
                        and not exists (select 1 from bot_erledigt x
                                         where x.bot_id = $3 and x.schluessel = 'termin:' || e.id)
                      limit 20"
                        .to_string(),
                ),
            };
            let zeilen: Vec<(Uuid, String, String)> = sqlx::query_as(&sql)
                .bind(chat)
                .bind(seit)
                .bind(bot.id)
                .fetch_all(&state.pool)
                .await?;
            for (id, titel, beginn) in zeilen {
                let mut d = std::collections::HashMap::new();
                d.insert("termin.titel".into(), titel);
                d.insert("termin.beginn".into(), beginn);
                aus.push((format!("{praefix}:{id}"), d));
            }
            if let Ausloeser::TerminNaht { minuten } = ausloeser {
                aus.extend(serien_naht(state, bot, *minuten).await?);
            }
        }
        Ausloeser::UmfrageBeendet => {
            let ids: Vec<Uuid> = sqlx::query_scalar(
                "select p.id from polls p
                  where p.conversation_id = $1 and p.created_at > $2
                    and (p.closed_at is not null or p.closes_at <= now())
                    and not exists (select 1 from bot_erledigt x
                                     where x.bot_id = $3 and x.schluessel = 'umfrage:' || p.id)
                  limit 20",
            )
            .bind(chat)
            .bind(seit)
            .bind(bot.id)
            .fetch_all(&state.pool)
            .await?;
            let mut conn = state.pool.acquire().await?;
            for id in ids {
                let d = super::umfrage_daten(&mut conn, id).await?;
                aus.push((format!("umfrage:{id}"), d));
            }
        }
        Ausloeser::AusgabeAngelegt => {
            let zeilen: Vec<(Uuid, String, i64, String, Option<String>)> = sqlx::query_as(
                "select e.id, e.title, e.amount_cents, e.currency, u.display_name from expenses e
                   left join users u on u.id = e.paid_by
                  where e.conversation_id = $1 and e.visibility = 'conversation'
                    and e.deleted_at is null
                    and e.created_at > $2 and e.created_at > now() - interval '1 day'
                    and not exists (select 1 from bot_erledigt x
                                     where x.bot_id = $3 and x.schluessel = 'ausgabe:' || e.id)
                  limit 20",
            )
            .bind(chat)
            .bind(seit)
            .bind(bot.id)
            .fetch_all(&state.pool)
            .await?;
            for (id, titel, cent, waehrung, von) in zeilen {
                let mut d = std::collections::HashMap::new();
                d.insert("ausgabe.titel".into(), titel);
                d.insert(
                    "ausgabe.betrag".into(),
                    crate::services::expenses::format_betrag(cent, &waehrung),
                );
                d.insert("ausgabe.von".into(), von.clone().unwrap_or_default());
                d.insert("name".into(), von.unwrap_or_default());
                aus.push((format!("ausgabe:{id}"), d));
            }
        }
        Ausloeser::SpielBeendet => {
            let zeilen: Vec<(Uuid, String, Vec<String>)> = sqlx::query_as(
                "select g.id, g.game_key,
                        coalesce(array(select u.display_name from users u
                                        where u.id::text in (select jsonb_array_elements_text(g.winner_user_ids))
                                        order by 1), '{}')
                   from game_sessions g
                  where g.conversation_id = $1 and g.status = 'finished'
                    and g.updated_at > $2 and g.updated_at > now() - interval '1 day'
                    and not exists (select 1 from bot_erledigt x
                                     where x.bot_id = $3 and x.schluessel = 'spiel:' || g.id)
                  limit 20",
            )
            .bind(chat)
            .bind(seit)
            .bind(bot.id)
            .fetch_all(&state.pool)
            .await?;
            for (id, spiel, gewinner) in zeilen {
                let mut d = std::collections::HashMap::new();
                d.insert("spiel.name".into(), spiel);
                d.insert(
                    "spiel.gewinner".into(),
                    if gewinner.is_empty() {
                        "niemand".into()
                    } else {
                        gewinner.join(", ")
                    },
                );
                aus.push((format!("spiel:{id}"), d));
            }
        }
        Ausloeser::AufgabeErstellt
        | Ausloeser::AufgabeErledigt
        | Ausloeser::AufgabeUeberfaellig => {
            aus.extend(aufgaben_funde(state, bot, ausloeser).await?);
        }
        Ausloeser::AusleiheUeberfaellig => {
            aus.extend(
                crate::services::ausleihe::bot_funde(&state.pool, chat, bot.id, seit).await?,
            );
        }
        Ausloeser::BeitragFaellig | Ausloeser::BeitragUeberfaellig => {
            aus.extend(
                crate::services::kasse::bot_funde(
                    &state.pool,
                    chat,
                    bot.id,
                    seit,
                    matches!(ausloeser, Ausloeser::BeitragUeberfaellig),
                )
                .await?,
            );
        }
        _ => {}
    }
    Ok(aus)
}

/// Aufgaben im Chat des Bots: angelegt, erledigt, überfällig. Der Schlüssel
/// trägt bei „erledigt“ und „überfällig“ den Zeitpunkt – wer wieder öffnet und
/// erneut abhakt oder die Frist verschiebt, löst erneut aus.
async fn aufgaben_funde(
    state: &AppState,
    bot: &BotRow,
    ausloeser: &Ausloeser,
) -> AppResult<Vec<Fund>> {
    let (praefix, bedingung, zeit) = match ausloeser {
        Ausloeser::AufgabeErstellt => ("aufgabe", "a.created_at > $2", "a.created_at"),
        Ausloeser::AufgabeErledigt => (
            "aufgabe_erledigt",
            "a.erledigt_at is not null and a.erledigt_at > $2",
            "a.erledigt_at",
        ),
        _ => (
            "aufgabe_ueberfaellig",
            "a.erledigt_at is null and a.frist <= now() and a.frist > $2",
            "a.frist",
        ),
    };
    let sql = format!(
        "select a.id, a.titel,
                coalesce(to_char(a.frist at time zone 'Europe/Berlin', 'DD.MM.YYYY HH24:MI'), ''),
                coalesce(u.display_name, ''),
                '{praefix}:' || a.id || ':' || floor(extract(epoch from {zeit}))::bigint
           from aufgaben a
           left join users u on u.id = a.erledigt_von
          where a.conversation_id = $1 and {bedingung}
            and {zeit} > now() - interval '1 day'
            and not exists (select 1 from bot_erledigt x
                             where x.bot_id = $3
                               and x.schluessel = '{praefix}:' || a.id || ':'
                                                  || floor(extract(epoch from {zeit}))::bigint)
          limit 20"
    );
    let zeilen: Vec<(Uuid, String, String, String, String)> = sqlx::query_as(&sql)
        .bind(bot.conversation_id)
        .bind(bot.created_at)
        .bind(bot.id)
        .fetch_all(&state.pool)
        .await?;
    let mut aus = Vec::new();
    for (id, titel, frist, von, schluessel) in zeilen {
        let mut d = std::collections::HashMap::new();
        d.insert("aufgabe.titel".into(), titel);
        d.insert("aufgabe.frist".into(), frist);
        d.insert(
            "aufgabe.zustaendig".into(),
            crate::services::aufgaben::zustaendige_namen(&state.pool, id).await?,
        );
        if !von.is_empty() {
            d.insert("aufgabe.erledigt_von".into(), von.clone());
            d.insert("name".into(), von);
        }
        aus.push((schluessel, d));
    }
    Ok(aus)
}

async fn auftraege(state: &AppState) -> AppResult<usize> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select id from bot_auftraege where faellig <= now() order by faellig limit $1",
    )
    .bind(STAPEL)
    .fetch_all(&state.pool)
    .await?;
    let mut zahl = 0;
    for id in ids {
        let mut tx = state.pool.begin().await?;
        // Beanspruchen und Senden in einer Transaktion: genau einmal.
        type Zeile = (
            Uuid,
            String,
            Option<String>,
            Option<String>,
            Option<serde_json::Value>,
        );
        let zeile: Option<Zeile> = sqlx::query_as(
            "delete from bot_auftraege
              where id = (select id from bot_auftraege where id = $1 for update skip locked)
              returning bot_id, text, regel_id, knoten_id, kontext",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((bot_id, body, regel_id, knoten, kontext)) = zeile else {
            continue;
        };
        if let Some(regel_id) = regel_id {
            // „Verzögerung“: der Lauf geht hinter dem Kästchen weiter.
            tx.commit().await?;
            if fortsetzen(
                state,
                bot_id,
                &regel_id,
                knoten.unwrap_or_default(),
                kontext,
                id,
            )
            .await
            {
                zahl += 1;
            }
            continue;
        }
        let Ok(bot) = bot_laden(&state.pool, bot_id).await else {
            continue;
        };
        // Wie jeder Lauf: nur solange der Ersteller hier schreiben dürfte.
        if !bot.aktiv || super::darf_senden(&mut tx, &bot).await.is_err() {
            tx.commit().await?;
            continue;
        }
        // Ein Auftrag, der scheitert, bricht nicht den ganzen Stapel ab: Mit
        // `?` hätte ein einziger kaputter (er bleibt ja liegen und ist der
        // älteste) alle zwanzig Sekunden jeden späteren blockiert.
        let gesendet = async {
            let angelegt = super::nachricht_anlegen(
                &mut tx,
                super::NewMessage {
                    conversation_id: bot.conversation_id,
                    sender_id: None,
                    r#type: "text".into(),
                    body: Some(body),
                    attachment_ids: Vec::new(),
                    reply_to_id: None,
                    client_id: None,
                    metadata: json!({ "bot": bot.kennzeichen() }),
                    silent: false,
                },
            )
            .await?;
            sqlx::query("update messages set bot_id = $1 where id = $2")
                .bind(bot.id)
                .bind(angelegt.id())
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            AppResult::Ok(angelegt)
        }
        .await;
        match gesendet {
            Ok(angelegt) => {
                if let Err(fehler) = super::ausliefern(state, angelegt).await {
                    tracing::warn!(%fehler, auftrag = %id, "Bot-Auftrag nicht ausgeliefert");
                }
                zahl += 1;
            }
            Err(fehler) => {
                tracing::warn!(%fehler, auftrag = %id, "Bot-Auftrag gescheitert");
            }
        }
    }
    Ok(zahl)
}

/// Setzt einen verzögerten Lauf fort – mit dem Ereignis von damals.
async fn fortsetzen(
    state: &AppState,
    bot_id: Uuid,
    regel_id: &str,
    knoten: String,
    kontext: Option<serde_json::Value>,
    auftrag: Uuid,
) -> bool {
    let Ok(bot) = bot_laden(&state.pool, bot_id).await else {
        return false;
    };
    let Some(regel) = bot
        .regelwerk()
        .regeln
        .into_iter()
        .find(|r| r.id == regel_id && r.aktiv)
    else {
        return false;
    };
    if !bot.aktiv {
        return false;
    }
    let k = kontext.unwrap_or_default();
    let uuid = |feld: &str| {
        k.get(feld)
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse().ok())
    };
    let ereignis = Ereignis {
        art: k
            .get("art")
            .and_then(|v| v.as_str())
            .unwrap_or("verzoegerung")
            .to_string(),
        chat: bot.conversation_id,
        person: uuid("person"),
        nachricht_id: uuid("nachrichtId"),
        text: k.get("text").and_then(|v| v.as_str()).map(String::from),
        args: serde_json::from_value(k.get("args").cloned().unwrap_or_default())
            .unwrap_or_default(),
        daten: serde_json::from_value(k.get("daten").cloned().unwrap_or_default())
            .unwrap_or_default(),
        webhook: None,
    };
    let ergebnis = starten(
        state,
        &bot,
        &regel,
        &ereignis,
        Modus::Echt,
        Some(knoten),
        Vorab::Erledigt(format!("verzoegerung:{auftrag}")),
    )
    .await;
    ergebnis.ausgefuehrt
}

/// Startet den Dienst (nach den Migrationen, wie die anderen).
pub fn starten_dienst(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(TAKT).await;
            // Instanz angehalten oder gelöscht (`instanzen::Instanzen::anhalten`).
            if state.pool.is_closed() {
                break;
            }
            let fuer = state.clone();
            let ergebnis = tokio::spawn(async move { durchgang(&fuer).await }).await;
            crate::services::uebersicht::lebenszeichen("bots", matches!(ergebnis, Ok(Ok(_))));
            match ergebnis {
                Ok(Ok(0)) => {}
                Ok(Ok(zahl)) => tracing::debug!(zahl, "Bots: Durchgang"),
                Ok(Err(fehler)) => tracing::warn!(%fehler, "Bots: Durchgang gescheitert"),
                Err(fehler) => tracing::error!(%fehler, "Bots: Durchgang abgebrochen"),
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn naechstes_vorkommen_einer_wochenserie() {
        // Montags 18:00 UTC seit dem 6. Januar 2025.
        let beginn = Utc.with_ymd_and_hms(2025, 1, 6, 18, 0, 0).unwrap();
        let ende = beginn + chrono::Duration::hours(2);
        let jetzt = Utc.with_ymd_and_hms(2025, 3, 3, 17, 30, 0).unwrap();
        let bis = jetzt + chrono::Duration::minutes(60);
        let (index, start) =
            naechstes_vorkommen(beginn, ende, "FREQ=WEEKLY", "UTC", jetzt, bis).unwrap();
        assert_eq!(start, Utc.with_ymd_and_hms(2025, 3, 3, 18, 0, 0).unwrap());
        assert_eq!(index, 8);
        // Das laufende Vorkommen zählt nicht, das nächste liegt zu weit weg.
        let spaeter = Utc.with_ymd_and_hms(2025, 3, 3, 18, 30, 0).unwrap();
        assert!(naechstes_vorkommen(
            beginn,
            ende,
            "FREQ=WEEKLY",
            "UTC",
            spaeter,
            spaeter + chrono::Duration::minutes(60)
        )
        .is_none());
        // Mit COUNT=3 ist die Serie im März längst vorbei.
        assert!(
            naechstes_vorkommen(beginn, ende, "FREQ=WEEKLY;COUNT=3", "UTC", jetzt, bis).is_none()
        );
    }

    #[test]
    fn termin_naht_bleibt_nach_der_zeitumstellung_bei_der_wanduhrzeit() {
        // Montags 19:00 Berliner Zeit (18:00 UTC im Winter). Nach dem
        // 30. März 2025 ist das 17:00 UTC – in UTC gerechnet kam die Ansage
        // eine Stunde zu spät.
        let beginn = Utc.with_ymd_and_hms(2025, 1, 6, 18, 0, 0).unwrap();
        let ende = beginn + chrono::Duration::hours(2);
        let jetzt = Utc.with_ymd_and_hms(2025, 3, 31, 16, 30, 0).unwrap();
        let bis = jetzt + chrono::Duration::minutes(60);
        let (_, start) =
            naechstes_vorkommen(beginn, ende, "FREQ=WEEKLY", "Europe/Berlin", jetzt, bis).unwrap();
        assert_eq!(start, Utc.with_ymd_and_hms(2025, 3, 31, 17, 0, 0).unwrap());
    }
}
