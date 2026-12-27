//! Abonnierte Kalender: je Gruppe (Feiertage, Schulferien, der Spielplan des
//! Vereins) oder persönlich (Google, iCloud, Outlook) – dann sieht sie nur die
//! Person selbst. Beides als eigene, farbige Ebene im Kalender.
//!
//! # Was hier gilt
//!
//! * **Nur lesend und nur öffentlich**: Eine Adresse, die Admins oder die
//!   Terminverwaltung eintragen; der Server holt sie. Kalender von Mitgliedern
//!   liest die App nie.
//! * **Abruf** alle [`ABRUF_ALLE`] im Takt ([`starten`]), bedingt mit
//!   ETag/If-Modified-Since, höchstens 5 MB in 20 s, nur `https` (`webcal://`
//!   heisst `https://`), nie ins interne Netz – derselbe Schutz wie die
//!   Link-Vorschau (`messages::linkvorschau::kalender_holen`).
//! * **Fenster**: Gespeichert werden die Vorkommen von [`FENSTER_VOR`] Tagen
//!   zurück bis [`FENSTER_NACH`] Tage voraus, Serien mit derselben Rechnung wie
//!   eigene Termine aufgefaltet (`recurrence::expand_occurrences`), höchstens
//!   [`TERMINE_MAX`] je Kalender.
//! * **Still**: Abonnierte Termine schicken keine Mitteilung – ausser jemand
//!   lässt sich ausdrücklich an einen erinnern.
//! * **Nicht weiterverbreitet**: Sie stehen nicht im eigenen ICS-Abo und in
//!   keinem Export; fremde Daten gibt die App nicht als ihre aus.

use std::collections::{HashMap, HashSet};
use std::time::Duration as StdDuration;

use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, Utc};
use chrono_tz::Tz;
use serde_json::json;
use sqlx::PgPool;
use url::Url;
use uuid::Uuid;

use crate::error::AppResult;
use crate::realtime::Event;
use crate::recurrence::{expand_occurrences, lokal_zu_utc, zeitzone_von, STANDARD_ZEITZONE};
use crate::services::messages::linkvorschau::{self, Fehler, KalenderAbruf};
use crate::state::AppState;

/// Höchstens so viele Kalender je Gruppe.
pub const ABOS_MAX: i64 = 10;
/// Höchstens so viele Vorkommen je Kalender.
pub const TERMINE_MAX: usize = 5000;
/// So oft holt der Takt einen Kalender.
pub const ABRUF_ALLE: Duration = Duration::hours(6);
/// Nach einem Fehler: nächster Versuch.
/// Persönliche Kalender ändern sich öfter als Feiertage.
pub const PERSOENLICH_ALLE: Duration = Duration::hours(1);
pub const NACH_FEHLER: Duration = Duration::hours(2);
/// Das Fenster der gespeicherten Vorkommen.
pub const FENSTER_VOR: Duration = Duration::days(31);
pub const FENSTER_NACH: Duration = Duration::days(400);
/// Bedingt abgerufen (304) wird nur, solange das letzte Auffalten jünger ist –
/// sonst wanderte das Fenster nie weiter.
const NEU_AUFFALTEN_NACH: Duration = Duration::days(7);
/// Schutz vor Kalendern, die nur aus Serien bestehen: so viele Einträge bzw.
/// Vorkommen werden höchstens angesehen, bevor sortiert und gekürzt wird.
const EINTRAEGE_MAX: usize = 50_000;
const VORKOMMEN_ROH_MAX: usize = 50_000;
const TITEL_MAX: usize = 200;
const ORT_MAX: usize = 300;
const BESCHREIBUNG_MAX: usize = 2000;
const UID_MAX: usize = 300;
pub const NAME_MAX: usize = 80;
/// Takt: Kalender und Erinnerungen.
const TAKT: StdDuration = StdDuration::from_secs(60);
const ERSTER_DURCHGANG: StdDuration = StdDuration::from_secs(20);
/// Je Takt höchstens so viele Kalender.
const JE_TAKT: i64 = 10;

/* ---------- Adresse ---------------------------------------------------------- */

/// Die eingegebene Adresse als abrufbare: `webcal://` und `webcals://` werden
/// zu `https://`, sonst nur `https` (`http` allein für Testnamen). Die
/// Prüfung auf interne Ziele folgt beim Abruf – auch nach jeder Umleitung.
pub fn adresse(roh: &str) -> Result<Url, &'static str> {
    let roh = roh.trim();
    let umgeschrieben = match roh.find("://") {
        Some(i)
            if roh[..i].eq_ignore_ascii_case("webcal")
                || roh[..i].eq_ignore_ascii_case("webcals") =>
        {
            format!("https{}", &roh[i..])
        }
        _ => roh.to_string(),
    };
    if umgeschrieben.len() > 2000 {
        return Err("Die Adresse ist zu lang");
    }
    let url = Url::parse(&umgeschrieben).map_err(|_| "Das ist keine gültige Adresse")?;
    linkvorschau::kalender_adresse_pruefen(&url).map_err(|fehler| match fehler {
        Fehler::Verboten("nur https") => "Nur https- oder webcal-Adressen",
        Fehler::Verboten(_) => "Diese Adresse ist nicht erlaubt",
        Fehler::NichtErreichbar(_) => "Diese Adresse ist nicht erlaubt",
    })?;
    Ok(url)
}

