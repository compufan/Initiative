//! iCalendar (RFC 5545) serialisation.
//!
//! Used for the per-user subscription feed that iOS, Android and Outlook can
//! subscribe to, and for single-event downloads straight from a chat bubble.
//!
//! Serien stehen mit `DTSTART;TZID=<IANA-Zone>` und Wanduhrzeit im Abo, dazu
//! je Zone ein `VTIMEZONE` (RFC 5545, 3.6.5). Nur so rechnen Kalender-Apps
//! „jeden Dienstag 19 Uhr“ über die Zeitumstellung hinweg weiter als 19 Uhr:
//! Ein `DTSTART` in UTC mit `RRULE` hielte die UTC-Uhrzeit fest, und der Termin
//! rutschte im Sommer auf 20 Uhr. Apple und Google erkennen den IANA-Namen
//! selbst; Outlook liest die Regeln aus `VTIMEZONE`. Die werden aus der
//! Zeitzonen-Datenbank erzeugt: jährlich wiederkehrende Umstellungen (ganz
//! Europa: letzter Sonntag im März/Oktober) als `RRULE`, alles Unregelmässige
//! als Liste von `RDATE`s. Einzeltermine und ganztägige bleiben wie bisher –
//! dort gibt es nichts weiterzurechnen.

use std::collections::BTreeMap;

use chrono::{DateTime, Datelike, Duration, NaiveDateTime, Offset, TimeZone, Timelike, Utc};
use chrono_tz::{OffsetComponents, OffsetName, Tz};

pub struct IcsEvent {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub all_day: bool,
    pub rrule: Option<String>,
    /// IANA-Zone, in deren Wanduhrzeit `rrule` läuft.
    pub zeitzone: String,
    pub url: Option<String>,
    pub updated_at: DateTime<Utc>,
    pub reminder_minutes: Vec<i32>,
    /// Abgesagt: Der Termin bleibt mit derselben Kennung im Kalender und wird
    /// als abgesagt gekennzeichnet, damit Kalender-Apps ihn nachführen statt
    /// ihn weiter als gültig zu zeigen.
    pub abgesagt: bool,
}

pub struct IcsCalendar {
    pub name: String,
    pub description: Option<String>,
    pub refresh_interval: Option<String>,
    pub domain: String,
}

fn utc_stamp(value: DateTime<Utc>) -> String {
    format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}Z",
        value.year(),
        value.month(),
        value.day(),
        value.hour(),
        value.minute(),
        value.second()
    )
}

fn local_stamp(value: NaiveDateTime) -> String {
    value.format("%Y%m%dT%H%M%S").to_string()
}

fn date_stamp(value: DateTime<Utc>) -> String {
    format!("{:04}{:02}{:02}", value.year(), value.month(), value.day())
}

fn escape(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace("\r\n", "\\n")
        // Auch ein einzelnes CR werten manche Leser als Zeilenende.
        .replace(['\n', '\r'], "\\n")
}

/// RFC 5545 requires lines to be folded at 75 octets.
fn fold(line: &str) -> String {
    if line.len() <= 74 {
        return line.to_string();
    }
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len() + line.len() / 70);
    let mut index = 0usize;
    let mut limit = 74usize;
    while index < bytes.len() {
        let mut end = (index + limit).min(bytes.len());
        // Never split a UTF-8 sequence.
        while end > index && !line.is_char_boundary(end) {
            end -= 1;
        }
        if index > 0 {
            out.push_str("\r\n ");
        }
        out.push_str(&line[index..end]);
        index = end;
        limit = 73;
    }
    out
}

fn saubere_regel(event: &IcsEvent) -> Option<&str> {
    event
        .rrule
        .as_deref()
        .filter(|regel| !regel.trim().is_empty() && crate::recurrence::regel_ist_sauber(regel))
}

/// Die Zone, in der eine Serie im Abo steht – `None`: wie bisher in UTC.
fn serien_zone(event: &IcsEvent) -> Option<Tz> {
    if event.all_day || saubere_regel(event).is_none() {
        return None;
    }
    let tz: Tz = event.zeitzone.parse().ok()?;
    (!matches!(tz.name(), "UTC" | "Etc/UTC")).then_some(tz)
}

/// `UNTIL` muss bei `DTSTART;TZID=` in UTC stehen (RFC 5545, 3.3.10).
fn until_in_utc(regel: &str) -> String {
    regel
        .split(';')
        .map(|teil| match teil.split_once('=') {
            Some((schluessel, wert))
                if schluessel.eq_ignore_ascii_case("UNTIL") && !wert.ends_with('Z') =>
            {
                match crate::recurrence::parse_ics_date(wert) {
                    Some(zeit) => format!("UNTIL={}", utc_stamp(zeit)),
                    None => teil.to_string(),
                }
            }
            _ => teil.to_string(),
        })
        .collect::<Vec<_>>()
        .join(";")
}

