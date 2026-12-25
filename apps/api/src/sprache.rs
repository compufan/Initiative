//! Die Sprache des Gegenübers: Deutsch (Quelle) oder Englisch.
//!
//! Alle Texte des Servers stehen auf Deutsch im Code, wie bisher. Übersetzt
//! wird erst an der Grenze – die Fehlermeldung in der Antwort
//! ([`antwort_uebersetzen`]), Titel und Text einer Mitteilung beim Versand
//! ([`push_englisch`]), die Mailvorlage beim Rendern. Das Wörterbuch
//! `sprache/en.json` ist nach dem deutschen Text geschlüsselt; Platzhalter
//! stehen als `{name}`, namenlose `{}` als `{1}`, `{2}` … Ein deutscher Satz
//! ohne Eintrag bleibt deutsch.
//!
//! Was in einem Platzhalter steht, stammt oft von Menschen (Namen, Titel) und
//! bleibt unangetastet. Nur wo die Übersetzung `{name!}` schreibt, ist es ein
//! Baustein des Servers („2 Tagen“, „Montag, 24.12.2026“) und wird mit
//! übersetzt.
//!
//! Ob jeder Text einen Eintrag hat, prüft `apps/web/scripts/texte.mjs`.

use std::collections::HashMap;
use std::sync::OnceLock;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{header, HeaderMap, HeaderValue};
use axum::middleware::Next;
use axum::response::Response;
use serde_json::Value;

use crate::dto::PushPayload;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Sprache {
    #[default]
    De,
    En,
}

/// Die wirksame Sprache einer Zeile aus `users`: die eigene Wahl, sonst die
/// des zuletzt benutzten Geräts.
pub const SPALTE: &str = "case when sprache in ('de', 'en') then sprache else sprache_geraet end";

impl Sprache {
    pub fn aus_code(code: &str) -> Self {
        if code == "en" {
            Self::En
        } else {
            Self::De
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::De => "de",
            Self::En => "en",
        }
    }

    /// Aus `Accept-Language`: der erste Eintrag zählt. Ohne Angabe Deutsch,
    /// jede andere Sprache als Deutsch bekommt Englisch.
    pub fn aus_kopf(kopf: &HeaderMap) -> Self {
        let erste = kopf
            .get(header::ACCEPT_LANGUAGE)
            .and_then(|wert| wert.to_str().ok())
            .and_then(|wert| wert.split([',', ';']).next())
            .map(|wert| wert.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let deutsch = erste.is_empty() || erste == "*" || erste == "de" || erste.starts_with("de-");
        if deutsch {
            Self::De
        } else {
            Self::En
        }
    }
}

/* ---------- Wörterbuch ------------------------------------------------------ */

/// Ein Text mit Platzhaltern, zerlegt: `fest[0] name[0] fest[1] …`.
struct Muster {
    fest: Vec<String>,
    namen: Vec<String>,
    ziel: String,
    gewicht: usize,
}

struct Woerterbuch {
    genau: HashMap<String, String>,
    /// Das bestimmteste zuerst.
    muster: Vec<Muster>,
}

/// So viel fester Text muss ein Muster haben, um auf einen ganzen Satz zu
/// passen. „{} und {}“ gilt nur als Baustein (`{name!}`), sonst träfe es
/// alles Mögliche.
const GEWICHT_MIN: usize = 6;

/// `{{name}}` gehört den Mailvorlagen und zählt nicht als Platzhalter.
fn zerlegen(text: &str) -> (Vec<String>, Vec<String>) {
    let mut fest = vec![String::new()];
    let mut namen = Vec::new();
    let mut rest = text;
    while let Some(auf) = rest.find('{') {
        fest.last_mut().expect("nie leer").push_str(&rest[..auf]);
        rest = &rest[auf..];
        if rest.starts_with("{{") {
            let ende = rest.find("}}").map_or(rest.len(), |i| i + 2);
            fest.last_mut().expect("nie leer").push_str(&rest[..ende]);
            rest = &rest[ende..];
            continue;
        }
        let Some(zu) = rest.find('}') else { break };
        namen.push(rest[1..zu].to_string());
        fest.push(String::new());
        rest = &rest[zu + 1..];
    }
    fest.last_mut().expect("nie leer").push_str(rest);
    (fest, namen)
}

fn gewicht(fest: &[String]) -> usize {
    fest.iter()
        .flat_map(|t| t.chars())
        .map(|z| match z {
            z if z.is_alphabetic() => 1,
            z if z as u32 > 0x2600 => GEWICHT_MIN,
            _ => 0,
        })
        .sum()
}

impl Woerterbuch {
    fn neu(json: &str) -> Self {
        let alle: HashMap<String, String> =
            serde_json::from_str(json).expect("das Wörterbuch ist gültiges JSON");
        let mut genau = HashMap::new();
        let mut muster = Vec::new();
        for (deutsch, englisch) in alle {
            let (fest, namen) = zerlegen(&deutsch);
            if namen.is_empty() {
                genau.insert(deutsch, englisch);
            } else {
                muster.push(Muster {
                    gewicht: gewicht(&fest),
                    fest,
                    namen,
                    ziel: englisch,
                });
            }
        }
        muster.sort_by(|a: &Muster, b: &Muster| {
            b.gewicht.cmp(&a.gewicht).then_with(|| a.fest.cmp(&b.fest))
        });
        Self { genau, muster }
    }
}

fn woerterbuch() -> &'static Woerterbuch {
    static BUCH: OnceLock<Woerterbuch> = OnceLock::new();
    BUCH.get_or_init(|| Woerterbuch::neu(include_str!("../sprache/en.json")))
}