/* ---------- Lesen (RFC 5545, das Nötige) -------------------------------------- */

/// Ein Vorkommen, fertig zum Speichern.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AboTermin {
    pub uid: String,
    pub beginn: DateTime<Utc>,
    pub ende: DateTime<Utc>,
    pub ganztags: bool,
    pub titel: String,
    pub ort: Option<String>,
    pub beschreibung: Option<String>,
}

#[derive(Debug, Default)]
pub struct Gelesen {
    /// `X-WR-CALNAME`, falls angegeben.
    pub name: Option<String>,
    pub termine: Vec<AboTermin>,
}

/// Zeilen entfalten: Eine Zeile, die mit Leerzeichen oder Tab beginnt, setzt
/// die vorige fort (RFC 5545, 3.1).
fn entfalten(text: &str) -> Vec<String> {
    let mut zeilen: Vec<String> = Vec::new();
    for roh in text.split('\n') {
        let zeile = roh.strip_suffix('\r').unwrap_or(roh);
        if let Some(rest) = zeile.strip_prefix([' ', '\t']) {
            if let Some(letzte) = zeilen.last_mut() {
                letzte.push_str(rest);
                continue;
            }
        }
        if !zeile.is_empty() {
            zeilen.push(zeile.to_string());
        }
    }
    zeilen
}

#[derive(Debug, Clone)]
struct Eigenschaft {
    name: String,
    params: Vec<(String, String)>,
    wert: String,
}

impl Eigenschaft {
    fn param(&self, name: &str) -> Option<&str> {
        self.params
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }
}

/// `NAME;PARAM=WERT;PARAM="mit:Doppelpunkt":Wert` zerlegen.
fn zerlegen(zeile: &str) -> Option<Eigenschaft> {
    let ende_name = zeile.find([';', ':'])?;
    let name = zeile[..ende_name].trim().to_ascii_uppercase();
    let mut rest = &zeile[ende_name..];
    let mut params = Vec::new();
    while let Some(nach) = rest.strip_prefix(';') {
        let gleich = nach.find('=')?;
        let schluessel = nach[..gleich].trim().to_ascii_uppercase();
        let mut wertteil = &nach[gleich + 1..];
        let wert;
        if let Some(innen) = wertteil.strip_prefix('"') {
            let zu = innen.find('"')?;
            wert = innen[..zu].to_string();
            wertteil = &innen[zu + 1..];
            // Mehrere Werte (`a","b`) – der erste genügt hier.
            let weiter = wertteil.find([';', ':']).unwrap_or(wertteil.len());
            wertteil = &wertteil[weiter..];
        } else {
            let zu = wertteil.find([';', ':'])?;
            wert = wertteil[..zu].to_string();
            wertteil = &wertteil[zu..];
        }
        params.push((schluessel, wert));
        rest = wertteil;
    }
    let wert = rest.strip_prefix(':')?.to_string();
    Some(Eigenschaft { name, params, wert })
}

/// TEXT-Werte entschlüsseln (`\n`, `\,`, `\;`, `\\`) und ohne Steuerzeichen.
fn text(wert: &str, max: usize) -> String {
    let mut aus = String::with_capacity(wert.len().min(max * 4));
    let mut zeichen = wert.chars();
    while let Some(c) = zeichen.next() {
        if c == '\\' {
            match zeichen.next() {
                Some('n' | 'N') => aus.push('\n'),
                Some(anderes) => aus.push(anderes),
                None => {}
            }
        } else if !c.is_control() || c == '\n' {
            aus.push(c);
        }
    }
    let aus = aus.trim();
    if aus.chars().count() > max {
        let mut gekuerzt: String = aus.chars().take(max - 1).collect();
        gekuerzt.push('…');
        gekuerzt
    } else {
        aus.to_string()
    }
}

/// Die Zone zu einem `TZID`: IANA-Namen direkt (auch hinter einem Präfix wie
/// `/mozilla.org/…/Europe/Berlin`), die häufigsten Windows-Namen übersetzt,
/// sonst deutsche Zeit.
fn zone(tzid: Option<&str>) -> Tz {
    let Some(tzid) = tzid.map(str::trim).filter(|t| !t.is_empty()) else {
        return zeitzone_von(STANDARD_ZEITZONE);
    };
    if let Ok(tz) = tzid.parse::<Tz>() {
        return tz;
    }
    let teile: Vec<&str> = tzid.split('/').filter(|t| !t.is_empty()).collect();
    for n in [3usize, 2] {
        if teile.len() >= n {
            if let Ok(tz) = teile[teile.len() - n..].join("/").parse::<Tz>() {
                return tz;
            }
        }
    }
    let windows = match tzid {
        "W. Europe Standard Time" => "Europe/Berlin",
        "Central Europe Standard Time" => "Europe/Budapest",
        "Central European Standard Time" => "Europe/Warsaw",
        "Romance Standard Time" => "Europe/Paris",
        "GMT Standard Time" => "Europe/London",
        "E. Europe Standard Time" => "Europe/Chisinau",
        "FLE Standard Time" => "Europe/Kiev",
        "GTB Standard Time" => "Europe/Bucharest",
        "Eastern Standard Time" => "America/New_York",
        "Central Standard Time" => "America/Chicago",
        "Mountain Standard Time" => "America/Denver",
        "Pacific Standard Time" => "America/Los_Angeles",
        "UTC" | "Coordinated Universal Time" | "GMT" => "UTC",
        _ => STANDARD_ZEITZONE,
    };
    zeitzone_von(windows)
}

