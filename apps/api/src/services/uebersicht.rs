//! Was die Verwaltungs-Übersicht über den laufenden Prozess wissen muss – und
//! die Alarme, die der Server selbst erkennen kann.
//!
//! # Fehlerring
//!
//! Eine `tracing`-Schicht ([`FehlerRing`]) hebt die letzten 100 WARN/ERROR-
//! Ereignisse dieser Crate im Speicher auf. **Nur Zeit, Stufe, Modul, Codestelle
//! und der Meldungstext** – die Felder (`%fehler`, IDs, Namen …) werden gar
//! nicht erst gelesen. Die Meldungstexte sind im Code feste Sätze („Mail-
//! Durchgang gescheitert“); die wenigen mit Platzhaltern betreffen den Start
//! (Migrationen, VAPID), nie Inhalte oder Personen. Nach einem Neustart ist der
//! Ring leer – das ist Absicht: kein weiteres Protokoll auf der Platte.
//!
//! # Lebenszeichen
//!
//! Die Hintergrunddienste (Auslagern, Rückholen, Bots, Mailversand) melden nach
//! jedem Durchgang [`lebenszeichen`]. Die Übersicht sieht daran, ob ein Dienst
//! läuft und ob sein letzter Durchgang geklappt hat.
//!
//! # Alarme ([`starten`])
//!
//! Alle fünf Minuten, gedrosselt über `mail_drossel` wie die übrigen
//! Betriebsmeldungen (`mail::arten::betrieb_melden`):
//!
//!   * **Sicherung fehlt:** Die letzte gemeldete erfolgreiche Sicherung ist
//!     älter als [`SICHERUNG_FEHLT_STUNDEN`]. Greift erst, wenn überhaupt je ein
//!     Erfolg gemeldet wurde – ein Host mit dem alten `backup.sh` (meldet nur
//!     Fehlschläge) bekäme sonst sofort eine falsche Warnung.
//!   * **Fehlerhäufung:** mindestens [`HAEUFUNG_SCHWELLE`] ERROR-Ereignisse in
//!     [`HAEUFUNG_MINUTEN`] Minuten.
//!
//! „Server antwortet nicht“ kann der Server naturgemäss nicht selbst melden –
//! das macht `deploy/vps/waechter.sh` auf dem Host.

use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::json;
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::layer::Context;
use tracing_subscriber::Layer;

use crate::error::AppResult;
use crate::state::AppState;

/// So viele Ereignisse hält der Ring.
pub const RING_GROESSE: usize = 100;
/// Ab so vielen Stunden ohne gemeldete Sicherung geht eine Mail raus.
pub const SICHERUNG_FEHLT_STUNDEN: i64 = 26;
/// Fehlerhäufung: so viele ERROR …
pub const HAEUFUNG_SCHWELLE: usize = 20;
/// … in so vielen Minuten.
pub const HAEUFUNG_MINUTEN: i64 = 15;
/// Sicherungsmeldungen werden so lange aufgehoben.
const AUFHEBEN_TAGE: i32 = 90;
const TAKT: Duration = Duration::from_secs(300);

/* ---------- Fehlerring --------------------------------------------------- */

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ereignis {
    pub at: DateTime<Utc>,
    /// `WARN` oder `ERROR`.
    pub stufe: &'static str,
    /// Modulpfad, z. B. `initiative_api::mail::dienst`.
    pub ziel: String,
    /// `src/mail/dienst.rs:58`
    pub ort: Option<String>,
    pub text: String,
}

#[derive(Default)]
struct Ring {
    letzte: VecDeque<Ereignis>,
    /// Zeitpunkte der ERROR-Ereignisse (für die Häufung), unabhängig davon,
    /// wie viele Warnungen sie aus `letzte` verdrängen.
    fehler: VecDeque<DateTime<Utc>>,
}

static RING: LazyLock<Mutex<Ring>> = LazyLock::new(Mutex::default);

/// Die `tracing`-Schicht. In `main.rs` neben dem Ausgabeformat eingehängt.
pub struct FehlerRing;

struct Meldung(String);