/// Was in den Platzhaltern steht – oder `None`, wenn das Muster nicht passt.
fn treffer<'a>(muster: &Muster, text: &'a str) -> Option<Vec<&'a str>> {
    let mut rest = text.strip_prefix(muster.fest[0].as_str())?;
    let letztes = muster.fest.last().expect("mindestens zwei Stücke");
    let mut werte = Vec::with_capacity(muster.namen.len());
    for fest in &muster.fest[1..muster.fest.len() - 1] {
        let i = rest.find(fest.as_str())?;
        werte.push(&rest[..i]);
        rest = &rest[i + fest.len()..];
    }
    werte.push(rest.strip_suffix(letztes.as_str())?);
    Some(werte)
}

fn suchen(text: &str, gewicht_min: usize) -> Option<String> {
    suchen_in(woerterbuch(), text, gewicht_min)
}

fn suchen_in(buch: &Woerterbuch, text: &str, gewicht_min: usize) -> Option<String> {
    if let Some(genau) = buch.genau.get(text) {
        return Some(genau.clone());
    }
    buch.muster
        .iter()
        .take_while(|m| m.gewicht >= gewicht_min)
        .find_map(|m| treffer(m, text).map(|werte| (m, werte)))
        .map(|(m, werte)| {
            let (fest, namen) = zerlegen(&m.ziel);
            let mut aus = fest[0].clone();
            for (name, fest) in namen.iter().zip(&fest[1..]) {
                let (name, baustein) = match name.strip_suffix('!') {
                    Some(name) => (name, true),
                    None => (name.as_str(), false),
                };
                let wert = m
                    .namen
                    .iter()
                    .position(|n| n == name)
                    .map_or("", |i| werte[i]);
                if baustein {
                    aus.push_str(&baustein_englisch(wert));
                } else {
                    aus.push_str(wert);
                }
                aus.push_str(fest);
            }
            aus
        })
}

/// Ein Satz des Servers auf Englisch; `None`, wenn er nicht im Wörterbuch steht.
pub fn englisch(text: &str) -> Option<String> {
    suchen(text, GEWICHT_MIN)
}

/// `englisch`, sonst der deutsche Text.
pub fn fuer(sprache: Sprache, text: &str) -> String {
    match sprache {
        Sprache::De => text.to_string(),
        Sprache::En => englisch(text).unwrap_or_else(|| text.to_string()),
    }
}

/// Ein vom Server geschriebener Baustein: Dauer, Datum, Betrag, Geräteart.
/// Nur für Werte, die sicher nicht von Menschen kommen.
pub fn baustein_englisch(text: &str) -> String {
    // Leerraum am Rand gehört zu manchen Bausteinen („ und 2 Dateien“).
    if let Some(ganz) = suchen(text, 1) {
        return ganz;
    }
    text.split(' ')
        .filter_map(wort_englisch)
        .collect::<Vec<_>>()
        .join(" ")
}

