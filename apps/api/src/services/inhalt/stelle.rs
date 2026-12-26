//! „Wo steckt der Treffer?“ – für eine Datei, die jemand gerade ansieht.
//!
//! Sofort, aus dem Index: der passendste Teil eines Fotos (einer von neun
//! grossen Ausschnitten), die Gesichter genannter Personen, die passenden
//! Augenblicke eines Videos oder einer Aufnahme und die Textstellen eines
//! Dokuments mit ihren Seiten. Auf Nachfrage ([`genau`]) sieht der Dienst sich
//! das Foto oder das Videobild noch einmal an: ein engerer Kasten und die
//! Zeilen, in denen das gesuchte Wort steht.
//!
//! Der Zugriff ist vorher geprüft (`modules::dateisuche`).

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use super::bild::Zugang;
use super::gesicht::{als_kasten, Kasten};
use super::vektoren::{
    bildwert, vergleich, AUSSCHNITTE_AB, SCHWELLE, SCHWELLE_BILD, SCHWELLE_VIDEOBILD,
};
use super::{
    antwort, datei_holen, lesefehler, suche, ton, DienstFehler, HTTP, STUFE_TEXT, STUFE_TON,
};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// So viele Stellen je Art; nach Bedeutung nur die besten.
const HOECHSTENS: usize = 40;
const HOECHSTENS_SINN: usize = 5;
/// Augenblicke eines Videos, die näher beieinander liegen, sind einer.
const ABSTAND_MS: i32 = 10_000;

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Fundstellen {
    /// Fotos: der passendste Teil, als Anteile (links, oben, Breite, Höhe).
    pub kasten: Option<Kasten>,
    /// Das Gesuchte füllt das ganze Bild (ein Strand).
    pub ganz: bool,
    /// [`genau`] kann hier mehr sagen.
    pub genauer: bool,
    /// Gesichter genannter Personen und Zeilen mit dem gesuchten Wort.
    pub rahmen: Vec<Rahmen>,
    pub stellen: Vec<Stelle>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rahmen {
    pub kasten: Kasten,
    pub name: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stelle {
    /// `seite` (von/bis: Seiten), `ton`, `bild` oder `person` (von: ms).
    pub art: &'static str,
    pub von: i32,
    pub bis: i32,
    /// Der Wortlaut; Treffer stehen zwischen U+0002 und U+0003.
    pub zitat: Option<String>,
    /// Passt dem Sinn nach, das Wort selbst fällt nicht.
    pub sinngemaess: bool,
}

const MARKEN: &str = "StartSel=\x02, StopSel=\x03";

pub async fn finden(state: &AppState, ich: Uuid, wurzel: Uuid, q: &str) -> AppResult<Fundstellen> {
    let pool = &state.pool;
    let gefragt = suche::aufteilen(pool, ich, &super::anfrage::zerlegen(q).rest).await?;
    let mut f = Fundstellen::default();
    if let Some(leute) = &gefragt.leute {
        gesichter(pool, ich, wurzel, &leute.wer, &mut f).await?;
    }
    if gefragt.text.trim().is_empty() {
        return Ok(f);
    }
    im_text(state, wurzel, &gefragt.text, &mut f).await?;
    im_bild(state, wurzel, &gefragt.text, &mut f).await?;
    f.stellen.sort_by_key(|s| s.von);
    Ok(f)
}

/// Für die Kacheln der Trefferliste: wo auf den Fotos etwas passt. Nur aus dem
/// Index, eine Abfrage für die ganze Seite. Was das ganze Bild füllt, bekommt
/// keinen Rahmen.
pub async fn vorschau(
    state: &AppState,
    ich: Uuid,
    q: &str,
    wurzeln: &[Uuid],
) -> AppResult<HashMap<Uuid, Vec<Kasten>>> {
    let pool = &state.pool;
    let mut kaesten: HashMap<Uuid, Vec<Kasten>> = HashMap::new();
    if wurzeln.is_empty() {
        return Ok(kaesten);
    }
    let gefragt = suche::aufteilen(pool, ich, &super::anfrage::zerlegen(q).rest).await?;
    if let Some(leute) = &gefragt.leute {
        let funde: Vec<(Uuid, Vec<f32>)> = sqlx::query_as(
            "select f.wurzel_id, f.kasten
               from gesicht_funde f
               join gesicht_personen p on p.id = f.person_id
              where f.wurzel_id = any($1) and f.zustand <> 'abgelehnt' and f.stelle_ms is null
                and ((p.art = 'konto' and 'k:' || p.user_id = any($2))
                     or (p.art = 'privat' and p.user_id = $3 and 'p:' || p.id = any($2)))",
        )
        .bind(wurzeln)
        .bind(&leute.wer)
        .bind(ich)
        .fetch_all(pool)
        .await?;
        for (w, kasten) in funde {
            kaesten.entry(w).or_default().push(als_kasten(&kasten));
        }
    }
    let Some(v) = suche::bildfrage(&state.config.inhalt_url, &gefragt.text).await else {
        return Ok(kaesten);
    };
    let zeilen: Vec<(Uuid, i32, Vec<u8>)> = sqlx::query_as(
        "select wurzel_id, stueck, vektor from inhalt_stuecke
          where wurzel_id = any($1) and stufe = 'bild' and von is null and vektor is not null
          order by wurzel_id, stueck",
    )
    .bind(wurzeln)
    .fetch_all(pool)
    .await?;
    let mut fotos: HashMap<Uuid, Fotowerte> = HashMap::new();
    for (w, stueck, roh) in zeilen {
        let wert = vergleich(&roh, true, &v);
        if stueck < AUSSCHNITTE_AB {
            let teile = Vec::new();
            fotos.insert(w, Fotowerte { ganz: wert, teile });
        } else if let Some(foto) = fotos.get_mut(&w) {
            foto.teile.push(wert);
        }
    }
    for (w, foto) in fotos {
        if let Some(kasten) = foto.passt().then(|| foto.bester()).flatten() {
            kaesten.entry(w).or_default().push(kasten);
        }
    }
    Ok(kaesten)
}

async fn gesichter(
    pool: &PgPool,
    ich: Uuid,
    wurzel: Uuid,
    wer: &[String],
    f: &mut Fundstellen,
) -> AppResult<()> {
    let funde: Vec<(Vec<f32>, Option<i32>, Option<String>)> = sqlx::query_as(
        "select f.kasten, f.stelle_ms, coalesce(p.name, u.display_name)
           from gesicht_funde f
           join gesicht_personen p on p.id = f.person_id
           left join users u on u.id = p.user_id
          where f.wurzel_id = $1 and f.zustand <> 'abgelehnt'
            and ((p.art = 'konto' and 'k:' || p.user_id = any($2))
                 or (p.art = 'privat' and p.user_id = $3 and 'p:' || p.id = any($2)))
          order by f.stelle_ms, f.id",
    )
    .bind(wurzel)
    .bind(wer)
    .bind(ich)
    .fetch_all(pool)
    .await?;
    for (kasten, stelle, name) in funde {
        match stelle {
            None => f.rahmen.push(Rahmen {
                kasten: als_kasten(&kasten),
                name,
            }),
            Some(ms) => f.stellen.push(Stelle {
                art: "person",
                von: ms,
                bis: ms,
                zitat: name,
                sinngemaess: false,
            }),
        }
    }
    Ok(())
}

/// Textstellen in Dokumenten und Gesprochenem: erst der Wortlaut; steht er
/// nirgends, was dem Sinn nach passt.
async fn im_text(state: &AppState, wurzel: Uuid, text: &str, f: &mut Fundstellen) -> AppResult<()> {
    let worte: Vec<(String, i32, i32, String)> = sqlx::query_as(&format!(
        "select s.stufe, coalesce(s.von, 1), coalesce(s.bis, s.von, 1),
                case when s.stufe = 'ton'
                     then ts_headline('german', s.text, q, E'{MARKEN}, HighlightAll=true')
                     else ts_headline('german', s.text, q,
                            E'{MARKEN}, MaxFragments=3, MaxWords=22, MinWords=8, FragmentDelimiter=\" … \"')
                end
           from inhalt_stuecke s, websearch_to_tsquery('german', $2) q
          where s.wurzel_id = $1 and s.stufe in ('text', 'ton') and s.tsv @@ q
          order by s.stueck
          limit {HOECHSTENS}"
    ))
    .bind(wurzel)
    .bind(text)
    .fetch_all(&state.pool)
    .await?;
    let gefunden = !worte.is_empty();
    for (stufe, von, bis, markiert) in worte {
        f.stellen
            .push(textstelle(&stufe, von, bis, markiert, false));
    }
    let url = state.config.inhalt_url.as_str();
    if gefunden || url.is_empty() {
        return Ok(());
    }
    let stuecke: Vec<(String, i32, i32, String, Vec<u8>)> = sqlx::query_as(
        "select stufe, coalesce(von, 1), coalesce(bis, von, 1), text, vektor
           from inhalt_stuecke
          where wurzel_id = $1 and stufe in ('text', 'ton')
            and vektor is not null and text is not null",
    )
    .bind(wurzel)
    .fetch_all(&state.pool)
    .await?;
    if stuecke.is_empty() {
        return Ok(());
    }
    let Some(v) = super::anfrage_einbetten(url, STUFE_TEXT, text).await else {
        return Ok(());
    };
    let mut nah: Vec<(f32, Stelle)> = stuecke
        .into_iter()
        .map(|(stufe, von, bis, text, roh)| {
            let k = vergleich(&roh, stufe == STUFE_TON, &v);
            (k, textstelle(&stufe, von, bis, text, true))
        })
        .filter(|(k, _)| *k >= SCHWELLE)
        .collect();
    nah.sort_by(|a, b| b.0.total_cmp(&a.0));
    f.stellen
        .extend(nah.into_iter().take(HOECHSTENS_SINN).map(|(_, s)| s));
    Ok(())
}

fn textstelle(stufe: &str, von: i32, bis: i32, text: String, sinngemaess: bool) -> Stelle {
    if stufe == STUFE_TON {
        let (ms, zitat) = ton::ausschnitt(&text, von, bis);
        return Stelle {
            art: "ton",
            von: ms,
            bis,
            zitat: Some(zitat),
            sinngemaess,
        };
    }
    let mut zitat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if sinngemaess && zitat.chars().count() > 240 {
        zitat = zitat.chars().take(230).collect::<String>() + " …";
    }
    Stelle {
        art: "seite",
        von,
        bis,
        zitat: Some(zitat),
        sinngemaess,
    }
}

/// Die Werte des Ganzen und der Ausschnitte eines Fotos.
struct Fotowerte {
    ganz: f32,
    teile: Vec<f32>,
}

impl Fotowerte {
    fn passt(&self) -> bool {
        bildwert(self.ganz, self.teile.iter().copied().reduce(f32::max)) >= SCHWELLE_BILD
    }

    /// Der beste Ausschnitt – oder nichts, wenn das Ganze ebenso gut passt.
    fn bester(&self) -> Option<Kasten> {
        let (nr, wert) = self
            .teile
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))?;
        // Raster wie `HAELFTEN` im Dienst: 3 × 3, halbe Kante.
        (self.ganz < wert - 0.01).then_some([
            (nr % 3) as f32 * 0.25,
            (nr / 3) as f32 * 0.25,
            0.5,
            0.5,
        ])
    }
}