/// Versatz in Sekunden und ob Sommerzeit gilt – was eine Umstellung ausmacht.
fn zonen_stand(tz: &Tz, zeit: DateTime<Utc>) -> (i32, bool) {
    let versatz = tz.offset_from_utc_datetime(&zeit.naive_utc());
    (
        versatz.fix().local_minus_utc(),
        !versatz.dst_offset().is_zero(),
    )
}

fn versatz_text(sekunden: i32) -> String {
    let vorzeichen = if sekunden < 0 { '-' } else { '+' };
    let betrag = sekunden.unsigned_abs();
    let (stunden, minuten, rest) = (betrag / 3600, betrag / 60 % 60, betrag % 60);
    if rest == 0 {
        format!("{vorzeichen}{stunden:02}{minuten:02}")
    } else {
        format!("{vorzeichen}{stunden:02}{minuten:02}{rest:02}")
    }
}

/// Sommerzeit?, Versatz davor, Versatz danach (Sekunden).
type Art = (bool, i32, i32);

struct Umstellung {
    /// Beginn in der Wanduhrzeit davor (so verlangt es `DTSTART` dort).
    lokal: NaiveDateTime,
    utc: DateTime<Utc>,
    von: i32,
    nach: i32,
    sommer: bool,
    name: Option<String>,
}

/// Alle Umstellungen von `tz` zwischen Anfang `von_jahr` und Ende `bis_jahr`:
/// tageweise gesucht, dann sekundengenau halbiert.
fn umstellungen(tz: &Tz, von_jahr: i32, bis_jahr: i32) -> Vec<Umstellung> {
    let mut aus = Vec::new();
    let (Some(mut zeit), Some(ende)) = (
        Utc.with_ymd_and_hms(von_jahr, 1, 1, 0, 0, 0).single(),
        Utc.with_ymd_and_hms(bis_jahr + 1, 1, 1, 0, 0, 0).single(),
    ) else {
        return aus;
    };
    let mut stand = zonen_stand(tz, zeit);
    while zeit < ende {
        let naechster = zeit + Duration::days(1);
        let neu = zonen_stand(tz, naechster);
        if neu != stand {
            let (mut links, mut rechts) = (zeit, naechster);
            while rechts - links > Duration::seconds(1) {
                let mitte = links + (rechts - links) / 2;
                if zonen_stand(tz, mitte) == stand {
                    links = mitte;
                } else {
                    rechts = mitte;
                }
            }
            let versatz = tz.offset_from_utc_datetime(&rechts.naive_utc());
            aus.push(Umstellung {
                lokal: rechts.naive_utc() + Duration::seconds(i64::from(stand.0)),
                utc: rechts,
                von: stand.0,
                nach: neu.0,
                sommer: neu.1,
                name: versatz.abbreviation().map(str::to_string),
            });
            stand = neu;
        }
        zeit = naechster;
    }
    aus
}

/// Eine jährliche Regel für diese Umstellungen, wenn es eine gibt: gleicher
/// Monat, gleiche Uhrzeit, gleicher Wochentag, jedes Jahr, und immer der n-te
/// oder immer der letzte dieses Wochentags im Monat.
fn jahresregel(reihe: &[&Umstellung]) -> Option<(u32, String)> {
    let erste = reihe.first()?.lokal;
    if reihe.len() < 2 {
        return None;
    }
    let gleich = reihe.iter().enumerate().all(|(i, u)| {
        u.lokal.month() == erste.month()
            && u.lokal.time() == erste.time()
            && u.lokal.weekday() == erste.weekday()
            && i64::from(u.lokal.year()) == i64::from(erste.year()) + i as i64
    });
    if !gleich {
        return None;
    }
    let tage_im_monat = |d: NaiveDateTime| {
        let (j, m) = if d.month() == 12 {
            (d.year() + 1, 1)
        } else {
            (d.year(), d.month() + 1)
        };
        chrono::NaiveDate::from_ymd_opt(j, m, 1)
            .and_then(|n| n.pred_opt())
            .map_or(31, |n| n.day())
    };
    let tag =
        ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][erste.weekday().num_days_from_sunday() as usize];
    let nte = (erste.day() - 1) / 7 + 1;
    if nte <= 4 && reihe.iter().all(|u| (u.lokal.day() - 1) / 7 + 1 == nte) {
        return Some((erste.month(), format!("{nte}{tag}")));
    }
    if reihe
        .iter()
        .all(|u| u.lokal.day() + 7 > tage_im_monat(u.lokal))
    {
        return Some((erste.month(), format!("-1{tag}")));
    }
    None
}

