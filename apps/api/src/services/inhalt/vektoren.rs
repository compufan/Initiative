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
//!
//! Bilder (Stufe 2) haben 768 Werte und einen eigenen Satz: 100 000 Fotos und
//! Videobilder sind rund 80 MB im Speicher (768 Bytes, Massstab, Kennung,
//! Stelle). In der Datenbank liegen sie schon als i8 – gerundet auf den
//! grössten Wert des Vektors, weil die Schwelle hier in Hundertsteln misst.
//! Gesprochenes (Stufe 3) hat die Textvektoren, aber ebenso als i8 und mit
//! Stelle. Neues kommt blockweise dazu, ohne den Bestand zu kopieren.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use futures_util::TryStreamExt;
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

/// Ab hier zählt ein Foto als Treffer. Der Suchvektor hat schon „irgendein
/// Foto“ abgezogen (`BildTextModell` im Dienst), die Werte liegen deshalb
/// niedrig. Verglichen wird das Mittel aus dem ganzen Bild und dem besten
/// Teil davon ([`Satz::suchen_bild`]). Gemessen an 300 freien Fotos (COCO),
/// auf denen JEDES Ding vermerkt ist, auch das kleinste, mit 80 deutschen
/// Wörtern: 71 % der Treffer passen und die Hälfte des Vermerkten wird
/// gefunden – vorher (nur das ganze Bild, ab 0,055) ein Viertel.
pub const SCHWELLE_BILD: f32 = 0.045;

/// Videobilder haben keine Ausschnitte, und ein langer Film hat viele Bilder,
/// von denen leicht eines zufällig passt: strenger.
pub const SCHWELLE_VIDEOBILD: f32 = 0.055;

/// Ab diesem `stueck` liegen bei Fotos die neun Ausschnitte (Reihenfolge wie
/// `HAELFTEN` im Dienst); 0 ist das ganze Bild, 1 sein Text.
pub const AUSSCHNITTE_AB: i32 = 10;

/// Wie gut ein Foto passt: das Ganze und der beste Teil, zu gleichen Teilen.
pub fn bildwert(ganz: f32, bester_teil: Option<f32>) -> f32 {
    (ganz + bester_teil.unwrap_or(ganz).max(ganz)) / 2.0
}

/// Auf i8 gerundet: Werte und Massstab (Wert = i8 × Massstab).
fn runden(v: &[f32]) -> (Vec<i8>, f32) {
    let groesster = v.iter().fold(0f32, |m, x| m.max(x.abs()));
    let massstab = if groesster > 0.0 {
        groesster / 127.0
    } else {
        1.0
    };
    let werte = v
        .iter()
        .map(|x| (x / massstab).round().clamp(-127.0, 127.0) as i8)
        .collect();
    (werte, massstab)
}

/// Bild- und Tonvektoren in der Datenbank: Massstab (float32) und ein i8 je Wert.
pub fn als_i8_bytes(v: &[f32]) -> Vec<u8> {
    let (werte, massstab) = runden(v);
    let mut aus = Vec::with_capacity(4 + werte.len());
    aus.extend_from_slice(&massstab.to_le_bytes());
    aus.extend(werte.iter().map(|x| *x as u8));
    aus
}

fn aus_i8_bytes(b: &[u8]) -> (Vec<i8>, f32) {
    let Some((kopf, rest)) = b.split_first_chunk::<4>() else {
        return (Vec::new(), 1.0);
    };
    (
        rest.iter().map(|x| *x as i8).collect(),
        f32::from_le_bytes(*kopf),
    )
}

/// So viele Vektoren je Block; nur der letzte, angebrochene wird kopiert.
const BLOCK: usize = 4096;

#[derive(Default, Clone)]
struct Block {
    wurzeln: Vec<Uuid>,
    massstab: Vec<f32>,
    /// Stelle in der Aufnahme (ms), −1: keine, −2: Ausschnitt eines Fotos.
    stellen: Vec<i32>,
    werte: Vec<i8>,
}

#[derive(Default, Clone)]
pub struct Satz {
    dim: usize,
    bloecke: Vec<Arc<Block>>,
    bis_nr: i64,
    anzahl: i64,
}

/// Eine Familie, die passt – bei Aufnahmen mit der besten Stelle (ms).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Treffer {
    pub wurzel: Uuid,
    pub kosinus: f32,
    pub stelle: Option<i32>,
}

