//! Ablauf mit Verbindungen (`Regel::kanten`) – Prüfen und Planen, ohne
//! Datenbank. Dieselbe Bedeutung wie `packages/shared/src/botsFluss.ts`:
//!
//! - Eine Kante feuert, wenn ihr Kästchen lief: bei einer Bedingung nur der
//!   passende Ausgang (`dann`/`sonst`), sonst der eine Ausgang. Mehrere
//!   Ausgänge starten alle Nachfolger.
//! - Mehrere Eingänge = Zusammenfluss: `alle` (UND) läuft nur, wenn jede
//!   eingehende Kante dieses Laufs gefeuert hat; `eine` (ODER) einmal, sobald
//!   eine gefeuert hat. Nicht erreichte oder mit „nein“ verlassene Vorgänger
//!   zählen als nicht angekommen; Kanten von ausserhalb des Laufs (Rückweg
//!   über ein Warten) zählen nicht.
//! - Topologische Reihenfolge, bei Gleichstand der kleinste Listenplatz.
//!   Bedingungen werden nur geprüft, wenn ihr Eingang erfüllt ist.
//! - „Warten“ und „Verzögerung“ beenden ihren Zweig; ihre Nachfolger laufen
//!   später in einem neuen Lauf (Start `nach:<id>`). Kreise nur über Warten.
//!
//! Die Grenzen je Lauf (Schritte, Nachrichten, Laufzeit) gelten unverändert:
//! Jedes Kästchen läuft je Lauf höchstens einmal.

use std::collections::{BTreeSet, HashMap, HashSet};

use super::regeln::{Aktion, AktionArt, Eingang, Kante, KantenAusgang, Regel, KANTEN_MAX, START};

pub const KREIS: &str = "Endlosschleife: Dieser Kreis braucht ein „Fragen und auf Antwort warten“";
pub const ZUSAMMENFLUSS: &str = "„Alle“-Zusammenfluss nach Warten oder Verzögerung: Alle Eingänge müssen hinter demselben Warten liegen – sonst auf „mindestens eine“ stellen";

pub const SCHLEIFE_PAUSE: &str = "In einer Schleife gibt es kein Warten und keine Verzögerung";
pub const SCHLEIFE_AUSSEN: &str =
    "Ein Kästchen in der Schleife hat einen Eingang von außerhalb der Schleife";
pub const SCHLEIFE_LEER: &str =
    "„Für jeden“ braucht Kästchen am Ausgang „je Eintrag“ oder einen Teilablauf";

pub fn ist_pause(a: &AktionArt) -> bool {
    matches!(a, AktionArt::Warten { .. } | AktionArt::Verzoegern { .. })
}

/// Darf eine Kante mit diesem Ausgang an diesem Kästchen hängen?
fn ausgang_passt(quelle: Option<&AktionArt>, ausgang: Option<KantenAusgang>) -> bool {
    match (quelle, ausgang) {
        (Some(AktionArt::Verzweigen { .. }), Some(a)) => {
            matches!(a, KantenAusgang::Dann | KantenAusgang::Sonst)
        }
        (Some(AktionArt::FuerJeden { .. }), Some(a)) => {
            matches!(a, KantenAusgang::Jeder | KantenAusgang::Fertig)
        }
        (Some(AktionArt::Zufallsweiche { gewichte }), Some(KantenAusgang::Zweig(n))) => {
            (n as usize) < gewichte.len()
        }
        (
            Some(
                AktionArt::Verzweigen { .. }
                | AktionArt::FuerJeden { .. }
                | AktionArt::Zufallsweiche { .. },
            ),
            _,
        ) => false,
        (_, a) => a.is_none(),
    }
}

/// Der Rumpf einer Schleife: alles, was vom Ausgang `jeder` erreichbar ist.
pub fn schleifen_rumpf<'a>(kanten: &'a [Kante], id: &str) -> HashSet<&'a str> {
    let mut rumpf = HashSet::new();
    let mut offen: Vec<&str> = kanten
        .iter()
        .filter(|k| k.von == id && k.ausgang == Some(KantenAusgang::Jeder))
        .map(|k| k.nach.as_str())
        .collect();
    while let Some(v) = offen.pop() {
        if rumpf.insert(v) {
            offen.extend(
                kanten
                    .iter()
                    .filter(|k| k.von == v)
                    .map(|k| k.nach.as_str()),
            );
        }
    }
    rumpf
}