/// Ein `STANDARD`- oder `DAYLIGHT`-Block für `reihe`: mit Jahresregel, wenn
/// es eine gibt (`regel`: Monat, Tag und das Ende des Bereichs), sonst mit
/// den übrigen Daten als `RDATE`.
fn observanz(
    aus: &mut Vec<String>,
    sommer: bool,
    von: i32,
    nach: i32,
    reihe: &[&Umstellung],
    regel: Option<((u32, String), i32)>,
) {
    let art = if sommer { "DAYLIGHT" } else { "STANDARD" };
    aus.push(format!("BEGIN:{art}"));
    aus.push(format!("DTSTART:{}", local_stamp(reihe[0].lokal)));
    aus.push(format!("TZOFFSETFROM:{}", versatz_text(von)));
    aus.push(format!("TZOFFSETTO:{}", versatz_text(nach)));
    if let Some(name) = reihe[0].name.as_deref().filter(|n| !n.is_empty()) {
        aus.push(format!("TZNAME:{}", escape(name)));
    }
    match regel {
        Some(((monat, tag), bis_jahr)) => {
            let letzte = reihe[reihe.len() - 1];
            // Reicht die Reihe bis ans Ende des Bereichs, läuft sie weiter.
            let bis = if letzte.lokal.year() >= bis_jahr {
                String::new()
            } else {
                format!(";UNTIL={}", utc_stamp(letzte.utc))
            };
            aus.push(format!(
                "RRULE:FREQ=YEARLY;BYMONTH={monat};BYDAY={tag}{bis}"
            ));
        }
        None if reihe.len() > 1 => {
            let daten: Vec<String> = reihe[1..].iter().map(|u| local_stamp(u.lokal)).collect();
            aus.push(format!("RDATE:{}", daten.join(",")));
        }
        None => {}
    }
    aus.push(format!("END:{art}"));
}

/// `VTIMEZONE` für `tz`, gültig für Termine von `von_jahr` bis `bis_jahr`.
fn vtimezone(tz: &Tz, von_jahr: i32, bis_jahr: i32) -> Vec<String> {
    let mut aus = vec!["BEGIN:VTIMEZONE".to_string(), format!("TZID:{}", tz.name())];
    let alle = umstellungen(tz, von_jahr, bis_jahr);
    if alle.is_empty() {
        let jetzt = Utc
            .with_ymd_and_hms(von_jahr, 1, 1, 0, 0, 0)
            .single()
            .unwrap_or_else(Utc::now);
        let versatz = tz.offset_from_utc_datetime(&jetzt.naive_utc());
        let text = versatz_text(versatz.fix().local_minus_utc());
        aus.push("BEGIN:STANDARD".to_string());
        aus.push("DTSTART:19700101T000000".to_string());
        aus.push(format!("TZOFFSETFROM:{text}"));
        aus.push(format!("TZOFFSETTO:{text}"));
        if let Some(name) = versatz.abbreviation() {
            aus.push(format!("TZNAME:{}", escape(name)));
        }
        aus.push("END:STANDARD".to_string());
    } else {
        // Gruppiert nach Art und Versatz, in der Reihenfolge des ersten Auftretens.
        let mut gruppen: Vec<(Art, Vec<&Umstellung>)> = Vec::new();
        for u in &alle {
            let schluessel = (u.sommer, u.von, u.nach);
            match gruppen.iter_mut().find(|(s, _)| *s == schluessel) {
                Some((_, reihe)) => reihe.push(u),
                None => gruppen.push((schluessel, vec![u])),
            }
        }
        for ((sommer, von, nach), reihe) in gruppen {
            /*
             * Die längste regelmässige Strecke am Ende bekommt die
             * Jahresregel, was davor liegt, steht als Einzeldaten in einem
             * eigenen Block. Sonst verdarb ein einziges abweichendes Jahr die
             * ganze Reihe (Berlin: Sommerzeit 1980 im April, Ende bis 1995 im
             * September) – es blieben nur Einzeldaten bis zum Ende des
             * Bereichs, und danach rechneten Kalender-Apps ohne Sommerzeit.
             */
            let ab = (0..reihe.len())
                .find(|&k| jahresregel(&reihe[k..]).is_some())
                .unwrap_or(reihe.len());
            if ab > 0 {
                observanz(&mut aus, sommer, von, nach, &reihe[..ab], None);
            }
            if ab < reihe.len() {
                let regel = jahresregel(&reihe[ab..]);
                observanz(
                    &mut aus,
                    sommer,
                    von,
                    nach,
                    &reihe[ab..],
                    regel.map(|r| (r, bis_jahr)),
                );
            }
        }
    }
    aus.push("END:VTIMEZONE".to_string());
    aus
}

