//! „Inhalt in Mitteilungen“: wie viel eine Mitteilung auf dem Sperrbildschirm
//! verrät – je Konto, für alle Arten von Mitteilungen.
//!
//! * `voll` – Absender und Text (Voreinstellung).
//! * `name` – nur wer bzw. was („Anna“, „Neuer Termin …“), kein Text.
//! * `nichts` – nur „Es gibt neue Nachrichten“. Alle diese Mitteilungen
//!   teilen sich einen `tag`, das Gerät fasst sie zu einer zusammen und
//!   zählt mit („… (4)“). Kein Name und kein Text in der Nutzlast. Bei
//!   Nachrichten stehen Chat- und Nachrichtenkennung darin (wie alles
//!   verschlüsselt bis zum Gerät): Damit zeigt das Gerät nichts, was schon
//!   gelesen ist.
//!
//! Angewandt wird es zentral beim Versand ([`super::PushService::send_to_users`]),
//! damit keine der vielen Stellen, die eine Mitteilung bauen, es vergessen
//! kann. Die Einstellung je Chat („Text in Mitteilungen“) wirkt wie bisher
//! schon beim Bauen und kann nur weiter einschränken.

use crate::dto::PushPayload;

/// Der `tag` aller zusammengefassten Mitteilungen (Stufe `nichts`).
pub const ZUSAMMEN_TAG: &str = "neu-zusammen";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Stufe {
    Voll,
    Name,
    Nichts,
}

/// Die Stufe aus den Einstellungen eines Kontos. Ohne `inhalt` gilt die alte
/// Einstellung `previews`: aus hiess schon bisher „kein Absender, kein Text“.
pub fn stufe(settings: &serde_json::Value) -> Stufe {
    let mitteilungen = settings.get("notifications");
    match mitteilungen
        .and_then(|m| m.get("inhalt"))
        .and_then(serde_json::Value::as_str)
    {
        Some("voll") => Stufe::Voll,
        Some("name") => Stufe::Name,
        Some("nichts") => Stufe::Nichts,
        _ => {
            let vorschau = mitteilungen
                .and_then(|m| m.get("previews"))
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(true);
            if vorschau {
                Stufe::Voll
            } else {
                Stufe::Nichts
            }
        }
    }
}

fn ist_nachricht(kind: &str) -> bool {
    kind.starts_with("message") || kind == "abwesenheit"
}

/// Die Nutzlast für eine Stufe. Anrufe klingeln weiter (Art und `tag`
/// bleiben, sonst ließe sich das Klingeln nicht beenden), verraten aber
/// in `nichts` nicht, wer anruft.
pub fn fuer_stufe(payload: &PushPayload, stufe: Stufe) -> PushPayload {
    let kind = payload.kind.as_str();
    if stufe == Stufe::Voll || kind == "test" {
        return payload.clone();
    }
    // „Anruf vorbei“ ersetzt nur die Klingel (gleicher `tag`) – ohne Namen.
    if kind.ends_with("-ende") {
        return if stufe == Stufe::Nichts {
            PushPayload {
                title: super::APP_TITEL.to_string(),
                body: "Anruf beendet".to_string(),
                ..payload.clone()
            }
        } else {
            payload.clone()
        };
    }
    let anruf = kind == "anruf" || kind == "gruppenanruf";
    match stufe {
        Stufe::Voll => payload.clone(),
        Stufe::Name => PushPayload {
            body: if anruf {
                "Eingehender Anruf"
            } else if ist_nachricht(kind) {
                "Neue Nachricht"
            } else {
                "Neue Mitteilung"
            }
            .to_string(),
            ..payload.clone()
        },
        Stufe::Nichts if anruf => PushPayload {
            title: super::APP_TITEL.to_string(),
            body: "Eingehender Anruf".to_string(),
            ..payload.clone()
        },
        Stufe::Nichts => PushPayload {
            title: super::APP_TITEL.to_string(),
            body: if ist_nachricht(kind) {
                "Es gibt neue Nachrichten"
            } else {
                "Es gibt Neuigkeiten"
            }
            .to_string(),
            tag: Some(ZUSAMMEN_TAG.to_string()),
            url: "/".to_string(),
            conversation_id: payload.conversation_id.filter(|_| ist_nachricht(kind)),
            message_id: payload.message_id.filter(|_| ist_nachricht(kind)),
            kind: payload.kind.clone(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use uuid::Uuid;

    fn nachricht() -> PushPayload {
        PushPayload {
            title: "Anna · Verein".into(),
            body: "Treffen um 8".into(),
            tag: Some("conversation:x".into()),
            url: "/chats/1?m=2".into(),
            conversation_id: Some(Uuid::nil()),
            message_id: Some(Uuid::nil()),
            kind: "message".into(),
        }
    }

    #[test]
    fn stufe_aus_einstellungen_und_alter_vorschau() {
        assert_eq!(stufe(&json!({})), Stufe::Voll);
        assert_eq!(
            stufe(&json!({"notifications": {"previews": false}})),
            Stufe::Nichts
        );
        assert_eq!(
            stufe(&json!({"notifications": {"previews": false, "inhalt": "name"}})),
            Stufe::Name
        );
        assert_eq!(
            stufe(&json!({"notifications": {"inhalt": "nichts"}})),
            Stufe::Nichts
        );
        assert_eq!(
            stufe(&json!({"notifications": {"inhalt": "quatsch"}})),
            Stufe::Voll
        );
    }

    #[test]
    fn name_behaelt_absender_ohne_text() {
        let p = fuer_stufe(&nachricht(), Stufe::Name);
        assert_eq!(p.title, "Anna · Verein");
        assert_eq!(p.body, "Neue Nachricht");
        assert_eq!(p.conversation_id, Some(Uuid::nil()));
    }

    #[test]
    fn nichts_verraet_nichts_und_fasst_zusammen() {
        let p = fuer_stufe(&nachricht(), Stufe::Nichts);
        assert_eq!(p.title, crate::push::APP_TITEL);
        assert_eq!(p.body, "Es gibt neue Nachrichten");
        assert_eq!(p.tag.as_deref(), Some(ZUSAMMEN_TAG));
        assert_eq!(p.url, "/");
        // Nur die Kennungen – damit Gelesenes nicht mehr gezeigt wird.
        assert!(p.conversation_id.is_some() && p.message_id.is_some());
        let termin = PushPayload {
            kind: "event".into(),
            ..nachricht()
        };
        let t = fuer_stufe(&termin, Stufe::Nichts);
        assert!(t.conversation_id.is_none() && t.message_id.is_none());
        let roh = serde_json::to_string(&p).unwrap();
        assert!(!roh.contains("Anna") && !roh.contains("Treffen"));
    }

    #[test]
    fn anrufe_klingeln_weiter() {
        let anruf = PushPayload {
            kind: "anruf".into(),
            tag: Some("anruf:1".into()),
            ..nachricht()
        };
        let p = fuer_stufe(&anruf, Stufe::Nichts);
        assert_eq!(p.kind, "anruf");
        assert_eq!(p.tag.as_deref(), Some("anruf:1"));
        assert_eq!(p.body, "Eingehender Anruf");
        assert!(!p.title.contains("Anna"));
        let ende = PushPayload {
            kind: "anruf-ende".into(),
            ..nachricht()
        };
        let p = fuer_stufe(&ende, Stufe::Nichts);
        assert_eq!(p.tag.as_deref(), Some("conversation:x"));
        assert!(!p.title.contains("Anna"));
    }
}
