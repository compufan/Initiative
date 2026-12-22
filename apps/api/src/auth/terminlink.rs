//! Die unterschriebene Adresse, unter der ein einzelner Termin als `.ics`
//! abgeholt werden kann.
//!
//! # Warum überhaupt
//!
//! Früher war die Termin-Kennung selbst der Schlüssel: Wer sie kannte, bekam
//! den ganzen Termin ohne Anmeldung. Kennungen stehen aber in Adressen,
//! Protokollen und weitergeleiteten Nachrichten. Jetzt verlangt `event.ics`
//! eine Anmeldung – und für den Fall, dass die Datei von etwas geholt wird,
//! das keinen `Authorization`-Kopf mitschicken kann (Safari auf dem iPhone,
//! das die Datei an den Kalender weiterreicht, ein Mailprogramm), stellt die
//! App diese Karte aus.
//!
//! # Was darin steht
//!
//! Wie beim Fernsehticket `"{person}:{termin}"`: der **Termin**, damit die
//! Karte nichts anderes aufschliesst, und die **Person**, damit beim Abholen
//! nach der HEUTIGEN Lage gefragt wird, ob sie den Termin noch sehen darf.
//! Wer ausgeladen ist, bekommt mit einer alten Karte nichts mehr.
//!
//! # Wie lange
//!
//! Sieben Tage – lang genug für „später am Rechner in Outlook öffnen“, kurz
//! genug, dass ein weitergereichter Link von selbst verfällt.

use uuid::Uuid;

use super::jwt;

pub const TYP: &str = "termin-ics";
/// Sieben Tage – siehe Kopf.
pub const DAUER_S: i64 = 7 * 24 * 60 * 60;

/// Eine Karte für genau diese Person und genau diesen Termin.
pub fn ausstellen(user_id: Uuid, event_id: Uuid, secret: &str) -> String {
    jwt::encode(&format!("{user_id}:{event_id}"), TYP, secret, DAUER_S)
}

/// Wer hinter einer Karte steckt – oder `None`, wenn sie gefälscht,
/// abgelaufen, von anderem Typ oder auf einen anderen Termin ausgestellt ist.
pub fn inhaber(karte: &str, event_id: Uuid, secret: &str) -> Option<Uuid> {
    let claims = jwt::decode(karte, secret)?;
    if claims.typ != TYP {
        return None;
    }
    let (person, termin) = claims.sub.split_once(':')?;
    if Uuid::parse_str(termin).ok()? != event_id {
        return None;
    }
    Uuid::parse_str(person).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GEHEIM: &str = "test-secret-value-at-least-16-characters";

    #[test]
    fn eine_karte_nennt_ihre_person() {
        let person = Uuid::now_v7();
        let termin = Uuid::now_v7();
        let karte = ausstellen(person, termin, GEHEIM);
        assert_eq!(inhaber(&karte, termin, GEHEIM), Some(person));
    }

    #[test]
    fn eine_karte_gilt_nur_fuer_ihren_termin() {
        let karte = ausstellen(Uuid::now_v7(), Uuid::now_v7(), GEHEIM);
        assert_eq!(inhaber(&karte, Uuid::now_v7(), GEHEIM), None);
    }

    #[test]
    fn andere_karten_und_geheimnisse_zaehlen_nicht() {
        let person = Uuid::now_v7();
        let termin = Uuid::now_v7();
        let zugang = jwt::encode(&format!("{person}:{termin}"), "access", GEHEIM, 60);
        assert_eq!(inhaber(&zugang, termin, GEHEIM), None);
        let karte = ausstellen(person, termin, GEHEIM);
        assert_eq!(
            inhaber(&karte, termin, "ein-ganz-anderes-geheimnis-123"),
            None
        );
    }

    #[test]
    fn eine_abgelaufene_karte_zaehlt_nicht() {
        let person = Uuid::now_v7();
        let termin = Uuid::now_v7();
        let alt = jwt::encode(&format!("{person}:{termin}"), TYP, GEHEIM, -10);
        assert_eq!(inhaber(&alt, termin, GEHEIM), None);
    }
}