/// So weit reicht eine `VTIMEZONE` höchstens zurück bzw. voraus (ab heute).
const VTIMEZONE_JAHRE_ZURUECK: i32 = 60;
const VTIMEZONE_JAHRE_VORAUS: i32 = 30;

/// Die `VTIMEZONE`s, die diese Termine brauchen – je Zone eine, für die Jahre
/// vom frühesten Beginn bis zwei Jahre nach heute oder dem spätesten Beginn.
fn zeitzonen_bloecke(events: &[&IcsEvent]) -> Vec<String> {
    let mut zonen: BTreeMap<&'static str, (Tz, i32, i32)> = BTreeMap::new();
    for event in events {
        let Some(tz) = serien_zone(event) else {
            continue;
        };
        let jahr = event.starts_at.year();
        let eintrag = zonen.entry(tz.name()).or_insert((tz, jahr, jahr));
        eintrag.1 = eintrag.1.min(jahr);
        eintrag.2 = eintrag.2.max(jahr);
    }
    let heute = Utc::now().year();
    // Begrenzt: `umstellungen` sucht tageweise, und ein Termin im Jahr 200000
    // (Beginn wird nicht nach Jahren geprüft) liesse jeden Abruf des Abos
    // Jahrzehntausende Jahre durchsuchen – auf einem Faden der Laufzeit. Was
    // ausserhalb liegt, rechnen Kalender-Apps mit der nächstgelegenen Regel.
    zonen
        .into_values()
        .flat_map(|(tz, von, bis)| {
            let von = (von - 1).clamp(heute - VTIMEZONE_JAHRE_ZURUECK, heute);
            let bis = (bis.max(heute) + 2).min(heute + VTIMEZONE_JAHRE_VORAUS);
            vtimezone(&tz, von, bis)
        })
        .collect()
}

fn event_lines(event: &IcsEvent, domain: &str, out: &mut Vec<String>) {
    out.push("BEGIN:VEVENT".to_string());
    out.push(format!("UID:{}@{}", event.id, domain));
    out.push(format!("DTSTAMP:{}", utc_stamp(event.updated_at)));

    if event.all_day {
        out.push(format!(
            "DTSTART;VALUE=DATE:{}",
            date_stamp(event.starts_at)
        ));
        // DTEND is exclusive for all-day events.
        out.push(format!(
            "DTEND;VALUE=DATE:{}",
            date_stamp(event.ends_at + Duration::days(1))
        ));
    } else if let Some(tz) = serien_zone(event) {
        let name = tz.name();
        out.push(format!(
            "DTSTART;TZID={name}:{}",
            local_stamp(event.starts_at.with_timezone(&tz).naive_local())
        ));
        out.push(format!(
            "DTEND;TZID={name}:{}",
            local_stamp(event.ends_at.with_timezone(&tz).naive_local())
        ));
    } else {
        out.push(format!("DTSTART:{}", utc_stamp(event.starts_at)));
        out.push(format!("DTEND:{}", utc_stamp(event.ends_at)));
    }

    out.push(format!("SUMMARY:{}", escape(&event.title)));
    if event.abgesagt {
        out.push("STATUS:CANCELLED".to_string());
    }
    if let Some(description) = &event.description {
        out.push(format!("DESCRIPTION:{}", escape(description)));
    }
    if let Some(location) = &event.location {
        out.push(format!("LOCATION:{}", escape(location)));
    }
    if let Some(url) = &event.url {
        out.push(format!("URL:{}", escape(url)));
    }
    // Nur eine saubere Regel: Sie wird nicht maskiert (`;` und `,` tragen in
    // ihr Bedeutung), und ein Zeilenumbruch darin schöbe jedem Abonnenten
    // fremde Einträge unter. Die Eingabe prüft das schon; hier steht es noch
    // einmal für Zeilen, die vor dieser Prüfung gespeichert wurden.
    if let Some(rrule) = saubere_regel(event) {
        out.push(format!(
            "RRULE:{}",
            until_in_utc(rrule.trim_start_matches("RRULE:"))
        ));
    }
    for minutes in &event.reminder_minutes {
        out.push("BEGIN:VALARM".to_string());
        out.push("ACTION:DISPLAY".to_string());
        out.push(format!("DESCRIPTION:{}", escape(&event.title)));
        out.push(format!("TRIGGER:-PT{minutes}M"));
        out.push("END:VALARM".to_string());
    }
    out.push("END:VEVENT".to_string());
}