/// Ein Wort eines Datums, einer Dauer oder eines Betrags; `None` lässt es weg.
fn wort_englisch(wort: &str) -> Option<String> {
    if let Some(rest) = wort.strip_prefix('(') {
        return wort_englisch(rest).map(|neu| format!("({neu}"));
    }
    let kern = wort.trim_end_matches([',', '.', ':', ')']);
    let ende = &wort[kern.len()..];
    let kurz = ende.starts_with([',', ')']);
    let neu = match kern {
        "Mo" if kurz => "Mon",
        "Di" if kurz => "Tue",
        "Mi" if kurz => "Wed",
        "Do" if kurz => "Thu",
        "Fr" if kurz => "Fri",
        "Sa" if kurz => "Sat",
        "So" if kurz => "Sun",
        "Uhr" => return if ende == "," { Some(",".into()) } else { None },
        "Montag" => "Monday",
        "Dienstag" => "Tuesday",
        "Mittwoch" => "Wednesday",
        "Donnerstag" => "Thursday",
        "Freitag" => "Friday",
        "Samstag" => "Saturday",
        "Sonntag" => "Sunday",
        "Januar" => "January",
        "Februar" => "February",
        "März" => "March",
        "Mai" => "May",
        "Juni" => "June",
        "Juli" => "July",
        "Oktober" => "October",
        "Dezember" => "December",
        "Minute" => "minute",
        "Minuten" => "minutes",
        "Stunde" => "hour",
        "Stunden" => "hours",
        "Tag" => "day",
        "Tage" | "Tagen" => "days",
        "Woche" => "week",
        "Wochen" => "weeks",
        "am" => "on",
        "um" => "at",
        "ab" => "from",
        "bis" => "to",
        "und" => "and",
        "Bytes" => "bytes",
        _ => {
            if let Some(datum) = datum_englisch(wort) {
                return Some(datum);
            }
            return Some(zahl_englisch(wort));
        }
    };
    Some(format!("{neu}{ende}"))
}

/// „24.12.2026,“ → „24/12/2026,“ und „24.12.“ → „24/12“.
fn datum_englisch(wort: &str) -> Option<String> {
    let kern = wort.trim_end_matches(',');
    let teile: Vec<&str> = kern.split('.').collect();
    let [tag, monat, jahr] = teile[..] else {
        return None;
    };
    let ziffern = |t: &str| !t.is_empty() && t.len() <= 2 && t.bytes().all(|b| b.is_ascii_digit());
    if !ziffern(tag) || !ziffern(monat) {
        return None;
    }
    let mut aus = format!("{tag}/{monat}");
    if jahr.len() == 4 && jahr.bytes().all(|b| b.is_ascii_digit()) {
        aus.push('/');
        aus.push_str(jahr);
    } else if !jahr.is_empty() {
        return None;
    }
    aus.push_str(&wort[kern.len()..]);
    Some(aus)
}

/// „1.234,50“ → „1,234.50“; alles andere unverändert.
fn zahl_englisch(wort: &str) -> String {
    let betrag = wort.strip_prefix(['-', '−']).unwrap_or(wort);
    let passt = betrag.split_once(',').is_some_and(|(ganz, rest)| {
        !ganz.is_empty()
            && !rest.is_empty()
            && ganz.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            && rest.bytes().all(|b| b.is_ascii_digit())
    });
    if !passt {
        return wort.to_string();
    }
    wort.chars()
        .map(|z| match z {
            '.' => ',',
            ',' => '.',
            andere => andere,
        })
        .collect()
}

/* ---------- Mitteilungen ---------------------------------------------------- */