/// Ein Datum oder Zeitpunkt aus DTSTART, DTEND, EXDATE oder RECURRENCE-ID.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Zeit {
    Tag(NaiveDate),
    Punkt(DateTime<Utc>),
}

fn zeit(wert: &str, als_datum: bool, tz: &Tz) -> Option<Zeit> {
    let wert = wert.trim();
    if als_datum || (wert.len() == 8 && wert.chars().all(|c| c.is_ascii_digit())) {
        return NaiveDate::parse_from_str(wert.get(..8)?, "%Y%m%d")
            .ok()
            .map(Zeit::Tag);
    }
    if let Some(ohne_z) = wert.strip_suffix(['Z', 'z']) {
        let lokal = NaiveDateTime::parse_from_str(ohne_z, "%Y%m%dT%H%M%S")
            .or_else(|_| NaiveDateTime::parse_from_str(ohne_z, "%Y%m%dT%H%M"))
            .ok()?;
        return Some(Zeit::Punkt(lokal.and_utc()));
    }
    let lokal = NaiveDateTime::parse_from_str(wert, "%Y%m%dT%H%M%S")
        .or_else(|_| NaiveDateTime::parse_from_str(wert, "%Y%m%dT%H%M"))
        .ok()?;
    lokal_zu_utc(tz, lokal).map(Zeit::Punkt)
}

/// Mitternacht (deutsche Zeit) eines Tages – so stehen ganztägige Termine.
fn mitternacht(tag: NaiveDate) -> Option<DateTime<Utc>> {
    lokal_zu_utc(&zeitzone_von(STANDARD_ZEITZONE), tag.and_hms_opt(0, 0, 0)?)
}

fn zeitpunkt(z: Zeit) -> Option<DateTime<Utc>> {
    match z {
        Zeit::Tag(tag) => mitternacht(tag),
        Zeit::Punkt(p) => Some(p),
    }
}

/// `DURATION` (RFC 5545, 3.3.6): `P1D`, `PT1H30M`, `-P1W` …
fn dauer(wert: &str) -> Option<Duration> {
    let wert = wert.trim();
    let (vorzeichen, rest) = match wert.strip_prefix('-') {
        Some(r) => (-1, r),
        None => (1, wert.strip_prefix('+').unwrap_or(wert)),
    };
    let rest = rest.strip_prefix(['P', 'p'])?;
    let mut sekunden: i64 = 0;
    let mut zahl = String::new();
    for c in rest.chars() {
        match c.to_ascii_uppercase() {
            '0'..='9' => zahl.push(c),
            'T' => {}
            einheit @ ('W' | 'D' | 'H' | 'M' | 'S') => {
                let n: i64 = zahl.parse().ok()?;
                zahl.clear();
                sekunden += n * match einheit {
                    'W' => 7 * 86_400,
                    'D' => 86_400,
                    'H' => 3600,
                    'M' => 60,
                    _ => 1,
                };
            }
            _ => return None,
        }
    }
    // Länger als ein Jahr ist kein Termin mehr, sondern ein Fehler im Kalender.
    (sekunden <= 366 * 86_400).then(|| Duration::seconds(vorzeichen * sekunden))
}

#[derive(Debug, Default)]
struct Roh {
    uid: Option<String>,
    titel: Option<String>,
    ort: Option<String>,
    beschreibung: Option<String>,
    start: Option<Zeit>,
    ende: Option<Zeit>,
    dauer: Option<Duration>,
    zone: Option<Tz>,
    /// DTSTART in UTC (`…Z`): die Serie läuft dann in UTC-Wanduhrzeit.
    start_utc: bool,
    rrule: Option<String>,
    exdates: Vec<Zeit>,
    recurrence_id: Option<Zeit>,
    abgesagt: bool,
}

