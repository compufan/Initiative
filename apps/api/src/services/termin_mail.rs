//! Termine per E-Mail: Einladung mit `.ics`-Anhang, Änderung, Absage und die
//! Erinnerung vor dem Termin.
//!
//! Für Leute, die selten in die App schauen. Wer was bekommt, steht in
//! `settings.mail.termine`:
//!
//! * `aus` (Vorgabe): nichts.
//! * `immer`: jede Einladung.
//! * `selten`: Einladungen nur, wenn die Person seit mindestens
//!   [`SELTEN_TAGE`] Tagen nicht in der App war (`users.last_seen_at`).
//!
//! **Änderung und Absage** gehen an alle mit `immer` ODER `selten`, ohne
//! Blick auf die letzte Aktivität: Wer die Einladung als Kalenderdatei
//! bekommen hat und danach wieder in die App kam, hätte sonst einen veralteten
//! Eintrag im Kalender. Eine Absage zu einem nie gemailten Termin ignorieren
//! Kalender-Apps (unbekannte `UID`).
//!
//! **Erinnerung** (`settings.mail.erinnerungen`) ist ein zusätzlicher Weg des
//! Vorab-Erinnerungsdienstes (`services::vorab`): genau einmal, weil sie an der
//! beanspruchten Zeile dort hängt.
//!
//! Eingereiht wird in der Transaktion des auslösenden Vorgangs – eine
//! zurückgerollte Einladung verschickt nichts.

use serde_json::{json, Value};
use uuid::Uuid;

use crate::db::CalendarEventRow;
use crate::error::AppResult;
use crate::ical::{build_einladung, IcsEvent, Methode};
use crate::mail::arten::{an, empfaenger, ortszeit, Empfaenger};
use crate::mail::Anhang;
use crate::state::AppState;

/// Ab so vielen Tagen ohne App gilt jemand als „selten online“.
pub const SELTEN_TAGE: i64 = 7;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Anlass {
    Einladung,
    Aenderung,
    /// Abgesagt, gelöscht oder ausgeladen – je mit kurzem Grund im Text.
    Absage(&'static str),
}

fn will_mail(ziel: &Empfaenger, anlass: Anlass) -> bool {
    let wahl = ziel
        .mail
        .get("termine")
        .and_then(Value::as_str)
        .unwrap_or("aus");
    match (wahl, anlass) {
        ("immer", _) => true,
        ("selten", Anlass::Einladung) => ziel.last_seen_at.is_none_or(|zuletzt| {
            chrono::Utc::now() - zuletzt >= chrono::Duration::days(SELTEN_TAGE)
        }),
        ("selten", _) => true,
        _ => false,
    }
}

fn domain_of(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_string))
        .unwrap_or_else(|| "initiative.app".to_string())
}

/// Wann, Wo, Wer, Wiederholung – für die Liste der Mail.
async fn details(
    conn: &mut sqlx::PgConnection,
    termin: &CalendarEventRow,
    ersteller: &str,
    zeitzone: &str,
) -> AppResult<Vec<String>> {
    let mut zeilen = Vec::new();
    let wann = if termin.all_day {
        let beginn = ortszeit(conn, termin.starts_at, "UTC", false).await?;
        if termin.ends_at.date_naive() > termin.starts_at.date_naive() {
            format!(
                "{beginn} bis {} (ganztägig)",
                ortszeit(conn, termin.ends_at, "UTC", false).await?
            )
        } else {
            format!("{beginn} (ganztägig)")
        }
    } else {
        let beginn = ortszeit(conn, termin.starts_at, zeitzone, true).await?;
        let ende = ortszeit(conn, termin.ends_at, zeitzone, true).await?;
        // Gleicher Tag: nur die Uhrzeit des Endes.
        let ende_kurz = match (beginn.split(", ").nth(1), ende.split(", ").nth(1)) {
            (Some(a), Some(b)) if a == b => ende.rsplit(", ").next().unwrap_or(&ende).to_string(),
            _ => ende.clone(),
        };
        format!("{beginn} bis {ende_kurz}")
    };
    zeilen.push(format!("Wann: {wann}"));
    if let Some(ort) = termin.location.as_deref().filter(|o| !o.trim().is_empty()) {
        zeilen.push(format!("Wo: {ort}"));
    }
    if termin.rrule.is_some() {
        zeilen.push("Wiederholt sich (Einzelheiten in der App)".to_string());
    }
    zeilen.push(format!("Von: {ersteller}"));
    if let Some(text) = termin
        .description
        .as_deref()
        .filter(|t| !t.trim().is_empty())
    {
        let kurz: String = text.chars().take(400).collect();
        let mehr = if text.chars().count() > 400 {
            " …"
        } else {
            ""
        };
        zeilen.push(format!("Beschreibung: {kurz}{mehr}"));
    }
    Ok(zeilen)
}

fn ics_termin(termin: &CalendarEventRow, app_url: &str) -> IcsEvent {
    IcsEvent {
        id: termin.id.to_string(),
        title: termin.title.clone(),
        description: termin.description.clone(),
        location: termin.location.clone(),
        starts_at: termin.starts_at,
        ends_at: termin.ends_at,
        all_day: termin.all_day,
        rrule: termin.rrule.clone(),
        zeitzone: termin.zeitzone.clone(),
        url: Some(format!("{app_url}/kalender/termin/{}", termin.id)),
        updated_at: termin.updated_at,
        reminder_minutes: serde_json::from_value(termin.reminder_minutes.clone())
            .unwrap_or_default(),
        abgesagt: termin.status == "cancelled",
    }
}