fn schleifen_pruefen(aktionen: &[Aktion], kanten: &[Kante]) -> Result<(), String> {
    for l in aktionen {
        let AktionArt::FuerJeden { teilablauf, .. } = &l.art else {
            continue;
        };
        let rumpf = schleifen_rumpf(kanten, &l.id);
        if rumpf.is_empty() && teilablauf.is_none() {
            return Err(SCHLEIFE_LEER.into());
        }
        if rumpf.contains(l.id.as_str()) {
            continue;
        }
        if aktionen
            .iter()
            .any(|a| rumpf.contains(a.id.as_str()) && ist_pause(&a.art))
        {
            return Err(SCHLEIFE_PAUSE.into());
        }
        for k in kanten.iter().filter(|k| rumpf.contains(k.nach.as_str())) {
            let innen = rumpf.contains(k.von.as_str())
                || (k.von == l.id && k.ausgang == Some(KantenAusgang::Jeder));
            if !innen {
                return Err(SCHLEIFE_AUSSEN.into());
            }
        }
    }
    Ok(())
}

/// Prüft die Verbindungen (wie `flussPruefen`). Die erste Meldung zählt.
pub fn pruefen(regel: &Regel) -> Result<(), String> {
    let kanten = regel.kanten.as_deref().unwrap_or_default();
    if !regel.bedingungen.is_empty() {
        return Err("Mit Verbindungen sind Bedingungen eigene Kästchen".into());
    }
    if kanten.len() > KANTEN_MAX {
        return Err(format!("Höchstens {KANTEN_MAX} Verbindungen"));
    }
    let nach_id: HashMap<&str, &AktionArt> = regel
        .aktionen
        .iter()
        .map(|a| (a.id.as_str(), &a.art))
        .collect();
    let mut gesehen = HashSet::new();
    for k in kanten {
        let quelle = nach_id.get(k.von.as_str());
        if (k.von != START && quelle.is_none()) || !nach_id.contains_key(k.nach.as_str()) {
            return Err("Eine Verbindung zeigt auf ein unbekanntes Kästchen".into());
        }
        if !ausgang_passt(quelle.copied(), k.ausgang) {
            return Err("Verbindung mit falschem Ausgang".into());
        }
        if k.von == k.nach && !matches!(quelle, Some(AktionArt::Warten { .. })) {
            return Err(KREIS.into());
        }
        if !gesehen.insert((k.von.as_str(), k.ausgang, k.nach.as_str())) {
            return Err("Doppelte Verbindung".into());
        }
    }
    if !kanten.iter().any(|k| k.von == START) {
        return Err("Der Auslöser ist mit keinem Kästchen verbunden".into());
    }
    if !kreis_knoten(regel).is_empty() {
        return Err(KREIS.into());
    }
    schleifen_pruefen(&regel.aktionen, kanten)?;
    if !zusammenfluss_fehler(regel).is_empty() {
        return Err(ZUSAMMENFLUSS.into());
    }
    Ok(())
}

/// Kästchen auf einem Kreis, der an keinem „Warten“ anhält.
pub fn kreis_knoten(regel: &Regel) -> Vec<String> {
    let kanten = regel.kanten.as_deref().unwrap_or_default();
    let warten: HashSet<&str> = regel
        .aktionen
        .iter()
        .filter(|a| matches!(a.art, AktionArt::Warten { .. }))
        .map(|a| a.id.as_str())
        .collect();
    let echt: Vec<&Kante> = kanten
        .iter()
        .filter(|k| k.von != START && !warten.contains(k.von.as_str()))
        .collect();
    let mut rest: BTreeSet<&str> = regel.aktionen.iter().map(|a| a.id.as_str()).collect();
    loop {
        let weg: Vec<&str> = rest
            .iter()
            .copied()
            .filter(|id| {
                !echt
                    .iter()
                    .any(|k| k.nach == *id && rest.contains(k.von.as_str()))
            })
            .collect();
        if weg.is_empty() {
            break;
        }
        for id in weg {
            rest.remove(id);
        }
    }
    loop {
        let weg: Vec<&str> = rest
            .iter()
            .copied()
            .filter(|id| {
                !echt
                    .iter()
                    .any(|k| k.von == *id && rest.contains(k.nach.as_str()))
            })
            .collect();
        if weg.is_empty() {
            break;
        }
        for id in weg {
            rest.remove(id);
        }
    }
    regel
        .aktionen
        .iter()
        .filter(|a| rest.contains(a.id.as_str()))
        .map(|a| a.id.clone())
        .collect()
}