/// Die Vorschau-Texte einer Nachricht ohne Worte (`constants::message_preview`)
/// beginnen mit einem Zeichen; dazu die festen Sätze. Alles andere im Text
/// einer Nachricht hat jemand geschrieben.
fn vorschau_englisch(text: &str) -> Option<String> {
    let vom_server = text == "Neue Nachricht"
        || text == "Es gibt neue Nachrichten"
        || text == "Nachricht gelöscht"
        || text.ends_with(" (gesammelt)");
    let zeichen = text.chars().next().is_some_and(|z| z as u32 > 0x2300);
    if vom_server {
        return englisch(text);
    }
    if zeichen {
        return woerterbuch().genau.get(text).cloned();
    }
    None
}

/// Eine Mitteilung auf Englisch. Namen, Chattitel und geschriebener Text
/// bleiben – deshalb entscheidet die Art, welches Feld vom Server stammt.
pub fn push_englisch(payload: &PushPayload) -> PushPayload {
    let mut aus = payload.clone();
    match payload.kind.as_str() {
        // Titel: Absender oder Chat.
        art if art.starts_with("message") => {
            if let Some(text) = vorschau_englisch(&payload.body) {
                aus.body = text;
            }
        }
        // Text: der Name der Gruppe.
        "gruppenanruf-ende" => aus.title = fuer(Sprache::En, &payload.title),
        // Titel: wer den Termin angelegt hat.
        "event" => aus.body = fuer(Sprache::En, &payload.body),
        _ => {
            aus.title = fuer(Sprache::En, &payload.title);
            aus.body = fuer(Sprache::En, &payload.body);
        }
    }
    aus
}

/* ---------- Datenschutz und Impressum ---------------------------------------- */

/// Marken, die einen eigenen Absatz bilden; alle anderen stehen im Satz.
const BLOECKE: &[&str] = &[
    "html", "head", "meta", "title", "style", "body", "nav", "h1", "h2", "h3", "p", "ul", "ol",
    "li", "table", "thead", "tbody", "tr", "th", "td", "div", "!doctype",
];

/// Übersetzt eine Seite absatzweise (`sprache/recht_en.json`). Zurück kommt
/// auch, welche Absätze keine Übersetzung haben – die bleiben deutsch, und ein
/// Test verlangt, dass es keine gibt.
pub fn seite_englisch(html: &str) -> (String, Vec<String>) {
    static BUCH: OnceLock<Woerterbuch> = OnceLock::new();
    let buch = BUCH.get_or_init(|| Woerterbuch::neu(include_str!("../sprache/recht_en.json")));
    let mut aus = String::with_capacity(html.len());
    let mut fehlend = Vec::new();
    let mut absatz = String::new();
    let mut rest = html;
    let mut stil = false;
    let mut fertig = |absatz: &mut String, aus: &mut String, stil: bool| {
        let glatt = absatz.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut in_marke = false;
        let worte = glatt.chars().any(|z| {
            in_marke = z == '<' || (in_marke && z != '>');
            !in_marke && z.is_alphabetic()
        });
        if stil || !worte {
            aus.push_str(absatz);
        } else if let Some(neu) = suchen_in(buch, &glatt, 1) {
            aus.push_str(&neu);
        } else {
            aus.push_str(absatz);
            fehlend.push(glatt);
        }
        absatz.clear();
    };
    while let Some(auf) = rest.find('<') {
        absatz.push_str(&rest[..auf]);
        rest = &rest[auf..];
        let zu = rest.find('>').map_or(rest.len(), |i| i + 1);
        let marke = &rest[..zu];
        let name = marke[1..]
            .trim_start_matches('/')
            .split(|z: char| z.is_whitespace() || z == '>')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        if BLOECKE.contains(&name.as_str()) {
            fertig(&mut absatz, &mut aus, stil);
            aus.push_str(marke);
            stil = name == "style" && !marke.starts_with("</");
        } else {
            absatz.push_str(marke);
        }
        rest = &rest[zu..];
    }
    absatz.push_str(rest);
    fertig(&mut absatz, &mut aus, stil);
    (
        aus.replacen("<html lang=\"de\">", "<html lang=\"en\">", 1),
        fehlend,
    )
}

/* ---------- Antworten ------------------------------------------------------- */

/// Mehr liest die Übersetzung einer Antwort nicht in den Speicher.
const ANTWORT_MAX: usize = 1024 * 1024;