fn rohe_eintraege(inhalt: &str) -> Result<(Option<String>, Vec<Roh>), &'static str> {
    let zeilen = entfalten(inhalt);
    if !zeilen
        .iter()
        .any(|z| z.trim().eq_ignore_ascii_case("BEGIN:VCALENDAR"))
    {
        return Err("Das ist kein Kalender im ICS-Format");
    }
    let mut name = None;
    let mut eintraege = Vec::new();
    let mut aktuell: Option<Roh> = None;
    // Verschachteltes in einem Termin (Wecker): überspringen.
    let mut tiefe = 0usize;
    for zeile in &zeilen {
        let Some(e) = zerlegen(zeile) else {
            continue;
        };
        let wert_gross = e.wert.trim().to_ascii_uppercase();
        match (e.name.as_str(), wert_gross.as_str()) {
            ("BEGIN", "VEVENT") if aktuell.is_none() => {
                if eintraege.len() >= EINTRAEGE_MAX {
                    break;
                }
                aktuell = Some(Roh::default());
                continue;
            }
            ("END", "VEVENT") if tiefe == 0 => {
                if let Some(roh) = aktuell.take() {
                    eintraege.push(roh);
                }
                continue;
            }
            ("BEGIN", _) if aktuell.is_some() => {
                tiefe += 1;
                continue;
            }
            ("END", _) if aktuell.is_some() && tiefe > 0 => {
                tiefe -= 1;
                continue;
            }
            _ => {}
        }
        let Some(roh) = aktuell.as_mut() else {
            if e.name == "X-WR-CALNAME" && name.is_none() {
                let n = text(&e.wert, NAME_MAX);
                if !n.is_empty() {
                    name = Some(n);
                }
            }
            continue;
        };
        if tiefe > 0 {
            continue;
        }
        let datum = e
            .param("VALUE")
            .is_some_and(|v| v.eq_ignore_ascii_case("DATE"));
        let tz = zone(e.param("TZID"));
        match e.name.as_str() {
            "UID" => roh.uid = Some(text(&e.wert, UID_MAX)),
            "SUMMARY" => roh.titel = Some(text(&e.wert, TITEL_MAX)),
            "LOCATION" => roh.ort = Some(text(&e.wert, ORT_MAX)),
            "DESCRIPTION" => roh.beschreibung = Some(text(&e.wert, BESCHREIBUNG_MAX)),
            "DTSTART" => {
                roh.start = zeit(&e.wert, datum, &tz);
                roh.zone = Some(tz);
                roh.start_utc = e.wert.trim().ends_with(['Z', 'z']);
            }
            "DTEND" => roh.ende = zeit(&e.wert, datum, &tz),
            "DURATION" => roh.dauer = dauer(&e.wert),
            "RRULE" => {
                let regel = e.wert.trim();
                if crate::recurrence::regel_ist_sauber(regel) {
                    roh.rrule = Some(regel.to_string());
                }
            }
            "EXDATE" => {
                for teil in e.wert.split(',') {
                    if roh.exdates.len() >= 1000 {
                        break;
                    }
                    if let Some(z) = zeit(teil, datum, &tz) {
                        roh.exdates.push(z);
                    }
                }
            }
            "RECURRENCE-ID" => roh.recurrence_id = zeit(&e.wert, datum, &tz),
            "STATUS" => roh.abgesagt = wert_gross == "CANCELLED",
            _ => {}
        }
    }
    Ok((name, eintraege))
}

/// Einen Kalender lesen und im Fenster um `jetzt` auffalten. Sortiert nach
/// Beginn, höchstens [`TERMINE_MAX`] Vorkommen, je UID und Beginn eines.
pub fn lesen(inhalt: &str, jetzt: DateTime<Utc>) -> Result<Gelesen, &'static str> {
    let (name, eintraege) = rohe_eintraege(inhalt)?;
    let von = jetzt - FENSTER_VOR;
    let bis = jetzt + FENSTER_NACH;

    // Einzeln geänderte Vorkommen (RECURRENCE-ID) ersetzen das der Serie.
    let mut ersetzt: HashMap<String, HashSet<DateTime<Utc>>> = HashMap::new();
    for roh in &eintraege {
        if let (Some(uid), Some(rid)) = (&roh.uid, roh.recurrence_id.and_then(zeitpunkt)) {
            ersetzt.entry(uid.clone()).or_default().insert(rid);
        }
    }

    let mut aus: Vec<AboTermin> = Vec::new();
    for (nr, roh) in eintraege.iter().enumerate() {
        if aus.len() >= VORKOMMEN_ROH_MAX {
            break;
        }
        if roh.abgesagt {
            continue;
        }
        let Some(start) = roh.start else {
            continue;
        };
        let ganztags = matches!(start, Zeit::Tag(_));
        let Some(beginn) = zeitpunkt(start) else {
            continue;
        };
        let ende = match (roh.ende.and_then(zeitpunkt), roh.dauer) {
            (Some(e), _) if e >= beginn => e,
            (_, Some(d)) if d >= Duration::zero() => beginn + d,
            _ if ganztags => match start {
                Zeit::Tag(tag) => tag
                    .succ_opt()
                    .and_then(mitternacht)
                    .unwrap_or(beginn + Duration::days(1)),
                Zeit::Punkt(_) => beginn,
            },
            _ => beginn,
        };
        let uid = roh
            .uid
            .clone()
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| format!("ohne-uid-{nr}"));
        let titel = roh
            .titel
            .clone()
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| "(ohne Titel)".into());
        let ort = roh.ort.clone().filter(|o| !o.is_empty());
        let beschreibung = roh.beschreibung.clone().filter(|b| !b.is_empty());
        // Eine geänderte Einzelfassung ist selbst keine Serie.
        let regel = roh.rrule.as_deref().filter(|_| roh.recurrence_id.is_none());
        let zone_name = match roh.zone {
            _ if ganztags => STANDARD_ZEITZONE,
            _ if roh.start_utc => "UTC",
            Some(tz) => tz.name(),
            None => STANDARD_ZEITZONE,
        };
        let ausgenommen: HashSet<DateTime<Utc>> = roh
            .exdates
            .iter()
            .filter_map(|z| zeitpunkt(*z))
            .chain(regel.and(ersetzt.get(&uid)).into_iter().flatten().copied())
            .collect();
        for vorkommen in expand_occurrences(beginn, ende, regel, zone_name, von, bis) {
            if ausgenommen.contains(&vorkommen.starts_at) {
                continue;
            }
            aus.push(AboTermin {
                uid: uid.clone(),
                beginn: vorkommen.starts_at,
                ende: vorkommen.ends_at,
                ganztags,
                titel: titel.clone(),
                ort: ort.clone(),
                beschreibung: beschreibung.clone(),
            });
            if aus.len() >= VORKOMMEN_ROH_MAX {
                break;
            }
        }
    }
    aus.sort_by(|a, b| a.beginn.cmp(&b.beginn).then_with(|| a.uid.cmp(&b.uid)));
    let mut gesehen: HashSet<(String, DateTime<Utc>)> = HashSet::new();
    aus.retain(|t| gesehen.insert((t.uid.clone(), t.beginn)));
    aus.truncate(TERMINE_MAX);
    Ok(Gelesen { name, termine: aus })
}