impl Visit for Meldung {
    fn record_str(&mut self, field: &Field, value: &str) {
        if field.name() == "message" {
            self.0 = value.to_string();
        }
    }

    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        // Alle anderen Felder bleiben ungelesen: Dort stehen Fehlertexte,
        // IDs und Namen.
        if field.name() == "message" {
            self.0 = format!("{value:?}");
        }
    }
}

impl<S: Subscriber> Layer<S> for FehlerRing {
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        let meta = event.metadata();
        // TRACE > DEBUG > INFO > WARN > ERROR: alles über WARN ist zu leise.
        if *meta.level() > Level::WARN || !meta.target().starts_with("initiative_api") {
            return;
        }
        let mut meldung = Meldung(String::new());
        event.record(&mut meldung);
        let text: String = meldung
            .0
            .lines()
            .next()
            .unwrap_or("")
            .chars()
            .take(160)
            .collect();
        vermerken(Ereignis {
            at: Utc::now(),
            stufe: if *meta.level() == Level::ERROR {
                "ERROR"
            } else {
                "WARN"
            },
            ziel: meta.target().to_string(),
            ort: meta
                .file()
                .map(|datei| format!("{datei}:{}", meta.line().unwrap_or(0))),
            text,
        });
    }
}

/// Ein Ereignis in den Ring legen (auch für Tests).
pub fn vermerken(ereignis: Ereignis) {
    let Ok(mut ring) = RING.lock() else { return };
    if ereignis.stufe == "ERROR" {
        ring.fehler.push_back(ereignis.at);
        while ring.fehler.len() > 1000 {
            ring.fehler.pop_front();
        }
    }
    ring.letzte.push_back(ereignis);
    while ring.letzte.len() > RING_GROESSE {
        ring.letzte.pop_front();
    }
}

/// Die letzten Ereignisse, neueste zuerst.
pub fn letzte() -> Vec<Ereignis> {
    RING.lock()
        .map(|ring| ring.letzte.iter().rev().cloned().collect())
        .unwrap_or_default()
}

/// Wie viele ERROR seit `ab`.
pub fn fehler_seit(ab: DateTime<Utc>) -> usize {
    RING.lock()
        .map(|ring| ring.fehler.iter().filter(|at| **at >= ab).count())
        .unwrap_or(0)
}

/* ---------- Lebenszeichen ------------------------------------------------ */

#[derive(Clone, Copy, Debug)]
pub struct Lebenszeichen {
    pub zuletzt: DateTime<Utc>,
    pub ok: bool,
}

static LEBENSZEICHEN: LazyLock<Mutex<HashMap<&'static str, Lebenszeichen>>> =
    LazyLock::new(Mutex::default);

/// Startzeit des Prozesses (genauer: des ersten Blicks darauf – in `main`
/// gleich zu Beginn).
pub static GESTARTET: LazyLock<DateTime<Utc>> = LazyLock::new(Utc::now);

/// Ein Dienst hat einen Durchgang beendet; `ok = false`: mit Fehler.
pub fn lebenszeichen(dienst: &'static str, ok: bool) {
    if let Ok(mut karte) = LEBENSZEICHEN.lock() {
        karte.insert(
            dienst,
            Lebenszeichen {
                zuletzt: Utc::now(),
                ok,
            },
        );
    }
}

pub fn lebenszeichen_von(dienst: &str) -> Option<Lebenszeichen> {
    LEBENSZEICHEN
        .lock()
        .ok()
        .and_then(|karte| karte.get(dienst).copied())
}

/* ---------- Alarme ------------------------------------------------------- */

pub fn starten(state: AppState) {
    LazyLock::force(&GESTARTET);
    // Ohne Mailversand keine Alarme – aufgeräumt wird trotzdem, sonst wüchse
    // `betrieb_ereignisse` (stündlich eine Zeile) ohne Ende.
    let alarme = state.config.mail.aktiv();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(120)).await;
        loop {
            if alarme {
                if let Err(fehler) = sicherung_pruefen(&state).await {
                    tracing::warn!(%fehler, "Prüfung „Sicherung fehlt“ gescheitert");
                }
                if let Err(fehler) = haeufung_pruefen(&state).await {
                    tracing::warn!(%fehler, "Prüfung „Fehlerhäufung“ gescheitert");
                }
            }
            let _ = sqlx::query(
                "delete from betrieb_ereignisse where at < now() - make_interval(days => $1)",
            )
            .bind(AUFHEBEN_TAGE)
            .execute(&state.pool)
            .await;
            tokio::time::sleep(TAKT).await;
        }
    });
}