/// Bildvektoren einer Datei mit der Anfrage vergleichen: Foto oder Video.
async fn bildwerte(
    pool: &PgPool,
    wurzel: Uuid,
    v: &[f32],
) -> AppResult<(Option<Fotowerte>, Vec<(i32, f32)>)> {
    let zeilen: Vec<(i32, Option<i32>, Vec<u8>)> = sqlx::query_as(
        "select stueck, von, vektor from inhalt_stuecke
          where wurzel_id = $1 and stufe = 'bild' and vektor is not null order by stueck",
    )
    .bind(wurzel)
    .fetch_all(pool)
    .await?;
    let mut foto: Option<Fotowerte> = None;
    let mut film = Vec::new();
    for (stueck, von, roh) in zeilen {
        let wert = vergleich(&roh, true, v);
        match (von, &mut foto) {
            (Some(ms), _) => film.push((ms, wert)),
            (None, Some(f)) if stueck >= AUSSCHNITTE_AB => f.teile.push(wert),
            (None, _) => {
                foto = Some(Fotowerte {
                    ganz: wert,
                    teile: Vec::new(),
                });
            }
        }
    }
    Ok((foto, film))
}

/// Steht das Gesuchte als Text im Foto?
async fn text_im_foto(pool: &PgPool, wurzel: Uuid, text: &str) -> AppResult<bool> {
    let genau: bool = sqlx::query_scalar(
        "select exists (select 1 from inhalt_stuecke
                         where wurzel_id = $1 and stufe = 'bild' and text is not null
                           and tsv @@ websearch_to_tsquery('german', $2))",
    )
    .bind(wurzel)
    .bind(text)
    .fetch_one(pool)
    .await?;
    Ok(genau
        || !lesefehler::finden(pool, text, Some(wurzel))
            .await
            .is_empty())
}