/* ---------- Abrufen und speichern ---------------------------------------------- */

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct AboRow {
    pub id: Uuid,
    /// Genau eins von beiden: die Gruppe – oder die Person, die es allein sieht.
    pub conversation_id: Option<Uuid>,
    pub user_id: Option<Uuid>,
    pub url: String,
    pub name: String,
    pub farbe: String,
    pub created_by: Option<Uuid>,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub abgerufen_at: Option<DateTime<Utc>>,
    pub fehler: Option<String>,
    pub anzahl: i32,
}

pub const ABO_SPALTEN: &str = "id, conversation_id, user_id, url, name, farbe, created_by, etag,
    last_modified, abgerufen_at, fehler, anzahl";

fn takt(abo: &AboRow) -> Duration {
    if abo.user_id.is_some() {
        PERSOENLICH_ALLE
    } else {
        ABRUF_ALLE
    }
}

/// Was ein Abruf ergab.
#[derive(Debug)]
pub enum Ergebnis {
    Unveraendert,
    Gespeichert { anzahl: usize, name: Option<String> },
}

/// Der Fehler eines Abrufs, für Menschen.
fn fehlertext(fehler: Fehler) -> String {
    match fehler {
        Fehler::Verboten("nur https") => "Nur https- oder webcal-Adressen".into(),
        Fehler::Verboten(_) => "Diese Adresse ist nicht erlaubt (internes Netz)".into(),
        Fehler::NichtErreichbar(grund) if grund == "zu gross" => {
            "Der Kalender ist grösser als 5 MB".into()
        }
        Fehler::NichtErreichbar(grund) => format!("Kalender nicht erreichbar ({grund})"),
    }
}

/// Holt, liest und speichert einen Kalender. Ein Fehler wird am Abo vermerkt
/// (und zurückgegeben); die bisherigen Termine bleiben dann stehen.
pub async fn aktualisieren(state: &AppState, abo: &AboRow) -> Result<Ergebnis, String> {
    let ergebnis = abrufen_und_lesen(state, abo).await;
    let pool = &state.pool;
    match &ergebnis {
        Ok(Ergebnis::Unveraendert) => {
            let _ = sqlx::query(
                "update kalender_abos set fehler = null, fehler_seit = null,
                        naechster_abruf = now() + make_interval(secs => $2) where id = $1",
            )
            .bind(abo.id)
            .bind(takt(abo).num_seconds() as f64)
            .execute(pool)
            .await;
        }
        Ok(Ergebnis::Gespeichert { .. }) => {}
        Err(text) => {
            let _ = sqlx::query(
                "update kalender_abos set fehler = $2, fehler_seit = coalesce(fehler_seit, now()),
                        naechster_abruf = now() + make_interval(secs => $3) where id = $1",
            )
            .bind(abo.id)
            .bind(text)
            .bind(NACH_FEHLER.num_seconds() as f64)
            .execute(pool)
            .await;
        }
    }
    melden(state, abo.conversation_id, abo.user_id).await;
    ergebnis
}

