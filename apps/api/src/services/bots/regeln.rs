//! Das Regelwerk eines Bots – Form und Grenzen, ohne Datenbank.
//!
//! # Warum ein Graph, obwohl Stufe 1 nur Ketten baut
//!
//! Jede Aktion ist ein Knoten mit eigener `id`; `weiter` zeigt auf den
//! nächsten, `verzweigen` hat `dann` und `sonst`. Fehlt `weiter`, geht es mit
//! dem nächsten Eintrag der Liste weiter – genau das erzeugt der Assistent
//! („Wenn … / Und … / Dann …“). Der Knoten-Editor (Stufe 2) braucht damit
//! keine neue Datenform, nur eine andere Oberfläche auf dieselbe – dazu
//! kommen nur `ende` (ein Knoten ohne Nachfolger, der nicht der letzte der
//! Liste ist) und die Lage der Kästchen auf der Fläche (`lage`, `lagen`), die
//! der Server nur begrenzt und sonst nicht beachtet.
//!
//! # Ablauf mit Verbindungen (`kanten`)
//!
//! Der Knoten-Editor speichert verzweigte Regeln mit einer Liste von Kanten:
//! Bedingungen sind dann eigene Kästchen (`verzweigen`), jedes Kästchen darf
//! mehrere Ein- und Ausgänge haben, Zusammenflüsse sind UND (`alle`) oder
//! ODER (`eine`). Bedeutung und Ablauf: [`super::fluss`]. Ohne `kanten`
//! gilt die alte Form unverändert weiter.
//!
//! # Warum Kreise ein „Warten“ brauchen
//!
//! Ein Kreis im Graphen ist erlaubt, wenn er an einem „Auf Antwort warten“
//! anhält – das ist ein Fragebogen, der nachfragt. Ein Kreis ohne Warten
//! liefe bei jedem Auslösen bis [`super::SCHRITTE_MAX`] durch und schickte
//! dabei Nachrichten; `pruefen` lehnt ihn deshalb schon beim Speichern ab.
//!
//! # Warum keine regulären Ausdrücke
//!
//! Ein Muster, das jemand im Chat eintippt, läuft auf dem Server bei jeder
//! Nachricht. Ein unglücklicher regulärer Ausdruck („(a+)+$“) hält die CPU
//! sekundenlang fest (ReDoS), und eine Regex-Bibliothek wäre eine neue
//! Abhängigkeit. Stattdessen: Wörter und Platzhalter (`*` beliebig viel,
//! `?` genau ein Zeichen) mit einem Vergleich, dessen Aufwand höchstens
//! Textlänge × Musterlänge ist – beides begrenzt.
//!
//! Die Grenzen hier und im zod-Schema (`packages/shared/src/bots.ts`) sind
//! dieselben; der Server ist die Stelle, die zählt.

use serde::{Deserialize, Serialize};

pub const REGELN_MAX: usize = 20;
/// Kästchen je Regel (Schritte und Bedingungs-Kästchen zusammen).
pub const AKTIONEN_MAX: usize = 25;
pub const KANTEN_MAX: usize = 60;
/// Kennung des Auslösers in `kanten`.
pub const START: &str = "@start";
/// Verzögerung: 10 Sekunden bis 30 Tage.
pub const VERZOEGERUNG_MIN: u64 = 10;
pub const VERZOEGERUNG_MAX: u64 = 30 * 86_400;
pub const BEDINGUNGEN_MAX: usize = 5;
pub const WORTFILTER_MAX: usize = 200;
pub const TEXT_MAX: usize = 2000;
pub const MUSTER_MAX: usize = 100;
pub const NAME_MAX: usize = 60;
pub const ID_MAX: usize = 40;
pub const OPTIONEN_MAX: usize = 10;
pub const BOTS_JE_CHAT_MAX: i64 = 10;
/// Grösste Koordinate eines Kästchens im Knoten-Editor (in Bildpunkten).
pub const LAGE_MAX: i32 = 20_000;
pub const BETREFF_MAX: usize = 150;
/// Höchstens so viele ausgewählte Empfänger bei „E-Mail senden“.
pub const MAIL_MITGLIEDER_MAX: usize = 50;

/// An wen „E-Mail senden“ geht – immer nur Mitglieder des Chats mit
/// bestätigter Adresse, nie eine freie Adresse.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MailAn {
    /// Die Person, die die Regel ausgelöst hat.
    #[default]
    Ausloeser,
    /// Alle Mitglieder des Chats.
    Alle,
    /// Ausgewählte Mitglieder (`mitglieder`).
    Mitglieder,
}

/// Wo ein Kästchen im Knoten-Editor steht. Nur für die Oberfläche.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct Lage {
    pub x: i32,
    pub y: i32,
}

/// Lage von Auslöser und Bedingungen (die keine Knoten-Kennung haben).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RegelLagen {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ausloeser: Option<Lage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bedingungen: Vec<Lage>,
}

