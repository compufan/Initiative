//! Suchform und Such-Token – Zwilling von `packages/shared/src/suche/token.ts`.
//!
//! Drei Fassungen derselben Regel müssen Zeichen für Zeichen übereinstimmen:
//! diese, die TypeScript-Fassung (Oberfläche, später der blinde Index auf dem
//! Gerät) und die SQL-Funktion `suchform()` aus Migration 0078, auf der der
//! Trigramm-Index des Servers liegt. Alle drei prüfen sich an
//! `packages/shared/src/testdaten/suche_token.json`.
//!
//! **Suchform:** je Zeichen klein, dann falten (ä→ae, ö→oe, ü→ue, ß→ss, æ→ae,
//! œ→oe, þ→th, Akzente weg, zerlegtes a/o/u + U+0308 → ae/oe/ue, sonstige
//! verbindende Zeichen U+0300–U+036F weg), alles ausser Buchstaben und
//! Ziffern trennt Wörter (ein Leerzeichen, Ränder weg).
//!
//! **Token je Wort:** `w:<wort>`, `p:<anfang>` für jeden Wortanfang ab 2 (bis
//! 24) Zeichen, `t:<abc>` für jedes Trigramm im Wort. Ein verschlüsselter Chat
//! legte statt der Token ihren HMAC mit dem Chat-Schlüssel ab.
//!
//! **Anfrage und Relevanz:** jedes Wort ab 2 Zeichen ist ein Begriff, alle
//! müssen treffen. 2 Zeichen nur als Wortanfang, ab 3 auch mitten im Wort.
//! Punkte je Begriff: ganzes Wort 3, Wortanfang 2, Wortinneres 1; Summe, bei
//! Gleichstand die neuere Nachricht zuerst. Der Server rechnet genau das in
//! SQL auf der Suchform (`modules/messages.rs`, `search`).

use std::collections::BTreeSet;

/// Längster Wortanfang, der als Token abgelegt wird.
pub const MAX_PRAEFIX: usize = 24;
/// Mehr Begriffe je Anfrage wertet niemand aus.
pub const MAX_BEGRIFFE: usize = 8;

/// Ein Zeichen → ein Zeichen (Akzente). Gleiche Liste in TypeScript und SQL.
pub const EINFACH: &[(char, &str)] = &[
    ('a', "àáâãåāăą"),
    ('c', "çćĉċč"),
    ('d', "ďđð"),
    ('e', "èéêëēĕėęě"),
    ('g', "ĝğġģ"),
    ('h', "ĥħ"),
    ('i', "ìíîïĩīĭįı"),
    ('j', "ĵ"),
    ('k', "ķ"),
    ('l', "ĺļľŀł"),
    ('n', "ñńņň"),
    ('o', "òóôõøōŏő"),
    ('r', "ŕŗř"),
    ('s', "śŝşšș"),
    ('t', "ţťŧț"),
    ('u', "ùúûũūŭůűų"),
    ('w', "ŵ"),
    ('y', "ýÿŷ"),
    ('z', "źżž"),
];

fn mehrfach(c: char) -> Option<&'static str> {
    Some(match c {
        'ä' => "ae",
        'ö' => "oe",
        'ü' => "ue",
        'ß' => "ss",
        'æ' => "ae",
        'œ' => "oe",
        'þ' => "th",
        _ => return None,
    })
}

fn einfach(c: char) -> char {
    EINFACH
        .iter()
        .find(|(_, von)| von.contains(c))
        .map_or(c, |(nach, _)| *nach)
}

/// Kleingeschrieben, gefaltet, Wörter durch genau ein Leerzeichen getrennt.
pub fn suchform(eingabe: &str) -> String {
    let mut aus = String::with_capacity(eingabe.len());
    let mut vorher = '\0';
    let raus = |z: char, aus: &mut String| {
        if z == ' ' && (aus.is_empty() || aus.ends_with(' ')) {
            return;
        }
        aus.push(z);
    };
    for original in eingabe.chars() {
        for klein in original.to_lowercase() {
            if ('\u{300}'..='\u{36f}').contains(&klein) {
                if klein == '\u{308}' && matches!(vorher, 'a' | 'o' | 'u') {
                    raus('e', &mut aus);
                }
                vorher = klein;
                continue;
            }
            vorher = klein;
            if let Some(mehr) = mehrfach(klein) {
                for z in mehr.chars() {
                    raus(z, &mut aus);
                }
                continue;
            }
            let z = einfach(klein);
            raus(if z.is_alphanumeric() { z } else { ' ' }, &mut aus);
        }
    }
    while aus.ends_with(' ') {
        aus.pop();
    }
    aus
}