async fn abrufen_und_lesen(state: &AppState, abo: &AboRow) -> Result<Ergebnis, String> {
    let url = adresse(&abo.url).map_err(str::to_string)?;
    let jetzt = Utc::now();
    let bedingt = abo
        .abgerufen_at
        .is_some_and(|a| a > jetzt - NEU_AUFFALTEN_NACH);
    let abruf = linkvorschau::kalender_holen(
        url,
        abo.etag.as_deref().filter(|_| bedingt),
        abo.last_modified.as_deref().filter(|_| bedingt),
    )
    .await
    .map_err(fehlertext)?;
    let KalenderAbruf::Neu {
        bytes,
        etag,
        last_modified,
    } = abruf
    else {
        return Ok(Ergebnis::Unveraendert);
    };
    let inhalt = String::from_utf8_lossy(&bytes).into_owned();
    // Lesen und Auffalten kostet Rechenzeit – nicht auf dem Faden, der Anfragen
    // beantwortet.
    let gelesen = tokio::task::spawn_blocking(move || lesen(&inhalt, jetzt))
        .await
        .map_err(|_| "Kalender nicht lesbar".to_string())?
        .map_err(str::to_string)?;
    speichern(&state.pool, abo, &gelesen.termine, etag, last_modified)
        .await
        .map_err(|_| "Kalender nicht gespeichert".to_string())?;
    Ok(Ergebnis::Gespeichert {
        anzahl: gelesen.termine.len(),
        name: gelesen.name,
    })
}

async fn speichern(
    pool: &PgPool,
    abo: &AboRow,
    termine: &[AboTermin],
    etag: Option<String>,
    last_modified: Option<String>,
) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("delete from kalender_abo_termine where abo_id = $1")
        .bind(abo.id)
        .execute(&mut *tx)
        .await?;
    // In Stücken: 5000 Zeilen in einer Anweisung sind sieben Felder mal 5000.
    for stueck in termine.chunks(1000) {
        let uids: Vec<&str> = stueck.iter().map(|t| t.uid.as_str()).collect();
        let beginne: Vec<DateTime<Utc>> = stueck.iter().map(|t| t.beginn).collect();
        let enden: Vec<DateTime<Utc>> = stueck.iter().map(|t| t.ende).collect();
        let ganz: Vec<bool> = stueck.iter().map(|t| t.ganztags).collect();
        let titel: Vec<&str> = stueck.iter().map(|t| t.titel.as_str()).collect();
        let orte: Vec<Option<&str>> = stueck.iter().map(|t| t.ort.as_deref()).collect();
        let texte: Vec<Option<&str>> = stueck.iter().map(|t| t.beschreibung.as_deref()).collect();
        sqlx::query(
            "insert into kalender_abo_termine
               (abo_id, uid, beginn, ende, ganztags, titel, ort, beschreibung)
             select $1, * from unnest($2::text[], $3::timestamptz[], $4::timestamptz[],
                                      $5::bool[], $6::text[], $7::text[], $8::text[])
             on conflict do nothing",
        )
        .bind(abo.id)
        .bind(&uids)
        .bind(&beginne)
        .bind(&enden)
        .bind(&ganz)
        .bind(&titel)
        .bind(&orte)
        .bind(&texte)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "update kalender_abos set anzahl = $2, etag = $3, last_modified = $4,
                abgerufen_at = now(), fehler = null, fehler_seit = null,
                naechster_abruf = now() + make_interval(secs => $5), updated_at = now()
          where id = $1",
    )
    .bind(abo.id)
    .bind(termine.len() as i32)
    .bind(etag)
    .bind(last_modified)
    .bind(takt(abo).num_seconds() as f64)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// „Die Kalender-Abos dieser Gruppe haben sich geändert“ – die Apps laden nach.
/// Ein persönliches Abo geht nur an seine Person.
pub async fn melden(state: &AppState, chat: Option<Uuid>, person: Option<Uuid>) {
    let empfaenger = match (chat, person) {
        (Some(chat), _) => crate::services::conversations::member_ids(&state.pool, chat).await,
        (None, person) => Ok(person.into_iter().collect()),
    };
    if let Ok(mitglieder) = empfaenger {
        state
            .hub
            .publish(
                mitglieder,
                Event::new("kalenderabos.updated", json!({ "conversationId": chat })),
            )
            .await;
    }
}

pub async fn abo_laden(pool: &PgPool, id: Uuid) -> AppResult<Option<AboRow>> {
    Ok(sqlx::query_as::<_, AboRow>(&format!(
        "select {ABO_SPALTEN} from kalender_abos where id = $1"
    ))
    .bind(id)
    .fetch_optional(pool)
    .await?)
}

/* ---------- Der Takt ------------------------------------------------------------ */

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Bilanz {
    pub abgerufen: usize,
    pub fehler: usize,
    pub erinnert: usize,
}

/// Ein Durchgang: fällige Kalender holen, fällige Erinnerungen schicken.
/// Mehrere Instanzen dürfen laufen – beansprucht wird mit `skip locked`.
pub async fn durchgang(state: &AppState) -> AppResult<Bilanz> {
    let mut bilanz = Bilanz::default();
    let faellig: Vec<AboRow> = sqlx::query_as::<_, AboRow>(&format!(
        "update kalender_abos set naechster_abruf = now() + interval '15 minutes'
          where id in (select id from kalender_abos where naechster_abruf <= now()
                        order by naechster_abruf limit $1 for update skip locked)
          returning {ABO_SPALTEN}"
    ))
    .bind(JE_TAKT)
    .fetch_all(&state.pool)
    .await?;
    for abo in &faellig {
        match aktualisieren(state, abo).await {
            Ok(_) => bilanz.abgerufen += 1,
            Err(fehler) => {
                bilanz.fehler += 1;
                tracing::info!(abo = %abo.id, %fehler, "Kalender-Abo: Abruf gescheitert");
            }
        }
    }
    bilanz.erinnert = erinnern(state).await?;
    Ok(bilanz)
}

