//! Die Mail-Vorlagen: schlicht, auf Deutsch, als Text und als HTML.
//!
//! Ein eigener kleiner Mechanismus statt einer Vorlagen-Bibliothek: `{{name}}`
//! wird durch den Wert ersetzt – im HTML maskiert, im Text roh. Mehr braucht
//! es für zwei Dutzend kurze Mails nicht, und es kommt keine Abhängigkeit hinzu.
//! Unbekannte Platzhalter bleiben leer statt stehen zu bleiben: Ein
//! `{{link}}` in einer echten Mail sähe nach Fehler aus.

use serde_json::{Map, Value};

use crate::sprache::Sprache;

pub struct Gerendert {
    pub betreff: String,
    pub text: String,
    pub html: String,
}

/// Was unter einer Mail steht: warum sie kommt und ob man sie abbestellen kann.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Fuss {
    /// Bestätigen, Reset, Notfall-Code: ausgelöst von der Person selbst.
    Keine,
    /// Sicherheitshinweise – nicht abschaltbar, und das steht dabei.
    Sicherheit,
    /// Alles, was sich unter Einstellungen → E-Mails abbestellen lässt.
    Abschaltbar,
    /// Auf eigenen Wunsch (Datenexport, Löschbestätigung).
    Wunsch,
}

struct Vorlage {
    betreff: &'static str,
    /// Absätze; jeder wird im HTML zu einem `<p>`.
    absaetze: &'static [&'static str],
    /// Ob nach den Absätzen die Liste `zeilen` (Werte) folgt – Termindetails,
    /// Chats der Zusammenfassung, Salden.
    liste: bool,
    /// Beschriftung des Knopfs, falls die Mail einen Link hat.
    knopf: Option<&'static str>,
    schluss: &'static str,
    fuss: Fuss,
}

const fn v(
    betreff: &'static str,
    absaetze: &'static [&'static str],
    knopf: Option<&'static str>,
    schluss: &'static str,
    fuss: Fuss,
) -> Vorlage {
    Vorlage {
        betreff,
        absaetze,
        liste: false,
        knopf,
        schluss,
        fuss,
    }
}

const fn mit_liste(vorlage: Vorlage) -> Vorlage {
    Vorlage {
        liste: true,
        ..vorlage
    }
}

/// Alle Vorlagen – für Tests und Doku.
pub const ALLE: &[&str] = &[
    "bestaetigen",
    "adresse_aendern_hinweis",
    "zuruecksetzen",
    "passwort_geaendert",
    "notfall_code",
    "sicherheit_anmeldung",
    "email_geaendert",
    "passkey_hinzugefuegt",
    "passkey_entfernt",
    "zweiter_faktor_an",
    "zweiter_faktor_aus",
    "zweiter_faktor_ersatzcode",
    "zweiter_faktor_ersatzcodes_neu",
    "termin_einladung",
    "termin_aenderung",
    "termin_absage",
    "termin_erinnerung",
    "zusammenfassung",
    "ausgaben_monat",
    "beitrag_offen",
    "kasse_wochenbericht",
    "verwaltung_meldung",
    "verwaltung_fehlermeldung",
    "verwaltung_beitritt",
    "betrieb_platte",
    "betrieb_sicherung",
    "betrieb_storage_box",
    "betrieb_sicherung_fehlt",
    "betrieb_fehler",
    "datenexport",
    "konto_geloescht",
    "bot_nachricht",
    "rundmail",
    "ausleihe_erinnerung",
    "tresor_verwaltung",
];