/// Alle Token eines Textes, sortiert und ohne Doppel.
pub fn token(eingabe: &str) -> Vec<String> {
    let mut menge = BTreeSet::new();
    let text = suchform(eingabe);
    for wort in text.split(' ').filter(|w| !w.is_empty()) {
        let z: Vec<char> = wort.chars().collect();
        menge.insert(format!("w:{wort}"));
        for laenge in 2..=z.len().min(MAX_PRAEFIX) {
            menge.insert(format!("p:{}", z[..laenge].iter().collect::<String>()));
        }
        for fenster in z.windows(3) {
            menge.insert(format!("t:{}", fenster.iter().collect::<String>()));
        }
    }
    menge.into_iter().collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Begriff {
    /// Das Wort in Suchform.
    pub wort: String,
    /// Nur als Wortanfang (2 Zeichen) statt überall im Wort.
    pub nur_anfang: bool,
    /// Diese Token müssen alle vorkommen.
    pub pflicht: Vec<String>,
}

/// Die Begriffe einer Anfrage: Wörter ab 2 Zeichen, ohne Doppel, höchstens 8.
pub fn anfrage(eingabe: &str) -> Vec<Begriff> {
    let mut begriffe: Vec<Begriff> = Vec::new();
    let text = suchform(eingabe);
    for wort in text.split(' ').filter(|w| !w.is_empty()) {
        let z: Vec<char> = wort.chars().collect();
        if z.len() < 2 || begriffe.iter().any(|b| b.wort == wort) {
            continue;
        }
        let begriff = if z.len() == 2 {
            Begriff {
                wort: wort.to_string(),
                nur_anfang: true,
                pflicht: vec![format!("p:{wort}")],
            }
        } else {
            let pflicht: BTreeSet<String> = z
                .windows(3)
                .map(|f| format!("t:{}", f.iter().collect::<String>()))
                .collect();
            Begriff {
                wort: wort.to_string(),
                nur_anfang: false,
                pflicht: pflicht.into_iter().collect(),
            }
        };
        begriffe.push(begriff);
        if begriffe.len() >= MAX_BEGRIFFE {
            break;
        }
    }
    begriffe
}

/// Relevanz auf dem Klartext, wie der Server sie in SQL rechnet. `None`: kein Treffer.
pub fn bewerten(eingabe: &str, begriffe: &[Begriff]) -> Option<u32> {
    if begriffe.is_empty() {
        return None;
    }
    let s = format!(" {} ", suchform(eingabe));
    let mut summe = 0;
    for b in begriffe {
        summe += if s.contains(&format!(" {} ", b.wort)) {
            3
        } else if s.contains(&format!(" {}", b.wort)) {
            2
        } else if !b.nur_anfang && s.contains(&b.wort) {
            1
        } else {
            return None;
        };
    }
    Some(summe)
}

/// Relevanz aus Token (blinder Index). `None`: kein Treffer.
pub fn relevanz_aus_token(token: &BTreeSet<String>, begriffe: &[Begriff]) -> Option<u32> {
    if begriffe.is_empty() {
        return None;
    }
    let mut summe = 0;
    for b in begriffe {
        if !b.pflicht.iter().all(|t| token.contains(t)) {
            return None;
        }
        let anfang: String = b.wort.chars().take(MAX_PRAEFIX).collect();
        summe += if token.contains(&format!("w:{}", b.wort)) {
            3
        } else if token.contains(&format!("p:{anfang}")) {
            2
        } else {
            1
        };
    }
    Some(summe)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn daten() -> Value {
        let roh = include_str!("../../../packages/shared/src/testdaten/suche_token.json");
        serde_json::from_str(roh).expect("JSON")
    }

    #[test]
    fn suchform_und_token_wie_typescript() {
        let d = daten();
        let faelle = d["faelle"].as_array().unwrap();
        assert!(faelle.len() > 20);
        for fall in faelle {
            let text = fall["text"].as_str().unwrap();
            assert_eq!(
                suchform(text),
                fall["suchform"].as_str().unwrap(),
                "{text:?}"
            );
            let erwartet: Vec<String> = fall["token"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| t.as_str().unwrap().to_string())
                .collect();
            assert_eq!(token(text), erwartet, "{text:?}");
        }
    }

    #[test]
    fn anfrage_und_relevanz_wie_typescript() {
        let d = daten();
        let texte: Vec<&str> = d["faelle"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f["text"].as_str().unwrap())
            .collect();
        for fall in d["anfragen"].as_array().unwrap() {
            let eingabe = fall["anfrage"].as_str().unwrap();
            let begriffe = anfrage(eingabe);
            let erwartet = fall["begriffe"].as_array().unwrap();
            assert_eq!(begriffe.len(), erwartet.len(), "{eingabe}");
            for (b, e) in begriffe.iter().zip(erwartet) {
                assert_eq!(b.wort, e["wort"].as_str().unwrap());
                assert_eq!(b.nur_anfang, e["art"] == "praefix");
                let pflicht: Vec<&str> = e["pflicht"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|t| t.as_str().unwrap())
                    .collect();
                assert_eq!(b.pflicht, pflicht, "{eingabe}");
            }
            for text in &texte {
                let treffer = fall["treffer"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|t| t["text"].as_str() == Some(text));
                let rel = treffer
                    .and_then(|t| t["relevanz"].as_u64())
                    .map(|r| r as u32);
                let rel_t = treffer
                    .and_then(|t| t["relevanzToken"].as_u64())
                    .map(|r| r as u32);
                assert_eq!(bewerten(text, &begriffe), rel, "{eingabe} in {text:?}");
                let menge: BTreeSet<String> = token(text).into_iter().collect();
                assert_eq!(
                    relevanz_aus_token(&menge, &begriffe),
                    rel_t,
                    "{eingabe} in {text:?}"
                );
            }
        }
    }
}