/// Die jüngste gemeldete erfolgreiche Sicherung (stündlich oder täglich).
pub async fn letzte_sicherung(pool: &sqlx::PgPool) -> AppResult<Option<DateTime<Utc>>> {
    Ok(sqlx::query_scalar(
        "select max(at) from betrieb_ereignisse
          where erfolg and art in ('backup', 'auswaerts')",
    )
    .fetch_one(pool)
    .await?)
}

/// „Seit 26 Stunden keine Sicherung“ – höchstens alle zwölf Stunden eine Mail.
/// Gibt die Zahl der benachrichtigten Admins zurück.
pub async fn sicherung_pruefen(state: &AppState) -> AppResult<usize> {
    let Some(zuletzt) = letzte_sicherung(&state.pool).await? else {
        return Ok(0);
    };
    let stunden = (Utc::now() - zuletzt).num_hours();
    if stunden < SICHERUNG_FEHLT_STUNDEN {
        return Ok(0);
    }
    crate::mail::arten::betrieb_melden(
        &state.pool,
        &state.config.mail,
        "sicherung_fehlt",
        12,
        "betrieb_sicherung_fehlt",
        json!({
            "stunden": stunden,
            "zuletzt": zuletzt.format("%d.%m.%Y %H:%M UTC").to_string(),
        }),
    )
    .await
}

/// Viele Fehler in kurzer Zeit – höchstens alle sechs Stunden eine Mail.
pub async fn haeufung_pruefen(state: &AppState) -> AppResult<usize> {
    let ab = Utc::now() - chrono::Duration::minutes(HAEUFUNG_MINUTEN);
    let anzahl = fehler_seit(ab);
    if anzahl < HAEUFUNG_SCHWELLE {
        return Ok(0);
    }
    let mut je_ort: HashMap<String, usize> = HashMap::new();
    for e in letzte()
        .into_iter()
        .filter(|e| e.stufe == "ERROR" && e.at >= ab)
    {
        *je_ort.entry(e.ziel).or_default() += 1;
    }
    let mut orte: Vec<_> = je_ort.into_iter().collect();
    orte.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let orte = orte
        .into_iter()
        .take(3)
        .map(|(ziel, n)| format!("{} ({n}×)", ziel.trim_start_matches("initiative_api::")))
        .collect::<Vec<_>>()
        .join(", ");
    crate::mail::arten::betrieb_melden(
        &state.pool,
        &state.config.mail,
        "fehler_haeufung",
        6,
        "betrieb_fehler",
        json!({ "anzahl": anzahl, "minuten": HAEUFUNG_MINUTEN, "orte": orte }),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn der_ring_haelt_nur_die_letzten_hundert() {
        for i in 0..(RING_GROESSE + 20) {
            vermerken(Ereignis {
                at: Utc::now(),
                stufe: if i % 2 == 0 { "ERROR" } else { "WARN" },
                ziel: "initiative_api::test".into(),
                ort: None,
                text: format!("Ereignis {i}"),
            });
        }
        let liste = letzte();
        assert!(liste.len() <= RING_GROESSE);
        assert_eq!(liste[0].text, format!("Ereignis {}", RING_GROESSE + 19));
        assert!(fehler_seit(Utc::now() - chrono::Duration::minutes(1)) >= 60);
    }

    #[test]
    fn felder_bleiben_draussen() {
        use tracing_subscriber::layer::SubscriberExt;
        let abo = tracing_subscriber::registry().with(FehlerRing);
        tracing::subscriber::with_default(abo, || {
            let geheim = "anna@beispiel.de";
            tracing::warn!(email = %geheim, "Feldprobe ohne Inhalt");
        });
        let e = letzte()
            .into_iter()
            .find(|e| e.text == "Feldprobe ohne Inhalt")
            .expect("vermerkt");
        assert_eq!(e.stufe, "WARN");
        assert!(e.ort.unwrap().contains("uebersicht.rs"));
        assert!(!letzte().iter().any(|e| e.text.contains("anna@")));
    }
}