/// Ausdrücklich gesetzte Erinnerungen an abonnierte Termine – genau einmal.
/// Steht der Termin nicht mehr im Kalender, entfällt sie still.
async fn erinnern(state: &AppState) -> AppResult<usize> {
    /// Chat (fehlt beim eigenen Kalender), Person, Titel, Beginn, ganztägig.
    type Faellig = (Option<Uuid>, Uuid, String, DateTime<Utc>, bool);
    let faellig: Vec<Faellig> = sqlx::query_as(
        "with f as (
           update kalender_abo_erinnerungen set gesendet_at = now()
            where gesendet_at is null and erinnern_at <= now()
              and erinnern_at > now() - interval '1 day'
            returning abo_id, uid, beginn, conversation_id, user_id)
         select f.conversation_id, f.user_id, t.titel, t.beginn, t.ganztags
           from f
           join kalender_abo_termine t
             on t.abo_id = f.abo_id and t.uid = f.uid and t.beginn = f.beginn",
    )
    .fetch_all(&state.pool)
    .await?;
    let mut n = 0;
    for (chat, person, titel, beginn, ganztags) in faellig {
        let wann = if ganztags {
            beginn
                .with_timezone(&zeitzone_von(STANDARD_ZEITZONE))
                .format("am %d.%m.")
                .to_string()
        } else {
            beginn
                .with_timezone(&zeitzone_von(STANDARD_ZEITZONE))
                .format("am %d.%m. um %H:%M Uhr")
                .to_string()
        };
        n += crate::services::dienstplaene::mitteilen(
            state,
            chat,
            &[person],
            format!(
                "kalenderabo:{}:{}",
                chat.unwrap_or(person),
                beginn.timestamp()
            ),
            &format!("🔔 {titel} – {wann}"),
            "🔔 Erinnerung an einen Termin",
        )
        .await;
    }
    Ok(n)
}

/// Nur für Tests: `KALENDER_ABO_TESTNAMEN=abo.test=127.0.0.1` lässt einen
/// erfundenen Namen auf einen lokalen Testserver zeigen (und dort `http`).
/// Im Betrieb (`NODE_ENV=production`) wird die Angabe nicht beachtet.
fn testnamen_eintragen(state: &AppState) {
    if state.config.environment == "production" {
        return;
    }
    let Ok(liste) = std::env::var("KALENDER_ABO_TESTNAMEN") else {
        return;
    };
    for eintrag in liste.split(',') {
        if let Some((name, ip)) = eintrag.split_once('=') {
            if let Ok(ip) = ip.trim().parse() {
                linkvorschau::testname_eintragen(name.trim(), ip);
            }
        }
    }
}

