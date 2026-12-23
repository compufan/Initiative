//! Die Kandidaten der Inhaltssuche – nur aus den Indextabellen, nie aus den
//! Dateien. Zugriff, Zeitraum, Art und Blättern regelt danach die Dateisuche
//! (`modules::dateisuche`, Quelle `Inhalt`): Was die Person nicht öffnen
//! darf, fällt dort heraus, egal wie gut es hier passt.
//!
//! Punkte je Familie (zusammengezählt): Volltext 3–6, Bedeutung 1–5, Ort 4.
//! Die Namenssuche zählt wie gewohnt (je Wort 1–3); je Datei gilt der höhere
//! Wert aus Name und Inhalt.

use std::collections::HashMap;

use serde_json::json;
use uuid::Uuid;

use super::anfrage::zerlegen;
use super::vektoren;
use crate::error::AppResult;
use crate::state::AppState;
use crate::suche_token;

/// So viele Kandidaten je Weg.
const HOECHSTENS: i64 = 300;

pub struct Kandidaten {
    pub woerter: Vec<String>,
    pub alle: bool,
    pub wurzeln: Vec<Uuid>,
    pub punkte: Vec<i32>,
    pub arten: Vec<&'static str>,
    pub mimes: Vec<String>,
    pub info: serde_json::Value,
}

pub async fn kandidaten(state: &AppState, q: &str) -> AppResult<Kandidaten> {
    let z = zerlegen(q);
    let pool = &state.pool;
    let woerter: Vec<String> = suche_token::anfrage(&z.rest)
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
    let inhalt_text: String = z
        .rest
        .split_whitespace()
        .filter(|w| !orte.contains(&suche_token::suchform(w).trim().to_string()))
        .collect::<Vec<_>>()
        .join(" ");

    let mut punkte: HashMap<Uuid, i32> = HashMap::new();
    let mut volltext = false;
    let mut bedeutung = false;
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
        for (w, rang) in treffer {
            *punkte.entry(w).or_default() += 3 + ((rang * 10.0) as i32).clamp(0, 3);
        }
        let url = state.config.inhalt_url.as_str();
        if !url.is_empty() {
            if let Some(v) = super::anfrage_einbetten(url, &inhalt_text).await {
                let satz = vektoren::aktuell(pool, &state.instanz.schema).await?;
                let liste =
                    tokio::task::spawn_blocking(move || satz.suchen(&v, HOECHSTENS as usize))
                        .await
                        .unwrap_or_default();
                bedeutung = true;
                for (w, kosinus) in liste {
                    *punkte.entry(w).or_default() +=
                        (((kosinus - 0.35) * 10.0).round() as i32).clamp(1, 5);
                }
            }
        }
    }
    if !orte.is_empty() {
        let hier: Vec<Uuid> =
            sqlx::query_scalar("select wurzel_id from inhalt_orte where woerter && $1 limit 2000")
                .bind(&orte)
                .fetch_all(pool)
                .await?;
        for w in hier {
            *punkte.entry(w).or_default() += 4;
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
    let (wurzeln, punkte): (Vec<Uuid>, Vec<i32>) = punkte.into_iter().unzip();
    Ok(Kandidaten {
        alle: z.rest.trim().is_empty(),
        woerter,
        wurzeln,
        punkte,
        info: json!({
            "arten": z.art_woerter,
            "orte": ort_namen,
            "volltext": volltext,
            "bedeutung": bedeutung,
            "dienst": !state.config.inhalt_url.is_empty(),
        }),
        arten: z.arten,
        mimes: z.mimes.iter().map(|m| m.to_string()).collect(),
    })
}