fn wahr() -> bool {
    true
}
fn eins() -> u32 {
    1
}
fn berlin() -> String {
    "Europe/Berlin".to_string()
}
fn sechs() -> u32 {
    6
}
fn sechzig() -> u32 {
    60
}
fn eins_i() -> i64 {
    1
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BotRegeln {
    #[serde(default = "eins")]
    pub version: u32,
    #[serde(default)]
    pub regeln: Vec<Regel>,
    #[serde(default)]
    pub wortfilter: Vec<Wortfilter>,
    /// Die eingebaute Schimpfwortliste (DE/EN) – aus, wenn `None`.
    #[serde(default)]
    pub schimpfwoerter: Option<Schimpfwortfilter>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Regel {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "wahr")]
    pub aktiv: bool,
    pub ausloeser: Ausloeser,
    #[serde(default)]
    pub bedingungen: Vec<Bedingung>,
    #[serde(default)]
    pub aktionen: Vec<Aktion>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lagen: Option<RegelLagen>,
    /// Ablauf mit Verbindungen – ist das Feld da, gelten nur diese Kanten.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kanten: Option<Vec<Kante>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Kante {
    pub von: String,
    pub nach: String,
    /// Nur an Bedingungen: `dann` (ja) oder `sonst` (nein).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ausgang: Option<KantenAusgang>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum KantenAusgang {
    Dann,
    Sonst,
}

