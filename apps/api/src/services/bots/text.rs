//! Reine Textarbeit der Bots: Muster, Wortfilter, Platzhalter, Zeitplan.
//!
//! Alles hier ist ohne Datenbank und ohne Uhr prüfbar; die Uhrzeit kommt von
//! aussen (lokal, in der Zeitzone der Regel – umgerechnet von Postgres, siehe
//! `services::bots::zeit_lokal`).

use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, Weekday};

use super::regeln::{
    uhrzeit_lesen, Ausloeser, FilterAktion, Mustermodus, RechenArt, Rhythmus, Schimpfwortfilter,
    TextArt, Vergleich, Wortfilter,
};

/* ---------- Vergleichen ---------------------------------------------------- */

fn falten(c: char, gross_klein: bool) -> char {
    if gross_klein {
        c
    } else {
        c.to_lowercase().next().unwrap_or(c)
    }
}

fn wortzeichen(c: char) -> bool {
    c.is_alphanumeric()
}

/// Passt das GANZE `text` auf `muster` (`*` beliebig viel, `?` ein Zeichen)?
///
/// Der klassische Vergleich mit einem Rücksprungpunkt: Jeder Stern merkt sich
/// nur die letzte Stelle, der Aufwand bleibt höchstens Textlänge ×
/// Musterlänge – kein exponentielles Zurückgehen wie bei regulären
/// Ausdrücken.
pub fn glob_passt(muster: &[char], text: &[char], gross_klein: bool) -> bool {
    let (mut m, mut t) = (0usize, 0usize);
    let mut stern: Option<usize> = None;
    let mut merk = 0usize;
    while t < text.len() {
        if m < muster.len()
            && (muster[m] == '?' || falten(muster[m], gross_klein) == falten(text[t], gross_klein))
        {
            m += 1;
            t += 1;
        } else if m < muster.len() && muster[m] == '*' {
            stern = Some(m);
            merk = t;
            m += 1;
        } else if let Some(s) = stern {
            m = s + 1;
            merk += 1;
            t = merk;
        } else {
            return false;
        }
    }
    while m < muster.len() && muster[m] == '*' {
        m += 1;
    }
    m == muster.len()
}

fn hat_platzhalter(muster: &str) -> bool {
    muster.contains('*') || muster.contains('?')
}

/// Wo kommt das wörtliche `muster` in `text` vor (Zeichenbereiche)?
fn fundstellen(
    muster: &[char],
    text: &[char],
    gross_klein: bool,
    ganzes_wort: bool,
) -> Vec<(usize, usize)> {
    let mut treffer = Vec::new();
    if muster.is_empty() || muster.len() > text.len() {
        return treffer;
    }
    let mut i = 0;
    while i + muster.len() <= text.len() {
        let passt = muster
            .iter()
            .zip(&text[i..i + muster.len()])
            .all(|(a, b)| falten(*a, gross_klein) == falten(*b, gross_klein));
        let ende = i + muster.len();
        let grenzen = !ganzes_wort
            || ((i == 0 || !wortzeichen(text[i - 1]))
                && (ende == text.len() || !wortzeichen(text[ende])));
        if passt && grenzen {
            treffer.push((i, ende));
            i = ende;
        } else {
            i += 1;
        }
    }
    treffer
}