/// „Alle“-Zusammenflüsse, deren Eingänge nicht im selben Lauf ankommen können.
pub fn zusammenfluss_fehler(regel: &Regel) -> Vec<String> {
    let kanten = regel.kanten.as_deref().unwrap_or_default();
    let nach_id: HashMap<&str, &AktionArt> = regel
        .aktionen
        .iter()
        .map(|a| (a.id.as_str(), &a.art))
        .collect();
    fn wurzeln<'a>(
        id: &'a str,
        kanten: &'a [Kante],
        nach_id: &HashMap<&str, &AktionArt>,
        merk: &mut HashMap<&'a str, BTreeSet<&'a str>>,
        in_arbeit: &mut HashSet<&'a str>,
    ) -> BTreeSet<&'a str> {
        if id == START {
            return BTreeSet::from([START]);
        }
        let Some(a) = nach_id.get(id) else {
            return BTreeSet::new();
        };
        if ist_pause(a) {
            return BTreeSet::from([id]);
        }
        if let Some(m) = merk.get(id) {
            return m.clone();
        }
        if !in_arbeit.insert(id) {
            return BTreeSet::new();
        }
        let mut aus = BTreeSet::new();
        for k in kanten.iter().filter(|k| k.nach == id) {
            aus.extend(wurzeln(&k.von, kanten, nach_id, merk, in_arbeit));
        }
        in_arbeit.remove(id);
        merk.insert(id, aus.clone());
        aus
    }
    let mut merk = HashMap::new();
    let mut in_arbeit = HashSet::new();
    let mut fehler = Vec::new();
    for a in &regel.aktionen {
        let ein: Vec<&Kante> = kanten.iter().filter(|k| k.nach == a.id).collect();
        if ein.len() < 2 || a.eingang == Some(Eingang::Eine) {
            continue;
        }
        let mengen: Vec<BTreeSet<&str>> = ein
            .iter()
            .map(|k| wurzeln(&k.von, kanten, &nach_id, &mut merk, &mut in_arbeit))
            .filter(|m| !m.contains(a.id.as_str()))
            .collect();
        if mengen
            .iter()
            .any(|m| m.len() != 1 || Some(m) != mengen.first())
        {
            fehler.push(a.id.clone());
        }
    }
    fehler
}

/// Wie ein Kästchen ausging.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ausgang {
    Weiter,
    Ja,
    Nein,
    /// Warten/Verzögerung: der Zweig endet in diesem Lauf.
    Halt,
    /// Zufallsweiche: dieser Weg.
    Zweig(u8),
    /// „Für jeden“ ist durch.
    Fertig,
}

struct PlanKante {
    von: String,
    nach: usize,
    ausgang: Option<KantenAusgang>,
    gefeuert: bool,
}

/// Plant einen Lauf Schritt für Schritt (wie `FlussPlan`).
pub struct Plan<'a> {
    aktionen: &'a [Aktion],
    index: HashMap<&'a str, usize>,
    kanten: Vec<PlanKante>,
    drin: HashSet<usize>,
    reihe: Vec<usize>,
    pos: usize,
}

impl<'a> Plan<'a> {
    /// `start`: `None` vom Auslöser, `nach:<id>` hinter einer Pause weiter,
    /// `<id>` bei diesem Kästchen beginnen, leer: nichts mehr zu tun.
    pub fn neu(regel: &'a Regel, start: Option<&str>) -> Self {
        Self::mit(
            &regel.aktionen,
            regel.kanten.as_deref().unwrap_or_default(),
            start,
        )
    }

