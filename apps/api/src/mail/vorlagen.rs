//! Die Mail-Vorlagen: schlicht, auf Deutsch, als Text und als HTML.
//!
//! Ein eigener kleiner Mechanismus statt einer Vorlagen-Bibliothek: `{{name}}`
//! wird durch den Wert ersetzt – im HTML maskiert, im Text roh. Mehr braucht
//! es für fünf kurze Mails nicht, und es kommt keine Abhängigkeit hinzu.
//! Unbekannte Platzhalter bleiben leer statt stehen zu bleiben: Ein
//! `{{link}}` in einer echten Mail sähe nach Fehler aus.

use serde_json::{Map, Value};

pub struct Gerendert {
    pub betreff: String,
    pub text: String,
    pub html: String,
}

struct Vorlage {
    betreff: &'static str,
    /// Absätze; jeder wird im HTML zu einem `<p>`.
    absaetze: &'static [&'static str],
    /// Beschriftung des Knopfs, falls die Mail einen Link hat.
    knopf: Option<&'static str>,
    schluss: &'static str,
}

fn vorlage(name: &str) -> Option<Vorlage> {
    Some(match name {
        "bestaetigen" => Vorlage {
            betreff: "Bitte bestätige deine E-Mail-Adresse",
            absaetze: &[
                "Hallo {{name}},",
                "bitte bestätige, dass diese Adresse zu deinem Konto bei Initiative gehört. Nur eine bestätigte Adresse kann später dein Passwort zurücksetzen.",
            ],
            knopf: Some("Adresse bestätigen"),
            schluss: "Der Link gilt 48 Stunden und nur einmal. Hast du das nicht veranlasst, kannst du diese Mail einfach ignorieren.",
        },
        "adresse_aendern_hinweis" => Vorlage {
            betreff: "Deine E-Mail-Adresse soll geändert werden",
            absaetze: &[
                "Hallo {{name}},",
                "für dein Konto bei Initiative wurde beantragt, die E-Mail-Adresse auf {{neu}} zu ändern. Wirksam wird das erst, wenn die neue Adresse bestätigt ist. Bis dahin bleibt diese Adresse zuständig.",
            ],
            knopf: None,
            schluss: "Warst du das nicht? Dann ändere bitte sofort dein Passwort in der App und melde dich bei einem Admin.",
        },
        "zuruecksetzen" => Vorlage {
            betreff: "Passwort zurücksetzen",
            absaetze: &[
                "Hallo {{name}},",
                "für dein Konto bei Initiative wurde ein neues Passwort angefordert. Über den Knopf setzt du es selbst.",
            ],
            knopf: Some("Neues Passwort setzen"),
            schluss: "Der Link gilt eine Stunde und nur einmal. Hast du das nicht angefordert, ignoriere diese Mail – dein bisheriges Passwort bleibt gültig.",
        },
        "passwort_geaendert" => Vorlage {
            betreff: "Dein Passwort wurde geändert",
            absaetze: &[
                "Hallo {{name}},",
                "das Passwort deines Kontos bei Initiative wurde gerade geändert ({{wie}}). Alle anderen Geräte wurden dabei abgemeldet.",
            ],
            knopf: None,
            schluss: "Warst du das nicht? Dann melde dich bitte sofort bei einem Admin.",
        },
        "notfall_code" => Vorlage {
            betreff: "Ein Admin hat einen Notfall-Code für dein Konto erstellt",
            absaetze: &[
                "Hallo {{name}},",
                "ein Admin hat für dein Konto bei Initiative einen Notfall-Code zum Zurücksetzen des Passworts erstellt. Das geschieht nur auf deine Bitte hin, nach einer persönlichen Prüfung.",
            ],
            knopf: None,
            schluss: "Hast du nicht darum gebeten? Dann melde dich bitte sofort bei einem anderen Admin.",
        },
        _ => return None,
    })
}

/// HTML-maskieren: Werte kommen auch von Menschen (Anzeigename).
pub fn maskieren(roh: &str) -> String {
    let mut aus = String::with_capacity(roh.len());
    for zeichen in roh.chars() {
        match zeichen {
            '&' => aus.push_str("&amp;"),
            '<' => aus.push_str("&lt;"),
            '>' => aus.push_str("&gt;"),
            '"' => aus.push_str("&quot;"),
            '\'' => aus.push_str("&#39;"),
            anderes => aus.push(anderes),
        }
    }
    aus
}

