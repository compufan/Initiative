//! Eine Suchanfrage für die Inhaltssuche zerlegen.
//!
//!   * **Dateiart-Wörter** („pdf“, „fotos“, „video“, „tabelle“ …) werden zum
//!     Artfilter (und bei „pdf“, „word“, „excel“ … zu einem MIME-Filter).
//!   * **Datumsangaben** („Dezember 2025“, „letzte Woche“) erkennt schon das
//!     Gerät mit demselben Parser wie die Dateisuche
//!     (`packages/shared/src/suche/datum.ts`) und schickt sie als `von`/`bis`
//!     – hier kommt nur der Rest an.
//!   * **Ortsnamen** erkennt die Suche an den erfassten Orten der Instanz
//!     (`inhalt_orte.woerter`), nicht hier: Was kein Foto als Ort trägt, ist
//!     für diese Anfrage auch kein Ort.
//!   * **Der Rest** geht an Volltext und Bedeutung – und an die Namenssuche.

use crate::suche_token::suchform;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Zerlegt {
    /// Arten wie in `attachments.kind`.
    pub arten: Vec<&'static str>,
    /// MIME-Typen, falls ein Wort sie genauer sagt („pdf“).
    pub mimes: Vec<&'static str>,
    /// Die erkannten Art-Wörter (zum Anzeigen).
    pub art_woerter: Vec<String>,
    /// Was übrig bleibt, wie eingegeben (für Volltext und Bedeutung).
    pub rest: String,
}

const PDF: &[&str] = &["application/pdf"];
const WORD: &[&str] = &[
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/msword",
    "application/vnd.oasis.opendocument.text",
    "application/rtf",
];
const TABELLE: &[&str] = &[
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel",
    "application/vnd.oasis.opendocument.spreadsheet",
    "text/csv",
];
const FOLIEN: &[&str] = &[
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.ms-powerpoint",
    "application/vnd.oasis.opendocument.presentation",
];

/// Wort (Suchform) → Art und, wenn genauer, MIME-Typen.
fn art_wort(wort: &str) -> Option<(&'static str, &'static [&'static str])> {
    Some(match wort {
        "pdf" | "pdfs" => ("file", PDF),
        "word" | "docx" | "doc" | "odt" | "brief" | "briefe" => ("file", WORD),
        "excel" | "xlsx" | "xls" | "ods" | "csv" | "tabelle" | "tabellen" => ("file", TABELLE),
        "powerpoint" | "pptx" | "ppt" | "odp" | "praesentation" | "praesentationen" | "folien" => {
            ("file", FOLIEN)
        }
        "dokument" | "dokumente" | "dokumenten" | "document" | "documents" => ("file", &[]),
        "foto" | "fotos" | "bild" | "bilder" | "bildern" | "photo" | "photos" | "image"
        | "images" | "picture" | "pictures" | "aufnahmen" => ("image", &[]),
        "video" | "videos" | "film" | "filme" | "clip" | "clips" => ("video", &[]),
        "audio" | "audios" | "sprachnachricht" | "sprachnachrichten" | "musik" | "lied"
        | "lieder" => ("audio", &[]),
        "sticker" => ("sticker", &[]),
        _ => return None,
    })
}

/// Füllwörter, die zwischen Art und Inhalt stehen („Fotos VON München“,
/// „PDF MIT der Rechnung“) – nur am Rand der Anfrage entfernt.
const FUELL: &[&str] = &[
    "von", "vom", "mit", "aus", "in", "im", "zum", "zur", "ueber", "der", "die", "das", "den",
    "dem", "of", "from", "with", "about",
];

pub fn zerlegen(eingabe: &str) -> Zerlegt {
    let mut z = Zerlegt::default();
    let mut rest: Vec<&str> = Vec::new();
    for roh in eingabe.split_whitespace() {
        let wort = suchform(roh);
        match art_wort(wort.trim()) {
            Some((art, mimes)) => {
                if !z.arten.contains(&art) {
                    z.arten.push(art);
                }
                for m in mimes {
                    if !z.mimes.contains(m) {
                        z.mimes.push(m);
                    }
                }
                z.art_woerter.push(roh.to_string());
            }
            None => rest.push(roh),
        }
    }
    // Eine Art ohne MIME („dokumente“) neben einer mit („pdf“): Die Art
    // allein gilt dann für alles – kein MIME-Filter.
    let allgemein = z.arten.contains(&"file")
        && eingabe
            .split_whitespace()
            .filter_map(|w| art_wort(suchform(w).trim()))
            .any(|(art, mimes)| art == "file" && mimes.is_empty());
    if allgemein || z.arten.iter().any(|a| *a != "file") {
        z.mimes.clear();
    }
    if !z.art_woerter.is_empty() {
        while rest
            .first()
            .is_some_and(|w| FUELL.contains(&suchform(w).trim()))
        {
            rest.remove(0);
        }
        while rest
            .last()
            .is_some_and(|w| FUELL.contains(&suchform(w).trim()))
        {
            rest.pop();
        }
    }
    z.rest = rest.join(" ");
    z
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn art_woerter_werden_zum_filter() {
        let z = zerlegen("PDF Rechnung Waschmaschine");
        assert_eq!(z.arten, vec!["file"]);
        assert_eq!(z.mimes, vec!["application/pdf"]);
        assert_eq!(z.rest, "Rechnung Waschmaschine");
        assert_eq!(z.art_woerter, vec!["PDF"]);
    }

    #[test]
    fn fuellwoerter_am_rand_fallen_weg() {
        let z = zerlegen("Fotos von München");
        assert_eq!(z.arten, vec!["image"]);
        assert!(z.mimes.is_empty());
        assert_eq!(z.rest, "München");
        // Ohne Art-Wort bleibt alles stehen.
        assert_eq!(zerlegen("von der Leyen").rest, "von der Leyen");
    }

    #[test]
    fn mehrere_arten_und_umlaute() {
        let z = zerlegen("Präsentation oder Videos");
        assert_eq!(z.arten, vec!["file", "video"]);
        assert!(z.mimes.is_empty(), "gemischte Arten: kein MIME-Filter");
        assert_eq!(z.rest, "oder");
        let z = zerlegen("Excel PDF");
        assert_eq!(z.arten, vec!["file"]);
        assert_eq!(z.mimes.len(), TABELLE.len() + 1);
        assert_eq!(z.rest, "");
        let z = zerlegen("dokumente pdf");
        assert!(z.mimes.is_empty(), "„dokumente“ meint alle Dateien");
    }

    #[test]
    fn ohne_art_wort_bleibt_alles() {
        let z = zerlegen("Urlaub am Strand");
        assert_eq!(
            z,
            Zerlegt {
                rest: "Urlaub am Strand".into(),
                ..Default::default()
            }
        );
    }
}