/// Kein Feld: „Meine Uploads“, „Bearbeitete Dateien“ und der Tresor heissen, wie
/// der Server sie nennt; alle anderen Sammlungen, wie jemand sie genannt hat.
const FESTE_SAMMLUNG: &str = "name der festen Sammlungen";

/// Wo auch eine gelungene Antwort Sätze des Servers trägt: Pfadstück und die
/// Felder darin (mit `/` am Ende: alles darunter). `name` eines Amts gehört nur bei einer Vorlage dem Server.
const FELDER: &[(&str, &[&str])] = &[
    ("/aemter", &["bezeichnung", "beschreibung", "name"]),
    ("/games", &["name", "description"]),
    ("/games/freigabe", &["name", "description"]),
    ("/admin/uebersicht", &["name", "detail"]),
    ("/auth/passwort-vergessen", &["hinweis"]),
    ("/users/me/export/anfordern", &["hinweis"]),
    ("/uebersicht", &["satz"]),
    ("/laeufe", &["meldung"]),
    ("/bots/testen", &["meldung"]),
    ("/bots", &["pausiertGrund"]),
    ("/dienstplaene", &["rhythmusText"]),
    ("/dienstplaene/", &["rhythmusText"]),
    ("/dienste/", &["rhythmusText"]),
    ("/dienst-tausche/", &["rhythmusText"]),
    ("/gruppenanruf", &["hinweis"]),
    ("/gruppenanrufe/", &["hinweis", "grund"]),
    ("/e2e/dateien/", &["grund"]),
    ("/bearbeitung", &["grund"]),
    ("/kalender-abos", &["fehler"]),
    ("/kalender-abos/", &["fehler"]),
    ("/geplant", &["fehler"]),
    ("/geplant/", &["fehler"]),
    ("/admin/instanzen", &["grund"]),
    ("/admin/instanzen/", &["grund"]),
    ("/admin/inhaltssuche", &["name", "hinweis"]),
    ("/sprache-zu-text/katalog", &["hinweis"]),
    ("/collections", &[FESTE_SAMMLUNG]),
    ("/collections/", &[FESTE_SAMMLUNG]),
    ("/dateien/", &[FESTE_SAMMLUNG]),
];

fn felder_fuer(pfad: &str) -> Option<&'static [&'static str]> {
    FELDER
        .iter()
        .find(|(ende, _)| pfad.ends_with(ende) || (ende.ends_with('/') && pfad.contains(ende)))
        .map(|(_, felder)| *felder)
}

fn uebersetzen(wert: &mut Value) {
    match wert {
        Value::String(text) => {
            if let Some(neu) = englisch(text) {
                *text = neu;
            }
        }
        Value::Array(liste) => liste.iter_mut().for_each(uebersetzen),
        _ => {}
    }
}

fn felder_uebersetzen(wert: &mut Value, felder: &[&str]) {
    match wert {
        Value::Array(liste) => liste
            .iter_mut()
            .for_each(|eintrag| felder_uebersetzen(eintrag, felder)),
        Value::Object(objekt) => {
            // Ein selbst angelegtes Amt heisst, wie es jemand genannt hat.
            let eigenes = objekt.get("vorlage").is_some_and(Value::is_null);
            let fest = felder.contains(&FESTE_SAMMLUNG)
                && matches!(
                    objekt.get("art").and_then(Value::as_str),
                    Some("eigene" | "bearbeitet" | "tresor")
                );
            for (name, inhalt) in objekt.iter_mut() {
                if (felder.contains(&name.as_str()) || (fest && name == "name"))
                    && !(eigenes && name == "name")
                    && !inhalt.is_object()
                    && !inhalt
                        .as_array()
                        .is_some_and(|l| l.iter().any(Value::is_object))
                {
                    uebersetzen(inhalt);
                } else {
                    felder_uebersetzen(inhalt, felder);
                }
            }
        }
        _ => {}
    }
}

