//! Suche nach Bedeutung: Vektoren im Speicher der API, durchsucht ohne Index.
//!
//! # Warum kein pgvector
//!
//! Die Datenbank läuft im Alpine-Abbild von Postgres; pgvector ist dort nicht
//! dabei, und ein eigenes Abbild (oder der Wechsel auf Debian) hiesse jede
//! Instanz umziehen und Text-Indizes neu bauen (andere Sortierregeln). Für
//! die Grösse dieser Installation (bis ~100 000 Stücke je Instanz) reicht
//! rohe Kraft: 384 Werte je Stück, auf `i8` gerundet = 38 MB für 100 000,
//! ein Durchlauf rund 20–40 ms auf einem Kern. Gespeichert wird in Postgres
//! (`inhalt_stuecke.vektor`, float32), geladen einmal je Instanz und danach
//! nur das Neue (`nr`); wird etwas gelöscht, lädt der nächste Zugriff neu.
//! Wird es einmal deutlich mehr, ist pgvector (HNSW) der nächste Schritt –
//! die Tabelle bleibt dieselbe.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

/// Ab dieser Ähnlichkeit (Kosinus) zählt ein Stück als Treffer.
pub const SCHWELLE: f32 = 0.42;

pub fn als_bytes(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

pub fn aus_bytes(b: &[u8]) -> Vec<f32> {
    b.chunks_exact(4)
        .map(|z| f32::from_le_bytes([z[0], z[1], z[2], z[3]]))
        .collect()
}

fn runden(v: &[f32]) -> Vec<i8> {
    v.iter()
        .map(|x| (x * 127.0).round().clamp(-127.0, 127.0) as i8)
        .collect()
}

#[derive(Default)]
pub struct Satz {
    dim: usize,
    wurzeln: Vec<Uuid>,
    werte: Vec<i8>,
    bis_nr: i64,
    anzahl: i64,
}

impl Satz {
    fn hinzu(&mut self, wurzel: Uuid, v: &[f32]) {
        if self.dim == 0 {
            self.dim = v.len();
        }
        if v.len() != self.dim {
            return;
        }
        self.wurzeln.push(wurzel);
        self.werte.extend(runden(v));
    }

    /// Die besten Familien zur Anfrage (höchste Ähnlichkeit je Familie).
    pub fn suchen(&self, anfrage: &[f32], hoechstens: usize) -> Vec<(Uuid, f32)> {
        if self.dim == 0 || anfrage.len() != self.dim {
            return Vec::new();
        }
        let a = runden(anfrage);
        let mut beste: HashMap<Uuid, f32> = HashMap::new();
        for (i, zeile) in self.werte.chunks_exact(self.dim).enumerate() {
            let punkt: i32 = zeile
                .iter()
                .zip(&a)
                .map(|(x, y)| i32::from(*x) * i32::from(*y))
                .sum();
            let kosinus = punkt as f32 / (127.0 * 127.0);
            if kosinus >= SCHWELLE {
                let e = beste.entry(self.wurzeln[i]).or_insert(kosinus);
                if kosinus > *e {
                    *e = kosinus;
                }
            }
        }
        let mut liste: Vec<(Uuid, f32)> = beste.into_iter().collect();
        liste.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        liste.truncate(hoechstens);
        liste
    }
}

static SAETZE: LazyLock<Mutex<HashMap<String, Arc<Satz>>>> = LazyLock::new(Default::default);

/// Der aktuelle Satz der Instanz (`schema`), wenn nötig nachgeladen.
pub async fn aktuell(pool: &PgPool, schema: &str) -> AppResult<Arc<Satz>> {
    let (anzahl, bis_nr): (i64, i64) = sqlx::query_as(
        "select count(*), coalesce(max(nr), 0) from inhalt_stuecke where vektor is not null",
    )
    .fetch_one(pool)
    .await?;
    let alt = SAETZE.lock().ok().and_then(|s| s.get(schema).cloned());
    if let Some(alt) = &alt {
        if alt.anzahl == anzahl && alt.bis_nr == bis_nr {
            return Ok(alt.clone());
        }
    }
    let neu_ab = match &alt {
        // Nur Neues dazugekommen: nur das laden.
        Some(alt) if bis_nr > alt.bis_nr && anzahl > alt.anzahl => alt.bis_nr,
        _ => 0,
    };
    let zeilen: Vec<(Uuid, Vec<u8>, i64)> = sqlx::query_as(
        "select wurzel_id, vektor, nr from inhalt_stuecke
          where vektor is not null and nr > $1 order by nr",
    )
    .bind(neu_ab)
    .fetch_all(pool)
    .await?;
    let mut satz = match (&alt, neu_ab) {
        (Some(alt), n) if n > 0 => Satz {
            dim: alt.dim,
            wurzeln: alt.wurzeln.clone(),
            werte: alt.werte.clone(),
            bis_nr: alt.bis_nr,
            anzahl: alt.anzahl,
        },
        _ => Satz::default(),
    };
    for (wurzel, roh, _) in &zeilen {
        satz.hinzu(*wurzel, &aus_bytes(roh));
    }
    satz.anzahl = satz.wurzeln.len() as i64;
    satz.bis_nr = zeilen.last().map(|z| z.2).unwrap_or(satz.bis_nr);
    // Passt die Zählung nicht (gleichzeitig gelöscht), beim nächsten Mal neu.
    if satz.anzahl != anzahl {
        satz.bis_nr = -1;
    }
    let satz = Arc::new(satz);
    if let Ok(mut s) = SAETZE.lock() {
        s.insert(schema.to_string(), satz.clone());
    }
    Ok(satz)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn norm(v: Vec<f32>) -> Vec<f32> {
        let l = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        v.into_iter().map(|x| x / l).collect()
    }

    #[test]
    fn findet_das_aehnlichste_je_familie() {
        let mut s = Satz::default();
        let (a, b) = (Uuid::now_v7(), Uuid::now_v7());
        s.hinzu(a, &norm(vec![1.0, 0.0, 0.0]));
        s.hinzu(a, &norm(vec![0.9, 0.1, 0.0]));
        s.hinzu(b, &norm(vec![0.0, 1.0, 0.0]));
        let t = s.suchen(&norm(vec![1.0, 0.05, 0.0]), 10);
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].0, a);
        assert!(t[0].1 > 0.95);
        assert_eq!(aus_bytes(&als_bytes(&[0.5, -1.0])), vec![0.5, -1.0]);
    }
}