/// `{{name}}` ersetzen. Ein ersetzter Wert wird nicht noch einmal nach
/// Platzhaltern durchsucht – ein Anzeigename `{{link}}` bleibt Text.
fn fuellen(vorlage: &str, werte: &Map<String, Value>, html: bool) -> String {
    let mut aus = String::with_capacity(vorlage.len() + 64);
    let mut rest = vorlage;
    while let Some(anfang) = rest.find("{{") {
        aus.push_str(&rest[..anfang]);
        let nach = &rest[anfang + 2..];
        let Some(ende) = nach.find("}}") else {
            aus.push_str(&rest[anfang..]);
            return aus;
        };
        let wert = match werte.get(nach[..ende].trim()) {
            Some(Value::String(text)) => text.clone(),
            Some(Value::Null) | None => String::new(),
            Some(anderes) => anderes.to_string(),
        };
        if html {
            aus.push_str(&maskieren(&wert));
        } else {
            aus.push_str(&wert);
        }
        rest = &nach[ende + 2..];
    }
    aus.push_str(rest);
    aus
}

/// Eine Mail fertig machen. `None` für eine unbekannte Vorlage.
pub fn rendern(name: &str, werte: &Value, link: Option<&str>) -> Option<Gerendert> {
    let vorlage = vorlage(name)?;
    let leer = Map::new();
    let werte = werte.as_object().unwrap_or(&leer);

    let mut text = String::new();
    let mut html = String::new();
    for absatz in vorlage.absaetze {
        text.push_str(&fuellen(absatz, werte, false));
        text.push_str("\n\n");
        html.push_str("<p style=\"margin:0 0 16px\">");
        html.push_str(&fuellen(absatz, werte, true));
        html.push_str("</p>");
    }
    if let (Some(knopf), Some(link)) = (vorlage.knopf, link) {
        text.push_str(&format!("{knopf}:\n{link}\n\n"));
        let link = maskieren(link);
        html.push_str(&format!(
            "<p style=\"margin:24px 0\"><a href=\"{link}\" style=\"background:#5b5bd6;color:#fff;\
             padding:12px 20px;border-radius:10px;text-decoration:none;display:inline-block\">{knopf}</a></p>\
             <p style=\"margin:0 0 16px;font-size:13px;color:#555\">Falls der Knopf nicht geht, kopiere diese Adresse in den Browser:<br>\
             <span style=\"word-break:break-all\">{link}</span></p>"
        ));
    }
    let schluss = fuellen(vorlage.schluss, werte, false);
    text.push_str(&schluss);
    text.push_str("\n\n– Initiative\n");
    html.push_str(&format!(
        "<p style=\"margin:0 0 16px;color:#555\">{}</p><p style=\"margin:0;color:#888;font-size:13px\">– Initiative</p>",
        maskieren(&schluss)
    ));

    let betreff = fuellen(vorlage.betreff, werte, false);
    let html = format!(
        "<!doctype html><html lang=\"de\"><head><meta charset=\"utf-8\"><title>{}</title></head>\
         <body style=\"margin:0;padding:24px;background:#f4f4f7;font-family:system-ui,-apple-system,Segoe UI,sans-serif;\
         color:#1c1c1e;line-height:1.5\"><div style=\"max-width:520px;margin:0 auto;background:#fff;border-radius:14px;\
         padding:28px\">{html}</div></body></html>",
        maskieren(&betreff)
    );
    Some(Gerendert {
        betreff,
        text,
        html,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn werte_werden_im_html_maskiert_und_nicht_erneut_ersetzt() {
        let mail = rendern(
            "bestaetigen",
            &json!({ "name": "<b>Tim</b> {{link}}" }),
            Some("https://app.example/email-bestaetigen#t=abc&x=1"),
        )
        .unwrap();
        assert!(mail.html.contains("&lt;b&gt;Tim&lt;/b&gt; {{link}}"));
        assert!(!mail.html.contains("<b>Tim"));
        assert!(mail.text.contains("<b>Tim</b> {{link}}"));
        assert!(mail.html.contains("#t=abc&amp;x=1"));
        assert!(mail.text.contains("#t=abc&x=1"));
    }

    #[test]
    fn alle_vorlagen_lassen_sich_rendern() {
        for name in [
            "bestaetigen",
            "adresse_aendern_hinweis",
            "zuruecksetzen",
            "passwort_geaendert",
            "notfall_code",
        ] {
            let mail = rendern(name, &json!({ "name": "A" }), Some("https://x")).unwrap();
            assert!(!mail.betreff.is_empty());
            assert!(!mail.text.contains("{{"), "{name}");
        }
        assert!(rendern("gibt-es-nicht", &json!({}), None).is_none());
    }
}