fn vorlage(name: &str) -> Option<Vorlage> {
    use Fuss::*;
    Some(match name {
        "bestaetigen" => v(
            "Bitte bestätige deine E-Mail-Adresse",
            &[
                "Hallo {{name}},",
                "bitte bestätige, dass diese Adresse zu deinem Konto bei {{app_name}} gehört. Nur eine bestätigte Adresse kann später dein Passwort zurücksetzen.",
            ],
            Some("Adresse bestätigen"),
            "Der Link gilt 48 Stunden und nur einmal. Hast du das nicht veranlasst, kannst du diese Mail einfach ignorieren.",
            Keine,
        ),
        "adresse_aendern_hinweis" => v(
            "Deine E-Mail-Adresse soll geändert werden",
            &[
                "Hallo {{name}},",
                "für dein Konto bei {{app_name}} wurde beantragt, die E-Mail-Adresse auf {{neu}} zu ändern. Wirksam wird das erst, wenn die neue Adresse bestätigt ist. Bis dahin bleibt diese Adresse zuständig.",
            ],
            None,
            "Warst du das nicht? Dann ändere bitte sofort dein Passwort in der App und melde dich bei einem Admin.",
            Sicherheit,
        ),
        "zuruecksetzen" => v(
            "Passwort zurücksetzen",
            &[
                "Hallo {{name}},",
                "für dein Konto bei {{app_name}} wurde ein neues Passwort angefordert. Über den Knopf setzt du es selbst.",
            ],
            Some("Neues Passwort setzen"),
            "Der Link gilt eine Stunde und nur einmal. Hast du das nicht angefordert, ignoriere diese Mail – dein bisheriges Passwort bleibt gültig.",
            Keine,
        ),
        "passwort_geaendert" => v(
            "Dein Passwort wurde geändert",
            &[
                "Hallo {{name}},",
                "das Passwort deines Kontos bei {{app_name}} wurde am {{zeit}} geändert ({{wie}}). Alle anderen Geräte wurden dabei abgemeldet.",
            ],
            Some("Angemeldete Geräte ansehen"),
            "Warst du das nicht? Dann melde dich bitte sofort bei einem Admin.",
            Sicherheit,
        ),
        "notfall_code" => v(
            "Ein Admin hat einen Notfall-Code für dein Konto erstellt",
            &[
                "Hallo {{name}},",
                "ein Admin hat für dein Konto bei {{app_name}} einen Notfall-Code zum Zurücksetzen des Passworts erstellt. Wer ihn einlöst, setzt ein neues Passwort und schaltet einen eingeschalteten zweiten Faktor (Authenticator-App) ab. Das geschieht nur auf deine Bitte hin, nach einer persönlichen Prüfung.",
            ],
            None,
            "Hast du nicht darum gebeten? Dann melde dich bitte sofort bei einem anderen Admin.",
            Sicherheit,
        ),
        "sicherheit_anmeldung" => v(
            "Neue Anmeldung auf {{geraet}}",
            &[
                "Hallo {{name}},",
                "dein Konto bei {{app_name}} wurde am {{zeit}} auf einem Gerät angemeldet, das wir bisher nicht kannten: {{geraet}}.",
                "Warst du das selbst, ist alles in Ordnung – du musst nichts tun.",
            ],
            Some("Warst du das nicht? Geräte abmelden"),
            "Warst du es nicht, melde dort das fremde Gerät ab und ändere dein Passwort. Wir erkennen Geräte nur grob an Browser und System, nicht an Standort oder IP-Adresse.",
            Sicherheit,
        ),
        "email_geaendert" => v(
            "Deine E-Mail-Adresse wurde geändert",
            &[
                "Hallo {{name}},",
                "die E-Mail-Adresse deines Kontos bei {{app_name}} wurde am {{zeit}} auf {{neu}} geändert. An diese Adresse hier gehen ab jetzt keine Mails mehr.",
            ],
            None,
            "Warst du das nicht? Dann melde dich bitte sofort bei einem Admin – er kann dir nach persönlicher Prüfung einen Notfall-Code geben.",
            Sicherheit,
        ),
        "passkey_hinzugefuegt" => v(
            "Neuer Passkey für dein Konto",
            &[
                "Hallo {{name}},",
                "deinem Konto bei {{app_name}} wurde am {{zeit}} ein Passkey hinzugefügt: „{{bezeichnung}}“. Mit ihm kann man sich ohne Passwort anmelden.",
            ],
            Some("Passkeys ansehen"),
            "Warst du das nicht? Dann entferne den Passkey sofort, ändere dein Passwort und melde dich bei einem Admin.",
            Sicherheit,
        ),
        "passkey_entfernt" => v(
            "Ein Passkey wurde entfernt",
            &[
                "Hallo {{name}},",
                "von deinem Konto bei {{app_name}} wurde am {{zeit}} der Passkey „{{bezeichnung}}“ entfernt.",
            ],
            Some("Passkeys ansehen"),
            "Warst du das nicht? Dann ändere bitte dein Passwort und melde dich bei einem Admin.",
            Sicherheit,
        ),
        "zweiter_faktor_an" => v(
            "Zweiter Faktor eingeschaltet",
            &[
                "Hallo {{name}},",
                "für dein Konto bei {{app_name}} wurde am {{zeit}} der zweite Faktor (Authenticator-App) eingeschaltet. Bei der Anmeldung mit Passwort fragt die App ab jetzt zusätzlich nach dem Code.",
            ],
            Some("Sicherheit ansehen"),
            "Warst du das nicht? Dann melde dich bitte sofort bei einem Admin.",
            Sicherheit,
        ),
        "zweiter_faktor_aus" => v(
            "Zweiter Faktor abgeschaltet",
            &[
                "Hallo {{name}},",
                "für dein Konto bei {{app_name}} wurde am {{zeit}} der zweite Faktor (Authenticator-App) abgeschaltet ({{wie}}). Zum Anmelden genügt jetzt wieder das Passwort.",
            ],
            Some("Wieder einschalten"),
            "Warst du das nicht? Dann ändere bitte sofort dein Passwort und melde dich bei einem Admin.",
            Sicherheit,
        ),
        "zweiter_faktor_ersatzcode" => v(
            "Ein Ersatzcode wurde benutzt",
            &[
                "Hallo {{name}},",
                "dein Konto bei {{app_name}} wurde am {{zeit}} mit einem deiner Ersatzcodes für den zweiten Faktor angemeldet. Dieser Code gilt jetzt nicht mehr.",
            ],
            Some("Ersatzcodes ansehen"),
            "Warst du das nicht? Dann ändere sofort dein Passwort, erzeuge neue Ersatzcodes und melde dich bei einem Admin.",
            Sicherheit,
        ),
        "zweiter_faktor_ersatzcodes_neu" => v(
            "Neue Ersatzcodes erzeugt",
            &[
                "Hallo {{name}},",
                "für dein Konto bei {{app_name}} wurden am {{zeit}} neue Ersatzcodes für den zweiten Faktor erzeugt. Die alten gelten nicht mehr.",
            ],
            Some("Sicherheit ansehen"),
            "Warst du das nicht? Dann ändere bitte sofort dein Passwort und melde dich bei einem Admin.",
            Sicherheit,
        ),
        "termin_einladung" => mit_liste(v(
            "Einladung: {{titel}}",
            &["Hallo {{name}},", "{{von}} lädt dich zu „{{titel}}“ ein."],
            Some("In der App ansehen und antworten"),
            "Im Anhang liegt der Termin als Kalenderdatei (.ics). Zu- oder Absagen bitte in der App – eine Antwort aus dem Mailprogramm erreicht uns nicht.",
            Abschaltbar,
        )),
        "termin_aenderung" => mit_liste(v(
            "Geändert: {{titel}}",
            &[
                "Hallo {{name}},",
                "der Termin „{{titel}}“ wurde geändert. So sieht er jetzt aus:",
            ],
            Some("In der App ansehen"),
            "Die Kalenderdatei im Anhang aktualisiert den Eintrag in deinem Kalender.",
            Abschaltbar,
        )),
        "termin_absage" => mit_liste(v(
            "Abgesagt: {{titel}}",
            &[
                "Hallo {{name}},",
                "der Termin „{{titel}}“ findet nicht statt{{grund}}.",
            ],
            None,
            "Die Kalenderdatei im Anhang nimmt den Eintrag aus deinem Kalender.",
            Abschaltbar,
        )),
        "termin_erinnerung" => mit_liste(v(
            "Erinnerung: {{titel}} beginnt in {{vorlauf}}",
            &["Hallo {{name}},", "„{{titel}}“ beginnt in {{vorlauf}}."],
            Some("In der App ansehen"),
            "Viel Spass!",
            Abschaltbar,
        )),
        "zusammenfassung" => mit_liste(v(
            "{{anzahl}} ungelesene Nachrichten in {{app_name}}",
            &[
                "Hallo {{name}},",
                "seit du zuletzt reingeschaut hast, warten {{anzahl}} ungelesene Nachrichten in {{chats}} auf dich:",
            ],
            Some("{{app_name}} öffnen"),
            "Stummgeschaltete Chats, selbstlöschende und einmal ansehbare Nachrichten zählen hier nicht mit.",
            Abschaltbar,
        )),
        "ausgaben_monat" => mit_liste(v(
            "Ausgaben: offene Beträge zum Monatsende",
            &[
                "Hallo {{name}},",
                "zum Ende von {{monat}} sind diese Beträge noch offen:",
            ],
            Some("Ausgaben ansehen"),
            "Beglichen wird in der App – dort findest du auch die Einzelposten.",
            Abschaltbar,
        )),
        "beitrag_offen" => mit_liste(v(
            "Kasse „{{chat}}“: Dein Beitrag ist offen",
            &[
                "Hallo {{name}},",
                "in der Kasse von „{{chat}}“ ist bei dir noch {{summe}} offen:",
            ],
            Some("Kasse ansehen"),
            "Schon bezahlt? Dann tippe in der App auf „Ich habe bezahlt“ – der Kassenwart bestätigt es.",
            Abschaltbar,
        )),
        "kasse_wochenbericht" => mit_liste(v(
            "Kasse „{{chat}}“: Wochenbericht",
            &[
                "Hallo {{name}},",
                "in der Kasse von „{{chat}}“ haben {{anzahl}} Mitglieder offene Beiträge ({{summe}}). Gemeldete Zahlungen, die auf deine Bestätigung warten: {{meldungen}}.",
            ],
            Some("Kasse öffnen"),
            "Den Wochenbericht schaltest du in der Kasse unter „Einstellungen“ ab.",
            Abschaltbar,
        )),
        "verwaltung_meldung" => v(
            "Neue Meldung in {{app_name}}",
            &[
                "Hallo {{name}},",
                "jemand hat gerade etwas gemeldet (Grund: {{grund}}). Bitte sieh dir die Meldung in der Verwaltung an.",
            ],
            Some("Zur Verwaltung"),
            "Den Inhalt der Meldung schicken wir bewusst nicht per Mail.",
            Abschaltbar,
        ),
        "verwaltung_fehlermeldung" => v(
            "Neue Fehlermeldung in {{app_name}}",
            &[
                "Hallo {{name}},",
                "jemand hat über „Fehler melden“ in der App ein Problem gemeldet. Beschreibung, Gerätedaten und ein mögliches Bildschirmfoto findest du in der Verwaltung unter „Fehlermeldungen“.",
            ],
            Some("Zur Verwaltung"),
            "Den Inhalt der Meldung schicken wir bewusst nicht per Mail. Kommen viele Meldungen auf einmal, schreiben wir seltener – die Meldungen selbst stehen alle in der Verwaltung.",
            Abschaltbar,
        ),
        "verwaltung_beitritt" => v(
            "Beitrittsanfrage für {{gruppe}}",
            &[
                "Hallo {{name}},",
                "jemand möchte der Gruppe „{{gruppe}}“ beitreten. Als Admin der Gruppe entscheidest du in der App.",
            ],
            Some("Anfrage ansehen"),
            "Wer anfragt, siehst du in der App.",
            Abschaltbar,
        ),
        "betrieb_platte" => v(
            "Platte fast voll: {{belegt}} % belegt",
            &[
                "Hallo {{name}},",
                "auf dem Server sind {{belegt}} % der Platte belegt (frei: {{frei}}). Die Warnschwelle liegt bei {{schwelle}} %.",
                "Bitte Platz schaffen oder die Storage Box einrichten (KALT_TREIBER), bevor Uploads scheitern.",
            ],
            None,
            "Diese Warnung kommt höchstens einmal am Tag.",
            Abschaltbar,
        ),
        "betrieb_sicherung" => v(
            "Sicherung gescheitert: {{art}}",
            &[
                "Hallo {{name}},",
                "die Sicherung „{{art}}“ ist am {{zeit}} gescheitert.{{hinweis}}",
                "Bitte auf dem Server nachsehen: journalctl -u initiative-backup --since today",
            ],
            None,
            "Bis eine Sicherung wieder klappt, ist der letzte Stand ungesichert.",
            Abschaltbar,
        ),
        "betrieb_storage_box" => v(
            "Storage Box nicht erreichbar",
            &[
                "Hallo {{name}},",
                "die kalte Ablage (Storage Box) antwortet seit {{seit}} nicht. Der Auslagerungsdienst wartet und versucht es mit wachsenden Abständen erneut.",
                "Dateien, die nur dort liegen, lassen sich solange nicht öffnen. Prüfe Erreichbarkeit und Zugangsdaten (Verwaltung → Kaltablage prüfen).",
            ],
            None,
            "Diese Meldung kommt höchstens zweimal am Tag.",
            Abschaltbar,
        ),
        "betrieb_sicherung_fehlt" => v(
            "Keine Sicherung seit {{stunden}} Stunden",
            &[
                "Hallo {{name}},",
                "die letzte erfolgreiche Sicherung (backup.sh) wurde vor {{stunden}} Stunden gemeldet ({{zuletzt}}). Sie läuft sonst stündlich.",
                "Bitte auf dem Server nachsehen: systemctl list-timers initiative-backup.timer und journalctl -u initiative-backup --since yesterday",
            ],
            None,
            "Bis eine Sicherung wieder klappt, ist der letzte Stand ungesichert.",
            Abschaltbar,
        ),
        "betrieb_fehler" => v(
            "Viele Fehler auf dem Server: {{anzahl}} in {{minuten}} Minuten",
            &[
                "Hallo {{name}},",
                "die App hat in den letzten {{minuten}} Minuten {{anzahl}} Fehler protokolliert. Am häufigsten: {{orte}}.",
                "Details: Einstellungen → Verwaltung → Übersicht, oder auf dem Server: docker compose logs --since 30m api",
            ],
            None,
            "Diese Meldung kommt höchstens alle sechs Stunden.",
            Abschaltbar,
        ),
        "tresor_verwaltung" => v(
            "Dein Tresor wurde {{aktion}}",
            &[
                "Hallo {{name}},",
                "die Verwaltung von {{app_name}} hat am {{zeit}} deinen Tresor {{aktion}}. Begründung: {{grund}}",
                "Hineinsehen kann dabei niemand – der Inhalt ist auf deinen Geräten verschlüsselt.",
            ],
            Some("Tresor ansehen"),
            "Fragen dazu? Melde dich bei der Verwaltung deiner Gemeinschaft.",
            Sicherheit,
        ),
        "datenexport" => v(
            "Dein Datenexport ist fertig",
            &[
                "Hallo {{name}},",
                "der Export deiner Daten bei {{app_name}} ist fertig. Abrufen kannst du ihn über den Knopf – nur, wenn du in der App angemeldet bist.",
            ],
            Some("Export herunterladen"),
            "Der Link gilt 24 Stunden und nur einmal. Danach wird der Export gelöscht; du kannst jederzeit einen neuen anfordern.",
            Wunsch,
        ),
        "konto_geloescht" => v(
            "Dein Konto wurde gelöscht",
            &[
                "Hallo {{name}},",
                "dein Konto bei {{app_name}} wurde am {{zeit}} gelöscht. Deine Profildaten, Einstellungen, Geräte und Mitgliedschaften sind entfernt; Nachrichten in gemeinsamen Chats bleiben ohne Absender stehen.",
            ],
            None,
            "Diese Adresse speichern wir danach nicht weiter – dies ist die letzte Mail. Warst du das nicht, melde dich bitte bei einem Admin.",
            Wunsch,
        ),
        // Rundmail der Gruppe (`modules::messages::rundmail`): Betreff und Text
        // vom Admin, maskiert wie jeder Wert; unten der Link zum Abbestellen.
        "rundmail" => v(
            "📣 {{betreff}}",
            &["Hallo {{name}},", "{{text}}", "– {{absender}} für „{{gruppe}}“"],
            Some("In der App öffnen"),
            "Du bekommst diese Rundmail als Mitglied von „{{gruppe}}“. Keine Rundmails mehr aus dieser Gruppe: {{abmelden}}",
            Abschaltbar,
        ),
        // Bot-Aktion „E-Mail senden“: Betreff und Text kommen aus der Regel
        // (Platzhalter schon gefüllt), maskiert wie jeder Wert.
        "bot_nachricht" => v(
            "{{betreff}} (Bot „{{bot}}“)",
            &["Hallo {{name}},", "{{text}}"],
            Some("In der App öffnen"),
            "Automatische Nachricht des Bots „{{bot}}“ aus „{{chat}}“. Mails von Bots schaltest du unter Einstellungen → E-Mails → „E-Mails von Bots“ ab.",
            Abschaltbar,
        ),
        // Ausleihe: Erinnerung vor der Rückgabe und „überfällig“ (Einstellung
        // „Erinnerungen“); Betreff und Text kommen aus `services::ausleihe`.
        "ausleihe_erinnerung" => v(
            "Ausleihe: {{betreff}}",
            &["Hallo {{name}},", "{{text}}"],
            Some("In der App ansehen"),
            "Erinnerungen per Mail schaltest du unter Einstellungen → E-Mails ab.",
            Abschaltbar,
        ),
        _ => return None,
    })
}