pub fn build_calendar(events: &[IcsEvent], calendar: &IcsCalendar) -> String {
    let mut lines = vec![
        "BEGIN:VCALENDAR".to_string(),
        "VERSION:2.0".to_string(),
        "PRODID:-//Initiative//Kalender//DE".to_string(),
        "CALSCALE:GREGORIAN".to_string(),
        "METHOD:PUBLISH".to_string(),
        format!("X-WR-CALNAME:{}", escape(&calendar.name)),
        format!("NAME:{}", escape(&calendar.name)),
    ];
    if let Some(description) = &calendar.description {
        lines.push(format!("X-WR-CALDESC:{}", escape(description)));
        lines.push(format!("DESCRIPTION:{}", escape(description)));
    }
    if let Some(interval) = &calendar.refresh_interval {
        lines.push(format!("REFRESH-INTERVAL;VALUE=DURATION:{interval}"));
        lines.push(format!("X-PUBLISHED-TTL:{interval}"));
    }
    lines.extend(zeitzonen_bloecke(&events.iter().collect::<Vec<_>>()));
    for event in events {
        event_lines(event, &calendar.domain, &mut lines);
    }
    lines.push("END:VCALENDAR".to_string());

    let folded: Vec<String> = lines.iter().map(|line| fold(line)).collect();
    format!("{}\r\n", folded.join("\r\n"))
}

/// Ob eine Einladung per Mail einen Termin anlegt/aktualisiert oder absagt
/// (iTIP, RFC 5546).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Methode {
    /// `METHOD:REQUEST` – Einladung und jede Änderung (höhere `SEQUENCE`).
    Anfrage,
    /// `METHOD:CANCEL` – Absage, Löschen, Ausladen.
    Absage,
}

/// Parameterwert für `CN=`: in Anführungszeichen, die selbst nicht vorkommen
/// dürfen (RFC 5545, 3.2) – ebenso wenig Zeilenumbrüche.
fn cn(name: &str) -> String {
    name.chars()
        .filter(|z| *z != '"' && !z.is_control())
        .collect()
}