    /// Wie [`Plan::neu`], für beliebige Kästchen (Teilabläufe). Dazu der
    /// Start `aus:<id>:<ausgang>`: nur dieser Ausgang (Rumpf einer Schleife).
    pub fn mit(aktionen: &'a [Aktion], kanten: &[Kante], start: Option<&str>) -> Self {
        let index: HashMap<&str, usize> = aktionen
            .iter()
            .enumerate()
            .map(|(i, a)| (a.id.as_str(), i))
            .collect();
        let mut kanten: Vec<PlanKante> = kanten
            .iter()
            .filter(|k| k.von == START || index.contains_key(k.von.as_str()))
            .filter_map(|k| {
                Some(PlanKante {
                    von: k.von.clone(),
                    nach: *index.get(k.nach.as_str())?,
                    ausgang: k.ausgang,
                    gefeuert: false,
                })
            })
            .collect();
        match start {
            None => kanten.iter_mut().for_each(|k| k.gefeuert = k.von == START),
            Some(s) if s.starts_with("nach:") => {
                let von = &s[5..];
                kanten.iter_mut().for_each(|k| k.gefeuert = k.von == von);
            }
            Some(s) if s.starts_with("aus:") => {
                let mut teile = s[4..].splitn(2, ':');
                let von = teile.next().unwrap_or_default();
                let ausgang = teile
                    .next()
                    .and_then(|a| KantenAusgang::try_from(a.to_string()).ok());
                kanten
                    .iter_mut()
                    .for_each(|k| k.gefeuert = k.von == von && k.ausgang == ausgang);
            }
            Some(s) => {
                if let Some(&i) = index.get(s) {
                    kanten.push(PlanKante {
                        von: "@ursprung".into(),
                        nach: i,
                        ausgang: None,
                        gefeuert: true,
                    });
                }
            }
        }
        // Erreichbar in diesem Lauf, nicht über Pausen hinaus.
        let mut drin = HashSet::new();
        let mut offen: Vec<usize> = kanten
            .iter()
            .filter(|k| k.gefeuert)
            .map(|k| k.nach)
            .collect();
        while let Some(v) = offen.pop() {
            if !drin.insert(v) || ist_pause(&aktionen[v].art) {
                continue;
            }
            let id = aktionen[v].id.as_str();
            offen.extend(kanten.iter().filter(|k| k.von == id).map(|k| k.nach));
        }
        // Kahn, bei Gleichstand der kleinste Listenplatz.
        let innen: Vec<(usize, usize)> = kanten
            .iter()
            .filter_map(|k| {
                let u = *index.get(k.von.as_str())?;
                (drin.contains(&u) && !ist_pause(&aktionen[u].art)).then_some((u, k.nach))
            })
            .collect();
        let mut grad: HashMap<usize, usize> = drin.iter().map(|&v| (v, 0)).collect();
        for &(_, v) in &innen {
            *grad.entry(v).or_default() += 1;
        }
        let mut bereit: BTreeSet<usize> = drin.iter().copied().filter(|v| grad[v] == 0).collect();
        let mut reihe = Vec::new();
        while let Some(v) = bereit.pop_first() {
            reihe.push(v);
            for &(u, z) in &innen {
                if u == v {
                    let g = grad.get_mut(&z).expect("Knoten im Lauf");
                    *g -= 1;
                    if *g == 0 {
                        bereit.insert(z);
                    }
                }
            }
        }
        Self {
            aktionen,
            index,
            kanten,
            drin,
            reihe,
            pos: 0,
        }
    }

    pub fn naechster(&mut self) -> Option<usize> {
        while self.pos < self.reihe.len() {
            let v = self.reihe[self.pos];
            self.pos += 1;
            let (mut ein, mut an) = (0, 0);
            for k in self.kanten.iter().filter(|k| k.nach == v) {
                let innen = self
                    .index
                    .get(k.von.as_str())
                    .is_some_and(|u| self.drin.contains(u));
                if !k.gefeuert && !innen {
                    continue;
                }
                ein += 1;
                if k.gefeuert {
                    an += 1;
                }
            }
            let laeuft = if self.aktionen[v].eingang == Some(Eingang::Eine) {
                an > 0
            } else {
                ein > 0 && an == ein
            };
            if laeuft {
                return Some(v);
            }
        }
        None
    }