impl Satz {
    fn hinzu(&mut self, wurzel: Uuid, stelle: Option<i32>, werte: &[i8], massstab: f32) {
        if self.dim == 0 {
            self.dim = werte.len();
        }
        if werte.len() != self.dim || werte.is_empty() {
            return;
        }
        if self.bloecke.last().is_none_or(|b| b.wurzeln.len() >= BLOCK) {
            self.bloecke.push(Arc::default());
        }
        let Some(letzter) = self.bloecke.last_mut() else {
            return;
        };
        let block = Arc::make_mut(letzter);
        block.wurzeln.push(wurzel);
        block.massstab.push(massstab);
        block.stellen.push(stelle.unwrap_or(-1));
        block.werte.extend_from_slice(werte);
    }

    /// Jeden Vektor mit der Anfrage vergleichen: Familie, Stelle, Kosinus.
    fn vergleichen(&self, anfrage: &[f32], mut nimm: impl FnMut(Uuid, i32, f32)) {
        if self.dim == 0 || anfrage.len() != self.dim {
            return;
        }
        // Die Anfrage mit 16 Bit: genau genug, und die Summe passt in i32.
        let groesster = anfrage.iter().fold(1e-9f32, |m, x| m.max(x.abs()));
        let stufe = groesster / 8191.0;
        let a: Vec<i16> = anfrage.iter().map(|x| (x / stufe).round() as i16).collect();
        for block in &self.bloecke {
            for (i, zeile) in block.werte.chunks_exact(self.dim).enumerate() {
                let punkt: i32 = zeile
                    .iter()
                    .zip(&a)
                    .map(|(x, y)| i32::from(*x) * i32::from(*y))
                    .sum();
                let kosinus = punkt as f32 * stufe * block.massstab[i];
                nimm(block.wurzeln[i], block.stellen[i], kosinus);
            }
        }
    }

    /// Die besten Familien zur Anfrage (höchste Ähnlichkeit je Familie).
    pub fn suchen(&self, anfrage: &[f32], schwelle: f32, hoechstens: usize) -> Vec<Treffer> {
        let mut beste: HashMap<Uuid, Treffer> = HashMap::new();
        self.vergleichen(anfrage, |wurzel, stelle, kosinus| {
            if kosinus < schwelle {
                return;
            }
            let t = Treffer {
                wurzel,
                kosinus,
                stelle: (stelle >= 0).then_some(stelle),
            };
            let e = beste.entry(wurzel).or_insert(t);
            if t.kosinus > e.kosinus {
                *e = t;
            }
        });
        die_besten(beste.into_values().collect(), hoechstens)
    }

    /// Fotos (das Ganze und der beste Teil) und Videos (das beste Bild).
    /// `kosinus` ist hier, um wie viel die jeweilige Schwelle übertroffen ist.
    pub fn suchen_bild(&self, anfrage: &[f32], hoechstens: usize) -> Vec<Treffer> {
        let mut fotos: HashMap<Uuid, (f32, Option<f32>)> = HashMap::new();
        let mut videos: HashMap<Uuid, (f32, i32)> = HashMap::new();
        self.vergleichen(anfrage, |wurzel, stelle, kosinus| {
            if stelle >= 0 {
                if kosinus >= SCHWELLE_VIDEOBILD {
                    let e = videos.entry(wurzel).or_insert((kosinus, stelle));
                    if kosinus > e.0 {
                        *e = (kosinus, stelle);
                    }
                }
                return;
            }
            let e = fotos.entry(wurzel).or_insert((-1.0, None));
            if stelle == AUSSCHNITT {
                e.1 = Some(e.1.map_or(kosinus, |x| x.max(kosinus)));
            } else {
                e.0 = kosinus;
            }
        });
        let fotos = fotos.into_iter().map(|(wurzel, (ganz, teil))| Treffer {
            wurzel,
            kosinus: bildwert(ganz, teil) - SCHWELLE_BILD,
            stelle: None,
        });
        let videos = videos.into_iter().map(|(wurzel, (kosinus, ms))| Treffer {
            wurzel,
            kosinus: kosinus - SCHWELLE_VIDEOBILD,
            stelle: Some(ms),
        });
        let liste = fotos.chain(videos).filter(|t| t.kosinus >= 0.0).collect();
        die_besten(liste, hoechstens)
    }
}

/// In [`Block::stellen`]: ein Ausschnitt, nicht das ganze Foto.
const AUSSCHNITT: i32 = -2;

fn die_besten(mut liste: Vec<Treffer>, hoechstens: usize) -> Vec<Treffer> {
    liste.sort_by(|a, b| {
        b.kosinus
            .total_cmp(&a.kosinus)
            .then(a.wurzel.cmp(&b.wurzel))
    });
    liste.truncate(hoechstens);
    liste
}