/// Eine Einladung als eigene Kalenderdatei für den Mail-Anhang.
///
/// Dieselbe `UID` wie im Abo und beim Einzel-Download: Kalender-Apps führen so
/// EINEN Eintrag nach, egal auf welchem Weg er kam. `sequenz` muss mit jeder
/// Änderung wachsen (siehe `services::termin_mail`), sonst verwerfen
/// Outlook und Apple die Aktualisierung als veraltet. `ORGANIZER` verlangt
/// iTIP für `REQUEST`; dort steht der Name des Erstellers mit der
/// Absenderadresse der App – seine eigene Adresse geben wir nicht heraus.
pub fn build_einladung(
    event: &IcsEvent,
    domain: &str,
    methode: Methode,
    sequenz: i64,
    organisator: (&str, &str),
    teilnehmer: (&str, &str),
) -> String {
    let mut zeilen = vec![
        "BEGIN:VCALENDAR".to_string(),
        "VERSION:2.0".to_string(),
        "PRODID:-//Initiative//Kalender//DE".to_string(),
        "CALSCALE:GREGORIAN".to_string(),
        format!(
            "METHOD:{}",
            match methode {
                Methode::Anfrage => "REQUEST",
                Methode::Absage => "CANCEL",
            }
        ),
    ];
    zeilen.extend(zeitzonen_bloecke(&[event]));
    let mut termin = Vec::new();
    event_lines(event, domain, &mut termin);
    // Nach `DTSTAMP` (dritte Zeile) einfügen: SEQUENCE, ORGANIZER, ATTENDEE.
    let zusatz = [
        format!("SEQUENCE:{}", sequenz.max(0)),
        format!(
            "ORGANIZER;CN=\"{}\":mailto:{}",
            cn(organisator.0),
            organisator.1
        ),
        format!(
            "ATTENDEE;CN=\"{}\";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:{}",
            cn(teilnehmer.0),
            teilnehmer.1
        ),
    ];
    let einfuegen_bei = termin.len().min(3);
    for (versatz, zeile) in zusatz.into_iter().enumerate() {
        termin.insert(einfuegen_bei + versatz, zeile);
    }
    if methode == Methode::Absage && !event.abgesagt {
        let ende = termin.len() - 1;
        termin.insert(ende, "STATUS:CANCELLED".to_string());
    }
    zeilen.extend(termin);
    zeilen.push("END:VCALENDAR".to_string());
    let gefaltet: Vec<String> = zeilen.iter().map(|zeile| fold(zeile)).collect();
    format!("{}\r\n", gefaltet.join("\r\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn sample() -> IcsEvent {
        IcsEvent {
            id: "01234567-89ab-7def-8000-000000000000".to_string(),
            title: "Wöchentliches Treffen; mit Kaffee".to_string(),
            description: Some("Zeile eins\nZeile zwei".to_string()),
            location: Some("Küche, 2. Stock".to_string()),
            starts_at: Utc.with_ymd_and_hms(2026, 8, 24, 10, 0, 0).unwrap(),
            ends_at: Utc.with_ymd_and_hms(2026, 8, 24, 11, 0, 0).unwrap(),
            all_day: false,
            rrule: Some("FREQ=WEEKLY;COUNT=4".to_string()),
            zeitzone: "UTC".to_string(),
            url: Some("https://example.com/kalender".to_string()),
            updated_at: Utc.with_ymd_and_hms(2026, 8, 20, 8, 0, 0).unwrap(),
            reminder_minutes: vec![60],
            abgesagt: false,
        }
    }

    #[test]
    fn writes_a_valid_calendar() {
        let ics = build_calendar(
            &[sample()],
            &IcsCalendar {
                name: "Initiative".to_string(),
                description: None,
                refresh_interval: Some("PT1H".to_string()),
                domain: "example.com".to_string(),
            },
        );
        assert!(ics.starts_with("BEGIN:VCALENDAR\r\n"));
        assert!(ics.ends_with("END:VCALENDAR\r\n"));
        assert!(ics.contains("DTSTART:20260824T100000Z"));
        assert!(ics.contains("RRULE:FREQ=WEEKLY;COUNT=4"));
        assert!(ics.contains("BEGIN:VALARM"));
        assert!(ics.contains("TRIGGER:-PT60M"));
    }

    fn kalender() -> IcsCalendar {
        IcsCalendar {
            name: "Test".to_string(),
            description: None,
            refresh_interval: None,
            domain: "example.com".to_string(),
        }
    }

    #[test]
    fn serien_stehen_in_ihrer_zeitzone_mit_vtimezone() {
        // Dienstags 19:00 Berliner Zeit: Im Abo muss 19:00 mit TZID stehen,
        // sonst halten Kalender-Apps 17:00 UTC fest und zeigen im Winter 18:00.
        let mut serie = sample();
        serie.starts_at = Utc.with_ymd_and_hms(2026, 3, 17, 18, 0, 0).unwrap();
        serie.ends_at = serie.starts_at + Duration::hours(2);
        serie.zeitzone = "Europe/Berlin".to_string();
        serie.rrule = Some("FREQ=WEEKLY;UNTIL=20261231T225959Z".to_string());
        let ics = build_calendar(&[serie], &kalender()).replace("\r\n ", "");
        assert!(
            ics.contains("DTSTART;TZID=Europe/Berlin:20260317T190000\r\n"),
            "{ics}"
        );
        assert!(
            ics.contains("DTEND;TZID=Europe/Berlin:20260317T210000\r\n"),
            "{ics}"
        );
        assert!(ics.contains("RRULE:FREQ=WEEKLY;UNTIL=20261231T225959Z\r\n"));
        let vtz = &ics[ics.find("BEGIN:VTIMEZONE").unwrap()..ics.find("END:VTIMEZONE").unwrap()];
        assert!(vtz.contains("TZID:Europe/Berlin"), "{vtz}");
        // Letzter Sonntag im März 02:00 → Sommerzeit, im Oktober 03:00 zurück.
        assert!(
            vtz.contains(
                "BEGIN:DAYLIGHT\r\nDTSTART:20250330T020000\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nTZNAME:CEST\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\n"
            ),
            "{vtz}"
        );
        assert!(
            vtz.contains(
                "BEGIN:STANDARD\r\nDTSTART:20251026T030000\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nTZNAME:CET\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\n"
            ),
            "{vtz}"
        );
        // Die VTIMEZONE steht vor dem Termin, der sie nutzt.
        assert!(ics.find("BEGIN:VTIMEZONE") < ics.find("BEGIN:VEVENT"));
    }

    #[test]
    fn einzeltermine_und_utc_bleiben_in_utc() {
        let mut einzeln = sample();
        einzeln.rrule = None;
        einzeln.zeitzone = "Europe/Berlin".to_string();
        let ics = build_calendar(&[einzeln, sample()], &kalender());
        assert!(!ics.contains("VTIMEZONE"), "{ics}");
        assert!(!ics.contains("TZID"), "{ics}");
        assert_eq!(ics.matches("DTSTART:20260824T100000Z").count(), 2);
    }

    #[test]
    fn until_wird_bei_tzid_zu_utc_und_zonen_ohne_umstellung_haben_eine_regel() {
        assert_eq!(
            until_in_utc("FREQ=DAILY;UNTIL=20261231;COUNT=3"),
            "FREQ=DAILY;UNTIL=20261231T000000Z;COUNT=3"
        );
        let tokio: Tz = "Asia/Tokyo".parse().unwrap();
        let zeilen = vtimezone(&tokio, 2025, 2028).join("\n");
        assert!(
            zeilen.contains(
                "BEGIN:STANDARD\nDTSTART:19700101T000000\nTZOFFSETFROM:+0900\nTZOFFSETTO:+0900"
            ),
            "{zeilen}"
        );
        // Eine Zone, die die Sommerzeit abgeschafft hat: keine offene Regel mehr.
        let moskau: Tz = "Europe/Moscow".parse().unwrap();
        let zeilen = vtimezone(&moskau, 2009, 2016).join("\n");
        assert!(zeilen.contains("TZOFFSETTO:+0300"), "{zeilen}");
        assert!(!zeilen.contains("BYDAY=-1SU\n"), "{zeilen}");
    }

    #[test]
    fn ferne_jahre_durchsuchen_nicht_jahrtausende() {
        // Früher lief `umstellungen` tageweise vom Jahr des Beginns bis heute –
        // bei einem Termin im Jahr 1 oder 200000 Hunderttausende Schritte je
        // Abruf. Jetzt höchstens ein Jahrhundert.
        let mut fern = sample();
        fern.zeitzone = "Europe/Berlin".to_string();
        fern.starts_at = Utc.with_ymd_and_hms(200_000, 3, 17, 18, 0, 0).unwrap();
        fern.ends_at = fern.starts_at + Duration::hours(1);
        let mut alt = sample();
        alt.id = "alt".to_string();
        alt.zeitzone = "Europe/Berlin".to_string();
        alt.starts_at = Utc.with_ymd_and_hms(1, 1, 1, 18, 0, 0).unwrap();
        alt.ends_at = alt.starts_at + Duration::hours(1);
        let beginn = std::time::Instant::now();
        let ics = build_calendar(&[fern, alt], &kalender());
        assert!(beginn.elapsed() < std::time::Duration::from_secs(2));
        assert_eq!(ics.matches("BEGIN:VTIMEZONE").count(), 1, "{ics}");
        let vtz = &ics[ics.find("BEGIN:VTIMEZONE").unwrap()..ics.find("END:VTIMEZONE").unwrap()];
        // Die erste Sommerzeit 1916 liegt vor dem Fenster.
        assert!(!vtz.contains("1916"), "{vtz}");
        assert!(vtz.contains("TZOFFSETTO:+0200"), "{vtz}");
    }

    #[test]
    fn alte_serien_behalten_die_heutige_jahresregel() {
        // Beginn 1990: Bis 1995 endete die Sommerzeit im September, 1980 begann
        // sie im April. Die heutige Regel muss trotzdem als RRULE dastehen.
        let mut alt = sample();
        alt.zeitzone = "Europe/Berlin".to_string();
        alt.starts_at = Utc.with_ymd_and_hms(1990, 3, 6, 18, 0, 0).unwrap();
        alt.ends_at = alt.starts_at + Duration::hours(1);
        let ics = build_calendar(&[alt], &kalender()).replace("\r\n ", "");
        let vtz = &ics[ics.find("BEGIN:VTIMEZONE").unwrap()..ics.find("END:VTIMEZONE").unwrap()];
        assert!(
            vtz.contains(
                "TZOFFSETTO:+0200\r\nTZNAME:CEST\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\n"
            ),
            "{vtz}"
        );
        assert!(
            vtz.contains("DTSTART:19961027T030000\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nTZNAME:CET\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\n"),
            "{vtz}"
        );
        // Die September-Enden davor stehen als Einzeldaten.
        assert!(vtz.contains("19950924T030000"), "{vtz}");
    }

    #[test]
    fn einladung_traegt_die_zeitzone_der_serie() {
        let mut serie = sample();
        serie.zeitzone = "America/New_York".to_string();
        let ics = build_einladung(
            &serie,
            "example.com",
            Methode::Anfrage,
            1,
            ("Tim", "app@example.com"),
            ("Anna", "anna@example.com"),
        )
        .replace("\r\n ", "");
        assert!(
            ics.contains("DTSTART;TZID=America/New_York:20260824T060000"),
            "{ics}"
        );
        assert!(ics.contains("TZID:America/New_York\r\n"));
        assert!(ics.find("END:VTIMEZONE") < ics.find("BEGIN:VEVENT"));
    }

    #[test]
    fn eine_regel_mit_zeilenumbruch_schiebt_nichts_unter() {
        let mut termin = sample();
        termin.rrule =
            Some("FREQ=DAILY\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Untergeschoben".to_string());
        termin.title = "Titel\rURL:https://fremd.example".to_string();
        let ics = build_calendar(
            &[termin],
            &IcsCalendar {
                name: "Initiative".to_string(),
                description: None,
                refresh_interval: None,
                domain: "example.com".to_string(),
            },
        );
        assert!(!ics.contains("Untergeschoben"), "{ics}");
        assert!(!ics.contains("RRULE:"), "{ics}");
        assert_eq!(ics.matches("BEGIN:VEVENT").count(), 1);
        assert!(!ics.contains("\rURL:"), "{ics}");
    }

    #[test]
    fn escapes_special_characters() {
        let ics = build_calendar(
            &[sample()],
            &IcsCalendar {
                name: "Test".to_string(),
                description: None,
                refresh_interval: None,
                domain: "example.com".to_string(),
            },
        );
        assert!(ics.contains("Wöchentliches Treffen\\; mit Kaffee"));
        assert!(ics.contains("Zeile eins\\nZeile zwei"));
        assert!(ics.contains("Küche\\, 2. Stock"));
    }

    #[test]
    fn folds_long_lines_without_breaking_utf8() {
        let mut event = sample();
        event.title = "Ü".repeat(200);
        let ics = build_calendar(
            &[event],
            &IcsCalendar {
                name: "Test".to_string(),
                description: None,
                refresh_interval: None,
                domain: "example.com".to_string(),
            },
        );
        for line in ics.split("\r\n") {
            assert!(line.len() <= 75, "line too long: {}", line.len());
        }
        // Unfolding must restore the original title.
        let unfolded = ics.replace("\r\n ", "");
        assert!(unfolded.contains(&"Ü".repeat(200)));
    }

    #[test]
    fn all_day_events_use_exclusive_end_dates() {
        let mut event = sample();
        event.all_day = true;
        let ics = build_calendar(
            &[event],
            &IcsCalendar {
                name: "Test".to_string(),
                description: None,
                refresh_interval: None,
                domain: "example.com".to_string(),
            },
        );
        assert!(ics.contains("DTSTART;VALUE=DATE:20260824"));
        assert!(ics.contains("DTEND;VALUE=DATE:20260825"));
    }

    #[test]
    fn abgesagte_termine_tragen_den_status_und_behalten_ihre_kennung() {
        let kalender = IcsCalendar {
            name: "Test".to_string(),
            description: None,
            refresh_interval: None,
            domain: "example.com".to_string(),
        };
        let gueltig = build_calendar(&[sample()], &kalender);
        assert!(!gueltig.contains("STATUS:"));

        let mut abgesagt = sample();
        abgesagt.abgesagt = true;
        let ics = build_calendar(&[abgesagt], &kalender);
        assert!(ics.contains("STATUS:CANCELLED"));
        // Dieselbe Kennung: So führen Kalender-Apps den Termin nach, statt einen
        // zweiten anzulegen.
        assert!(ics.contains("UID:01234567-89ab-7def-8000-000000000000@example.com"));
    }

    #[test]
    fn einladung_traegt_methode_sequenz_und_beteiligte() {
        let ics = build_einladung(
            &sample(),
            "example.com",
            Methode::Anfrage,
            7,
            ("Tim \"K\"", "app@example.com"),
            ("Anna", "anna@example.com"),
        );
        // Gefaltete Zeilen (RFC 5545, 3.1) für den Vergleich wieder entfalten.
        let ics = ics.replace("\r\n ", "");
        assert!(ics.contains("METHOD:REQUEST\r\n"));
        assert!(ics.contains("SEQUENCE:7\r\n"));
        assert!(ics.contains("ORGANIZER;CN=\"Tim K\":mailto:app@example.com"));
        assert!(ics.contains("mailto:anna@example.com"));
        assert!(ics.contains("UID:01234567-89ab-7def-8000-000000000000@example.com"));
        assert!(!ics.contains("STATUS:CANCELLED"));
        let absage = build_einladung(
            &sample(),
            "example.com",
            Methode::Absage,
            8,
            ("Tim", "app@example.com"),
            ("Anna", "anna@example.com"),
        );
        assert!(absage.contains("METHOD:CANCEL\r\n"));
        assert!(absage.contains("STATUS:CANCELLED\r\nEND:VEVENT"));
        for zeile in absage.split("\r\n") {
            assert!(zeile.len() <= 75, "{zeile}");
        }
    }
}
