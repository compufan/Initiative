//! Minimal RRULE support (subset of RFC 5545): daily/weekly/monthly/yearly with
//! an optional interval, `BYDAY` for weekly rules and `COUNT`/`UNTIL` as the stop
//! condition. Series are expanded on demand for a requested window, so infinite
//! recurrences never have to be materialised in the database.

use chrono::{
    DateTime, Datelike, Duration, LocalResult, Months, NaiveDateTime, Offset, TimeZone, Utc,
    Weekday,
};
use chrono_tz::Tz;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Frequency {
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

#[derive(Debug, Clone)]
pub struct ParsedRule {
    pub frequency: Frequency,
    pub interval: u32,
    pub count: Option<u32>,
    pub until: Option<DateTime<Utc>>,
    /// Weekday numbers, Sunday = 0.
    pub by_day: Option<Vec<u32>>,
}

fn weekday_index(code: &str) -> Option<u32> {
    match code {
        "SU" => Some(0),
        "MO" => Some(1),
        "TU" => Some(2),
        "WE" => Some(3),
        "TH" => Some(4),
        "FR" => Some(5),
        "SA" => Some(6),
        _ => None,
    }
}

pub(crate) fn parse_ics_date(value: &str) -> Option<DateTime<Utc>> {
    let value = value.trim();
    let digits: String = value.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() >= 8 {
        let year: i32 = digits[0..4].parse().ok()?;
        let month: u32 = digits[4..6].parse().ok()?;
        let day: u32 = digits[6..8].parse().ok()?;
        let (hour, minute, second) = if digits.len() >= 14 {
            (
                digits[8..10].parse().ok()?,
                digits[10..12].parse().ok()?,
                digits[12..14].parse().ok()?,
            )
        } else {
            (0, 0, 0)
        };
        return Utc
            .with_ymd_and_hms(year, month, day, hour, minute, second)
            .single();
    }
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|value| value.with_timezone(&Utc))
}

/// Wie lang eine Regel höchstens sein darf – wie `rrule` im gemeinsamen Paket.
pub const RRULE_MAX: usize = 300;

/**
 * Besteht die Regel nur aus dem, was eine Regel enthalten kann?
 *
 * Sie wandert unverändert in die Zeile `RRULE:` jedes Kalender-Abos aller
 * Eingeladenen (`ical.rs`) – Text wie Titel und Ort wird dort maskiert, eine
 * Regel nicht, weil `;` und `,` in ihr Bedeutung tragen. Ein Zeilenumbruch
 * darin hätte dem Ersteller erlaubt, fremden Kalendern eigene Einträge, Wecker
 * und Verweise unterzuschieben. Erlaubt ist deshalb nur der Zeichenvorrat
 * einer Regel: Buchstaben, Ziffern und `=;,:+-`.
 */
pub fn regel_ist_sauber(rrule: &str) -> bool {
    rrule.len() <= RRULE_MAX
        && rrule
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '=' | ';' | ',' | ':' | '+' | '-'))
}