/// Kosinus eines gespeicherten Vektors mit der Anfrage – für eine einzelne
/// Datei. `i8`: Bilder und Gesprochenes.
pub fn vergleich(roh: &[u8], i8: bool, anfrage: &[f32]) -> f32 {
    let (werte, massstab) = if i8 {
        let (w, m) = aus_i8_bytes(roh);
        (w.into_iter().map(f32::from).collect(), m)
    } else {
        (aus_bytes(roh), 1.0)
    };
    if werte.len() != anfrage.len() {
        return -1.0;
    }
    werte.iter().zip(anfrage).map(|(a, b)| a * b).sum::<f32>() * massstab
}

type Schluessel = (String, &'static str);
static SAETZE: LazyLock<Mutex<HashMap<Schluessel, Arc<Satz>>>> = LazyLock::new(Default::default);

/// Der aktuelle Satz einer Stufe in der Instanz (`schema`), wenn nötig
/// nachgeladen.
pub async fn aktuell(pool: &PgPool, schema: &str, stufe: &'static str) -> AppResult<Arc<Satz>> {
    let (anzahl, bis_nr): (i64, i64) = sqlx::query_as(
        "select count(*), coalesce(max(nr), 0) from inhalt_stuecke
          where stufe = $1 and vektor is not null",
    )
    .bind(stufe)
    .fetch_one(pool)
    .await?;
    let schluessel = (schema.to_string(), stufe);
    let alt = SAETZE.lock().ok().and_then(|s| s.get(&schluessel).cloned());
    if let Some(alt) = &alt {
        if alt.anzahl == anzahl && alt.bis_nr == bis_nr {
            return Ok(alt.clone());
        }
    }
    let mut satz = match alt {
        // Nur Neues dazugekommen: nur das laden.
        Some(alt) if bis_nr > alt.bis_nr && alt.bis_nr > 0 && anzahl > alt.anzahl => {
            Satz::clone(&alt)
        }
        _ => Satz::default(),
    };
    // Zeile für Zeile, damit beim ersten Laden nicht alles doppelt liegt.
    let mut zeilen = sqlx::query_as::<_, (Uuid, Option<i32>, Vec<u8>, i64)>(
        "select wurzel_id,
                case when stufe = 'bild' and von is null and stueck >= 10 then -2 else von end,
                vektor, nr from inhalt_stuecke
          where stufe = $1 and vektor is not null and nr > $2 order by nr",
    )
    .bind(stufe)
    .bind(satz.bis_nr)
    .fetch(pool);
    let mut geladen = satz.anzahl;
    while let Some((wurzel, von, roh, nr)) = zeilen.try_next().await? {
        if stufe != super::STUFE_TEXT {
            let (werte, massstab) = aus_i8_bytes(&roh);
            satz.hinzu(wurzel, von, &werte, massstab);
        } else {
            let (werte, massstab) = runden(&aus_bytes(&roh));
            satz.hinzu(wurzel, None, &werte, massstab);
        }
        satz.bis_nr = nr;
        geladen += 1;
    }
    drop(zeilen);
    satz.anzahl = geladen;
    // Passt die Zählung nicht (gleichzeitig gelöscht), beim nächsten Mal neu.
    if geladen != anzahl {
        satz.bis_nr = -1;
    }
    let satz = Arc::new(satz);
    if let Ok(mut s) = SAETZE.lock() {
        s.insert(schluessel, satz.clone());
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
        for (w, ms, v) in [
            (a, Some(7000), vec![1.0, 0.0, 0.0]),
            (a, Some(0), vec![0.9, 0.3, 0.0]),
            (b, None, vec![0.0, 1.0, 0.0]),
        ] {
            let (werte, massstab) = aus_i8_bytes(&als_i8_bytes(&norm(v)));
            s.hinzu(w, ms, &werte, massstab);
        }
        let t = s.suchen(&norm(vec![1.0, 0.05, 0.0]), SCHWELLE, 10);
        assert_eq!(t.len(), 1);
        assert_eq!((t[0].wurzel, t[0].stelle), (a, Some(7000)));
        assert!(t[0].kosinus > 0.95);
        // Kleine Unterschiede überstehen das Runden (Schwelle bei Bildern).
        let v = norm((0..768).map(|i| ((i * 37) % 101) as f32 - 50.0).collect());
        let mut fein = Satz::default();
        let (werte, massstab) = aus_i8_bytes(&als_i8_bytes(&v));
        fein.hinzu(a, None, &werte, massstab);
        let klein: Vec<f32> = v.iter().map(|x| x * 0.06).collect();
        let k = fein.suchen(&klein, SCHWELLE_BILD, 1)[0].kosinus;
        assert!((k - 0.06).abs() < 0.0005, "{k}");
        assert_eq!(aus_bytes(&als_bytes(&[0.5, -1.0])), vec![0.5, -1.0]);
    }
}