/// Die Wörter eines Textes als Zeichenbereiche.
fn woerter(text: &[char]) -> Vec<(usize, usize)> {
    let mut aus = Vec::new();
    let mut start: Option<usize> = None;
    for (i, c) in text.iter().enumerate() {
        match (wortzeichen(*c), start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                aus.push((s, i));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        aus.push((s, text.len()));
    }
    aus
}

/// Treffer eines Musters. Mit Platzhalter wird je Wort verglichen (so bleibt
/// es linear und das Ersetzen trifft ganze Wörter); ohne wörtlich.
fn treffer(
    muster: &str,
    text: &[char],
    gross_klein: bool,
    ganzes_wort: bool,
) -> Vec<(usize, usize)> {
    let m: Vec<char> = muster.trim().chars().collect();
    if hat_platzhalter(muster) {
        woerter(text)
            .into_iter()
            .filter(|(a, b)| glob_passt(&m, &text[*a..*b], gross_klein))
            .collect()
    } else {
        fundstellen(&m, text, gross_klein, ganzes_wort)
    }
}

/// Löst ein Nachrichten-Auslöser aus?
pub fn nachricht_passt(muster: &str, modus: Mustermodus, gross_klein: bool, text: &str) -> bool {
    let t: Vec<char> = text.trim().chars().collect();
    let m: Vec<char> = muster.trim().chars().collect();
    match modus {
        Mustermodus::Genau => glob_passt(&m, &t, gross_klein),
        Mustermodus::Beginnt => {
            let mut mit_stern = m.clone();
            mit_stern.push('*');
            glob_passt(&mit_stern, &t, gross_klein)
        }
        Mustermodus::Wort => !treffer(muster, &t, gross_klein, true).is_empty(),
        Mustermodus::Enthaelt => {
            if hat_platzhalter(muster) {
                let mut rund = vec!['*'];
                rund.extend(m);
                rund.push('*');
                glob_passt(&rund, &t, gross_klein)
            } else {
                !fundstellen(&m, &t, gross_klein, false).is_empty()
            }
        }
    }
}

/* ---------- Wortfilter ----------------------------------------------------- */

/// Die eingebaute Liste (eigene Zusammenstellung, gemeinfrei – siehe Kopf der
/// Datei). Ein Eintrag je Zeile, `#` leitet Kommentare ein.
pub const SCHIMPFWOERTER: &str = include_str!("schimpfwoerter.txt");

pub fn schimpfwoerter() -> impl Iterator<Item = &'static str> {
    SCHIMPFWOERTER
        .lines()
        .map(str::trim)
        .filter(|z| !z.is_empty() && !z.starts_with('#'))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Gefiltert {
    pub text: String,
    /// Die stärkste Aktion, die gegriffen hat.
    pub aktion: Option<FilterAktion>,
    /// Die Muster, die gegriffen haben (für Protokoll und Markierung).
    pub treffer: Vec<String>,
}

fn staerke(a: FilterAktion) -> u8 {
    match a {
        FilterAktion::Ersetzen => 1,
        FilterAktion::Markieren => 2,
        FilterAktion::Ausblenden => 3,
        FilterAktion::Blockieren => 4,
    }
}

/// Wendet Wortfilter und (falls an) die Schimpfwortliste auf einen Text an.
///
/// `ersetzen` schreibt die Fundstellen um (Sternchen in der Länge des Worts
/// oder das Ersatzwort); die übrigen Aktionen lassen den Text, wie er ist –
/// was daraus folgt, entscheidet der Aufrufer anhand der stärksten Aktion.
pub fn filtern(
    text: &str,
    filter: &[Wortfilter],
    schimpf: Option<&Schimpfwortfilter>,
) -> Gefiltert {
    let mut regeln: Vec<(String, FilterAktion, Option<String>, bool, bool)> = filter
        .iter()
        .map(|f| {
            (
                f.muster.trim().to_string(),
                f.aktion,
                f.ersatz.clone(),
                f.gross_klein,
                f.ganzes_wort,
            )
        })
        .collect();
    if let Some(s) = schimpf {
        regeln.extend(
            schimpfwoerter().map(|w| (w.to_string(), s.aktion, s.ersatz.clone(), false, true)),
        );
    }

    let mut zeichen: Vec<char> = text.chars().collect();
    let mut aktion: Option<FilterAktion> = None;
    let mut getroffen: Vec<String> = Vec::new();
    for (muster, art, ersatz, gross_klein, ganzes_wort) in regeln {
        if muster.is_empty() {
            continue;
        }
        let stellen = treffer(&muster, &zeichen, gross_klein, ganzes_wort);
        if stellen.is_empty() {
            continue;
        }
        if !getroffen.contains(&muster) {
            getroffen.push(muster.clone());
        }
        if aktion.is_none_or(|bisher| staerke(art) > staerke(bisher)) {
            aktion = Some(art);
        }
        if art == FilterAktion::Ersetzen {
            // Von hinten, damit die vorderen Bereiche gültig bleiben.
            for (a, b) in stellen.into_iter().rev() {
                let neu: Vec<char> = match ersatz.as_deref().filter(|e| !e.is_empty()) {
                    Some(e) => e.chars().collect(),
                    None => vec!['*'; b - a],
                };
                zeichen.splice(a..b, neu);
            }
        }
    }
    Gefiltert {
        text: zeichen.into_iter().collect(),
        aktion,
        treffer: getroffen,
    }
}

/* ---------- Platzhalter ---------------------------------------------------- */

/// Füllt `{name}`, `{datum}`, `{wert:x}`, `{webhook.feld}` … aus `nachschlagen`
/// und wählt bei `{zufall:a|b|c}` mit `zufall(n)` (0..n).
///
/// Ein einziger Durchgang: Was eingesetzt wird (etwa ein Feld aus einem
/// Webhook), wird nicht noch einmal nach Platzhaltern durchsucht – sonst
/// könnte ein Fremder über den Webhook `{wert:geheim}` einschleusen.
/// Unbekannte Platzhalter bleiben stehen, damit die Vorschau den Tippfehler
/// zeigt.
pub fn rendern(
    vorlage: &str,
    nachschlagen: &dyn Fn(&str) -> Option<String>,
    zufall: &mut dyn FnMut(usize) -> usize,
    max: usize,
) -> String {
    let mut aus = String::with_capacity(vorlage.len());
    let mut rest = vorlage;
    while let Some(start) = rest.find('{') {
        aus.push_str(&rest[..start]);
        let nach = &rest[start + 1..];
        let Some(ende) = nach
            .find('}')
            .filter(|e| *e <= 300 && !nach[..*e].contains('{'))
        else {
            aus.push('{');
            rest = nach;
            continue;
        };
        let inhalt = nach[..ende].trim();
        let ersatz = if let Some(wahl) = inhalt.strip_prefix("zufall:") {
            let teile: Vec<&str> = wahl.split('|').map(str::trim).collect();
            if teile.is_empty() {
                None
            } else {
                Some(teile[zufall(teile.len()).min(teile.len() - 1)].to_string())
            }
        } else {
            nachschlagen(inhalt)
        };
        match ersatz {
            Some(wert) => aus.push_str(&wert),
            None => {
                aus.push('{');
                aus.push_str(&nach[..ende]);
                aus.push('}');
            }
        }
        rest = &nach[ende + 1..];
    }
    aus.push_str(rest);
    if aus.chars().count() > max {
        aus = aus.chars().take(max).collect();
    }
    aus
}

/// Ein Feld aus einem JSON-Wert über einen Punktpfad (`spiel.stand`), als
/// Text. Nur einfache Werte; Listen und Objekte bleiben leer.
pub fn json_feld(wert: &serde_json::Value, pfad: &str) -> Option<String> {
    let mut hier = wert;
    for teil in pfad.split('.') {
        hier = match hier {
            serde_json::Value::Object(map) => map.get(teil)?,
            serde_json::Value::Array(liste) => liste.get(teil.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    let text = match hier {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::Bool(b) => if *b { "ja" } else { "nein" }.to_string(),
        serde_json::Value::Null => String::new(),
        _ => return None,
    };
    Some(text.chars().take(500).collect())
}

/// Ein Wert aus JSON über einen Pfad wie `a.b[0].c` (auch `a.b.0.c`).
pub fn json_pfad<'a>(wert: &'a serde_json::Value, pfad: &str) -> Option<&'a serde_json::Value> {
    let normal = pfad.replace('[', ".").replace(']', "");
    let mut hier = wert;
    for teil in normal.split('.').filter(|t| !t.is_empty()) {
        hier = match hier {
            serde_json::Value::Object(map) => map.get(teil)?,
            serde_json::Value::Array(liste) => liste.get(teil.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(hier)
}

/* ---------- Rechnen und Text ---------------------------------------------- */

/// Eine Zahl für Menschen: ganze Zahlen ohne Komma, sonst mit Dezimalkomma
/// (höchstens 6 Stellen, ohne Nullen am Ende) – `stellen` erzwingt genau so
/// viele Nachkommastellen.
pub fn zahl_text(wert: f64, stellen: Option<u8>) -> String {
    let wert = if wert == 0.0 { 0.0 } else { wert };
    let text = match stellen {
        Some(n) => format!("{wert:.*}", n as usize),
        None if wert.fract() == 0.0 && wert.abs() < 1e15 => format!("{wert:.0}"),
        None => {
            let t = format!("{wert:.6}");
            t.trim_end_matches('0').trim_end_matches('.').to_string()
        }
    };
    text.replace('.', ",")
}

/// „Rechnen“: `b` nur, wo die Rechnung zwei Werte braucht.
pub fn rechnen(op: RechenArt, a: f64, b: f64, stellen: u8) -> Result<(f64, Option<u8>), String> {
    let ergebnis = match op {
        RechenArt::Plus => a + b,
        RechenArt::Minus => a - b,
        RechenArt::Mal => a * b,
        RechenArt::Geteilt | RechenArt::Rest if b == 0.0 => {
            return Err("Rechnen: Division durch null".into())
        }
        RechenArt::Geteilt => a / b,
        RechenArt::Rest => a % b,
        RechenArt::Min => a.min(b),
        RechenArt::Max => a.max(b),
        RechenArt::Abs => a.abs(),
        RechenArt::Runden => {
            let f = 10f64.powi(i32::from(stellen.min(6)));
            return Ok(((a * f).round() / f, Some(stellen.min(6))));
        }
    };
    if !ergebnis.is_finite() || ergebnis.abs() > 1e15 {
        return Err("Rechnen: Ergebnis zu groß".into());
    }
    Ok((ergebnis, None))
}

/// Ergebnis von „Text bearbeiten“: ein Text oder (beim Teilen) eine Liste.
#[derive(Debug, PartialEq)]
pub enum TextErgebnis {
    Text(String),
    Liste(Vec<String>),
}

/// Die erste Zahl im Text (`-3`, `2,5`, `1.75`) – leer, wenn keine.
pub fn zahl_finden(text: &str) -> String {
    let z: Vec<char> = text.chars().collect();
    for i in 0..z.len() {
        if !z[i].is_ascii_digit() {
            continue;
        }
        let start = if i > 0 && z[i - 1] == '-' { i - 1 } else { i };
        let mut ende = i;
        while ende < z.len() && z[ende].is_ascii_digit() {
            ende += 1;
        }
        if ende + 1 < z.len() && matches!(z[ende], ',' | '.') && z[ende + 1].is_ascii_digit() {
            ende += 1;
            while ende < z.len() && z[ende].is_ascii_digit() {
                ende += 1;
            }
        }
        return z[start..ende].iter().collect();
    }
    String::new()
}

/// „Text bearbeiten“ ohne „anhängen“ (das braucht den alten Wert).
pub fn bearbeiten(
    op: TextArt,
    text: &str,
    suche: &str,
    ersatz: &str,
    trenner: Option<&str>,
    von: Option<u32>,
    bis: Option<u32>,
) -> TextErgebnis {
    let t = |s: String| TextErgebnis::Text(s);
    match op {
        TextArt::Teilen => {
            let trenner = trenner.filter(|t| !t.is_empty()).unwrap_or(",");
            TextErgebnis::Liste(
                text.split(trenner)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .take(super::regeln::DURCHGAENGE_MAX as usize)
                    .map(String::from)
                    .collect(),
            )
        }
        TextArt::Ersetzen => t(if suche.is_empty() {
            text.to_string()
        } else {
            text.replace(suche, ersatz)
        }),
        TextArt::Laenge => t(text.chars().count().to_string()),
        TextArt::Gross => t(text.to_uppercase()),
        TextArt::Klein => t(text.to_lowercase()),
        TextArt::Wortanfang => {
            let mut aus = String::new();
            let mut anfang = true;
            for c in text.chars() {
                if anfang && c.is_alphanumeric() {
                    aus.extend(c.to_uppercase());
                } else {
                    aus.push(c);
                }
                anfang = !c.is_alphanumeric();
            }
            t(aus)
        }
        TextArt::Trimmen => t(text.trim().to_string()),
        TextArt::Teilstueck => {
            let von = von.unwrap_or(1).max(1) as usize;
            let bis = bis.map_or(usize::MAX, |b| b as usize);
            t(text
                .chars()
                .skip(von - 1)
                .take(bis.saturating_sub(von - 1))
                .collect())
        }
        TextArt::Zahl => t(zahl_finden(text)),
        TextArt::Anhaengen => t(text.to_string()),
    }
}

/* ---------- Zeitplan ------------------------------------------------------- */

fn zeit(minuten: u32) -> NaiveTime {
    NaiveTime::from_hms_opt(minuten / 60, minuten % 60, 0).unwrap_or(NaiveTime::MIN)
}

fn letzter_tag(jahr: i32, monat: u32) -> u32 {
    let (j, m) = if monat == 12 {
        (jahr + 1, 1)
    } else {
        (jahr, monat + 1)
    };
    NaiveDate::from_ymd_opt(j, m, 1)
        .and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(28)
}

fn monat_plus(jahr: i32, monat: u32, n: u32) -> (i32, u32) {
    let gesamt = (monat - 1) + n;
    (jahr + (gesamt / 12) as i32, gesamt % 12 + 1)
}

fn wochentag_nr(tag: Weekday) -> u8 {
    tag.number_from_monday() as u8
}

/// Der nächste Zeitpunkt (lokal) STRENG nach `nach`, oder `None`, wenn die
/// Regel nicht (mehr) nach der Uhr läuft.
pub fn naechster_lokal(ausloeser: &Ausloeser, nach: NaiveDateTime) -> Option<NaiveDateTime> {
    let heute = nach.date();
    match ausloeser {
        Ausloeser::Zeitplan {
            rhythmus,
            uhrzeit,
            wochentage,
            tag_im_monat,
            datum,
            ..
        } => {
            let um = zeit(uhrzeit_lesen(uhrzeit)?);
            match rhythmus {
                Rhythmus::Taeglich => (0..=1)
                    .map(|d| (heute + Duration::days(d)).and_time(um))
                    .find(|z| *z > nach),
                Rhythmus::Woechentlich => (0..=7)
                    .map(|d| heute + Duration::days(d))
                    .filter(|t| wochentage.contains(&wochentag_nr(t.weekday())))
                    .map(|t| t.and_time(um))
                    .find(|z| *z > nach),
                Rhythmus::Monatlich => {
                    let tag = u32::from((*tag_im_monat)?);
                    (0..=13).find_map(|n| {
                        let (j, m) = monat_plus(heute.year(), heute.month(), n);
                        let z =
                            NaiveDate::from_ymd_opt(j, m, tag.min(letzter_tag(j, m)))?.and_time(um);
                        (z > nach).then_some(z)
                    })
                }
                Rhythmus::Einmalig => {
                    let tag = NaiveDate::parse_from_str(datum.as_deref()?, "%Y-%m-%d").ok()?;
                    let z = tag.and_time(um);
                    (z > nach).then_some(z)
                }
            }
        }
        Ausloeser::Monatsende { uhrzeit, .. } => {
            let um = zeit(uhrzeit_lesen(uhrzeit)?);
            (0..=2).find_map(|n| {
                let (j, m) = monat_plus(heute.year(), heute.month(), n);
                let z = NaiveDate::from_ymd_opt(j, m, letzter_tag(j, m))?.and_time(um);
                (z > nach).then_some(z)
            })
        }
        Ausloeser::Geburtstag { uhrzeit, .. } => {
            let um = zeit(uhrzeit_lesen(uhrzeit)?);
            (0..=1)
                .map(|d| (heute + Duration::days(d)).and_time(um))
                .find(|z| *z > nach)
        }
        _ => None,
    }
}

/// Die Zeitzone einer zeitgesteuerten Regel.
pub fn zeitzone_von(ausloeser: &Ausloeser) -> &str {
    match ausloeser {
        Ausloeser::Zeitplan { zeitzone, .. }
        | Ausloeser::Monatsende { zeitzone, .. }
        | Ausloeser::Geburtstag { zeitzone, .. } => zeitzone,
        _ => "UTC",
    }
}

/// Liegt `jetzt` (Minuten seit Mitternacht) im Fenster? Über Mitternacht
/// (22:00–06:00) gilt das Fenster ebenfalls.
pub fn im_fenster(von: u32, bis: u32, jetzt: u32) -> bool {
    if von <= bis {
        (von..=bis).contains(&jetzt)
    } else {
        jetzt >= von || jetzt <= bis
    }
}

/// Eine Zahl wie `3`, `-2,5` oder `1.75` – sonst `None` (wie `zahlLesen`).
pub fn zahl_lesen(text: &str) -> Option<f64> {
    let s = text.trim().replacen(',', ".", 1);
    let ohne = s.strip_prefix(['+', '-']).unwrap_or(&s);
    let (ganz, bruch) = match ohne.split_once('.') {
        Some((g, b)) => (g, Some(b)),
        None => (ohne, None),
    };
    let ziffern = |t: &str| !t.is_empty() && t.chars().all(|c| c.is_ascii_digit());
    (ziffern(ganz) && bruch.is_none_or(ziffern))
        .then(|| s.parse().ok())
        .flatten()
}

/// Ein Vergleich der Bedingung „vergleich“ (wie `vergleichGilt`).
pub fn vergleich_gilt(
    op: Vergleich,
    links: &str,
    wert: &str,
    bis: &str,
    gross_klein: bool,
) -> bool {
    let f = |t: &str| {
        if gross_klein {
            t.trim().to_string()
        } else {
            t.trim().to_lowercase()
        }
    };
    let (l, w) = (f(links), f(wert));
    let zahlen = || Some((zahl_lesen(links)?, zahl_lesen(wert)?));
    match op {
        Vergleich::Gleich => l == w,
        Vergleich::Ungleich => l != w,
        Vergleich::Enthaelt => l.contains(&w),
        Vergleich::EnthaeltNicht => !l.contains(&w),
        Vergleich::Beginnt => l.starts_with(&w),
        Vergleich::Endet => l.ends_with(&w),
        Vergleich::Leer => l.is_empty(),
        Vergleich::NichtLeer => !l.is_empty(),
        Vergleich::Zahl => zahl_lesen(links).is_some(),
        Vergleich::Groesser => zahlen().is_some_and(|(a, b)| a > b),
        Vergleich::Kleiner => zahlen().is_some_and(|(a, b)| a < b),
        Vergleich::GroesserGleich => zahlen().is_some_and(|(a, b)| a >= b),
        Vergleich::KleinerGleich => zahlen().is_some_and(|(a, b)| a <= b),
        Vergleich::Zwischen => match (zahl_lesen(links), zahl_lesen(wert), zahl_lesen(bis)) {
            (Some(a), Some(v), Some(b)) => v <= a && a <= b,
            _ => false,
        },
        Vergleich::Muster => {
            let m: Vec<char> = wert.trim().chars().collect();
            let t: Vec<char> = links.trim().chars().collect();
            glob_passt(&m, &t, gross_klein)
        }
    }
}

/// Ein Betrag in Cent als „12,50 €“.
pub fn euro(cent: i64) -> String {
    let vorzeichen = if cent < 0 { "-" } else { "" };
    let c = cent.abs();
    format!("{vorzeichen}{},{:02} €", c / 100, c % 100)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::bots::regeln::FilterAktion as F;

    #[test]
    fn vergleiche_wie_im_editor() {
        use Vergleich as V;
        let g = |op, l, w| vergleich_gilt(op, l, w, "", false);
        assert!(g(V::Gleich, " Ja ", "ja"));
        assert!(!vergleich_gilt(V::Gleich, "Ja", "ja", "", true));
        assert!(g(V::Ungleich, "a", "b"));
        assert!(g(V::Enthaelt, "Hallo Welt", "WELT"));
        assert!(g(V::EnthaeltNicht, "Hallo", "x"));
        assert!(g(V::Beginnt, "Hallo", "ha"));
        assert!(g(V::Endet, "Hallo", "LO"));
        assert!(g(V::Leer, "  ", ""));
        assert!(g(V::NichtLeer, "x", ""));
        assert!(g(V::Zahl, "-2,5", ""));
        assert!(!g(V::Zahl, "1e5", ""));
        assert!(g(V::Groesser, "10", "9"));
        assert!(!g(V::Kleiner, "abc", "9"));
        assert!(g(V::GroesserGleich, "3", "3,0"));
        assert!(g(V::KleinerGleich, "2.5", "3"));
        assert!(vergleich_gilt(V::Zwischen, "5", "1", "10", false));
        assert!(!vergleich_gilt(V::Zwischen, "11", "1", "10", false));
        assert!(g(V::Muster, "Pizza bitte", "pizza*"));
        assert!(!vergleich_gilt(V::Muster, "Pizza", "p?zza", "", true));
    }

    fn c(s: &str) -> Vec<char> {
        s.chars().collect()
    }

    #[test]
    fn platzhalter_im_muster() {
        assert!(glob_passt(&c("schei*"), &c("Scheibe"), false));
        assert!(!glob_passt(&c("schei*"), &c("Scheibe"), true));
        assert!(glob_passt(&c("h?llo"), &c("hallo"), false));
        assert!(!glob_passt(&c("h?llo"), &c("hllo"), false));
        // Viele Sterne gegen einen langen Text bleiben schnell (kein ReDoS).
        let lang: String = "a".repeat(5000);
        let start = std::time::Instant::now();
        assert!(!glob_passt(&c("*a*a*a*a*a*a*a*b"), &c(&lang), false));
        assert!(start.elapsed() < std::time::Duration::from_millis(500));
    }

    #[test]
    fn nachrichtenmuster() {
        assert!(nachricht_passt(
            "training",
            Mustermodus::Enthaelt,
            false,
            "Wann ist Training?"
        ));
        assert!(nachricht_passt(
            "train*",
            Mustermodus::Wort,
            false,
            "Wann ist Training?"
        ));
        assert!(!nachricht_passt(
            "rain",
            Mustermodus::Wort,
            false,
            "Training"
        ));
        assert!(nachricht_passt(
            "hallo",
            Mustermodus::Beginnt,
            false,
            "Hallo zusammen"
        ));
        assert!(nachricht_passt("ja", Mustermodus::Genau, false, " Ja "));
        assert!(!nachricht_passt("ja", Mustermodus::Genau, false, "ja klar"));
    }

    fn f(muster: &str, aktion: F, ersatz: Option<&str>) -> Wortfilter {
        Wortfilter {
            muster: muster.into(),
            aktion,
            ersatz: ersatz.map(String::from),
            gross_klein: false,
            ganzes_wort: true,
        }
    }

    #[test]
    fn ersetzen_und_staerke() {
        let g = filtern(
            "Das ist Doof und doof.",
            &[f("doof", F::Ersetzen, None)],
            None,
        );
        assert_eq!(g.text, "Das ist **** und ****.");
        assert_eq!(g.aktion, Some(F::Ersetzen));

        let g = filtern(
            "Brokkoli schmeckt",
            &[f("brokkoli", F::Ersetzen, Some("Gemüse"))],
            None,
        );
        assert_eq!(g.text, "Gemüse schmeckt");

        // Ganzes Wort: „Doofheit“ bleibt; ohne ganzes Wort nicht.
        let g = filtern("Doofheit", &[f("doof", F::Ersetzen, None)], None);
        assert_eq!(g.aktion, None);
        let mut teil = f("doof", F::Ersetzen, None);
        teil.ganzes_wort = false;
        assert_eq!(filtern("Doofheit", &[teil], None).text, "****heit");

        let g = filtern(
            "doof und spam",
            &[f("doof", F::Ersetzen, None), f("spam", F::Blockieren, None)],
            None,
        );
        assert_eq!(g.aktion, Some(F::Blockieren));
        assert_eq!(g.treffer, vec!["doof", "spam"]);
    }

    #[test]
    fn schimpfwortliste_greift() {
        let s = Schimpfwortfilter {
            aktion: F::Ersetzen,
            ersatz: None,
        };
        let g = filtern("Du Arschloch!", &[], Some(&s));
        assert_eq!(g.text, "Du *********!");
        assert!(schimpfwoerter().count() > 20);
    }

    #[test]
    fn platzhalter_rendern() {
        let nach = |k: &str| match k {
            "name" => Some("Ada".to_string()),
            "webhook.text" => Some("{wert:geheim}".to_string()),
            _ => None,
        };
        let mut z = |_n: usize| 1;
        assert_eq!(rendern("Hallo {name}!", &nach, &mut z, 100), "Hallo Ada!");
        assert_eq!(
            rendern("{zufall:Pizza|Sushi|Döner}", &nach, &mut z, 100),
            "Sushi"
        );
        assert_eq!(
            rendern("{unbekannt} {", &nach, &mut z, 100),
            "{unbekannt} {"
        );
        // Eingesetztes wird nicht noch einmal ausgewertet.
        assert_eq!(
            rendern("{webhook.text}", &nach, &mut z, 100),
            "{wert:geheim}"
        );
        assert_eq!(rendern("{name}{name}", &nach, &mut z, 4), "AdaA");
    }

    #[test]
    fn json_felder() {
        let w = serde_json::json!({ "spiel": { "stand": "2:1", "tore": [3, 4] }, "ok": true });
        assert_eq!(json_feld(&w, "spiel.stand").as_deref(), Some("2:1"));
        assert_eq!(json_feld(&w, "spiel.tore.1").as_deref(), Some("4"));
        assert_eq!(json_feld(&w, "ok").as_deref(), Some("ja"));
        assert_eq!(json_feld(&w, "spiel"), None);
    }

    fn dt(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap()
    }

    #[test]
    fn zeitplaene() {
        let montags = Ausloeser::Zeitplan {
            rhythmus: Rhythmus::Woechentlich,
            uhrzeit: "18:00".into(),
            wochentage: vec![1],
            tag_im_monat: None,
            datum: None,
            zeitzone: "Europe/Berlin".into(),
        };
        // 2026-12-21 ist ein Montag.
        assert_eq!(
            naechster_lokal(&montags, dt("2026-12-20 12:00")),
            Some(dt("2026-12-21 18:00"))
        );
        assert_eq!(
            naechster_lokal(&montags, dt("2026-12-21 18:00")),
            Some(dt("2026-12-28 18:00"))
        );

        let monatlich = Ausloeser::Zeitplan {
            rhythmus: Rhythmus::Monatlich,
            uhrzeit: "09:00".into(),
            wochentage: vec![],
            tag_im_monat: Some(31),
            datum: None,
            zeitzone: "UTC".into(),
        };
        assert_eq!(
            naechster_lokal(&monatlich, dt("2027-02-01 00:00")),
            Some(dt("2027-02-28 09:00"))
        );

        let ende = Ausloeser::Monatsende {
            uhrzeit: "20:00".into(),
            zeitzone: "UTC".into(),
        };
        assert_eq!(
            naechster_lokal(&ende, dt("2026-12-31 20:00")),
            Some(dt("2027-01-31 20:00"))
        );

        let einmal = Ausloeser::Zeitplan {
            rhythmus: Rhythmus::Einmalig,
            uhrzeit: "10:00".into(),
            wochentage: vec![],
            tag_im_monat: None,
            datum: Some("2026-12-24".into()),
            zeitzone: "UTC".into(),
        };
        assert_eq!(
            naechster_lokal(&einmal, dt("2026-12-20 10:00")),
            Some(dt("2026-12-24 10:00"))
        );
        assert_eq!(naechster_lokal(&einmal, dt("2026-12-24 10:00")), None);
    }

    #[test]
    fn fenster_und_geld() {
        assert!(im_fenster(22 * 60, 6 * 60, 23 * 60));
        assert!(!im_fenster(8 * 60, 20 * 60, 21 * 60));
        assert_eq!(euro(1250), "12,50 €");
        assert_eq!(euro(-5), "-0,05 €");
    }

    #[test]
    fn rechnen_und_text_werkzeuge() {
        use crate::services::bots::regeln::{RechenArt as R, TextArt as T};
        assert_eq!(rechnen(R::Plus, 2.5, 1.0, 0), Ok((3.5, None)));
        assert_eq!(zahl_text(3.5, None), "3,5");
        assert_eq!(zahl_text(4.0, None), "4");
        assert_eq!(rechnen(R::Runden, 2.345, 0.0, 2), Ok((2.35, Some(2))));
        assert_eq!(zahl_text(2.5, Some(2)), "2,50");
        assert!(rechnen(R::Geteilt, 1.0, 0.0, 0)
            .unwrap_err()
            .contains("null"));
        assert!(rechnen(R::Rest, 1.0, 0.0, 0).is_err());
        assert_eq!(rechnen(R::Rest, 7.0, 3.0, 0), Ok((1.0, None)));
        assert_eq!(rechnen(R::Abs, -2.0, 0.0, 0), Ok((2.0, None)));
        assert_eq!(rechnen(R::Max, 2.0, 9.0, 0), Ok((9.0, None)));
        assert!(rechnen(R::Mal, 1e10, 1e10, 0).is_err());
        assert_eq!(zahl_lesen("2,5"), Some(2.5));
        let b = |op, t: &str| bearbeiten(op, t, "a", "o", Some(";"), Some(2), Some(4));
        assert_eq!(
            b(T::Teilen, "x; y;;z"),
            TextErgebnis::Liste(vec!["x".into(), "y".into(), "z".into()])
        );
        assert_eq!(
            b(T::Ersetzen, "banane"),
            TextErgebnis::Text("bonone".into())
        );
        assert_eq!(b(T::Laenge, "Grüße"), TextErgebnis::Text("5".into()));
        assert_eq!(
            b(T::Wortanfang, "hallo welt-weit"),
            TextErgebnis::Text("Hallo Welt-Weit".into())
        );
        assert_eq!(b(T::Teilstueck, "abcdef"), TextErgebnis::Text("bcd".into()));
        assert_eq!(
            b(T::Zahl, "Preis: -12,50 €"),
            TextErgebnis::Text("-12,50".into())
        );
        assert_eq!(b(T::Zahl, "keine"), TextErgebnis::Text(String::new()));
        let j = serde_json::json!({ "a": { "b": [ { "c": 7 } ] } });
        assert_eq!(json_pfad(&j, "a.b[0].c"), Some(&serde_json::json!(7)));
        assert_eq!(json_pfad(&j, "a.x"), None);
    }
}
