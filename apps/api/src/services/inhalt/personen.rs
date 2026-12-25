//! Personen in einer Suchanfrage: „Anna und Mark in Riga“.
//!
//! Drei Quellen, alle nur mit Dateien, die die fragende Person öffnen darf:
//! Funde zu Mitgliedern, die zugestimmt haben, Markierungen von Hand (Mitglied
//! oder freier Name) und die eigenen privaten Gruppen. Ein Wort gilt nur dann
//! als Person, wenn es so jemanden DORT gibt – sonst verriete schon das
//! Erkennen, dass irgendwo ein „Mark“ markiert ist.

use std::collections::{HashMap, HashSet};

use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;
use crate::suche_token::suchform;

/// So viele Dateien je Person zählen (die neuesten).
const JE_PERSON: i64 = 3000;

/// Füllwörter zwischen Namen, Orten und Inhalt.
const BINDEWOERTER: &[&str] = &[
    "und", "oder", "mit", "in", "im", "am", "an", "auf", "bei", "beim", "von", "vom", "aus", "zu",
    "zum", "zur", "der", "die", "das", "den", "dem", "wo", "and", "with", "at", "of",
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Wo {
    /// Bestätigt oder von Hand markiert – sonst nur vermutet.
    pub sicher: bool,
    pub stelle: Option<i32>,
}

pub struct Personen {
    /// Je genannter Person die Dateien mit ihr.
    pub gruppen: Vec<HashMap<Uuid, Wo>>,
    /// Die Wörter der Anfrage, die Personen waren – wie eingegeben.
    pub namen: Vec<String>,
    /// Was übrig bleibt, ohne Bindewörter.
    pub rest: String,
    /// Wer gemeint ist: `k:<Mitglied>`, `p:<private Gruppe>`, `n:<Name>`.
    pub wer: Vec<String>,
}

impl Personen {
    /// Dateien, in denen ALLE genannten Personen vorkommen.
    pub fn gemeinsam(&self) -> HashMap<Uuid, Wo> {
        let mut gruppen = self.gruppen.iter();
        let Some(erste) = gruppen.next() else {
            return HashMap::new();
        };
        let mut alle = erste.clone();
        for g in gruppen {
            alle.retain(|w, wo| match g.get(w) {
                Some(dort) => {
                    wo.sicher &= dort.sicher;
                    wo.stelle = wo.stelle.or(dort.stelle);
                    true
                }
                None => false,
            });
        }
        alle
    }
}

/// „Annas“ meint auch „Anna“.
fn formen(wort: &str) -> Vec<String> {
    let w = suchform(wort).trim().to_string();
    let mut aus = Vec::new();
    if w.chars().count() < 2 || w.contains(' ') {
        return aus;
    }
    if let Some(ohne) = w.strip_suffix('s').filter(|o| o.chars().count() >= 3) {
        aus.push(ohne.to_string());
    }
    aus.push(w);
    aus
}

type Zeile = (String, Vec<String>, Uuid, bool, Option<i32>);

/// Wörter der Anfrage den Personen zuordnen. Aufeinanderfolgende Wörter
/// derselben Person („Anna Müller“) sind eine, sonst zählt jede für sich;
/// heissen mehrere „Anna“, gilt jede davon.
fn gruppieren(
    worte: &[&str],
    namen: &HashMap<String, HashSet<String>>,
) -> (Vec<HashSet<String>>, Vec<String>, Vec<String>) {
    let mut gruppen: Vec<HashSet<String>> = Vec::new();
    let mut gezeigt: Vec<String> = Vec::new();
    let mut rest = Vec::new();
    let mut direkt_davor = false;
    for roh in worte {
        let formen = formen(roh);
        let wer: HashSet<String> = if BINDEWOERTER.contains(&suchform(roh).trim()) {
            HashSet::new()
        } else {
            namen
                .iter()
                .filter(|(_, w)| formen.iter().any(|f| w.contains(f)))
                .map(|(k, _)| k.clone())
                .collect()
        };
        if wer.is_empty() {
            rest.push((*roh).to_string());
            direkt_davor = false;
            continue;
        }
        if let (true, Some(davor), Some(name)) =
            (direkt_davor, gruppen.last_mut(), gezeigt.last_mut())
        {
            let beide: HashSet<String> = davor.intersection(&wer).cloned().collect();
            if !beide.is_empty() {
                *davor = beide;
                *name = format!("{name} {roh}");
                continue;
            }
        }
        gruppen.push(wer);
        gezeigt.push(
            roh.trim_matches([',', ';', '.', '&', '„', '“', '"'])
                .to_string(),
        );
        direkt_davor = true;
    }
    (gruppen, gezeigt, rest)
}

pub async fn erkennen(pool: &PgPool, ich: Uuid, text: &str) -> AppResult<Option<Personen>> {
    let worte: Vec<&str> = text.split_whitespace().collect();
    let gesucht: Vec<String> = worte
        .iter()
        .filter(|w| !BINDEWOERTER.contains(&suchform(w).trim()))
        .flat_map(|w| formen(w))
        .collect();
    if gesucht.is_empty() {
        return Ok(None);
    }
    // Erst die Namen (billig), dann je Person ihre Dateien, dann der Zugriff.
    let zeilen: Vec<Zeile> = sqlx::query_as(
        "with leute as materialized (
           select u.id, w.worte
             from users u
             cross join lateral (
               select string_to_array(trim(suchform(concat_ws(' ', u.display_name, u.spitzname,
                                                              u.username))), ' ') as worte) w
            where w.worte && $1::text[]
         ),
         stellen as (
           select 'k:' || l.id as wer, l.worte, f.wurzel_id, f.zustand = 'bestaetigt' as sicher,
                  f.stelle_ms, f.erstellt_at
             from leute l
             join gesicht_personen p on p.user_id = l.id and p.art = 'konto'
             join gesicht_funde f on f.person_id = p.id and f.zustand <> 'abgelehnt'
           union all
           select 'k:' || l.id, l.worte, m.wurzel_id, true, null, m.erstellt_at
             from leute l
             join personen_markierungen m on m.user_id = l.id and not m.entfernt
           union all
           select 'n:' || trim(suchform(m.name)), w.worte, m.wurzel_id, true, null, m.erstellt_at
             from personen_markierungen m
             cross join lateral (
               select string_to_array(trim(suchform(m.name)), ' ') as worte) w
            where m.name is not null and w.worte && $1::text[]
           union all
           select 'p:' || p.id, w.worte, f.wurzel_id, f.zustand = 'bestaetigt',
                  f.stelle_ms, f.erstellt_at
             from gesicht_personen p
             cross join lateral (
               select string_to_array(trim(suchform(p.name)), ' ') as worte) w
             join gesicht_funde f on f.person_id = p.id and f.zustand <> 'abgelehnt'
            where p.art = 'privat' and p.user_id = $2 and w.worte && $1::text[]
         ),
         neueste as (
           select s.*, row_number() over (partition by s.wer order by s.erstellt_at desc) as nr
             from stellen s
         ),
         offen as materialized (
           select d.wurzel_id
             from (select distinct wurzel_id from neueste where nr <= $3) d
            where exists (select 1 from attachments a
                           where a.wurzel_id = d.wurzel_id and a.status = 'ready'
                             and (a.besitzer_id = $2 or darf_anhang_sehen(a.id, $2)))
         )
         select n.wer, n.worte, n.wurzel_id, n.sicher, n.stelle_ms
           from neueste n join offen o on o.wurzel_id = n.wurzel_id
          where n.nr <= $3",
    )
    .bind(&gesucht)
    .bind(ich)
    .bind(JE_PERSON)
    .fetch_all(pool)
    .await?;
    if zeilen.is_empty() {
        return Ok(None);
    }
    let mut namen: HashMap<String, HashSet<String>> = HashMap::new();
    let mut dateien: HashMap<String, HashMap<Uuid, Wo>> = HashMap::new();
    for (wer, w, wurzel, sicher, stelle) in zeilen {
        namen
            .entry(wer.clone())
            .or_insert_with(|| w.into_iter().collect());
        let wo = dateien
            .entry(wer)
            .or_default()
            .entry(wurzel)
            .or_insert(Wo { sicher, stelle });
        wo.sicher |= sicher;
        wo.stelle = wo.stelle.or(stelle);
    }
    let (gruppen, gezeigt, rest) = gruppieren(&worte, &namen);
    if gruppen.is_empty() {
        return Ok(None);
    }
    let gemeint = gruppen.iter().flatten().cloned().collect();
    let gruppen = gruppen
        .into_iter()
        .map(|wer| {
            let mut alle: HashMap<Uuid, Wo> = HashMap::new();
            for (w, wo) in wer.iter().filter_map(|k| dateien.get(k)).flatten() {
                let e = alle.entry(*w).or_insert(*wo);
                e.sicher |= wo.sicher;
            }
            alle
        })
        .collect();
    Ok(Some(Personen {
        gruppen,
        namen: gezeigt,
        rest: rest
            .into_iter()
            .filter(|w| !BINDEWOERTER.contains(&suchform(w).trim()) && w != "&")
            .collect::<Vec<_>>()
            .join(" "),
        wer: gemeint,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leute() -> HashMap<String, HashSet<String>> {
        [
            ("k:1", vec!["anna", "mueller", "anni"]),
            ("k:2", vec!["anna", "schmidt"]),
            ("n:mark", vec!["mark"]),
        ]
        .into_iter()
        .map(|(k, w)| (k.into(), w.into_iter().map(String::from).collect()))
        .collect()
    }

    fn zerlegt(text: &str) -> (Vec<usize>, Vec<String>, Vec<String>) {
        let worte: Vec<&str> = text.split_whitespace().collect();
        let (g, n, r) = gruppieren(&worte, &leute());
        (g.iter().map(HashSet::len).collect(), n, r)
    }

    #[test]
    fn namen_werden_personen_und_der_rest_bleibt() {
        let (g, namen, rest) = zerlegt("Anna und Mark in Riga");
        assert_eq!(g, [2, 1]);
        assert_eq!(namen, ["Anna", "Mark"]);
        assert_eq!(rest, ["und", "in", "Riga"]);
        // Vor- und Nachname sind eine Person, zwei Vornamen zwei.
        let (g, namen, _) = zerlegt("Anna Müller Mark");
        assert_eq!(g, [1, 1]);
        assert_eq!(namen, ["Anna Müller", "Mark"]);
        // Genitiv, und unbekannte Namen bleiben Wörter.
        assert_eq!(zerlegt("Annas Geburtstag mit Peter").1, ["Annas"]);
        assert_eq!(zerlegt("Annegret").0, [0usize; 0]);
    }

    #[test]
    fn gemeinsam_heisst_alle_auf_demselben_bild() {
        let [a, b, c] = [1, 2, 3].map(Uuid::from_u128);
        let wo = |sicher, stelle| Wo { sicher, stelle };
        let p = Personen {
            gruppen: vec![
                HashMap::from([(a, wo(true, None)), (b, wo(true, None))]),
                HashMap::from([(b, wo(false, Some(7))), (c, wo(true, None))]),
            ],
            namen: vec![],
            rest: String::new(),
            wer: vec![],
        };
        let g = p.gemeinsam();
        assert_eq!(g.len(), 1);
        assert_eq!(g[&b], wo(false, Some(7)));
    }
}