pub fn parse_rrule(rrule: Option<&str>) -> Option<ParsedRule> {
    let rrule = rrule?.trim();
    if rrule.is_empty() {
        return None;
    }
    let mut frequency = None;
    let mut interval = 1u32;
    let mut count = None;
    let mut until = None;
    let mut by_day = None;

    for part in rrule.trim_start_matches("RRULE:").split(';') {
        let Some((key, value)) = part.split_once('=') else {
            continue;
        };
        match key.trim().to_ascii_uppercase().as_str() {
            "FREQ" => {
                frequency = match value.trim().to_ascii_uppercase().as_str() {
                    "DAILY" => Some(Frequency::Daily),
                    "WEEKLY" => Some(Frequency::Weekly),
                    "MONTHLY" => Some(Frequency::Monthly),
                    "YEARLY" => Some(Frequency::Yearly),
                    _ => None,
                }
            }
            "INTERVAL" => interval = value.trim().parse().unwrap_or(1).max(1),
            "COUNT" => count = value.trim().parse().ok(),
            "UNTIL" => until = parse_ics_date(value),
            "BYDAY" => {
                let days: Vec<u32> = value
                    .split(',')
                    .filter_map(|code| {
                        let code = code.trim().to_ascii_uppercase();
                        // `get` statt Indexieren: Die Regel schreibt der
                        // Ersteller, und `BYDAY=€` liegt mitten in einem
                        // Zeichen. Ein Schnitt dort brach die Anfrage ab – bei
                        // jedem Eingeladenen, bei jedem Laden des Kalenders.
                        weekday_index(code.get(code.len().saturating_sub(2)..)?)
                    })
                    .collect();
                if !days.is_empty() {
                    by_day = Some(days);
                }
            }
            _ => {}
        }
    }

    Some(ParsedRule {
        frequency: frequency?,
        interval,
        count,
        until,
        by_day,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Occurrence {
    pub index: u32,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
}

/// Die Zeitzone, in der Termine ohne eigene Angabe gelten – alle Termine von
/// vor `migrations/0072_termin_zeitzone.sql` und ältere App-Stände.
pub const STANDARD_ZEITZONE: &str = "Europe/Berlin";
/// Wie lang ein Zonenname höchstens sein darf (IANA-Namen sind kürzer).
pub const ZEITZONE_MAX: usize = 64;

/// Ist das ein IANA-Zonenname, den der Server kennt (etwa `Europe/Berlin`)?
pub fn zeitzone_ist_gueltig(name: &str) -> bool {
    !name.is_empty() && name.len() <= ZEITZONE_MAX && name.parse::<Tz>().is_ok()
}

/// Die Zone zum Namen; Unbekanntes gilt als [`STANDARD_ZEITZONE`] – wie im
/// gemeinsamen Paket (`zoneOderStandard`).
pub fn zeitzone_von(name: &str) -> Tz {
    name.parse().unwrap_or(chrono_tz::Europe::Berlin)
}

/**
 * Wanduhrzeit in `tz` als Zeitpunkt.
 *
 * Zwei Sonderfälle der Zeitumstellung, wie RFC 5545 (3.3.5) sie verlangt und
 * Apple/Google sie rechnen: Eine Uhrzeit in der Lücke beim Vorstellen (02:30
 * Ende März) gilt mit dem Versatz davor – sie rückt also eine Stunde nach
 * vorn (03:30). Eine doppelte Uhrzeit beim Zurückstellen gilt beim ersten
 * Mal, mit dem früheren (Sommer-)Versatz. Genauso `lokalZuUtc` im
 * gemeinsamen Paket.
 */
pub fn lokal_zu_utc(tz: &Tz, lokal: NaiveDateTime) -> Option<DateTime<Utc>> {
    match tz.from_local_datetime(&lokal) {
        LocalResult::Single(zeit) => Some(zeit.with_timezone(&Utc)),
        LocalResult::Ambiguous(a, b) => Some(a.min(b).with_timezone(&Utc)),
        LocalResult::None => {
            let davor = tz
                .offset_from_utc_datetime(&lokal.checked_sub_signed(Duration::days(1))?)
                .fix()
                .local_minus_utc();
            let utc = lokal.checked_sub_signed(Duration::seconds(i64::from(davor)))?;
            Some(Utc.from_utc_datetime(&utc))
        }
    }
}

const MAX_STEPS: u32 = 500;

fn advance(base: NaiveDateTime, rule: &ParsedRule, steps: u32) -> Option<NaiveDateTime> {
    // Geprüft multipliziert: `INTERVAL` kommt ungefiltert aus der Regel, und
    // `INTERVAL=4294967295` lief beim zweiten Schritt über. `None` beendet die
    // Reihe, so wie ein Datum jenseits des Kalenders.
    let factor = rule.interval.checked_mul(steps)?;
    match rule.frequency {
        Frequency::Daily => base.checked_add_signed(Duration::try_days(i64::from(factor))?),
        Frequency::Weekly => base.checked_add_signed(Duration::try_weeks(i64::from(factor))?),
        Frequency::Monthly => base.checked_add_months(Months::new(factor)),
        Frequency::Yearly => base.checked_add_months(Months::new(factor.checked_mul(12)?)),
    }
}

/**
 * Wie viele Schritte ganz vor `window_start` liegen – mit einem Schritt
 * Abstand, damit Rundungen (Monatsenden, die BYDAY-Woche, eine Stunde
 * Zeitumstellung) nie ein Vorkommen im Fenster verschlucken. Gerechnet in
 * Wanduhrzeit, wie die Reihe selbst.
 */
fn skip_steps(
    start: NaiveDateTime,
    duration: Duration,
    rule: &ParsedRule,
    by_day: bool,
    tz: &Tz,
    window_start: DateTime<Utc>,
) -> u32 {
    // Ein Vorkommen eines Schritts beginnt spätestens sechs Tage nach ihm
    // (BYDAY) und endet `duration` danach.
    let slack = duration
        + if by_day {
            Duration::days(7)
        } else {
            Duration::zero()
        };
    let Some(target) = window_start.checked_sub_signed(slack) else {
        return 0;
    };
    let target = target.with_timezone(tz).naive_local();
    if target <= start {
        return 0;
    }
    let interval = i64::from(rule.interval.max(1));
    let steps = match rule.frequency {
        Frequency::Daily => (target - start).num_days() / interval,
        Frequency::Weekly => (target - start).num_days() / (7 * interval),
        Frequency::Monthly | Frequency::Yearly => {
            let months = i64::from(target.year() - start.year()) * 12 + i64::from(target.month())
                - i64::from(start.month());
            let per_step = if rule.frequency == Frequency::Yearly {
                12 * interval
            } else {
                interval
            };
            months / per_step
        }
    };
    u32::try_from((steps - 1).max(0)).unwrap_or(u32::MAX)
}

/**
 * Materialises every occurrence overlapping `[window_start, window_end]`.
 *
 * Die Reihe läuft in der Wanduhrzeit von `zeitzone` (IANA-Name des Termins):
 * „jeden Dienstag 19 Uhr“ bleibt 19 Uhr in Berlin, auch über die
 * Zeitumstellung, und BYDAY meint den Wochentag dort – nicht in UTC, wo ein
 * Termin um 00:30 noch am Vortag läge. Erst jedes einzelne Vorkommen wird in
 * einen Zeitpunkt umgerechnet ([`lokal_zu_utc`]). `COUNT` zählt Vorkommen,
 * `UNTIL` ist ein Zeitpunkt (UTC) – beides wie bisher.
 *
 * Gespiegelt in `packages/shared/src/util/recurrence.ts`; beide laufen gegen
 * `packages/shared/src/testdaten/wiederholung.json`.
 */
pub fn expand_occurrences(
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    rrule: Option<&str>,
    zeitzone: &str,
    window_start: DateTime<Utc>,
    window_end: DateTime<Utc>,
) -> Vec<Occurrence> {
    let duration = (ends_at - starts_at).max(Duration::zero());
    let Some(rule) = parse_rrule(rrule) else {
        return if starts_at <= window_end && ends_at >= window_start {
            vec![Occurrence {
                index: 0,
                starts_at,
                ends_at,
            }]
        } else {
            Vec::new()
        };
    };

    let tz = zeitzone_von(zeitzone);
    let start = starts_at.with_timezone(&tz).naive_local();
    // Das erste Vorkommen ist der gespeicherte Beginn selbst – auch wenn er in
    // der doppelten Stunde beim Zurückstellen ausdrücklich die zweite meint.
    let zu_utc = |lokal: NaiveDateTime| -> Option<DateTime<Utc>> {
        if lokal == start {
            Some(starts_at)
        } else {
            lokal_zu_utc(&tz, lokal)
        }
    };

    let weekly_days = match (rule.frequency, rule.by_day.as_ref()) {
        (Frequency::Weekly, Some(days)) if !days.is_empty() => {
            let mut days = days.clone();
            days.sort_unstable();
            Some(days)
        }
        _ => None,
    };

    // Sonntag der Woche eines Schritts (Wanduhrzeit).
    let week_start = |base: NaiveDateTime| -> Option<NaiveDateTime> {
        base.checked_sub_signed(Duration::days(i64::from(
            base.weekday().num_days_from_sunday(),
        )))
    };

    // Die Kandidaten eines Schritts: bei BYDAY die Tage seiner Woche, sonst
    // der Schritt selbst.
    let candidates_for = |base: NaiveDateTime| -> Vec<NaiveDateTime> {
        match &weekly_days {
            Some(days) => {
                let Some(anfang) = week_start(base) else {
                    return Vec::new();
                };
                days.iter()
                    .filter_map(|day| {
                        anfang
                            .date()
                            .checked_add_signed(Duration::days(i64::from(*day)))
                            .map(|tag| tag.and_time(start.time()))
                    })
                    .filter(|candidate| *candidate >= start)
                    .collect()
            }
            None => vec![base],
        }
    };

    /*
     * Vorspringen bis kurz vor das Fenster.
     *
     * Ohne das zählte die Schleife immer ab dem ersten Vorkommen – und nach
     * `MAX_STEPS` Schritten war Schluss: Ein täglicher Termin, der vor mehr
     * als 500 Tagen begann, tauchte im Kalender schlicht nicht mehr auf, ein
     * wöchentlicher nach knapp zehn Jahren. Übersprungene Schritte liegen
     * sicher ganz vor dem Fenster; `emitted` wird so gesetzt, als wären sie
     * gezählt worden, damit `index` und `COUNT` stimmen.
     */
    let skip = skip_steps(
        start,
        duration,
        &rule,
        weekly_days.is_some(),
        &tz,
        window_start,
    );
    let mut emitted = match (&weekly_days, skip) {
        (_, 0) => 0u32,
        (None, skip) => skip,
        (Some(days), skip) => {
            let first_week = candidates_for(start).len() as u32;
            first_week.saturating_add((skip - 1).saturating_mul(days.len() as u32))
        }
    };

    let mut result = Vec::new();

    for step in skip..skip.saturating_add(MAX_STEPS) {
        let Some(base) = advance(start, &rule, step) else {
            break;
        };
        // Bei BYDAY liegen Kandidaten bis zu sechs Tage VOR dem Schritt (ab
        // Sonntag seiner Woche). Abgebrochen wird deshalb erst, wenn auch der
        // früheste hinter dem Fenster liegt – sonst fehlte etwa der Montag
        // einer Woche, deren Mittwoch schon ausserhalb liegt.
        let earliest = match &weekly_days {
            Some(_) => week_start(base),
            None => Some(base),
        };
        let Some(earliest) = earliest.and_then(zu_utc) else {
            break;
        };
        if earliest > window_end && emitted > 0 {
            break;
        }
        if rule.until.is_some_and(|until| earliest > until) {
            break;
        }

        for candidate in candidates_for(base) {
            let Some(candidate) = zu_utc(candidate) else {
                return result;
            };
            if rule.count.is_some_and(|count| emitted >= count) {
                return result;
            }
            if rule.until.is_some_and(|until| candidate > until) {
                return result;
            }
            emitted += 1;
            let occurrence_end = candidate + duration;
            if candidate <= window_end && occurrence_end >= window_start {
                result.push(Occurrence {
                    index: emitted - 1,
                    starts_at: candidate,
                    ends_at: occurrence_end,
                });
            }
        }

        if rule.count.is_some_and(|count| emitted >= count) {
            break;
        }
        if earliest > window_end {
            break;
        }
    }
    result
}

/// Human readable summary, e.g. "jede Woche, 4×".
pub fn describe_rrule(rrule: Option<&str>) -> Option<String> {
    let rule = parse_rrule(rrule)?;
    let base = if rule.interval > 1 {
        let unit = match rule.frequency {
            Frequency::Daily => "Tage",
            Frequency::Weekly => "Wochen",
            Frequency::Monthly => "Monate",
            Frequency::Yearly => "Jahre",
        };
        format!("alle {} {unit}", rule.interval)
    } else {
        match rule.frequency {
            Frequency::Daily => "jeden Tag".to_string(),
            Frequency::Weekly => "jede Woche".to_string(),
            Frequency::Monthly => "jeden Monat".to_string(),
            Frequency::Yearly => "jedes Jahr".to_string(),
        }
    };
    Some(match (rule.count, rule.until) {
        (Some(count), _) => format!("{base}, {count}×"),
        (None, Some(until)) => format!("{base} bis {}", until.format("%d.%m.%Y")),
        _ => base,
    })
}

/// Sunday-based weekday index, mirroring the ICS BYDAY numbering.
pub fn weekday_number(weekday: Weekday) -> u32 {
    weekday.num_days_from_sunday()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    /// Die älteren Fälle rechnen in UTC, wie die Reihe es früher immer tat.
    fn expand_occurrences(
        starts_at: DateTime<Utc>,
        ends_at: DateTime<Utc>,
        rrule: Option<&str>,
        window_start: DateTime<Utc>,
        window_end: DateTime<Utc>,
    ) -> Vec<Occurrence> {
        super::expand_occurrences(starts_at, ends_at, rrule, "UTC", window_start, window_end)
    }

    fn at(year: i32, month: u32, day: u32, hour: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(year, month, day, hour, 0, 0).unwrap()
    }

    #[test]
    fn returns_a_single_event_without_a_rule() {
        let start = at(2026, 8, 24, 10);
        let occurrences = expand_occurrences(
            start,
            start + Duration::hours(1),
            None,
            at(2026, 8, 1, 0),
            at(2026, 9, 1, 0),
        );
        assert_eq!(occurrences.len(), 1);
        assert_eq!(occurrences[0].starts_at, start);
    }

    #[test]
    fn honours_count() {
        let start = at(2026, 8, 24, 10);
        let occurrences = expand_occurrences(
            start,
            start + Duration::hours(1),
            Some("FREQ=WEEKLY;INTERVAL=1;COUNT=4"),
            at(2026, 8, 1, 0),
            at(2027, 1, 1, 0),
        );
        assert_eq!(occurrences.len(), 4);
        assert_eq!(occurrences[3].starts_at, start + Duration::weeks(3));
    }

    #[test]
    fn honours_until() {
        let start = at(2026, 8, 24, 10);
        let occurrences = expand_occurrences(
            start,
            start + Duration::hours(1),
            Some("FREQ=DAILY;UNTIL=20260827T000000Z"),
            at(2026, 8, 1, 0),
            at(2026, 9, 1, 0),
        );
        assert_eq!(occurrences.len(), 3);
    }

    #[test]
    fn expands_weekly_by_day() {
        // Monday 2026-08-24; ask for Monday and Wednesday.
        let start = at(2026, 8, 24, 9);
        let occurrences = expand_occurrences(
            start,
            start + Duration::hours(1),
            Some("FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4"),
            at(2026, 8, 1, 0),
            at(2026, 10, 1, 0),
        );
        assert_eq!(occurrences.len(), 4);
        assert_eq!(occurrences[0].starts_at.weekday(), Weekday::Mon);
        assert_eq!(occurrences[1].starts_at.weekday(), Weekday::Wed);
        assert_eq!(occurrences[2].starts_at, start + Duration::weeks(1));
    }

    #[test]
    fn clips_to_the_requested_window() {
        let start = at(2026, 1, 1, 8);
        let occurrences = expand_occurrences(
            start,
            start + Duration::hours(1),
            Some("FREQ=MONTHLY;COUNT=12"),
            at(2026, 6, 1, 0),
            at(2026, 8, 1, 0),
        );
        assert_eq!(occurrences.len(), 2);
        assert_eq!(occurrences[0].starts_at.month(), 6);
    }

    #[test]
    fn alte_serien_erscheinen_auch_nach_vielen_schritten_noch() {
        // Täglich seit 2020: Früher war nach 500 Schritten Schluss, und der
        // Termin fehlte im Kalender von 2026 ganz.
        let start = at(2020, 1, 1, 10);
        let ende = start + Duration::hours(1);
        let fenster = (at(2026, 12, 1, 0), at(2026, 12, 8, 0));
        let taeglich = expand_occurrences(start, ende, Some("FREQ=DAILY"), fenster.0, fenster.1);
        assert_eq!(taeglich.len(), 7);
        assert_eq!(taeglich[0].starts_at, at(2026, 12, 1, 10));
        let tage = (at(2026, 12, 1, 10) - start).num_days() as u32;
        assert_eq!(
            taeglich[0].index, tage,
            "der Index zählt ab dem ersten Vorkommen"
        );

        // Mit COUNT: Was vor dem Fenster aufgebraucht ist, bleibt aufgebraucht.
        let gezaehlt = expand_occurrences(
            start,
            ende,
            Some("FREQ=DAILY;COUNT=2530"),
            fenster.0,
            fenster.1,
        );
        assert_eq!(gezaehlt.len(), (2530 - tage) as usize);

        // Wöchentlich mit BYDAY: Index wie bei voller Zählung.
        let wochen = Some("FREQ=WEEKLY;BYDAY=MO,WE");
        let weit = expand_occurrences(start, ende, wochen, fenster.0, fenster.1);
        let voll = expand_occurrences(start, ende, wochen, start, fenster.1);
        assert_eq!(weit.len(), 2);
        let erwartet: Vec<_> = voll
            .iter()
            .filter(|v| v.starts_at >= fenster.0 && v.starts_at <= fenster.1)
            .copied()
            .collect();
        assert_eq!(weit, erwartet);

        // Monatlich, kurz vor dem Fenster.
        let monat = expand_occurrences(
            at(2010, 3, 31, 8),
            at(2010, 3, 31, 9),
            Some("FREQ=MONTHLY"),
            at(2026, 11, 1, 0),
            at(2027, 1, 1, 0),
        );
        assert_eq!(monat.len(), 2);
    }

    /// Dieselben Fälle wie `wiederholung.test.ts` im gemeinsamen Paket: Server
    /// und App müssen dieselben Vorkommen liefern.
    #[test]
    fn gemeinsame_testdaten() {
        let roh = include_str!("../../../packages/shared/src/testdaten/wiederholung.json");
        let daten: serde_json::Value = serde_json::from_str(roh).unwrap();
        let zeit =
            |wert: &serde_json::Value| -> DateTime<Utc> { wert.as_str().unwrap().parse().unwrap() };
        let faelle = daten["faelle"].as_array().unwrap();
        assert!(faelle.len() >= 10);
        for fall in faelle {
            let ist = super::expand_occurrences(
                zeit(&fall["startsAt"]),
                zeit(&fall["endsAt"]),
                fall["rrule"].as_str(),
                fall["zeitzone"].as_str().unwrap(),
                zeit(&fall["von"]),
                zeit(&fall["bis"]),
            );
            let soll: Vec<Occurrence> = fall["erwartet"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| Occurrence {
                    index: v["index"].as_u64().unwrap() as u32,
                    starts_at: zeit(&v["startsAt"]),
                    ends_at: zeit(&v["endsAt"]),
                })
                .collect();
            assert_eq!(ist, soll, "{}", fall["name"]);
        }
    }

    #[test]
    fn neunzehn_uhr_bleibt_neunzehn_uhr_ueber_ein_ganzes_jahr() {
        // Wöchentlich 19:00 Berliner Zeit, ein Jahr lang: jedes Vorkommen
        // steht dort um 19:00 – in UTC mal 18:00, mal 17:00.
        let tz = zeitzone_von("Europe/Berlin");
        let start = at(2026, 1, 6, 18);
        let alle = super::expand_occurrences(
            start,
            start + Duration::hours(2),
            Some("FREQ=WEEKLY"),
            "Europe/Berlin",
            start,
            at(2027, 1, 6, 0),
        );
        assert_eq!(alle.len(), 53);
        for v in &alle {
            let lokal = v.starts_at.with_timezone(&tz);
            assert_eq!(
                (lokal.weekday(), lokal.hour(), lokal.minute()),
                (Weekday::Tue, 19, 0)
            );
            assert_eq!(v.ends_at - v.starts_at, Duration::hours(2));
        }
        assert!(alle.iter().any(|v| v.starts_at.hour() == 17));
        assert!(alle.iter().any(|v| v.starts_at.hour() == 18));
    }

    #[test]
    fn zeitzonen_werden_geprueft() {
        assert!(zeitzone_ist_gueltig("Europe/Berlin"));
        assert!(zeitzone_ist_gueltig("America/New_York"));
        assert!(zeitzone_ist_gueltig("UTC"));
        assert!(!zeitzone_ist_gueltig(""));
        assert!(!zeitzone_ist_gueltig("Mars/Olympus"));
        assert!(!zeitzone_ist_gueltig("Europe/Berlin\r\nX"));
        assert!(!zeitzone_ist_gueltig(&"A".repeat(100)));
    }

    #[test]
    fn describes_rules_in_german() {
        assert_eq!(
            describe_rrule(Some("FREQ=WEEKLY;COUNT=4")).unwrap(),
            "jede Woche, 4×"
        );
        assert_eq!(
            describe_rrule(Some("FREQ=DAILY;INTERVAL=3")).unwrap(),
            "alle 3 Tage"
        );
        assert!(describe_rrule(None).is_none());
    }

    #[test]
    fn kaputte_regeln_bringen_nichts_zum_absturz() {
        let start = at(2026, 1, 1, 10);
        let ende = start + Duration::hours(1);
        // Ein Schnitt mitten in einem Zeichen und ein Überlauf beim Zählen –
        // beides brach früher die ganze Anfrage ab.
        for regel in [
            "FREQ=WEEKLY;BYDAY=€",
            "FREQ=WEEKLY;BYDAY=a€",
            "FREQ=DAILY;INTERVAL=4294967295",
            "FREQ=YEARLY;INTERVAL=4294967295",
            "FREQ=MONTHLY;INTERVAL=400000000",
        ] {
            let _ = expand_occurrences(start, ende, Some(regel), start, at(2030, 1, 1, 0));
            let _ = describe_rrule(Some(regel));
        }
    }

    #[test]
    fn nur_der_zeichenvorrat_einer_regel_ist_sauber() {
        assert!(regel_ist_sauber(
            "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10"
        ));
        assert!(regel_ist_sauber("RRULE:FREQ=DAILY;UNTIL=20261231T225900Z"));
        assert!(!regel_ist_sauber(
            "FREQ=DAILY\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Fremd"
        ));
        assert!(!regel_ist_sauber("FREQ=DAILY\nURL:https://example.com"));
        assert!(!regel_ist_sauber("FREQ=WEEKLY;BYDAY=€"));
        assert!(!regel_ist_sauber(&"FREQ=DAILY;".repeat(40)));
    }
}