/// Ob sich eine Vorlage unter Einstellungen → E-Mails abbestellen lässt.
pub fn abschaltbar(name: &str) -> bool {
    vorlage(name).is_some_and(|v| v.fuss == Fuss::Abschaltbar)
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
            // Zeilen eines freien Texts (Rundmail, Bot) bleiben Zeilen.
            aus.push_str(&maskieren(&wert).replace('\n', "<br>"));
        } else {
            aus.push_str(&wert);
        }
        rest = &nach[ende + 2..];
    }
    aus.push_str(rest);
    aus
}

/// Eine Mail fertig machen. `None` für eine unbekannte Vorlage.
/// Werte, die der Server selbst schreibt (Datum, Dauer, Betrag). Alles andere
/// – Titel, Namen, Gründe – stammt von Menschen und bleibt.
const BAUSTEINE: &[&str] = &[
    "zeit", "wie", "aktion", "vorlauf", "geraet", "monat", "summe", "zuletzt", "seit", "art",
    "chats",
];

fn werte_englisch(werte: &mut Map<String, Value>) {
    for (name, wert) in werte.iter_mut() {
        match wert {
            Value::String(text) if BAUSTEINE.contains(&name.as_str()) => {
                *text = crate::sprache::baustein_englisch(text);
            }
            // Feste Zusätze („ – er wurde gelöscht“), sonst unverändert.
            Value::String(text) if name == "grund" || name == "hinweis" => {
                *text = crate::sprache::fuer(Sprache::En, text);
            }
            Value::Array(zeilen) if name == "zeilen" => {
                for zeile in zeilen {
                    if let Value::String(text) = zeile {
                        *text = zeile_englisch(text);
                    }
                }
            }
            _ => {}
        }
    }
}

