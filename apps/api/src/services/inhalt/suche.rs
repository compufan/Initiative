//! Die Kandidaten der Inhaltssuche – nur aus den Indextabellen, nie aus den
//! Dateien. Zugriff, Zeitraum, Art und Blättern regelt danach die Dateisuche
//! (`modules::dateisuche`, Quelle `Inhalt`): Was die Person nicht öffnen
//! darf, fällt dort heraus, egal wie gut es hier passt.
//!
//! Punkte je Familie (zusammengezählt): Volltext 30–60, Bedeutung 10–50, Bild
//! 10–50, Gesprochenes nach Bedeutung 10–50, Ort 40, Personen 60 (nur
//! vermutet: 40). In Einern, damit das Passendste wirklich vorn steht.
//!
//! Stehen Personen in der Anfrage („Anna und Mark in Riga“), müssen alle auf
//! dem Bild sein und ein genannter Ort muss stimmen; was sonst noch dasteht,
//! grenzt weiter ein, solange davon überhaupt etwas passt.
//!
//! Die Namenssuche zählt wie gewohnt (je Wort 10–30); je Datei gilt der höhere
//! Wert aus Name und Inhalt.

use std::collections::{HashMap, HashSet};

use serde_json::json;
use uuid::Uuid;

use super::anfrage::zerlegen;
use super::{personen, ton, vektoren, STUFE_BILD, STUFE_TEXT, STUFE_TON};
use crate::error::AppResult;
use crate::state::AppState;
use crate::suche_token;

/// So viele Kandidaten je Weg.
const HOECHSTENS: i64 = 300;
/// Bilder mehr: Der Zugriff siebt erst danach, und Fotos sind viele.
const HOECHSTENS_BILD: usize = 1000;

pub struct Kandidaten {
    pub woerter: Vec<String>,
    pub alle: bool,
    pub wurzeln: Vec<Uuid>,
    pub punkte: Vec<i32>,
    pub arten: Vec<&'static str>,
    pub mimes: Vec<String>,
    pub info: serde_json::Value,
    /// Aufnahmen: die beste Stelle je Familie. Ein gesagtes Wort geht vor
    /// dem Bild, das Bild vor Gesprochenem, das nur dem Sinn nach passt.
    pub stellen: HashMap<Uuid, Stelle>,
    /// Was ich zu genau diesen Wörtern schon gesagt habe.
    pub urteile: HashMap<Uuid, bool>,
}

pub struct Stelle {
    pub ms: i32,
    /// Was dort gesagt wird.
    pub zitat: Option<String>,
}

/// Der Teil der Anfrage, der ein Bild beschreiben könnte: ohne Dateinamen und
/// Nummern („IMG_2034“, „2024“), die sonst zu irgendetwas passten.
fn bildworte(text: &str) -> String {
    let worte: Vec<&str> = text
        .split_whitespace()
        .filter(|w| !w.chars().any(|z| z.is_ascii_digit() || z == '_'))
        .collect();
    if worte.iter().any(|w| w.chars().count() >= 3) {
        worte.join(" ")
    } else {
        String::new()
    }
}

/// Die Suchwörter, unter denen ein Urteil gemerkt wird: Reihenfolge und
/// Schreibweise zählen nicht.
pub fn urteilswoerter(q: &str) -> Vec<String> {
    let mut worte: Vec<String> = suche_token::anfrage(q)
        .into_iter()
        .map(|b| b.wort)
        .take(32)
        .collect();
    worte.sort();
    worte
}

/// Eine Anfrage, aufgeteilt in Orte, Personen und den Rest.
pub(super) struct Gefragt {
    woerter: Vec<String>,
    orte: Vec<String>,
    pub(super) leute: Option<personen::Personen>,
    /// Was ein Bild oder ein Text sagen soll – ohne die Namen von Personen.
    pub(super) text: String,
}