pub fn starten(state: AppState) -> tokio::task::JoinHandle<()> {
    testnamen_eintragen(&state);
    tokio::spawn(async move {
        tokio::time::sleep(ERSTER_DURCHGANG).await;
        loop {
            // Instanz angehalten oder gelöscht (`instanzen::Instanzen::anhalten`).
            if state.pool.is_closed() {
                break;
            }
            let fuer = state.clone();
            match tokio::spawn(async move { durchgang(&fuer).await }).await {
                Ok(Ok(b)) if b == Bilanz::default() => {}
                Ok(Ok(b)) => tracing::info!(?b, "Kalender-Abos: Durchgang"),
                Ok(Err(fehler)) => tracing::warn!(%fehler, "Kalender-Abos: Durchgang gescheitert"),
                Err(fehler) => tracing::error!(%fehler, "Kalender-Abos: Durchgang abgebrochen"),
            }
            tokio::time::sleep(TAKT).await;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn jetzt() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap()
    }

    #[test]
    fn webcal_wird_https_und_http_ist_verboten() {
        assert_eq!(
            adresse("webcal://example.org/feiertage.ics")
                .unwrap()
                .as_str(),
            "https://example.org/feiertage.ics"
        );
        assert_eq!(
            adresse(" WEBCALS://example.org/a.ics ").unwrap().scheme(),
            "https"
        );
        assert!(adresse("http://example.org/a.ics").is_err());
        assert!(adresse("ftp://example.org/a.ics").is_err());
        assert!(adresse("https://127.0.0.1/a.ics").is_err());
        assert!(adresse("https://[::1]/a.ics").is_err());
        assert!(adresse("https://169.254.169.254/latest").is_err());
        assert!(adresse("https://nutzer:pw@example.org/a.ics").is_err());
        assert!(adresse("keine adresse").is_err());
    }

    #[test]
    fn zerlegt_parameter_mit_anfuehrungszeichen() {
        let e = zerlegen("DTSTART;TZID=\"Europe/Berlin\";X-A=b:20261224T180000").unwrap();
        assert_eq!(e.name, "DTSTART");
        assert_eq!(e.param("TZID"), Some("Europe/Berlin"));
        assert_eq!(e.wert, "20261224T180000");
        let e = zerlegen("ATTENDEE;CN=\"Mit: Doppelpunkt\":mailto:a@b.de").unwrap();
        assert_eq!(e.wert, "mailto:a@b.de");
        assert!(zerlegen("kaputt").is_none());
    }

    #[test]
    fn liest_ganztags_zeitzonen_serien_und_ausnahmen() {
        let ics = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "X-WR-CALNAME:Feiertage\\, Bayern",
            "BEGIN:VEVENT",
            "UID:weihnachten",
            "DTSTART;VALUE=DATE:20261225",
            "DTEND;VALUE=DATE:20261227",
            "SUMMARY:Weihnachten",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:training",
            "DTSTART;TZID=Europe/Berlin:20261201T190000",
            "DURATION:PT1H30M",
            "RRULE:FREQ=WEEKLY;COUNT=4",
            "EXDATE;TZID=Europe/Berlin:20261208T190000",
            "SUMMARY:Training",
            "  mit Ball",
            "LOCATION:Halle\\nNord",
            "BEGIN:VALARM",
            "SUMMARY:Wecker",
            "END:VALARM",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:training",
            "RECURRENCE-ID;TZID=Europe/Berlin:20261215T190000",
            "DTSTART;TZID=Europe/Berlin:20261215T200000",
            "DTEND;TZID=Europe/Berlin:20261215T213000",
            "SUMMARY:Training später",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:abgesagt",
            "DTSTART:20261210T100000Z",
            "STATUS:CANCELLED",
            "SUMMARY:Fällt aus",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:alt",
            "DTSTART:20200101T100000Z",
            "SUMMARY:Längst vorbei",
            "END:VEVENT",
            "END:VCALENDAR",
        ]
        .join("\r\n");
        let g = lesen(&ics, jetzt()).unwrap();
        assert_eq!(g.name.as_deref(), Some("Feiertage, Bayern"));
        let titel: Vec<&str> = g.termine.iter().map(|t| t.titel.as_str()).collect();
        // 1.12., (8.12. ausgenommen), 15.12. ersetzt, 22.12.; Weihnachten.
        assert_eq!(
            titel,
            vec![
                "Training mit Ball",
                "Training später",
                "Training mit Ball",
                "Weihnachten"
            ]
        );
        let erstes = &g.termine[0];
        // 19 Uhr in Berlin ist im Winter 18 Uhr UTC.
        assert_eq!(
            erstes.beginn,
            Utc.with_ymd_and_hms(2026, 12, 1, 18, 0, 0).unwrap()
        );
        assert_eq!(erstes.ende - erstes.beginn, Duration::minutes(90));
        assert_eq!(erstes.ort.as_deref(), Some("Halle\nNord"));
        let w = g.termine.iter().find(|t| t.uid == "weihnachten").unwrap();
        assert!(w.ganztags);
        assert_eq!(
            w.beginn,
            Utc.with_ymd_and_hms(2026, 12, 24, 23, 0, 0).unwrap()
        );
        assert_eq!(w.ende - w.beginn, Duration::days(2));
    }

    #[test]
    fn kein_kalender_und_grenzen() {
        assert!(lesen("<html>", jetzt()).is_err());
        let mut ics = String::from("BEGIN:VCALENDAR\n");
        ics.push_str(
            "BEGIN:VEVENT\nUID:taeglich\nDTSTART:20261101T080000Z\nRRULE:FREQ=DAILY\nSUMMARY:Jeden Tag\nEND:VEVENT\n",
        );
        for i in 0..6000 {
            ics.push_str(&format!(
                "BEGIN:VEVENT\nUID:e{i}\nDTSTART:20261215T{:02}{:02}00Z\nSUMMARY:E{i}\nEND:VEVENT\n",
                (i / 60) % 24,
                i % 60
            ));
        }
        ics.push_str("END:VCALENDAR\n");
        let g = lesen(&ics, jetzt()).unwrap();
        assert_eq!(g.termine.len(), TERMINE_MAX);
        // Die Serie bleibt im Fenster: ab 31 Tage zurück.
        assert!(g.termine[0].beginn >= jetzt() - FENSTER_VOR);
        assert!(g.termine.iter().all(|t| t.beginn <= jetzt() + FENSTER_NACH));
    }

    #[test]
    fn dauer_und_zonen() {
        assert_eq!(dauer("PT1H30M"), Some(Duration::minutes(90)));
        assert_eq!(dauer("P1W"), Some(Duration::days(7)));
        assert_eq!(dauer("P1DT2H"), Some(Duration::hours(26)));
        assert_eq!(dauer("quatsch"), None);
        assert_eq!(
            zone(Some("W. Europe Standard Time")).name(),
            "Europe/Berlin"
        );
        assert_eq!(
            zone(Some("/mozilla.org/20050126_1/Europe/Vienna")).name(),
            "Europe/Vienna"
        );
        assert_eq!(zone(Some("Mars/Olympus")).name(), "Europe/Berlin");
    }
}