/// `{ "error": { message, details: [{ message }] } }` – die deutsche Meldung
/// bleibt als `original` dabei, falls die App sie vergleichen muss.
fn fehler_uebersetzen(wert: &mut Value) {
    let Some(fehler) = wert.get_mut("error").and_then(Value::as_object_mut) else {
        return;
    };
    if let Some(details) = fehler.get_mut("details").and_then(Value::as_array_mut) {
        for eintrag in details {
            if let Some(meldung) = eintrag.get_mut("message") {
                uebersetzen(meldung);
            }
        }
    }
    let Some(Value::String(original)) = fehler.get("message").cloned() else {
        return;
    };
    if let Some(neu) = englisch(&original) {
        fehler.insert("message".into(), Value::String(neu));
        fehler.insert("original".into(), Value::String(original));
    }
}

/// Mittelschicht um die ganze API. Ohne `Accept-Language` und auf Deutsch tut
/// sie nichts.
pub async fn antwort_uebersetzen(anfrage: Request, weiter: Next) -> Response {
    if Sprache::aus_kopf(anfrage.headers()) == Sprache::De {
        return weiter.run(anfrage).await;
    }
    let felder = felder_fuer(anfrage.uri().path());
    let antwort = weiter.run(anfrage).await;
    let gelungen = antwort.status().is_success();
    let json = antwort
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|art| art.to_str().ok())
        .is_some_and(|art| art.starts_with("application/json"));
    if !json || (gelungen && felder.is_none()) {
        return antwort;
    }
    // Nur Antworten bekannter, kleiner Länge – sonst ginge beim Abbruch des
    // Lesens die Antwort verloren.
    let klein = axum::body::HttpBody::size_hint(antwort.body())
        .exact()
        .is_some_and(|laenge| laenge <= ANTWORT_MAX as u64);
    if !klein {
        return antwort;
    }
    let (mut kopf, rumpf) = antwort.into_parts();
    let Ok(roh) = axum::body::to_bytes(rumpf, ANTWORT_MAX).await else {
        return Response::from_parts(kopf, Body::empty());
    };
    let Ok(mut wert) = serde_json::from_slice::<Value>(&roh) else {
        return Response::from_parts(kopf, Body::from(roh));
    };
    match felder {
        Some(felder) if gelungen => felder_uebersetzen(&mut wert, felder),
        _ => fehler_uebersetzen(&mut wert),
    }
    let Ok(neu) = serde_json::to_vec(&wert) else {
        return Response::from_parts(kopf, Body::from(roh));
    };
    kopf.headers.remove(header::CONTENT_LENGTH);
    kopf.headers
        .insert(header::CONTENT_LANGUAGE, HeaderValue::from_static("en"));
    Response::from_parts(kopf, Body::from(neu))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn kopf(wert: &str) -> HeaderMap {
        let mut kopf = HeaderMap::new();
        kopf.insert(header::ACCEPT_LANGUAGE, wert.parse().unwrap());
        kopf
    }

    #[test]
    fn sprache_aus_dem_kopf() {
        assert_eq!(Sprache::aus_kopf(&HeaderMap::new()), Sprache::De);
        for (wert, soll) in [
            ("*", Sprache::De),
            ("de", Sprache::De),
            ("de-AT,en;q=0.8", Sprache::De),
            ("en", Sprache::En),
            ("fr-FR,de;q=0.5", Sprache::En),
        ] {
            assert_eq!(Sprache::aus_kopf(&kopf(wert)), soll, "{wert}");
        }
    }

    #[test]
    fn jedes_muster_uebersetzt_sich_selbst() {
        // Jeder Eintrag muss, mit Werten gefüllt, etwas Englisches ohne
        // übrig gebliebene Klammern ergeben.
        for m in &woerterbuch().muster {
            let mut text = m.fest[0].clone();
            for fest in &m.fest[1..] {
                text.push_str("Xy7");
                text.push_str(fest);
            }
            let neu = suchen(&text, 0).expect("passt auf sich selbst");
            assert!(!neu.replace("{{", "").contains('{'), "{text} → {neu}");
        }
    }

    #[test]
    fn saetze_mit_und_ohne_platzhalter() {
        assert_eq!(englisch("Nicht gefunden").as_deref(), Some("Not found"));
        assert_eq!(
            englisch("Höchstens 20 Ordner.").as_deref(),
            Some("At most 20 folders.")
        );
        assert_eq!(englisch("Das kennt hier niemand"), None);
        // „{} und {}“ allein ist zu vage für einen ganzen Satz.
        assert_eq!(englisch("Anna und Bodo"), None);
    }

    #[test]
    fn bausteine_ja_namen_nein() {
        assert_eq!(
            englisch("Erinnerung: „Montag“ ist in 2 Tagen fällig").as_deref(),
            Some("Reminder: “Montag” is due in 2 days")
        );
        assert_eq!(
            baustein_englisch("Donnerstag, 24.12.2026, 18:00 Uhr"),
            "Thursday, 24/12/2026, 18:00"
        );
        assert_eq!(
            baustein_englisch("am 24.12. um 18:00 Uhr"),
            "on 24/12 at 18:00"
        );
        assert_eq!(baustein_englisch("1.234,50 €"), "1,234.50 €");
        assert_eq!(baustein_englisch("Oktober 2026"), "October 2026");
    }

    fn mitteilung(kind: &str, title: &str, body: &str) -> PushPayload {
        PushPayload {
            title: title.into(),
            body: body.into(),
            tag: None,
            url: "/".into(),
            conversation_id: None,
            message_id: None,
            kind: kind.into(),
        }
    }

    #[test]
    fn mitteilungen_ohne_geschriebenes_anzufassen() {
        let p = push_englisch(&mitteilung("message", "Termin", "Abgesagt"));
        assert_eq!((p.title.as_str(), p.body.as_str()), ("Termin", "Abgesagt"));
        let p = push_englisch(&mitteilung("message", "Anna", "📷 Foto"));
        assert_eq!(p.body, "📷 Photo");
        let p = push_englisch(&mitteilung(
            "message",
            "Anna",
            "3 neue Nachrichten (gesammelt)",
        ));
        assert_eq!(p.body, "3 new messages (collected)");
        let p = push_englisch(&mitteilung(
            "gruppenanruf-ende",
            "Verpasster Gruppenanruf",
            "Spiel",
        ));
        assert_eq!(
            (p.title.as_str(), p.body.as_str()),
            ("Missed group call", "Spiel")
        );
        let p = push_englisch(&mitteilung("event", "Anna", "📅 Treffen – Zeit geändert"));
        assert_eq!(p.body, "📅 Treffen – time changed");
        let p = push_englisch(&mitteilung(
            "anruf",
            "Anruf von Anna",
            "Videoanruf – tippen zum Annehmen",
        ));
        assert_eq!(p.title, "Call from Anna");
        assert_eq!(p.body, "Video call – tap to answer");
    }

    #[test]
    fn fehler_behalten_das_original() {
        let mut wert = json!({ "error": { "code": "x", "message": "Nicht gefunden",
            "details": [{ "path": "name", "message": "höchstens 80 Zeichen" }] } });
        fehler_uebersetzen(&mut wert);
        assert_eq!(wert["error"]["message"], "Not found");
        assert_eq!(wert["error"]["original"], "Nicht gefunden");
        assert_eq!(
            wert["error"]["details"][0]["message"],
            "at most 80 characters"
        );
    }

    #[test]
    fn nur_feste_sammlungen_heissen_englisch() {
        let felder = felder_fuer("/api/v1/collections/1").unwrap();
        let mut wert = serde_json::json!([
            { "art": "tresor", "name": "Tresor" },
            { "art": "normal", "name": "Tresor" },
        ]);
        felder_uebersetzen(&mut wert, felder);
        assert_eq!(wert[0]["name"], "Vault");
        assert_eq!(wert[1]["name"], "Tresor");
        assert!(felder_fuer("/api/v1/dateien/suche").is_some());
    }

    #[test]
    fn eigene_aemter_behalten_ihren_namen() {
        let mut wert = json!({ "aemter": [
            { "vorlage": "kassenwart", "name": "Kassenwart" },
            { "vorlage": null, "name": "Kassenwart" },
        ]});
        felder_uebersetzen(
            &mut wert,
            felder_fuer("/api/v1/conversations/1/aemter").unwrap(),
        );
        assert_eq!(wert["aemter"][0]["name"], "Treasurer");
        assert_eq!(wert["aemter"][1]["name"], "Kassenwart");
    }
}