async fn im_bild(state: &AppState, wurzel: Uuid, text: &str, f: &mut Fundstellen) -> AppResult<()> {
    let url = state.config.inhalt_url.as_str();
    if url.is_empty() {
        return Ok(());
    }
    f.genauer = text_im_foto(&state.pool, wurzel, text).await?;
    let hat: bool = sqlx::query_scalar(
        "select exists (select 1 from inhalt_stuecke
                         where wurzel_id = $1 and stufe = 'bild' and vektor is not null)",
    )
    .bind(wurzel)
    .fetch_one(&state.pool)
    .await?;
    if !hat {
        return Ok(());
    }
    let Some(v) = suche::bildfrage(url, text).await else {
        return Ok(());
    };
    let (foto, mut film) = bildwerte(&state.pool, wurzel, &v).await?;
    if let Some(foto) = foto.filter(Fotowerte::passt) {
        f.kasten = foto.bester();
        f.ganz = f.kasten.is_none() && !foto.teile.is_empty();
        f.genauer = true;
    }
    film.retain(|(_, k)| *k >= SCHWELLE_VIDEOBILD);
    film.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut gewaehlt: Vec<i32> = Vec::new();
    for (ms, _) in film {
        if gewaehlt.len() < 12 && gewaehlt.iter().all(|g| (g - ms).abs() >= ABSTAND_MS) {
            gewaehlt.push(ms);
        }
    }
    f.genauer |= !gewaehlt.is_empty();
    f.stellen.extend(gewaehlt.into_iter().map(|ms| Stelle {
        art: "bild",
        von: ms,
        bis: ms,
        zitat: None,
        sinngemaess: false,
    }));
    Ok(())
}