/// Termin-Mails an `personen` einreihen – in der Transaktion des Aufrufers,
/// die den Termin schon im neuen Stand sieht. Gibt die Zahl der Mails zurück.
pub async fn einreihen(
    conn: &mut sqlx::PgConnection,
    state: &AppState,
    termin_id: Uuid,
    anlass: Anlass,
    personen: &[Uuid],
) -> AppResult<usize> {
    if !state.config.mail.aktiv() || personen.is_empty() {
        return Ok(0);
    }
    let Some(termin) =
        sqlx::query_as::<_, CalendarEventRow>("select * from calendar_events where id = $1")
            .bind(termin_id)
            .fetch_optional(&mut *conn)
            .await?
    else {
        return Ok(0);
    };
    // Ohne festen Zeitpunkt gibt es nichts für den Kalender.
    if termin.status == "planning" {
        return Ok(0);
    }
    let ersteller: String = match termin.created_by {
        Some(id) => sqlx::query_scalar("select display_name from users where id = $1")
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?
            .unwrap_or_else(|| "Jemand".into()),
        None => "Jemand".into(),
    };
    let mut ids: Vec<Uuid> = personen
        .iter()
        .copied()
        .filter(|p| Some(*p) != termin.created_by)
        .collect();
    ids.sort();
    ids.dedup();

    let app_url = state.config.public_app_url.clone();
    let domain = domain_of(&app_url);
    let mut ics = ics_termin(&termin, &app_url);
    ics.url = ics.url.map(|url| state.config.mit_instanz(url));
    let (vorlage, methode, datei) = match anlass {
        Anlass::Einladung => ("termin_einladung", Methode::Anfrage, "einladung.ics"),
        Anlass::Aenderung => ("termin_aenderung", Methode::Anfrage, "einladung.ics"),
        Anlass::Absage(_) => ("termin_absage", Methode::Absage, "absage.ics"),
    };
    // SEQUENCE muss mit jeder Änderung wachsen. `stand` zählt jede Änderung
    // (auch Zu- und Absagen), aber erst NACH dem Festschreiben dieser
    // Transaktion (`calendar::melde_termin`) – daher `+ 1`: genau der Wert,
    // den der Termin gleich trägt. Monoton ist es so oder so.
    let sequenz = termin.stand + 1;
    let mut anzahl = 0;
    for ziel in empfaenger(conn, &ids).await? {
        if !will_mail(&ziel, anlass) {
            continue;
        }
        let kalender = build_einladung(
            &ics,
            &domain,
            methode,
            sequenz,
            (&ersteller, &state.config.mail.absender),
            (&ziel.name, &ziel.email),
        );
        let zeilen = details(conn, &termin, &ersteller, ziel.zeitzone()).await?;
        let grund = match anlass {
            Anlass::Absage(grund) => grund,
            _ => "",
        };
        let gesendet = an(
            conn,
            &state.config.mail,
            &ziel,
            vorlage,
            json!({
                "titel": termin.title,
                "von": ersteller,
                "grund": grund,
                "zeilen": zeilen,
                "pfad": format!("/kalender/termin/{}", termin.id),
            }),
            Some(vec![Anhang {
                name: datei.into(),
                typ: format!(
                    "text/calendar; method={}; charset=utf-8",
                    if methode == Methode::Anfrage {
                        "REQUEST"
                    } else {
                        "CANCEL"
                    }
                ),
                inhalt: kalender.into_bytes(),
            }]),
        )
        .await?;
        if gesendet {
            anzahl += 1;
        }
    }
    Ok(anzahl)
}

/// Die Mail-Erinnerung vor dem Termin – für alle, die gerade vom
/// Vorab-Dienst beansprucht wurden und `settings.mail.erinnerungen` an haben.
/// Jede für sich in einer kleinen Transaktion; ein Fehler kostet nur diese.
pub async fn erinnerungen(state: &AppState, erinnert: &[crate::services::notify::VorabErinnert]) {
    if !state.config.mail.aktiv() {
        return;
    }
    for eintrag in erinnert {
        let ergebnis: AppResult<()> = async {
            let mut tx = state.pool.begin().await?;
            let Some(ziel) = empfaenger(&mut tx, &[eintrag.person]).await?.pop() else {
                return Ok(());
            };
            if !ziel.schalter("erinnerungen") {
                return Ok(());
            }
            let Some(termin) = sqlx::query_as::<_, CalendarEventRow>(
                "select * from calendar_events where id = $1 and deleted_at is null",
            )
            .bind(eintrag.termin_id)
            .fetch_optional(&mut *tx)
            .await?
            else {
                return Ok(());
            };
            let ersteller: String = sqlx::query_scalar(
                "select coalesce((select display_name from users where id = $1), 'Jemand')",
            )
            .bind(termin.created_by)
            .fetch_one(&mut *tx)
            .await?;
            let zeilen = details(&mut tx, &termin, &ersteller, ziel.zeitzone()).await?;
            an(
                &mut tx,
                &state.config.mail,
                &ziel,
                "termin_erinnerung",
                json!({
                    "titel": termin.title,
                    "vorlauf": crate::services::vorab::vorlauf_text(eintrag.minuten),
                    "zeilen": zeilen,
                    "pfad": format!("/kalender/termin/{}", termin.id),
                }),
                None,
            )
            .await?;
            tx.commit().await?;
            Ok(())
        }
        .await;
        if let Err(fehler) = ergebnis {
            tracing::warn!(%fehler, termin = %eintrag.termin_id, "Erinnerungsmail nicht eingereiht");
        }
    }
}