/// Zusammenfluss bei mehreren Eingängen.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Eingang {
    /// Erst wenn alle Eingänge angekommen sind (UND).
    #[default]
    Alle,
    /// Sobald mindestens einer angekommen ist (ODER), einmal.
    Eine,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Quelle {
    Text,
    Args,
    Arg,
    Variable,
    Antwort,
    Vorlage,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Vergleich {
    Gleich,
    Ungleich,
    Enthaelt,
    EnthaeltNicht,
    Beginnt,
    Endet,
    Leer,
    NichtLeer,
    Zahl,
    Groesser,
    Kleiner,
    GroesserGleich,
    KleinerGleich,
    Zwischen,
    Muster,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Zeiteinheit {
    Sekunden,
    Minuten,
    Stunden,
    Tage,
}

impl Zeiteinheit {
    pub fn sekunden(self) -> u64 {
        match self {
            Self::Sekunden => 1,
            Self::Minuten => 60,
            Self::Stunden => 3600,
            Self::Tage => 86_400,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Mustermodus {
    /// Kommt irgendwo vor (mit `*`/`?` als Platzhalter).
    #[default]
    Enthaelt,
    /// Als ganzes Wort.
    Wort,
    /// Die Nachricht beginnt damit.
    Beginnt,
    /// Die ganze Nachricht ist genau das.
    Genau,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Rhythmus {
    Taeglich,
    Woechentlich,
    Monatlich,
    Einmalig,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(
    tag = "art",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Ausloeser {
    Nachricht {
        muster: String,
        #[serde(default)]
        modus: Mustermodus,
        #[serde(default)]
        gross_klein: bool,
    },
    Befehl {
        befehl: String,
    },
    Zeitplan {
        rhythmus: Rhythmus,
        uhrzeit: String,
        /// 1 = Montag … 7 = Sonntag.
        #[serde(default)]
        wochentage: Vec<u8>,
        #[serde(default)]
        tag_im_monat: Option<u8>,
        /// Für `einmalig`: `JJJJ-MM-TT`.
        #[serde(default)]
        datum: Option<String>,
        #[serde(default = "berlin")]
        zeitzone: String,
    },
    MitgliedNeu,
    MitgliedWeg,
    TerminAngelegt,
    TerminNaht {
        #[serde(default = "sechzig")]
        minuten: u32,
    },
    UmfrageBeendet,
    AusgabeAngelegt,
    SpielBeendet,
    Monatsende {
        uhrzeit: String,
        #[serde(default = "berlin")]
        zeitzone: String,
    },
    Geburtstag {
        uhrzeit: String,
        #[serde(default = "berlin")]
        zeitzone: String,
    },
    Webhook,
    /// Jemand schreibt `anzahl` Nachrichten in `sekunden`.
    Spam {
        anzahl: u32,
        sekunden: u32,
    },
}

impl Ausloeser {
    /// Der Name der Art, wie er in `bots.arten` steht.
    pub fn art(&self) -> &'static str {
        match self {
            Self::Nachricht { .. } => "nachricht",
            Self::Befehl { .. } => "befehl",
            Self::Zeitplan { .. } => "zeitplan",
            Self::MitgliedNeu => "mitglied_neu",
            Self::MitgliedWeg => "mitglied_weg",
            Self::TerminAngelegt => "termin_angelegt",
            Self::TerminNaht { .. } => "termin_naht",
            Self::UmfrageBeendet => "umfrage_beendet",
            Self::AusgabeAngelegt => "ausgabe_angelegt",
            Self::SpielBeendet => "spiel_beendet",
            Self::Monatsende { .. } => "monatsende",
            Self::Geburtstag { .. } => "geburtstag",
            Self::Webhook => "webhook",
            Self::Spam { .. } => "spam",
        }
    }

    /// Läuft die Regel nach der Uhr (Zeile in `bot_zeitplan`)?
    pub fn zeitgesteuert(&self) -> bool {
        matches!(
            self,
            Self::Zeitplan { .. } | Self::Monatsende { .. } | Self::Geburtstag { .. }
        )
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Bereich {
    #[default]
    Chat,
    Person,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(
    tag = "art",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Bedingung {
    AbsenderAdmin {
        #[serde(default = "wahr")]
        ist: bool,
    },
    Uhrzeit {
        von: String,
        bis: String,
        #[serde(default = "berlin")]
        zeitzone: String,
    },
    Wochentag {
        tage: Vec<u8>,
        #[serde(default = "berlin")]
        zeitzone: String,
    },
    Variable {
        name: String,
        gleich: String,
        #[serde(default)]
        bereich: Bereich,
    },
    Zufall {
        prozent: u8,
    },
    /// Der Text der auslösenden Nachricht (bzw. der Antwort nach einem
    /// „Warten“) passt auf das Muster – dieselbe Prüfung wie der Auslöser.
    Nachricht {
        muster: String,
        #[serde(default)]
        modus: Mustermodus,
        #[serde(default)]
        gross_klein: bool,
    },
    /// Ein Wert (Nachricht, Argument, Variable, Antwort, Vorlage) im
    /// Vergleich – siehe [`super::text::vergleich_gilt`].
    Vergleich {
        quelle: Quelle,
        #[serde(default)]
        name: String,
        #[serde(default)]
        bereich: Bereich,
        op: Vergleich,
        #[serde(default)]
        wert: String,
        #[serde(default)]
        bis: String,
        #[serde(default)]
        gross_klein: bool,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ListeTun {
    Eintragen,
    Austragen,
    Zeigen,
    Leeren,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Aktion {
    pub id: String,
    #[serde(flatten)]
    pub art: AktionArt,
    /// Der nächste Knoten. Fehlt er, folgt der nächste Eintrag der Liste.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weiter: Option<String>,
    /// Nach diesem Knoten ist Schluss, auch wenn die Liste weitergeht.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ende: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lage: Option<Lage>,
    /// Zusammenfluss (nur mit `kanten`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eingang: Option<Eingang>,
}

impl Aktion {
    /// Die Nachfolger als Listenplätze – wie der Lauf sie geht: `verzweigen`
    /// über `dann`/`sonst`, sonst `weiter`, ohne beides der nächste Eintrag.
    pub fn nachfolger(&self, liste: &[Aktion], i: usize) -> Vec<usize> {
        let finde = |id: &String| liste.iter().position(|a| &a.id == id);
        match &self.art {
            AktionArt::Verzweigen { dann, sonst, .. } => {
                dann.iter().chain(sonst.iter()).filter_map(finde).collect()
            }
            _ if self.ende => Vec::new(),
            _ => match &self.weiter {
                Some(id) => finde(id).into_iter().collect(),
                None => (i + 1 < liste.len()).then_some(i + 1).into_iter().collect(),
            },
        }
    }
}

/// Gibt es einen Kreis, der an keinem „Warten“ anhält? (Kahn: Warten-Knoten
/// fallen heraus, bleibt danach etwas mit Eingang übrig, ist es ein Kreis.)
pub fn hat_endlosschleife(liste: &[Aktion]) -> bool {
    let n = liste.len();
    let haelt = |i: usize| matches!(liste[i].art, AktionArt::Warten { .. });
    let mut eingang = vec![0usize; n];
    let mut kanten: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (i, a) in liste.iter().enumerate() {
        if haelt(i) {
            continue;
        }
        for z in a.nachfolger(liste, i) {
            if !haelt(z) {
                kanten[i].push(z);
                eingang[z] += 1;
            }
        }
    }
    let mut offen: Vec<usize> = (0..n).filter(|&i| eingang[i] == 0).collect();
    let mut erledigt = 0;
    while let Some(i) = offen.pop() {
        erledigt += 1;
        for &z in &kanten[i] {
            eingang[z] -= 1;
            if eingang[z] == 0 {
                offen.push(z);
            }
        }
    }
    erledigt < n
}

fn lage_pruefen(l: &Lage) -> Result<(), String> {
    if l.x.abs() > LAGE_MAX || l.y.abs() > LAGE_MAX {
        return Err(format!(
            "Lage eines Kästchens: höchstens ±{LAGE_MAX} Bildpunkte"
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(
    tag = "art",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum AktionArt {
    Senden {
        text: String,
    },
    Antworten {
        text: String,
    },
    Reagieren {
        emoji: String,
    },
    Umfrage {
        frage: String,
        optionen: Vec<String>,
        #[serde(default)]
        mehrfach: bool,
        #[serde(default)]
        endet_nach_stunden: Option<u32>,
    },
    Termin {
        titel: String,
        #[serde(default)]
        in_tagen: u32,
        uhrzeit: String,
        #[serde(default = "sechzig")]
        dauer_minuten: u32,
        #[serde(default = "berlin")]
        zeitzone: String,
    },
    Erinnern {
        text: String,
        in_minuten: u32,
    },
    Ausblenden,
    Markieren {
        #[serde(default)]
        grund: Option<String>,
    },
    LangsamerModus {
        sekunden: u32,
        minuten: u32,
    },
    Warten {
        frage: String,
        variable: String,
        #[serde(default = "zehn_minuten")]
        sekunden: u32,
    },
    Merken {
        name: String,
        wert: String,
        #[serde(default)]
        bereich: Bereich,
    },
    Zaehlen {
        name: String,
        #[serde(default = "eins_i")]
        um: i64,
        #[serde(default)]
        bereich: Bereich,
    },
    Liste {
        name: String,
        tun: ListeTun,
    },
    Wuerfeln {
        #[serde(default = "sechs")]
        seiten: u32,
        #[serde(default)]
        text: Option<String>,
    },
    Zufall {
        /// Leer: ein zufälliges Mitglied des Chats.
        #[serde(default)]
        optionen: Vec<String>,
        #[serde(default)]
        text: Option<String>,
    },
    Ausgaben {
        #[serde(default)]
        text: Option<String>,
    },
    Http {
        url: String,
        #[serde(default)]
        text: Option<String>,
    },
    /// Eine E-Mail an Mitglieder (Vorlage `bot_nachricht`).
    Email {
        betreff: String,
        text: String,
        #[serde(default)]
        an: MailAn,
        #[serde(default)]
        mitglieder: Vec<uuid::Uuid>,
    },
    /// Später weiter: die Nachfolger laufen nach der Wartezeit.
    Verzoegern {
        dauer: u32,
        einheit: Zeiteinheit,
    },
    Verzweigen {
        bedingung: Bedingung,
        /// Ergebnis umdrehen.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        nicht: bool,
        #[serde(default)]
        dann: Option<String>,
        #[serde(default)]
        sonst: Option<String>,
    },
}

fn zehn_minuten() -> u32 {
    600
}

impl AktionArt {
    /// Schickt die Aktion (wenigstens möglicherweise) eine Nachricht?
    pub fn sendet(&self) -> bool {
        match self {
            Self::Senden { .. } | Self::Antworten { .. } | Self::Umfrage { .. } => true,
            Self::Warten { .. } => true,
            Self::Wuerfeln { text, .. } | Self::Zufall { text, .. } => text.is_some(),
            Self::Ausgaben { .. } => true,
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FilterAktion {
    /// Nicht senden – der Absender bekommt einen Hinweis.
    Blockieren,
    /// Angenommen, aber der Text wird durch einen Hinweis ersetzt.
    Ausblenden,
    /// Angenommen und an der Blase gekennzeichnet.
    Markieren,
    /// Das Wort wird ersetzt (Sternchen oder Ersatzwort).
    Ersetzen,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Wortfilter {
    pub muster: String,
    pub aktion: FilterAktion,
    #[serde(default)]
    pub ersatz: Option<String>,
    #[serde(default)]
    pub gross_klein: bool,
    #[serde(default = "wahr")]
    pub ganzes_wort: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Schimpfwortfilter {
    pub aktion: FilterAktion,
    #[serde(default)]
    pub ersatz: Option<String>,
}

/* ---------- Prüfen --------------------------------------------------------- */

fn laenge(feld: &str, text: &str, min: usize, max: usize) -> Result<(), String> {
    let n = text.chars().count();
    if n < min || n > max {
        return Err(format!("{feld}: {min} bis {max} Zeichen"));
    }
    Ok(())
}

fn kennung(feld: &str, text: &str) -> Result<(), String> {
    laenge(feld, text, 1, ID_MAX)?;
    if !text
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(format!("{feld}: nur Buchstaben, Ziffern, _ und -"));
    }
    Ok(())
}

/// `HH:MM` → Minuten seit Mitternacht.
pub fn uhrzeit_lesen(text: &str) -> Option<u32> {
    let (h, m) = text.split_once(':')?;
    if h.len() != 2 || m.len() != 2 {
        return None;
    }
    let h: u32 = h.parse().ok()?;
    let m: u32 = m.parse().ok()?;
    (h < 24 && m < 60).then_some(h * 60 + m)
}

fn uhrzeit(feld: &str, text: &str) -> Result<(), String> {
    uhrzeit_lesen(text)
        .map(|_| ())
        .ok_or_else(|| format!("{feld}: Uhrzeit als HH:MM"))
}

/// Die Form einer Zeitzone. Ob Postgres sie kennt, prüft `modules::bots`.
pub fn zeitzone_form(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 64
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '+'))
}

fn zeitzone(text: &str) -> Result<(), String> {
    if zeitzone_form(text) {
        Ok(())
    } else {
        Err("Zeitzone ungültig".into())
    }
}

/// Einen Befehl vereinheitlichen: klein, ohne Schrägstrich, Umlaute
/// ausgeschrieben – „/Würfeln“ und „/wuerfeln“ sind derselbe Befehl.
pub fn befehl_normal(text: &str) -> String {
    let mut aus = String::new();
    for c in text.trim().trim_start_matches('/').chars() {
        for k in c.to_lowercase() {
            match k {
                'ä' => aus.push_str("ae"),
                'ö' => aus.push_str("oe"),
                'ü' => aus.push_str("ue"),
                'ß' => aus.push_str("ss"),
                _ => aus.push(k),
            }
        }
    }
    aus
}

fn bedingung_pruefen(b: &Bedingung) -> Result<(), String> {
    match b {
        Bedingung::AbsenderAdmin { .. } => Ok(()),
        Bedingung::Uhrzeit {
            von,
            bis,
            zeitzone: z,
        } => {
            uhrzeit("von", von)?;
            uhrzeit("bis", bis)?;
            zeitzone(z)
        }
        Bedingung::Wochentag { tage, zeitzone: z } => {
            if tage.is_empty() || tage.len() > 7 || tage.iter().any(|t| !(1..=7).contains(t)) {
                return Err("Wochentage: 1 (Montag) bis 7 (Sonntag)".into());
            }
            zeitzone(z)
        }
        Bedingung::Variable { name, gleich, .. } => {
            kennung("Variable", name)?;
            laenge("Wert", gleich, 0, 200)
        }
        Bedingung::Zufall { prozent } => {
            if *prozent > 100 {
                return Err("Zufall: 0 bis 100 %".into());
            }
            Ok(())
        }
        Bedingung::Nachricht { muster, .. } => laenge("Muster", muster, 1, MUSTER_MAX),
        Bedingung::Vergleich {
            quelle,
            name,
            wert,
            bis,
            ..
        } => {
            laenge("Wert", wert, 0, 200)?;
            laenge("bis", bis, 0, 200)?;
            let name = name.trim();
            match quelle {
                Quelle::Variable | Quelle::Antwort => {
                    if name.is_empty()
                        || name.len() > ID_MAX
                        || !name
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                    {
                        return Err("Vergleich: Name der Variable fehlt".into());
                    }
                }
                Quelle::Arg => {
                    let ok = name.len() == 1 && name.chars().all(|c| ('1'..='9').contains(&c));
                    if !ok {
                        return Err("Vergleich: Argument 1 bis 9".into());
                    }
                }
                Quelle::Vorlage => {
                    if name.is_empty() {
                        return Err("Vergleich: Vorlage fehlt".into());
                    }
                    laenge("Vorlage", name, 1, 200)?;
                }
                Quelle::Text | Quelle::Args => {}
            }
            Ok(())
        }
    }
}

fn ausloeser_pruefen(a: &Ausloeser) -> Result<(), String> {
    match a {
        Ausloeser::Nachricht { muster, .. } => laenge("Muster", muster, 1, MUSTER_MAX),
        Ausloeser::Befehl { befehl } => {
            let normal = befehl_normal(befehl);
            if normal.is_empty()
                || normal.chars().count() > 32
                || !normal
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Err("Befehl: 1 bis 32 Buchstaben, Ziffern, - oder _".into());
            }
            Ok(())
        }
        Ausloeser::Zeitplan {
            rhythmus,
            uhrzeit: u,
            wochentage,
            tag_im_monat,
            datum,
            zeitzone: z,
        } => {
            uhrzeit("Uhrzeit", u)?;
            zeitzone(z)?;
            match rhythmus {
                Rhythmus::Woechentlich => {
                    if wochentage.is_empty() || wochentage.iter().any(|t| !(1..=7).contains(t)) {
                        return Err("Wöchentlich: mindestens ein Wochentag".into());
                    }
                }
                Rhythmus::Monatlich => {
                    if !tag_im_monat.is_some_and(|t| (1..=31).contains(&t)) {
                        return Err("Monatlich: Tag 1 bis 31".into());
                    }
                }
                Rhythmus::Einmalig => {
                    if datum
                        .as_deref()
                        .and_then(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
                        .is_none()
                    {
                        return Err("Einmalig: Datum als JJJJ-MM-TT".into());
                    }
                }
                Rhythmus::Taeglich => {}
            }
            Ok(())
        }
        Ausloeser::TerminNaht { minuten } => {
            if !(5..=10_080).contains(minuten) {
                return Err("Termin naht: 5 Minuten bis 7 Tage".into());
            }
            Ok(())
        }
        Ausloeser::Monatsende {
            uhrzeit: u,
            zeitzone: z,
        }
        | Ausloeser::Geburtstag {
            uhrzeit: u,
            zeitzone: z,
        } => {
            uhrzeit("Uhrzeit", u)?;
            zeitzone(z)
        }
        Ausloeser::Spam { anzahl, sekunden } => {
            if !(2..=100).contains(anzahl) || !(5..=600).contains(sekunden) {
                return Err("Spam: 2 bis 100 Nachrichten in 5 bis 600 Sekunden".into());
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn aktion_pruefen(a: &AktionArt) -> Result<(), String> {
    match a {
        AktionArt::Senden { text } | AktionArt::Antworten { text } => {
            laenge("Text", text, 1, TEXT_MAX)
        }
        AktionArt::Reagieren { emoji } => laenge("Emoji", emoji, 1, 16),
        AktionArt::Umfrage {
            frage,
            optionen,
            endet_nach_stunden,
            ..
        } => {
            laenge("Frage", frage, 1, 300)?;
            if optionen.len() < 2 || optionen.len() > OPTIONEN_MAX {
                return Err(format!("Umfrage: 2 bis {OPTIONEN_MAX} Antworten"));
            }
            for o in optionen {
                laenge("Antwort", o, 1, 100)?;
            }
            if endet_nach_stunden.is_some_and(|h| h == 0 || h > 24 * 30) {
                return Err("Umfrage: endet nach 1 Stunde bis 30 Tagen".into());
            }
            Ok(())
        }
        AktionArt::Termin {
            titel,
            in_tagen,
            uhrzeit: u,
            dauer_minuten,
            zeitzone: z,
        } => {
            laenge("Titel", titel, 1, 200)?;
            uhrzeit("Uhrzeit", u)?;
            zeitzone(z)?;
            if *in_tagen > 365 || !(5..=1440).contains(dauer_minuten) {
                return Err("Termin: höchstens 365 Tage voraus, 5 bis 1440 Minuten".into());
            }
            Ok(())
        }
        AktionArt::Erinnern { text, in_minuten } => {
            laenge("Text", text, 1, TEXT_MAX)?;
            if !(1..=525_600).contains(in_minuten) {
                return Err("Erinnern: 1 Minute bis 1 Jahr".into());
            }
            Ok(())
        }
        AktionArt::Ausblenden => Ok(()),
        AktionArt::Markieren { grund } => laenge("Grund", grund.as_deref().unwrap_or(""), 0, 200),
        AktionArt::LangsamerModus { sekunden, minuten } => {
            if !(5..=3600).contains(sekunden) || !(1..=1440).contains(minuten) {
                return Err("Langsamer Modus: 5 bis 3600 Sekunden für 1 bis 1440 Minuten".into());
            }
            Ok(())
        }
        AktionArt::Warten {
            frage,
            variable,
            sekunden,
        } => {
            laenge("Frage", frage, 1, TEXT_MAX)?;
            kennung("Variable", variable)?;
            if !(10..=86_400).contains(sekunden) {
                return Err("Warten: 10 Sekunden bis 1 Tag".into());
            }
            Ok(())
        }
        AktionArt::Merken { name, wert, .. } => {
            kennung("Variable", name)?;
            laenge("Wert", wert, 0, 500)
        }
        AktionArt::Zaehlen { name, um, .. } => {
            kennung("Variable", name)?;
            if um.abs() > 1_000_000 {
                return Err("Zählen: Schritt zu gross".into());
            }
            Ok(())
        }
        AktionArt::Liste { name, .. } => kennung("Liste", name),
        AktionArt::Wuerfeln { seiten, text } => {
            if !(2..=1000).contains(seiten) {
                return Err("Würfeln: 2 bis 1000 Seiten".into());
            }
            laenge("Text", text.as_deref().unwrap_or("x"), 1, TEXT_MAX)
        }
        AktionArt::Zufall { optionen, text } => {
            if optionen.len() > 50 {
                return Err("Zufall: höchstens 50 Möglichkeiten".into());
            }
            for o in optionen {
                laenge("Möglichkeit", o, 1, 100)?;
            }
            laenge("Text", text.as_deref().unwrap_or("x"), 1, TEXT_MAX)
        }
        AktionArt::Ausgaben { text } => laenge("Text", text.as_deref().unwrap_or("x"), 1, TEXT_MAX),
        AktionArt::Http { url, text } => {
            laenge("Adresse", url, 8, 500)?;
            let ok = url::Url::parse(url)
                .ok()
                .is_some_and(|u| matches!(u.scheme(), "http" | "https") && u.host().is_some());
            if !ok {
                return Err("Adresse: http(s)://…".into());
            }
            laenge("Text", text.as_deref().unwrap_or("x"), 1, TEXT_MAX)
        }
        AktionArt::Email {
            betreff,
            text,
            an,
            mitglieder,
        } => {
            laenge("Betreff", betreff, 1, BETREFF_MAX)?;
            laenge("Text", text, 1, TEXT_MAX)?;
            if mitglieder.len() > MAIL_MITGLIEDER_MAX {
                return Err(format!("Höchstens {MAIL_MITGLIEDER_MAX} Empfänger"));
            }
            if *an == MailAn::Mitglieder && mitglieder.is_empty() {
                return Err("E-Mail: mindestens ein Mitglied auswählen".into());
            }
            Ok(())
        }
        AktionArt::Verzweigen { bedingung, .. } => bedingung_pruefen(bedingung),
        AktionArt::Verzoegern { dauer, einheit } => {
            let s = u64::from(*dauer) * einheit.sekunden();
            if !(VERZOEGERUNG_MIN..=VERZOEGERUNG_MAX).contains(&s) {
                return Err("Verzögerung: 10 Sekunden bis 30 Tage".into());
            }
            Ok(())
        }
    }
}

fn filter_pruefen(f: &Wortfilter) -> Result<(), String> {
    laenge("Wort", f.muster.trim(), 1, MUSTER_MAX)?;
    laenge("Ersatz", f.ersatz.as_deref().unwrap_or(""), 0, MUSTER_MAX)
}

/// Prüft ein Regelwerk vollständig. Die Meldung ist für Menschen.
pub fn pruefen(r: &BotRegeln) -> Result<(), String> {
    if r.version != 1 {
        return Err("Unbekannte Fassung des Regelwerks".into());
    }
    if r.regeln.len() > REGELN_MAX {
        return Err(format!("Höchstens {REGELN_MAX} Regeln je Bot"));
    }
    if r.wortfilter.len() > WORTFILTER_MAX {
        return Err(format!("Höchstens {WORTFILTER_MAX} Einträge im Wortfilter"));
    }
    for f in &r.wortfilter {
        filter_pruefen(f)?;
    }
    if let Some(s) = &r.schimpfwoerter {
        laenge("Ersatz", s.ersatz.as_deref().unwrap_or(""), 0, MUSTER_MAX)?;
    }
    let mut regel_ids = std::collections::HashSet::new();
    for regel in &r.regeln {
        kennung("Regel", &regel.id)?;
        if !regel_ids.insert(regel.id.as_str()) {
            return Err("Zwei Regeln mit derselben Kennung".into());
        }
        laenge("Name der Regel", &regel.name, 0, NAME_MAX)?;
        ausloeser_pruefen(&regel.ausloeser)?;
        if regel.bedingungen.len() > BEDINGUNGEN_MAX {
            return Err(format!("Höchstens {BEDINGUNGEN_MAX} Bedingungen je Regel"));
        }
        for b in &regel.bedingungen {
            bedingung_pruefen(b)?;
        }
        if regel.aktionen.is_empty() {
            return Err("Jede Regel braucht mindestens eine Aktion".into());
        }
        if regel.aktionen.len() > AKTIONEN_MAX {
            return Err(format!("Höchstens {AKTIONEN_MAX} Kästchen je Regel"));
        }
        let mut ids = std::collections::HashSet::new();
        for a in &regel.aktionen {
            kennung("Aktion", &a.id)?;
            if !ids.insert(a.id.as_str()) {
                return Err("Zwei Aktionen mit derselben Kennung".into());
            }
            aktion_pruefen(&a.art)?;
        }
        for a in &regel.aktionen {
            if let Some(l) = &a.lage {
                lage_pruefen(l)?;
            }
        }
        if regel.kanten.is_some() {
            super::fluss::pruefen(regel)?;
        } else {
            alte_form_pruefen(regel, &ids)?;
        }
        if let Some(lagen) = &regel.lagen {
            if lagen.bedingungen.len() > BEDINGUNGEN_MAX {
                return Err(format!("Höchstens {BEDINGUNGEN_MAX} Bedingungen je Regel"));
            }
            for l in lagen.ausloeser.iter().chain(lagen.bedingungen.iter()) {
                lage_pruefen(l)?;
            }
        }
    }
    Ok(())
}

/// Verweise und Kreise der alten Form (Liste mit `weiter`/`dann`/`sonst`).
fn alte_form_pruefen(regel: &Regel, ids: &std::collections::HashSet<&str>) -> Result<(), String> {
    {
        // Jeder Verweis muss auf einen Knoten derselben Regel zeigen.
        for a in &regel.aktionen {
            let mut ziele: Vec<&String> = a.weiter.iter().collect();
            if let AktionArt::Verzweigen { dann, sonst, .. } = &a.art {
                ziele.extend(dann.iter());
                ziele.extend(sonst.iter());
            }
            if ziele.iter().any(|z| !ids.contains(z.as_str())) {
                return Err("Eine Aktion verweist auf einen unbekannten Schritt".into());
            }
        }
        if hat_endlosschleife(&regel.aktionen) {
            return Err(
                "Endlosschleife: Ein Kreis von Schritten muss an einem „Auf Antwort warten“ anhalten"
                    .into(),
            );
        }
    }
    Ok(())
}

/// Die Arten, auf die der Bot hört (für `bots.arten`). `wortfilter` steht
/// dabei, wenn ein Filter aktiv ist – so lädt das Senden nur diese Bots.
pub fn arten(r: &BotRegeln) -> Vec<String> {
    let mut arten: Vec<String> = r
        .regeln
        .iter()
        .filter(|regel| regel.aktiv)
        .map(|regel| regel.ausloeser.art().to_string())
        .collect();
    if !r.wortfilter.is_empty() || r.schimpfwoerter.is_some() {
        arten.push("wortfilter".into());
    }
    arten.sort();
    arten.dedup();
    arten
}

/// Alle Zeitzonen, die das Regelwerk nennt (zum Prüfen gegen Postgres).
pub fn zeitzonen(r: &BotRegeln) -> Vec<String> {
    let mut aus: Vec<String> = Vec::new();
    let mut dazu = |z: &String| {
        if !aus.contains(z) {
            aus.push(z.clone());
        }
    };
    let bedingung = |b: &Bedingung, dazu: &mut dyn FnMut(&String)| match b {
        Bedingung::Uhrzeit { zeitzone, .. } | Bedingung::Wochentag { zeitzone, .. } => {
            dazu(zeitzone)
        }
        _ => {}
    };
    for regel in &r.regeln {
        match &regel.ausloeser {
            Ausloeser::Zeitplan { zeitzone, .. }
            | Ausloeser::Monatsende { zeitzone, .. }
            | Ausloeser::Geburtstag { zeitzone, .. } => dazu(zeitzone),
            _ => {}
        }
        for b in &regel.bedingungen {
            bedingung(b, &mut dazu);
        }
        for a in &regel.aktionen {
            match &a.art {
                AktionArt::Termin { zeitzone, .. } => dazu(zeitzone),
                AktionArt::Verzweigen { bedingung: b, .. } => bedingung(b, &mut dazu),
                _ => {}
            }
        }
    }
    aus
}

/// Alle Adressen der Aktion „Webhook aufrufen“.
pub fn http_ziele(r: &BotRegeln) -> Vec<String> {
    r.regeln
        .iter()
        .flat_map(|regel| regel.aktionen.iter())
        .filter_map(|a| match &a.art {
            AktionArt::Http { url, .. } => Some(url.clone()),
            _ => None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn beispiel() -> serde_json::Value {
        json!({
            "version": 1,
            "regeln": [{
                "id": "r1",
                "name": "Training",
                "ausloeser": { "art": "zeitplan", "rhythmus": "woechentlich",
                               "uhrzeit": "18:00", "wochentage": [1] },
                "aktionen": [{ "id": "a1", "art": "senden", "text": "Wer ist beim Training?" }]
            }, {
                "id": "r2",
                "ausloeser": { "art": "befehl", "befehl": "/Würfeln" },
                "bedingungen": [{ "art": "zufall", "prozent": 100 }],
                "aktionen": [
                    { "id": "a1", "art": "wuerfeln", "seiten": 6 },
                    { "id": "a2", "art": "verzweigen",
                      "bedingung": { "art": "variable", "name": "x", "gleich": "1" },
                      "dann": "a3" },
                    { "id": "a3", "art": "senden", "text": "{ergebnis}" }
                ]
            }],
            "wortfilter": [{ "muster": "doof", "aktion": "ersetzen", "ersatz": "***" }]
        })
    }

    #[test]
    fn beispiel_ist_gueltig_und_rundet() {
        let r: BotRegeln = serde_json::from_value(beispiel()).unwrap();
        pruefen(&r).unwrap();
        let zurueck: BotRegeln = serde_json::from_value(serde_json::to_value(&r).unwrap()).unwrap();
        assert_eq!(r, zurueck);
        assert_eq!(arten(&r), vec!["befehl", "wortfilter", "zeitplan"]);
        assert!(r.wortfilter[0].ganzes_wort, "Standard: ganze Wörter");
    }

    #[test]
    fn unbekannter_verweis_scheitert() {
        let mut wert = beispiel();
        wert["regeln"][1]["aktionen"][1]["dann"] = json!("gibtsnicht");
        let r: BotRegeln = serde_json::from_value(wert).unwrap();
        assert!(pruefen(&r).is_err());
    }

    #[test]
    fn grenzen_greifen() {
        let mut wert = beispiel();
        wert["regeln"][0]["aktionen"][0]["text"] = json!("x".repeat(TEXT_MAX + 1));
        let r: BotRegeln = serde_json::from_value(wert).unwrap();
        assert!(pruefen(&r).is_err());

        let mut wert = beispiel();
        wert["regeln"][0]["ausloeser"]["wochentage"] = json!([8]);
        let r: BotRegeln = serde_json::from_value(wert).unwrap();
        assert!(pruefen(&r).is_err());
    }

    fn kette(aktionen: serde_json::Value) -> serde_json::Value {
        json!({ "version": 1, "regeln": [{
            "id": "r1",
            "ausloeser": { "art": "befehl", "befehl": "x" },
            "aktionen": aktionen
        }]})
    }

    fn pruefe(wert: serde_json::Value) -> Result<(), String> {
        let r: BotRegeln = serde_json::from_value(wert).map_err(|e| e.to_string())?;
        pruefen(&r)
    }

    #[test]
    fn verzweigter_graph_mit_lage_und_ende() {
        let wert = kette(json!([
            { "id": "v", "art": "verzweigen", "lage": { "x": 0, "y": 140 },
              "bedingung": { "art": "nachricht", "muster": "pizza" },
              "dann": "a", "sonst": "b" },
            { "id": "a", "art": "senden", "text": "A", "ende": true, "lage": { "x": -120, "y": 280 } },
            { "id": "b", "art": "senden", "text": "B", "lage": { "x": 120, "y": 280 } }
        ]));
        let r: BotRegeln = serde_json::from_value(wert).unwrap();
        pruefen(&r).unwrap();
        let liste = &r.regeln[0].aktionen;
        assert_eq!(liste[0].nachfolger(liste, 0), vec![1, 2]);
        assert!(liste[1].nachfolger(liste, 1).is_empty(), "ende hält an");
        let zurueck = serde_json::to_value(&r).unwrap();
        assert_eq!(zurueck["regeln"][0]["aktionen"][1]["ende"], json!(true));
        assert!(zurueck["regeln"][0]["aktionen"][2].get("ende").is_none());
    }

    #[test]
    fn kreis_ohne_warten_ist_endlosschleife() {
        let schleife = kette(json!([
            { "id": "a", "art": "senden", "text": "A" },
            { "id": "b", "art": "senden", "text": "B", "weiter": "a" }
        ]));
        let fehler = pruefe(schleife).unwrap_err();
        assert!(fehler.contains("Endlosschleife"), "{fehler}");

        // Verzweigung zurück auf sich selbst über „sonst“.
        let selbst = kette(json!([
            { "id": "v", "art": "verzweigen", "bedingung": { "art": "zufall", "prozent": 50 },
              "sonst": "v" }
        ]));
        assert!(pruefe(selbst).is_err());

        // Mit „Warten“ im Kreis: ein Fragebogen, der nachfragt – erlaubt.
        let fragebogen = kette(json!([
            { "id": "w", "art": "warten", "frage": "Ja oder nein?", "variable": "x" },
            { "id": "v", "art": "verzweigen",
              "bedingung": { "art": "nachricht", "muster": "ja", "modus": "wort" },
              "dann": "ok", "sonst": "w" },
            { "id": "ok", "art": "senden", "text": "Danke" }
        ]));
        pruefe(fragebogen).unwrap();
    }

    #[test]
    fn lage_hat_grenzen() {
        let zu_weit = kette(json!([
            { "id": "a", "art": "senden", "text": "A", "lage": { "x": LAGE_MAX + 1, "y": 0 } }
        ]));
        assert!(pruefe(zu_weit).unwrap_err().contains("Lage"));
        let mut lagen = kette(json!([{ "id": "a", "art": "senden", "text": "A" }]));
        lagen["regeln"][0]["lagen"] = json!({ "ausloeser": { "x": 0, "y": -LAGE_MAX - 1 } });
        assert!(pruefe(lagen).is_err());
        let mut gut = kette(json!([{ "id": "a", "art": "senden", "text": "A" }]));
        gut["regeln"][0]["lagen"] = json!({ "ausloeser": { "x": 0, "y": 0 },
                                            "bedingungen": [{ "x": 0, "y": 100 }] });
        pruefe(gut).unwrap();
        // Kommazahlen sind keine Lage (die Oberfläche rastet auf ganze Punkte).
        let komma = kette(json!([
            { "id": "a", "art": "senden", "text": "A", "lage": { "x": 1.5, "y": 0 } }
        ]));
        assert!(pruefe(komma).is_err());
    }

    #[test]
    fn befehle_werden_vereinheitlicht() {
        assert_eq!(befehl_normal("/Würfeln"), "wuerfeln");
        assert_eq!(befehl_normal("wer-zahlt"), "wer-zahlt");
        assert_eq!(befehl_normal(" /ESSEN "), "essen");
    }

    #[test]
    fn uhrzeiten() {
        assert_eq!(uhrzeit_lesen("18:05"), Some(18 * 60 + 5));
        assert_eq!(uhrzeit_lesen("24:00"), None);
        assert_eq!(uhrzeit_lesen("8:00"), None);
    }
}
