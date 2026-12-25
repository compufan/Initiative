//! `GET /admin/uebersicht` – Einstellungen → Verwaltung → Übersicht.
//!
//! Alles auf einen Blick, nur für Admins: aktive Nutzer, Speicher (Platte,
//! Storage Box, Warteschlangen), Hintergrunddienste, die letzten Fehler, die
//! letzte Sicherung, Datenbankgrösse und Version. Die App fragt alle 30
//! Sekunden, solange die Seite offen ist – deshalb nur billige Zählabfragen;
//! was teuer ist (Platz auf der Box über SFTP, Erreichbarkeit von Übersetzer
//! und TURN), wird fünf Minuten zwischengespeichert.
//!
//! **Datensparsam:** Nur Zahlen. „Aktiv“ heisst `users.last_seen_at` im
//! Zeitraum (gesetzt beim Verbinden und Trennen der Echtzeit-Leitung) – keine
//! Liste, wer wann da war, und kein neues Protokoll.
//!
//! Was nicht eingerichtet ist (keine Storage Box, kein Mailversand, Host-
//! Skripte noch alt), steht als `aus` bzw. `nichtEingerichtet` da, nie als
//! Fehler.

use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::Serialize;

use crate::auth::AdminUser;
use crate::error::AppResult;
use crate::services::uebersicht as ub;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/admin/uebersicht", get(uebersicht))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Uebersicht {
    erstellt_at: DateTime<Utc>,
    version: String,
    laeuft_seit: DateTime<Utc>,
    nutzer: Nutzer,
    speicher: Speicher,
    dienste: Vec<Dienst>,
    mail: Mail,
    push: Push,
    sicherung: Sicherung,
    fehler: Fehler,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Nutzer {
    gesamt: i64,
    aktiv24h: i64,
    aktiv7d: i64,
    aktiv30d: i64,
    neu7d: i64,
    neu30d: i64,
    /// Admins, die Betriebsmeldungen per Mail bekommen (bestätigte Adresse,
    /// Schalter „Verwaltung“ an).
    alarm_empfaenger: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Menge {
    anzahl: i64,
    bytes: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Platte {
    belegt_bytes: u64,
    frei_bytes: u64,
    prozent: u8,
    warnung_ab: u8,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct StorageBox {
    eingerichtet: bool,
    /// Hat die Box beim letzten Durchgang des Auslagerungsdienstes geantwortet?
    erreichbar: bool,
    frei_bytes: Option<u64>,
    gesamt_bytes: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Speicher {
    treiber: &'static str,
    platte: Option<Platte>,
    /// Fertige Originale auf der warmen Ablage (Server).
    warm: Menge,
    /// … und auf der Storage Box.
    fern: Menge,
    /// Gerade unterwegs zur Box.
    wandert: Menge,
    /// Angefangene Uploads.
    offen: Menge,
    storage_box: StorageBox,
    /// Wie viele Bytes der Auslagerungsdienst gerade freiräumen müsste.
    auslagern_bedarf_bytes: i64,
    /// Ferne Dateien, die oft genug gelesen wurden, um zurückzukommen.
    rueckholen_kandidaten: i64,
    datenbank_bytes: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Dienst {
    name: &'static str,
    /// `ok`, `gestoert`, `aus` (nicht eingerichtet) oder `unbekannt` (noch
    /// kein Durchgang seit dem Start).
    zustand: &'static str,
    detail: String,
    zuletzt: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Drossel {
    schluessel: String,
    zuletzt_at: DateTime<Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Mail {
    aktiv: bool,
    offen: i64,
    faellig: i64,
    fehlgeschlagen24h: i64,
    gesendet24h: i64,
    aelteste_offen_at: Option<DateTime<Utc>>,
    /// Betriebsmeldungen, die gerade gedrosselt sind (nur feste Schlüssel wie
    /// `platte`, `sicherung:backup` – keine Personen).
    drossel: Vec<Drossel>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Push {
    aktiv: bool,
    abos: i64,
    mit_fehlern: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SicherungArt {
    art: String,
    letzter_erfolg_at: Option<DateTime<Utc>>,
    letzter_fehlschlag_at: Option<DateTime<Utc>>,
    hinweis: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Sicherung {
    /// `ok`, `fehlt` (älter als 26 h), `gestoert` (letzter Lauf gescheitert)
    /// oder `nichtEingerichtet` (noch nie ein Erfolg gemeldet).
    zustand: &'static str,
    geheimnis_gesetzt: bool,
    letzte_at: Option<DateTime<Utc>>,
    arten: Vec<SicherungArt>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Fehler {
    warn: usize,
    error: usize,
    /// ERROR in den letzten 15 Minuten (Alarm ab `schwelle`).
    error15min: usize,
    schwelle: usize,
    letzte: Vec<ub::Ereignis>,
}

async fn uebersicht(
    State(state): State<AppState>,
    admin: AdminUser,
) -> AppResult<axum::response::Response> {
    use axum::response::IntoResponse;
    let pool = &state.pool;
    let mut nutzer: Nutzer = sqlx::query_as(
        "select count(*) as gesamt,
                count(*) filter (where last_seen_at > now() - interval '24 hours') as aktiv24h,
                count(*) filter (where last_seen_at > now() - interval '7 days') as aktiv7d,
                count(*) filter (where last_seen_at > now() - interval '30 days') as aktiv30d,
                count(*) filter (where created_at > now() - interval '7 days') as neu7d,
                count(*) filter (where created_at > now() - interval '30 days') as neu30d,
                0::bigint as alarm_empfaenger
           from users",
    )
    .fetch_one(pool)
    .await?;
    {
        // Dieselbe Auswahl wie beim Versand der Betriebsmeldungen.
        let mut conn = pool.acquire().await?;
        nutzer.alarm_empfaenger = crate::mail::arten::admins(&mut conn).await?.len() as i64;
    }
    // Mit Instanzen sieht ein Instanz-Admin nur die Zahlen seiner Instanz –
    // Speicher, Dienste, Mail, Sicherung und Fehler sind Sache des Servers.
    if state.instanzen.an
        && !crate::instanzen::konten::ist_global_admin(&state.pool, admin.id()).await
    {
        return Ok(Json(serde_json::json!({
            "nurInstanz": true,
            "erstelltAt": Utc::now(),
            "nutzer": nutzer,
        }))
        .into_response());
    }

    let ablage: Vec<(String, String, i64, i64)> = sqlx::query_as(
        "select status, ablage, count(*), coalesce(sum(size), 0)::bigint
           from attachments where quelle_id is null
          group by status, ablage",
    )
    .fetch_all(pool)
    .await?;
    let menge = |status: &str, wo: Option<&str>| {
        let (anzahl, bytes) = ablage
            .iter()
            .filter(|(s, a, _, _)| s == status && wo.is_none_or(|w| w == a))
            .fold((0, 0), |(n, b), (_, _, an, by)| (n + an, b + by));
        Menge { anzahl, bytes }
    };

    let rueckholen_kandidaten: i64 = if state.speicher.kalt.is_some() {
        sqlx::query_scalar(
            "select count(*) from attachments a
               join (select anhang_id, sum(zugriffe) as n from anhang_lesen
                      where tag > current_date - $1::int group by anhang_id) l
                 on l.anhang_id = a.id
              where a.ablage = 'fern' and a.status = 'ready' and a.quelle_id is null
                and a.prioritaet <> 'niedrig' and l.n >= $2",
        )
        .bind(state.config.kalt_rueckholen_tage as i32)
        .bind(state.config.kalt_rueckholen_zugriffe)
        .fetch_one(pool)
        .await?
    } else {
        0
    };
    let auslagern_bedarf_bytes = if state.speicher.kalt.is_some() {
        crate::services::auslagern::platzbedarf(pool, &state.config).await
    } else {
        0
    };
    let datenbank_bytes: i64 = sqlx::query_scalar("select pg_database_size(current_database())")
        .fetch_one(pool)
        .await?;

    let platte = match state.config.storage_driver {
        crate::config::StorageDriver::Local => platte(&state.config.local_storage_dir),
        _ => platte(&state.config.upload_teile_dir),
    }
    .map(|(belegt, frei)| Platte {
        belegt_bytes: belegt,
        frei_bytes: frei,
        prozent: ((belegt as u128 * 100) / (belegt as u128 + frei as u128).max(1)) as u8,
        warnung_ab: state.config.platte_warnung_prozent,
    });

    let mail_zahlen: (i64, i64, i64, i64, Option<DateTime<Utc>>) = sqlx::query_as(
        "select count(*) filter (where status in ('offen', 'sendet')),
                count(*) filter (where status = 'offen' and naechster_versuch_at <= now()),
                count(*) filter (where status = 'fehlgeschlagen' and coalesce(erledigt_at, created_at) > now() - interval '24 hours'),
                count(*) filter (where status = 'gesendet' and erledigt_at > now() - interval '24 hours'),
                min(created_at) filter (where status in ('offen', 'sendet'))
           from mail_ausgang",
    )
    .fetch_one(pool)
    .await?;
    // Sicherung und Alarme meldet der Server der ersten Instanz – sie gelten
    // für alle (eine Datenbank), also zeigt sie auch jede Übersicht.
    let haupt = if state.instanzen.an {
        state.instanzen.haupt_pool()?
    } else {
        pool.clone()
    };
    let drossel: Vec<(String, DateTime<Utc>)> = sqlx::query_as(
        "select schluessel, zuletzt_at from mail_drossel
          where zuletzt_at > now() - interval '24 hours'
            and (schluessel in ('platte', 'storage_box', 'sicherung_fehlt', 'fehler_haeufung')
                 or schluessel like 'sicherung:%')
          order by zuletzt_at desc",
    )
    .fetch_all(&haupt)
    .await?;

    let push_zahlen: (i64, i64) = sqlx::query_as(
        "select count(*), count(*) filter (where failure_count > 0) from push_subscriptions",
    )
    .fetch_one(pool)
    .await?;

    let ereignisse: Vec<(String, bool, Option<String>, DateTime<Utc>)> = sqlx::query_as(
        "select distinct on (art, erfolg) art, erfolg, hinweis, at
           from betrieb_ereignisse order by art, erfolg, at desc",
    )
    .fetch_all(&haupt)
    .await?;
    let mut arten: Vec<SicherungArt> = Vec::new();
    for (art, erfolg, hinweis, at) in ereignisse {
        let eintrag = match arten.iter_mut().position(|a| a.art == art) {
            Some(i) => &mut arten[i],
            None => {
                arten.push(SicherungArt {
                    art: art.clone(),
                    letzter_erfolg_at: None,
                    letzter_fehlschlag_at: None,
                    hinweis: None,
                });
                arten.last_mut().expect("eben angelegt")
            }
        };
        if erfolg {
            eintrag.letzter_erfolg_at = Some(at);
        } else {
            eintrag.letzter_fehlschlag_at = Some(at);
            eintrag.hinweis = hinweis;
        }
    }
    let letzte_at = ub::letzte_sicherung(&haupt).await?;
    let gestoert = arten.iter().any(|a| {
        a.letzter_fehlschlag_at
            .is_some_and(|f| a.letzter_erfolg_at.is_none_or(|e| f > e))
    });
    let sicherung = Sicherung {
        zustand: match letzte_at {
            None if gestoert => "gestoert",
            None => "nichtEingerichtet",
            Some(at) if (Utc::now() - at).num_hours() >= ub::SICHERUNG_FEHLT_STUNDEN => "fehlt",
            Some(_) if gestoert => "gestoert",
            Some(_) => "ok",
        },
        geheimnis_gesetzt: state.config.betrieb_geheimnis.is_some(),
        letzte_at,
        arten,
    };

    let letzte = ub::letzte();
    let tag = Utc::now() - chrono::Duration::hours(24);
    let fehler = Fehler {
        warn: letzte
            .iter()
            .filter(|e| e.stufe == "WARN" && e.at >= tag)
            .count(),
        error: ub::fehler_seit(tag),
        error15min: ub::fehler_seit(Utc::now() - chrono::Duration::minutes(ub::HAEUFUNG_MINUTEN)),
        schwelle: ub::HAEUFUNG_SCHWELLE,
        letzte,
    };

    let teuer = teures(&state).await;
    let mut dienste = vec![
        dienst(
            "auslagern",
            state.speicher.kalt.is_some(),
            "keine Storage Box (KALT_TREIBER)",
            Duration::from_secs(2 * 3600),
        ),
        dienst(
            "rueckholen",
            state.speicher.kalt.is_some(),
            "keine Storage Box (KALT_TREIBER)",
            // Läuft nur, wenn nichts auszulagern ist – kann also lange ruhen.
            Duration::from_secs(24 * 3600),
        ),
        dienst("bots", true, "", Duration::from_secs(300)),
        dienst(
            "mail",
            state.config.mail.aktiv(),
            "kein BREVO_API_KEY",
            Duration::from_secs(300),
        ),
    ];
    if let Some(rueck) = dienste.iter_mut().find(|d| d.name == "rueckholen") {
        if rueck.zustand == "unbekannt" && state.speicher.kalt.is_some() {
            rueck.detail = "noch kein Durchgang (läuft nur, wenn nichts auszulagern ist)".into();
        }
    }
    dienste.push(Dienst {
        name: "push",
        zustand: if !state.push.enabled() {
            "aus"
        } else if push_zahlen.0 > 0 && push_zahlen.1 * 2 > push_zahlen.0 {
            "gestoert"
        } else {
            "ok"
        },
        detail: if state.push.enabled() {
            format!(
                "{} Geräte angemeldet, {} mit Fehlschlägen",
                push_zahlen.0, push_zahlen.1
            )
        } else {
            "keine VAPID-Schlüssel".into()
        },
        zuletzt: None,
    });
    dienste.push(teuer.uebersetzer);
    dienste.push(teuer.turn);
    if let Ok(inhalt) = crate::services::inhalt::stand(&state).await {
        dienste.push(inhalt_dienst(&inhalt));
    }

    Ok(Json(Uebersicht {
        erstellt_at: Utc::now(),
        version: state.config.git_sha.clone(),
        laeuft_seit: *ub::GESTARTET,
        nutzer,
        speicher: Speicher {
            treiber: state.storage.kind(),
            platte,
            warm: Menge {
                anzahl: menge("ready", Some("lokal")).anzahl,
                bytes: menge("ready", Some("lokal")).bytes,
            },
            fern: menge("ready", Some("fern")),
            wandert: menge("ready", Some("wandert")),
            offen: menge("pending", None),
            storage_box: teuer.storage_box,
            auslagern_bedarf_bytes,
            rueckholen_kandidaten,
            datenbank_bytes,
        },
        dienste,
        mail: Mail {
            aktiv: state.config.mail.aktiv(),
            offen: mail_zahlen.0,
            faellig: mail_zahlen.1,
            fehlgeschlagen24h: mail_zahlen.2,
            gesendet24h: mail_zahlen.3,
            aelteste_offen_at: mail_zahlen.4,
            drossel: drossel
                .into_iter()
                .map(|(schluessel, zuletzt_at)| Drossel {
                    schluessel,
                    zuletzt_at,
                })
                .collect(),
        },
        push: Push {
            aktiv: state.push.enabled(),
            abos: push_zahlen.0,
            mit_fehlern: push_zahlen.1,
        },
        sicherung,
        fehler,
    })
    .into_response())
}

/// Die Inhaltssuche in der Übersicht: alle aktiven Stufen in einer Zeile.
fn inhalt_dienst(s: &crate::services::inhalt::Stand) -> Dienst {
    let summe = |feld: fn(&crate::services::inhalt::StufenStand) -> i64| -> i64 {
        s.stufen.iter().map(feld).sum()
    };
    let zahlen = format!(
        "{} erfasst, {} offen, {} fehlgeschlagen",
        summe(|t| t.erfasst),
        summe(|t| t.offen),
        summe(|t| t.fehler)
    );
    Dienst {
        name: "inhaltssuche",
        zustand: match (s.eingerichtet, s.erreichbar) {
            (false, _) => "aus",
            (true, true) => "ok",
            (true, false) => "gestoert",
        },
        detail: match (s.eingerichtet, s.erreichbar) {
            (false, _) => format!("kein Inhaltsdienst (INHALT_URL) – {zahlen}"),
            (true, false) => format!("antwortet nicht – {zahlen}"),
            (true, true) => match s.ram_mb {
                Some(mb) => format!("{zahlen}, {mb} MB Arbeitsspeicher"),
                None => zahlen,
            },
        },
        zuletzt: s.eingerichtet.then(Utc::now),
    }
}

fn dienst(name: &'static str, eingerichtet: bool, warum_aus: &str, frist: Duration) -> Dienst {
    if !eingerichtet {
        return Dienst {
            name,
            zustand: "aus",
            detail: warum_aus.into(),
            zuletzt: None,
        };
    }
    match ub::lebenszeichen_von(name) {
        None => Dienst {
            name,
            zustand: "unbekannt",
            detail: "noch kein Durchgang seit dem Start".into(),
            zuletzt: None,
        },
        Some(z) => {
            let alt = Utc::now() - z.zuletzt
                > chrono::Duration::from_std(frist).unwrap_or(chrono::Duration::hours(1));
            Dienst {
                name,
                zustand: if z.ok && !alt { "ok" } else { "gestoert" },
                detail: if alt {
                    "kein Durchgang mehr seit längerer Zeit".into()
                } else if z.ok {
                    "letzter Durchgang ohne Fehler".into()
                } else {
                    "letzter Durchgang mit Fehler – siehe Fehlerliste".into()
                },
                zuletzt: Some(z.zuletzt),
            }
        }
    }
}

/* ---------- Teures, fünf Minuten zwischengespeichert ------------------- */

struct Teures {
    storage_box: StorageBox,
    uebersetzer: Dienst,
    turn: Dienst,
}

#[derive(Clone)]
struct Zwischen {
    at: DateTime<Utc>,
    box_platz: Option<(u64, u64)>,
    uebersetzer: Option<bool>,
    turn: Option<bool>,
}

static ZWISCHEN: LazyLock<Mutex<Option<Zwischen>>> = LazyLock::new(Mutex::default);

async fn teures(state: &AppState) -> Teures {
    let alt = ZWISCHEN.lock().ok().and_then(|z| z.clone());
    let frisch = match alt {
        Some(z) if Utc::now() - z.at < chrono::Duration::minutes(5) => z,
        _ => {
            let box_platz = match state.speicher.kalt.as_ref() {
                Some(kalt) => tokio::time::timeout(Duration::from_secs(5), kalt.kapazitaet())
                    .await
                    .ok()
                    .flatten(),
                None => None,
            };
            let uebersetzer = if state.config.uebersetzen_url.trim().is_empty() {
                None
            } else {
                Some(http_erreichbar(&state.config.uebersetzen_url).await)
            };
            let turn = match turn_ziel(&state.config.turn_urls) {
                Some(ziel) => Some(tcp_erreichbar(&ziel).await),
                None => None,
            };
            let z = Zwischen {
                at: Utc::now(),
                box_platz,
                uebersetzer,
                turn,
            };
            if let Ok(mut platz) = ZWISCHEN.lock() {
                *platz = Some(z.clone());
            }
            z
        }
    };
    let erreichbar_dienst = |name, wert: Option<bool>, aus: &str| Dienst {
        name,
        zustand: match wert {
            None => "aus",
            Some(true) => "ok",
            Some(false) => "gestoert",
        },
        detail: match wert {
            None => aus.to_string(),
            Some(true) => "erreichbar".into(),
            Some(false) => "antwortet nicht".into(),
        },
        zuletzt: wert.is_some().then_some(frisch.at),
    };
    Teures {
        storage_box: StorageBox {
            eingerichtet: state.speicher.kalt.is_some(),
            erreichbar: state.speicher.kalt.is_some()
                && crate::services::auslagern::kalt_erreichbar(),
            frei_bytes: frisch.box_platz.map(|(frei, _)| frei),
            gesamt_bytes: frisch.box_platz.map(|(_, gesamt)| gesamt),
        },
        uebersetzer: erreichbar_dienst(
            "uebersetzer",
            frisch.uebersetzer,
            "kein Übersetzer auf dem Server (UEBERSETZEN_URL)",
        ),
        turn: erreichbar_dienst("turn", frisch.turn, "kein eigener TURN-Server (TURN_URLS)"),
    }
}

async fn http_erreichbar(url: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
    else {
        return false;
    };
    // Jede Antwort zählt – auch 404 heisst: Der Dienst lebt.
    client.get(url).send().await.is_ok()
}

/// `turn:turn.example.de:3478?transport=udp` → `turn.example.de:3478`.
/// Ohne Port gilt der Standard (RFC 7065): 3478, bei `turns:` (TLS) 5349.
fn turn_ziel(urls: &[String]) -> Option<String> {
    let url = urls.first()?.trim();
    let (rest, standard) = match url.strip_prefix("turns:") {
        Some(rest) => (rest, 5349),
        None => (url.trim_start_matches("turn:"), 3478),
    };
    let wirt = rest.split('?').next()?.trim();
    if wirt.is_empty() {
        return None;
    }
    Some(if wirt.contains(':') && !wirt.ends_with(']') {
        wirt.to_string()
    } else {
        format!("{wirt}:{standard}")
    })
}

async fn tcp_erreichbar(ziel: &str) -> bool {
    matches!(
        tokio::time::timeout(Duration::from_secs(3), tokio::net::TcpStream::connect(ziel)).await,
        Ok(Ok(_))
    )
}

/// (belegt, frei) in Bytes für das Dateisystem unter `pfad` – wie `df`.
///
/// Gibt es das Verzeichnis (noch) nicht – vor dem ersten Upload –, zählt das
/// nächste vorhandene darüber: Es liegt auf demselben Dateisystem.
#[cfg(unix)]
fn platte(pfad: &str) -> Option<(u64, u64)> {
    std::path::Path::new(pfad)
        .ancestors()
        .filter(|p| !p.as_os_str().is_empty())
        .chain([std::path::Path::new(".")])
        .find_map(|p| statvfs(p.to_str()?))
}

#[cfg(unix)]
fn statvfs(pfad: &str) -> Option<(u64, u64)> {
    let c = std::ffi::CString::new(pfad).ok()?;
    // SAFETY: `statvfs` schreibt nur in die übergebene Struktur; der Pfad ist
    // ein gültiger, nullterminierter C-String.
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return None;
    }
    let gesamt = st.f_blocks as u64 * st.f_frsize as u64;
    let frei_root = st.f_bfree as u64 * st.f_frsize as u64;
    let frei = st.f_bavail as u64 * st.f_frsize as u64;
    Some((gesamt.saturating_sub(frei_root), frei))
}

#[cfg(not(unix))]
fn platte(_pfad: &str) -> Option<(u64, u64)> {
    None
}

#[cfg(test)]
mod tests {
    use super::turn_ziel;

    #[test]
    fn turn_ziel_aus_der_url() {
        assert_eq!(
            turn_ziel(&["turn:turn.example.de:3478?transport=udp".into()]).as_deref(),
            Some("turn.example.de:3478")
        );
        assert_eq!(
            turn_ziel(&["turns:t.example.de".into()]).as_deref(),
            Some("t.example.de:5349")
        );
        assert_eq!(
            turn_ziel(&["turns:t.example.de:443?transport=tcp".into()]).as_deref(),
            Some("t.example.de:443")
        );
        assert_eq!(
            turn_ziel(&["turn:t.example.de".into()]).as_deref(),
            Some("t.example.de:3478")
        );
        assert_eq!(turn_ziel(&[]), None);
    }
}