pub(super) async fn aufteilen(pool: &sqlx::PgPool, ich: Uuid, rest: &str) -> AppResult<Gefragt> {
    let woerter: Vec<String> = suche_token::anfrage(rest)
        .into_iter()
        .map(|b| b.wort)
        .collect();

    // Orte: nur, was ein erfasstes Foto als Ort trägt.
    let orte: Vec<String> = if woerter.is_empty() {
        Vec::new()
    } else {
        sqlx::query_scalar(
            "select w from unnest($1::text[]) as w
              where exists (select 1 from inhalt_orte o where o.woerter @> array[w])",
        )
        .bind(&woerter)
        .fetch_all(pool)
        .await?
    };
    let ist_ort = |w: &str| orte.contains(&suche_token::suchform(w).trim().to_string());
    let ohne_orte: String = rest
        .split_whitespace()
        .filter(|w| !ist_ort(w))
        .collect::<Vec<_>>()
        .join(" ");

    let leute = personen::erkennen(pool, ich, &ohne_orte).await?;
    Ok(Gefragt {
        text: leute.as_ref().map_or(&ohne_orte, |l| &l.rest).clone(),
        woerter,
        orte,
        leute,
    })
}

/// Der Suchtext als Vektor für Bilder; ohne etwas, das man sehen könnte, keiner.
pub(super) async fn bildfrage(url: &str, text: &str) -> Option<Vec<f32>> {
    let sicht = bildworte(text);
    if url.is_empty() || sicht.is_empty() {
        return None;
    }
    super::anfrage_einbetten(url, STUFE_BILD, &sicht).await
}