    pub fn ergebnis(&mut self, v: usize, e: Ausgang) {
        if e == Ausgang::Halt {
            return;
        }
        let a = &self.aktionen[v];
        for k in self.kanten.iter_mut().filter(|k| k.von == a.id) {
            let feuert = match (k.ausgang, e) {
                (Some(KantenAusgang::Dann), Ausgang::Ja)
                | (Some(KantenAusgang::Sonst), Ausgang::Nein)
                | (Some(KantenAusgang::Fertig), Ausgang::Fertig) => true,
                (Some(KantenAusgang::Zweig(n)), Ausgang::Zweig(m)) => n == m,
                (None, Ausgang::Weiter) => true,
                _ => false,
            };
            if feuert {
                k.gefeuert = true;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::bots::regeln::BotRegeln;
    use serde_json::json;

    /// Ein Lauf ohne Nebenwirkungen (wie `flussLauf`).
    fn lauf(regel: &Regel, wahr: &[&str], start: Option<&str>) -> Vec<String> {
        let mut plan = Plan::neu(regel, start);
        let mut aus = Vec::new();
        while let Some(v) = plan.naechster() {
            let a = &regel.aktionen[v];
            aus.push(a.id.clone());
            let e = match &a.art {
                AktionArt::Verzweigen { nicht, .. } => {
                    if wahr.contains(&a.id.as_str()) != *nicht {
                        Ausgang::Ja
                    } else {
                        Ausgang::Nein
                    }
                }
                art if ist_pause(art) => Ausgang::Halt,
                _ => Ausgang::Weiter,
            };
            plan.ergebnis(v, e);
        }
        aus
    }

    fn regel(wert: serde_json::Value) -> Regel {
        let werk: BotRegeln =
            serde_json::from_value(json!({ "version": 1, "regeln": [wert] })).unwrap();
        crate::services::bots::regeln::pruefen(&werk).unwrap();
        werk.regeln.into_iter().next().unwrap()
    }

    fn bed(id: &str, muster: &str) -> serde_json::Value {
        json!({ "id": id, "art": "verzweigen", "bedingung": { "art": "nachricht", "muster": muster } })
    }

    fn folge(id: &str) -> serde_json::Value {
        json!({ "id": id, "art": "senden", "text": id })
    }

    /// Das Beispiel des Wunsches (gleich in `botsGraph.test.ts`).
    fn beispiel(eingang_fa: Option<&str>) -> Regel {
        let mut fa = folge("FA");
        if let Some(e) = eingang_fa {
            fa["eingang"] = json!(e);
        }
        regel(json!({
            "id": "bsp",
            "ausloeser": { "art": "befehl", "befehl": "x" },
            "aktionen": [bed("A", "a"), bed("B", "b"), fa, folge("FB"), bed("C", "c"), folge("FC"), folge("FD")],
            "kanten": [
                { "von": "@start", "nach": "A" },
                { "von": "@start", "nach": "B" },
                { "von": "A", "nach": "FA", "ausgang": "dann" },
                { "von": "B", "nach": "FA", "ausgang": "dann" },
                { "von": "B", "nach": "FB", "ausgang": "dann" },
                { "von": "FB", "nach": "C" },
                { "von": "C", "nach": "FC", "ausgang": "dann" },
                { "von": "C", "nach": "FD", "ausgang": "dann" }
            ]
        }))
    }

    fn folgen(r: &Regel, wahr: &[&str]) -> Vec<String> {
        lauf(r, wahr, None)
            .into_iter()
            .filter(|id| id.starts_with('F'))
            .collect()
    }

    #[test]
    fn beispiel_alle_faelle() {
        let r = beispiel(None);
        assert_eq!(folgen(&r, &["A", "B"]), ["FA", "FB"]);
        assert_eq!(folgen(&r, &["A", "B", "C"]), ["FA", "FB", "FC", "FD"]);
        assert_eq!(folgen(&r, &["B"]), ["FB"]);
        assert!(folgen(&r, &["A"]).is_empty());
        assert_eq!(lauf(&r, &["A"], None), ["A", "B"]);
        assert_eq!(folgen(&r, &["B", "C"]), ["FB", "FC", "FD"]);
        // C wird nur nach Folge B geprüft.
        assert_eq!(lauf(&r, &[], None), ["A", "B"]);
    }

    #[test]
    fn oder_zusammenfluss_laeuft_einmal() {
        let r = beispiel(Some("eine"));
        assert_eq!(lauf(&r, &["A"], None), ["A", "B", "FA"]);
        assert_eq!(folgen(&r, &["A", "B"]), ["FA", "FB"]);
    }

    #[test]
    fn nicht_dreht_um() {
        let mut r = beispiel(None);
        if let AktionArt::Verzweigen { nicht, .. } = &mut r.aktionen[1].art {
            *nicht = true;
        }
        assert_eq!(folgen(&r, &[]), ["FB"]);
    }

    #[test]
    fn warten_kreis_und_fortsetzung() {
        let r = regel(json!({
            "id": "w",
            "ausloeser": { "art": "befehl", "befehl": "x" },
            "aktionen": [
                folge("a"),
                { "id": "w", "art": "warten", "frage": "?", "variable": "v" },
                bed("c", "ja"),
                folge("ok")
            ],
            "kanten": [
                { "von": "@start", "nach": "a" },
                { "von": "@start", "nach": "w" },
                { "von": "w", "nach": "c" },
                { "von": "c", "nach": "ok", "ausgang": "dann" },
                { "von": "c", "nach": "w", "ausgang": "sonst" }
            ]
        }));
        assert_eq!(lauf(&r, &["c"], None), ["a", "w"]);
        assert_eq!(lauf(&r, &["c"], Some("nach:w")), ["c", "ok"]);
        assert_eq!(lauf(&r, &[], Some("nach:w")), ["c", "w"]);
        assert!(lauf(&r, &[], Some("")).is_empty());
        assert_eq!(lauf(&r, &[], Some("ok")), ["ok"]);
    }

    fn pruefe(wert: serde_json::Value) -> Result<(), String> {
        let werk: BotRegeln =
            serde_json::from_value(json!({ "version": 1, "regeln": [wert] })).unwrap();
        crate::services::bots::regeln::pruefen(&werk)
    }

    #[test]
    fn pruefung_kreis_zusammenfluss_ausgang() {
        let basis = |aktionen: serde_json::Value, kanten: serde_json::Value| {
            json!({ "id": "r", "ausloeser": { "art": "befehl", "befehl": "x" },
                    "aktionen": aktionen, "kanten": kanten })
        };
        // Kreis ohne Warten.
        let e = pruefe(basis(
            json!([folge("a"), folge("b")]),
            json!([{ "von": "@start", "nach": "a" }, { "von": "a", "nach": "b" }, { "von": "b", "nach": "a" }]),
        ));
        assert_eq!(e.unwrap_err(), KREIS);
        // Verzögerung vor einem „alle“-Zusammenfluss.
        let verz = json!({ "id": "d", "art": "verzoegern", "dauer": 5, "einheit": "minuten" });
        let kanten = json!([
            { "von": "@start", "nach": "a" }, { "von": "@start", "nach": "d" },
            { "von": "a", "nach": "b" }, { "von": "d", "nach": "b" }
        ]);
        let e = pruefe(basis(json!([folge("a"), verz, folge("b")]), kanten.clone()));
        assert_eq!(e.unwrap_err(), ZUSAMMENFLUSS);
        let mut b = folge("b");
        b["eingang"] = json!("eine");
        assert!(pruefe(basis(json!([folge("a"), verz, b]), kanten)).is_ok());
        // Ausgang passt nicht zur Art.
        let e = pruefe(basis(
            json!([folge("a")]),
            json!([{ "von": "@start", "nach": "a", "ausgang": "dann" }]),
        ));
        assert!(e.unwrap_err().contains("Ausgang"));
        // Bedingungsliste mit Kanten.
        let mut r = basis(
            json!([folge("a")]),
            json!([{ "von": "@start", "nach": "a" }]),
        );
        r["bedingungen"] = json!([{ "art": "zufall", "prozent": 50 }]);
        assert!(pruefe(r).unwrap_err().contains("eigene Kästchen"));
        // Zu kurze Verzögerung.
        let e = pruefe(basis(
            json!([{ "id": "d", "art": "verzoegern", "dauer": 5, "einheit": "sekunden" }]),
            json!([{ "von": "@start", "nach": "d" }]),
        ));
        assert!(e.unwrap_err().contains("10 Sekunden"));
    }

    #[test]
    fn schleife_weiche_und_rumpf_pruefung() {
        let r = regel(json!({
            "id": "r1", "ausloeser": { "art": "befehl", "befehl": "x" },
            "aktionen": [
                { "id": "l", "art": "fuer_jeden", "quelle": "mitglieder" },
                { "id": "a", "art": "senden", "text": "{eintrag}" },
                { "id": "w", "art": "zufallsweiche", "gewichte": [1, 3] },
                { "id": "z", "art": "senden", "text": "fertig" }
            ],
            "kanten": [
                { "von": "@start", "nach": "l" },
                { "von": "l", "ausgang": "jeder", "nach": "a" },
                { "von": "l", "ausgang": "fertig", "nach": "w" },
                { "von": "w", "ausgang": "w1", "nach": "z" }
            ]
        }));
        // Im äusseren Lauf läuft der Rumpf nicht – erst über `aus:l:jeder`.
        let mut plan = Plan::neu(&r, None);
        let l = plan.naechster().unwrap();
        assert_eq!(r.aktionen[l].id, "l");
        let mut rumpf = Plan::neu(&r, Some("aus:l:jeder"));
        assert_eq!(
            rumpf.naechster().map(|i| r.aktionen[i].id.as_str()),
            Some("a")
        );
        rumpf.ergebnis(1, Ausgang::Weiter);
        assert_eq!(rumpf.naechster(), None);
        plan.ergebnis(l, Ausgang::Fertig);
        let w = plan.naechster().unwrap();
        assert_eq!(r.aktionen[w].id, "w");
        plan.ergebnis(w, Ausgang::Zweig(1));
        assert_eq!(
            plan.naechster().map(|i| r.aktionen[i].id.as_str()),
            Some("z")
        );

        let mit = |kanten: serde_json::Value, extra: serde_json::Value| {
            let mut aktionen = vec![
                json!({ "id": "l", "art": "fuer_jeden", "quelle": "mitglieder" }),
                json!({ "id": "a", "art": "senden", "text": "x" }),
                json!({ "id": "z", "art": "senden", "text": "y" }),
            ];
            if !extra.is_null() {
                aktionen.push(extra);
            }
            pruefe(
                json!({ "id": "r1", "ausloeser": { "art": "befehl", "befehl": "x" },
                           "aktionen": aktionen, "kanten": kanten }),
            )
        };
        let basis = json!([{ "von": "@start", "nach": "l" }, { "von": "l", "ausgang": "jeder", "nach": "a" },
                           { "von": "l", "ausgang": "fertig", "nach": "z" }]);
        assert_eq!(mit(basis.clone(), serde_json::Value::Null), Ok(()));
        let mut aussen = basis.as_array().unwrap().clone();
        aussen.push(json!({ "von": "z", "nach": "a" }));
        assert_eq!(
            mit(json!(aussen), serde_json::Value::Null),
            Err(SCHLEIFE_AUSSEN.into())
        );
        let mut pause = basis.as_array().unwrap().clone();
        pause.push(json!({ "von": "a", "nach": "v" }));
        assert_eq!(
            mit(
                json!(pause),
                json!({ "id": "v", "art": "verzoegern", "dauer": 1, "einheit": "minuten" })
            ),
            Err(SCHLEIFE_PAUSE.into())
        );
        let leer = json!([{ "von": "@start", "nach": "l" }, { "von": "l", "ausgang": "fertig", "nach": "z" },
                          { "von": "l", "ausgang": "fertig", "nach": "a" }]);
        assert_eq!(
            mit(leer, serde_json::Value::Null),
            Err(SCHLEIFE_LEER.into())
        );
        let falsch = json!([{ "von": "@start", "nach": "l" }, { "von": "l", "ausgang": "dann", "nach": "a" }]);
        assert!(mit(falsch, serde_json::Value::Null)
            .unwrap_err()
            .contains("falschem Ausgang"));
    }
}