/* ---------- Genauer hinsehen ---------- */

#[derive(Deserialize)]
struct Wo {
    kasten: Option<Kasten>,
    #[serde(default)]
    ganz: bool,
    #[serde(default)]
    zeilen: Vec<Zeile>,
}

#[derive(Deserialize)]
struct Zeile {
    text: String,
    kasten: Kasten,
}

/// Das Foto (oder das Videobild an `ms`) noch einmal ansehen lassen.
pub async fn genau(
    state: &AppState,
    ich: Uuid,
    wurzel: Uuid,
    q: &str,
    ms: Option<i32>,
) -> AppResult<Fundstellen> {
    let pool = &state.pool;
    let url = state.config.inhalt_url.as_str();
    let mut f = Fundstellen::default();
    if url.is_empty() {
        return Ok(f);
    }
    let text = suche::aufteilen(pool, ich, &super::anfrage::zerlegen(q).rest)
        .await?
        .text;
    let lesen = ms.is_none() && text_im_foto(pool, wurzel, &text).await?;
    let mut vektor: Option<Vec<f32>> = suche::bildfrage(url, &text).await;
    let mut bekannt: Option<Vec<f32>> = None;
    if let Some(v) = &vektor {
        let (foto, film) = bildwerte(pool, wurzel, v).await?;
        match (ms, foto) {
            (None, Some(foto)) if foto.passt() => {
                if !foto.teile.is_empty() {
                    bekannt = Some(std::iter::once(foto.ganz).chain(foto.teile).collect());
                }
            }
            (Some(ms), _) if film.iter().any(|(m, _)| *m == ms) => {}
            _ => vektor = None,
        }
    }
    if vektor.is_none() && !lesen {
        return Ok(f);
    }
    let Some(datei) = datei_holen(pool, wurzel)
        .await?
        .filter(|d| !d.geheim && d.darf)
    else {
        return Ok(f);
    };
    let zugang = Zugang::oeffnen(state, &datei, datei.ablage != "lokal")
        .await
        .map_err(fuer_menschen)?;
    let wo: Wo = antwort(HTTP.post(format!("{url}/wo")).json(&json!({
        "port": zugang.port,
        "pfad": zugang.pfad,
        "mime": datei.mime.split(';').next().unwrap_or("").trim(),
        "ms": ms,
        "vektor": vektor,
        "bekannt": bekannt,
        "text": lesen,
    })))
    .await
    .map_err(fuer_menschen)?;
    drop(zugang);
    f.ganz = wo.ganz;
    f.kasten = wo.kasten.filter(|_| !wo.ganz);
    if !wo.zeilen.is_empty() {
        let texte: Vec<&str> = wo.zeilen.iter().map(|z| z.text.as_str()).collect();
        // Eines der Wörter genügt: Eine Zeile hat selten alle.
        let treffer: Vec<i64> = sqlx::query_scalar(
            "select nr from unnest($1::text[]) with ordinality as z (t, nr)
              where exists (select 1 from unnest(tsvector_to_array(to_tsvector('german', $2))) w
                             where w = any(tsvector_to_array(to_tsvector('german', z.t))))
              order by nr",
        )
        .bind(&texte)
        .bind(&text)
        .fetch_all(pool)
        .await?;
        let gesucht = lesefehler::Gesucht::neu(&text);
        f.rahmen = (1i64..)
            .zip(&wo.zeilen)
            .filter(|(nr, z)| {
                treffer.contains(nr) || gesucht.as_ref().is_some_and(|g| g.eines(&z.text))
            })
            .map(|(_, z)| z)
            .map(|z| Rahmen {
                kasten: z.kasten,
                name: None,
            })
            .collect();
    }
    Ok(f)
}

fn fuer_menschen(fehler: DienstFehler) -> AppError {
    match fehler {
        DienstFehler::NichtLesbar | DienstFehler::Datei(_) => {
            AppError::bad_request("Diese Datei lässt sich nicht lesen.")
        }
        DienstFehler::Weg => {
            AppError::nicht_verfuegbar("Die Inhaltssuche ist gerade nicht erreichbar.")
        }
        DienstFehler::Anders(text) => {
            tracing::warn!(fehler = %text, "Fundstelle nicht bestimmt");
            AppError::nicht_verfuegbar("Die Fundstelle lässt sich gerade nicht bestimmen.")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Fotowerte;

    #[test]
    fn der_beste_teil_oder_das_ganze() {
        let mut teile = vec![0.02; 9];
        teile[5] = 0.09;
        let foto = |ganz| Fotowerte {
            ganz,
            teile: teile.clone(),
        };
        assert!(foto(0.03).passt());
        assert_eq!(foto(0.03).bester(), Some([0.5, 0.25, 0.5, 0.5]));
        assert_eq!(foto(0.085).bester(), None);
        assert!(!foto(-0.02).passt());
    }
}