pub async fn kandidaten(state: &AppState, ich: Uuid, q: &str) -> AppResult<Kandidaten> {
    let z = zerlegen(q);
    let pool = &state.pool;
    let Gefragt {
        woerter,
        orte,
        leute,
        text: inhalt_text,
    } = aufteilen(pool, ich, &z.rest).await?;

    let mut punkte: HashMap<Uuid, i32> = HashMap::new();
    let mut volltext = false;
    let mut bedeutung = false;
    let mut bilder = false;
    let mut bilder_gefragt = false;
    let mut stellen: HashMap<Uuid, Stelle> = HashMap::new();
    if !inhalt_text.trim().is_empty() {
        let treffer: Vec<(Uuid, f32)> = sqlx::query_as(
            "select s.wurzel_id, max(ts_rank_cd(s.tsv, q))::float4
               from inhalt_stuecke s, websearch_to_tsquery('german', $1) q
              where s.tsv @@ q
              group by s.wurzel_id
              order by 2 desc
              limit $2",
        )
        .bind(&inhalt_text)
        .bind(HOECHSTENS)
        .fetch_all(pool)
        .await?;
        volltext = true;
        let gefunden: Vec<Uuid> = treffer.iter().map(|(w, _)| *w).collect();
        let gesagt: Vec<(Uuid, i32, i32, String)> = sqlx::query_as(
            "select w, von, bis,
                    ts_headline('german', text, q,
                                E'StartSel=\x02, StopSel=\x03, HighlightAll=true')
               from (select distinct on (s.wurzel_id) s.wurzel_id as w, s.von, s.bis, s.text, q
                       from inhalt_stuecke s, websearch_to_tsquery('german', $1) q
                      where s.stufe = 'ton' and s.wurzel_id = any($2) and s.tsv @@ q
                      order by s.wurzel_id, ts_rank_cd(s.tsv, q) desc, s.von) bestes",
        )
        .bind(&inhalt_text)
        .bind(&gefunden)
        .fetch_all(pool)
        .await?;
        for (w, von, bis, markiert) in gesagt {
            let (ms, zitat) = ton::ausschnitt(&markiert, von, bis);
            let zitat = Some(zitat);
            stellen.insert(w, Stelle { ms, zitat });
        }
        for (w, rang) in treffer {
            *punkte.entry(w).or_default() += 30 + ((rang * 100.0) as i32).clamp(0, 30);
        }
        let url = state.config.inhalt_url.as_str();
        if !url.is_empty() {
            bilder_gefragt = !bildworte(&inhalt_text).is_empty();
            let (text_vektor, bild_vektor) = tokio::join!(
                super::anfrage_einbetten(url, STUFE_TEXT, &inhalt_text),
                bildfrage(url, &inhalt_text)
            );
            let mut sinngemaess: Vec<vektoren::Treffer> = Vec::new();
            if let Some(v) = text_vektor {
                let gesagt = vektoren::aktuell(pool, &state.instanz.schema, STUFE_TON).await?;
                let satz = vektoren::aktuell(pool, &state.instanz.schema, STUFE_TEXT).await?;
                let (liste, aufnahmen) = tokio::task::spawn_blocking(move || {
                    let suchen =
                        |s: &vektoren::Satz| s.suchen(&v, vektoren::SCHWELLE, HOECHSTENS as usize);
                    (suchen(&satz), suchen(&gesagt))
                })
                .await
                .unwrap_or_default();
                bedeutung = true;
                sinngemaess = aufnahmen;
                for t in liste.iter().chain(&sinngemaess) {
                    *punkte.entry(t.wurzel).or_default() +=
                        (((t.kosinus - 0.35) * 100.0).round() as i32).clamp(10, 50);
                }
            }
            if let Some(v) = bild_vektor {
                let satz = vektoren::aktuell(pool, &state.instanz.schema, STUFE_BILD).await?;
                let liste =
                    tokio::task::spawn_blocking(move || satz.suchen_bild(&v, HOECHSTENS_BILD))
                        .await
                        .unwrap_or_default();
                bilder = true;
                for t in liste {
                    *punkte.entry(t.wurzel).or_default() +=
                        10 + ((t.kosinus * 800.0) as i32).clamp(0, 40);
                    if let Some(ms) = t.stelle {
                        let zitat = None;
                        stellen.entry(t.wurzel).or_insert(Stelle { ms, zitat });
                    }
                }
            }
            sinngemaess.retain(|t| !stellen.contains_key(&t.wurzel));
            let (w, von): (Vec<Uuid>, Vec<i32>) = sinngemaess
                .iter()
                .filter_map(|t| Some((t.wurzel, t.stelle?)))
                .unzip();
            let saetze: Vec<(Uuid, i32, i32, String)> = sqlx::query_as(
                "select s.wurzel_id, s.von, s.bis, s.text
                   from unnest($1::uuid[], $2::int[]) as t (w, von)
                   join inhalt_stuecke s
                     on s.wurzel_id = t.w and s.stufe = 'ton' and s.stueck = t.von",
            )
            .bind(&w)
            .bind(&von)
            .fetch_all(pool)
            .await?;
            for (w, von, bis, text) in saetze {
                let (ms, zitat) = ton::ausschnitt(&text, von, bis);
                let zitat = Some(zitat);
                stellen.insert(w, Stelle { ms, zitat });
            }
        }
    }
    let hier: Vec<Uuid> = if orte.is_empty() {
        Vec::new()
    } else {
        sqlx::query_scalar("select wurzel_id from inhalt_orte where woerter && $1 limit 2000")
            .bind(&orte)
            .fetch_all(pool)
            .await?
    };
    if let Some(leute) = &leute {
        let mut dabei = leute.gemeinsam();
        if !orte.is_empty() {
            let hier: HashSet<Uuid> = hier.iter().copied().collect();
            dabei.retain(|w, _| hier.contains(w));
        }
        if dabei.keys().any(|w| punkte.contains_key(w)) {
            dabei.retain(|w, _| punkte.contains_key(w));
        }
        let mut gemeinsam: HashMap<Uuid, i32> = HashMap::with_capacity(dabei.len());
        for (w, wo) in dabei {
            let p = punkte.get(&w).copied().unwrap_or(0) + if wo.sicher { 60 } else { 40 };
            gemeinsam.insert(w, p);
            if let Some(ms) = wo.stelle {
                stellen.entry(w).or_insert(Stelle { ms, zitat: None });
            }
        }
        // „Anna“ kann auch in einem Text stehen: der Wortlaut zählt weiter.
        let im_text: Vec<Uuid> = sqlx::query_scalar(
            "select distinct wurzel_id from inhalt_stuecke
              where tsv @@ websearch_to_tsquery('german', $1) limit $2",
        )
        .bind(&z.rest)
        .bind(HOECHSTENS)
        .fetch_all(pool)
        .await?;
        for w in im_text {
            gemeinsam.entry(w).or_insert(30);
        }
        punkte = gemeinsam;
    } else {
        for w in hier {
            *punkte.entry(w).or_default() += 40;
        }
    }
    // Mein eigenes Urteil geht vor. „Passt nicht“ zu „rotes T-Shirt“ gilt auch
    // für „rotes T-Shirt Strand“, „Passt“ auch schon für „T-Shirt“.
    let gefragt = urteilswoerter(q);
    let gesagt: Vec<(Uuid, bool, bool)> = sqlx::query_as(
        "select wurzel_id, passt, woerter = $2 from suche_urteile
          where user_id = $1
            and ((not passt and woerter <@ $2) or (passt and woerter @> $2 and $2 <> '{}'))
          order by erstellt_at",
    )
    .bind(ich)
    .bind(&gefragt)
    .fetch_all(pool)
    .await?;
    let mut urteile: HashMap<Uuid, bool> = HashMap::new();
    let mut ausgeblendet: i64 = 0;
    let genau: HashSet<Uuid> = gesagt.iter().filter(|(_, _, g)| *g).map(|z| z.0).collect();
    for (w, passt, dieselben) in gesagt {
        if dieselben {
            urteile.insert(w, passt);
        } else if genau.contains(&w) {
            // Zu genau diesen Wörtern gibt es ein eigenes Urteil.
            continue;
        }
        if passt {
            *punkte.entry(w).or_default() += 60;
        } else {
            punkte.remove(&w);
            ausgeblendet += i64::from(dieselben);
        }
    }
    let ort_namen: Vec<String> = if orte.is_empty() {
        Vec::new()
    } else {
        sqlx::query_scalar(
            "select distinct name from inhalt_orte where woerter && $1 order by name limit 5",
        )
        .bind(&orte)
        .fetch_all(pool)
        .await?
    };
    // Ältere Fotos kommen nachts dran: Wer nichts findet, soll das wissen.
    let bilder_offen: i64 = if bilder_gefragt {
        sqlx::query_scalar(
            // Nicht mitgezählt: was schon gefunden wird und nur besser werden soll.
            "select count(*) from inhalt_auftraege j where j.stufe = 'bild' and j.zustand = 'offen'
                and not exists (select 1 from inhalt_stuecke s
                                 where s.wurzel_id = j.wurzel_id and s.stufe = 'bild')",
        )
        .fetch_one(pool)
        .await?
    } else {
        0
    };
    let (wurzeln, punkte): (Vec<Uuid>, Vec<i32>) = punkte.into_iter().unzip();
    Ok(Kandidaten {
        alle: z.rest.trim().is_empty(),
        woerter,
        wurzeln,
        punkte,
        info: json!({
            "arten": z.art_woerter,
            "orte": ort_namen,
            "personen": leute.map(|l| l.namen).unwrap_or_default(),
            "volltext": volltext,
            "bedeutung": bedeutung,
            "bilder": bilder,
            "bilderGefragt": bilder_gefragt,
            "bilderOffen": bilder_offen,
            "ausgeblendet": ausgeblendet,
            "dienst": !state.config.inhalt_url.is_empty(),
        }),
        stellen,
        urteile,
        arten: z.arten,
        mimes: z.mimes.iter().map(|m| m.to_string()).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::bildworte;

    #[test]
    fn dateinamen_und_nummern_beschreiben_kein_bild() {
        assert_eq!(bildworte("grüner Hut"), "grüner Hut");
        assert_eq!(bildworte("Urlaub 2024"), "Urlaub");
        assert_eq!(bildworte("IMG_2034.jpg"), "");
        assert_eq!(bildworte("a1 zu"), "");
    }
}