/// „Wann: Mo, 24.08.2026“ – oder „Verein: 3 neue Nachrichten“, wo nur der
/// hintere Teil vom Server stammt.
fn zeile_englisch(zeile: &str) -> String {
    if let Some(ganz) = crate::sprache::englisch(zeile) {
        return ganz;
    }
    match zeile.rsplit_once(": ") {
        Some((name, rest)) => format!("{name}: {}", crate::sprache::fuer(Sprache::En, rest)),
        None => zeile.to_string(),
    }
}

pub fn rendern(name: &str, werte: &Value, link: Option<&str>) -> Option<Gerendert> {
    let vorlage = vorlage(name)?;
    // Der Name der Gemeinschaft (`{{app_name}}`, Gruss am Ende): den setzt der
    // Versand je Instanz (`instanzen::name_von`); ohne Angabe wie bisher.
    let mut werte = werte.as_object().cloned().unwrap_or_default();
    let app = werte
        .get("app_name")
        .and_then(Value::as_str)
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(crate::push::APP_TITEL)
        .to_string();
    werte.insert("app_name".into(), Value::String(app.clone()));
    let sprache = Sprache::aus_code(werte.get("sprache").and_then(Value::as_str).unwrap_or("de"));
    if sprache == Sprache::En {
        werte_englisch(&mut werte);
    }
    let werte = &werte;
    let in_sprache = |satz: &str| crate::sprache::fuer(sprache, satz);

    let mut text = String::new();
    let mut html = String::new();
    for absatz in vorlage.absaetze {
        let absatz = &in_sprache(absatz);
        text.push_str(&fuellen(absatz, werte, false));
        text.push_str("\n\n");
        html.push_str("<p style=\"margin:0 0 16px\">");
        html.push_str(&fuellen(absatz, werte, true));
        html.push_str("</p>");
    }
    if vorlage.liste {
        let zeilen: Vec<&str> = werte
            .get("zeilen")
            .and_then(Value::as_array)
            .map(|liste| liste.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        if !zeilen.is_empty() {
            html.push_str("<ul style=\"margin:0 0 16px;padding-left:20px\">");
            for zeile in zeilen {
                text.push_str(&format!("• {zeile}\n"));
                html.push_str(&format!("<li>{}</li>", maskieren(zeile)));
            }
            text.push('\n');
            html.push_str("</ul>");
        }
    }
    if let (Some(knopf), Some(link)) = (vorlage.knopf, link) {
        let knopf = fuellen(&in_sprache(knopf), werte, false);
        text.push_str(&format!("{knopf}:\n{link}\n\n"));
        let knopf = maskieren(&knopf);
        let link = maskieren(link);
        let falls = in_sprache("Falls der Knopf nicht geht, kopiere diese Adresse in den Browser:");
        html.push_str(&format!(
            "<p style=\"margin:24px 0\"><a href=\"{link}\" style=\"background:#5b5bd6;color:#fff;\
             padding:12px 20px;border-radius:10px;text-decoration:none;display:inline-block\">{knopf}</a></p>\
             <p style=\"margin:0 0 16px;font-size:13px;color:#555\">{falls}<br>\
             <span style=\"word-break:break-all\">{link}</span></p>"
        ));
    }
    let schluss = fuellen(&in_sprache(vorlage.schluss), werte, false);
    text.push_str(&schluss);
    text.push_str(&format!("\n\n– {app}\n"));
    html.push_str(&format!(
        "<p style=\"margin:0 0 16px;color:#555\">{}</p><p style=\"margin:0;color:#888;font-size:13px\">– {}</p>",
        maskieren(&schluss),
        maskieren(&app)
    ));
    // Warum die Mail kommt und wie man sie loswird – bei allem, was abschaltbar
    // ist, mit Link zu Einstellungen → E-Mails (`app_url` setzt der Versand).
    let einstellungen = format!(
        "{}/profil/einstellungen#emails",
        werte.get("app_url").and_then(Value::as_str).unwrap_or("")
    );
    let einstellungen = match werte.get("instanz").and_then(Value::as_str) {
        Some(slug) => crate::instanzen::marke_anhaengen(&einstellungen, slug),
        None => einstellungen,
    };
    let fuss = match vorlage.fuss {
        Fuss::Keine => None,
        Fuss::Sicherheit => Some(
            "Sicherheitshinweise bekommst du immer – sie lassen sich nicht abbestellen, damit du von Änderungen an deinem Konto erfährst.".to_string(),
        ),
        Fuss::Abschaltbar => Some(format!(
            "Du bekommst diese Mail, weil sie in deinen Einstellungen eingeschaltet ist. Abbestellen oder ändern: Einstellungen → E-Mails ({einstellungen})."
        )),
        Fuss::Wunsch => Some("Diese Mail geht auf deinen eigenen Wunsch hin raus.".to_string()),
    };
    if let Some(fuss) = fuss.map(|satz| in_sprache(&satz)) {
        text.push_str(&format!("\n--\n{fuss}\n"));
        html.push_str(&format!(
            "<hr style=\"border:none;border-top:1px solid #eee;margin:20px 0 12px\"><p style=\"margin:0;color:#888;font-size:12px\">{}</p>",
            maskieren(&fuss)
        ));
    }

    let betreff = fuellen(&in_sprache(vorlage.betreff), werte, false);
    let html = format!(
        "<!doctype html><html lang=\"{}\"><head><meta charset=\"utf-8\"><title>{}</title></head>\
         <body style=\"margin:0;padding:24px;background:#f4f4f7;font-family:system-ui,-apple-system,Segoe UI,sans-serif;\
         color:#1c1c1e;line-height:1.5\"><div style=\"max-width:520px;margin:0 auto;background:#fff;border-radius:14px;\
         padding:28px\">{html}</div></body></html>",
        sprache.code(),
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
    fn eine_weitere_instanz_gruesst_mit_ihrem_namen() {
        for name in ALLE {
            let mail = rendern(
                name,
                &json!({ "name": "A", "zeilen": ["eins"], "app_name": "Orden" }),
                Some("https://x"),
            )
            .unwrap();
            for teil in [&mail.betreff, &mail.text, &mail.html] {
                assert!(!teil.contains("Initiative"), "{name}: {teil}");
            }
            assert!(mail.text.contains("– Orden"), "{name}");
        }
        // Ohne Angabe wie bisher.
        let mail = rendern("bestaetigen", &json!({ "name": "A" }), Some("https://x")).unwrap();
        assert!(mail.text.contains("– Initiative"));
        let mail = rendern(
            "zusammenfassung",
            &json!({ "app_name": "Orden", "anzahl": 2 }),
            Some("https://x"),
        )
        .unwrap();
        assert!(mail.betreff.contains("in Orden"), "{}", mail.betreff);
        assert!(mail.text.contains("Orden öffnen"), "{}", mail.text);
    }

    #[test]
    fn alle_vorlagen_lassen_sich_rendern() {
        for name in ALLE {
            let mail = rendern(
                name,
                &json!({ "name": "A", "zeilen": ["eins"] }),
                Some("https://x"),
            )
            .unwrap();
            assert!(!mail.betreff.is_empty());
            assert!(!mail.text.contains("{{"), "{name}");
        }
        assert!(rendern("gibt-es-nicht", &json!({}), None).is_none());
    }

    #[test]
    fn abschaltbare_mails_nennen_den_weg_zu_den_einstellungen() {
        let mail = rendern(
            "zusammenfassung",
            &json!({ "name": "A", "app_url": "https://app.example", "zeilen": ["Chat <1>: 2"] }),
            None,
        )
        .unwrap();
        assert!(mail
            .text
            .contains("https://app.example/profil/einstellungen#emails"));
        assert!(mail.html.contains("Chat &lt;1&gt;: 2"));
        assert!(abschaltbar("zusammenfassung"));
        assert!(!abschaltbar("sicherheit_anmeldung"));
        let sicher = rendern("sicherheit_anmeldung", &json!({ "name": "A" }), None).unwrap();
        assert!(sicher.text.contains("nicht abbestellen"));
    }
}
