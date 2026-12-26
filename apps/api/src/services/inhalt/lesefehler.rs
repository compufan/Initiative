//! Text aus Fotos und Scans trägt Lesefehler, bei Handschrift fast immer:
//! „Dusseldorf“, „Disseldorf“. Hier gilt ein längeres Wort auch dann als
//! gefunden, wenn jeder vierte Buchstabe anders gelesen wurde. Nur für solchen
//! Text – was jemand getippt hat, steht so da.
//!
//! Die Datenbank siebt mit Trigrammen grob vor, gezählt wird hier. Fehlt ihr
//! pg_trgm (Migration 0078), bleibt es bei der genauen Suche.

use std::collections::HashSet;

use sqlx::PgPool;
use uuid::Uuid;

use crate::suche_token::suchform;

/// Kürzere Wörter müssen stimmen: „Hut“ und „Hof“ trennt fast nichts.
const AB_ZEICHEN: usize = 6;
/// So viele Texte sieht sich eine Suche höchstens an.
const HOECHSTENS: i64 = 500;

/// Suchform ohne Umlaute (ä wie a): Die Punkte gehen beim Lesen gern verloren.
fn grob(text: &str) -> Vec<String> {
    suchform(text)
        .split_whitespace()
        .map(|w| w.replace("ae", "a").replace("oe", "o").replace("ue", "u"))
        .collect()
}

/// Lassen sich die Wörter mit höchstens `grenze` Änderungen ineinander überführen?
fn nah(a: &[char], b: &[char], grenze: usize) -> bool {
    if a.len().abs_diff(b.len()) > grenze {
        return false;
    }
    let mut zeile: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.iter().enumerate() {
        let mut schraeg = zeile[0];
        zeile[0] = i + 1;
        for (j, y) in b.iter().enumerate() {
            let neu = (schraeg + usize::from(x != y)).min(zeile[j].min(zeile[j + 1]) + 1);
            schraeg = std::mem::replace(&mut zeile[j + 1], neu);
        }
        if zeile.iter().min().is_some_and(|m| *m > grenze) {
            return false;
        }
    }
    zeile[b.len()] <= grenze
}

/// Die Wörter einer Anfrage, bereit zum Vergleichen.
pub(super) struct Gesucht(Vec<Vec<char>>);

impl Gesucht {
    /// `None`, wenn kein Wort lang genug ist, um Fehler zu verzeihen.
    pub(super) fn neu(anfrage: &str) -> Option<Self> {
        let worte: Vec<Vec<char>> = grob(anfrage)
            .iter()
            .map(|w| w.chars().collect::<Vec<_>>())
            .filter(|w| w.len() >= 3)
            .collect();
        worte
            .iter()
            .any(|w| w.len() >= AB_ZEICHEN)
            .then_some(Self(worte))
    }

    fn trifft(wort: &[char], gelesen: &[Vec<char>]) -> bool {
        let grenze = if wort.len() >= AB_ZEICHEN {
            wort.len() / 4
        } else {
            0
        };
        gelesen.iter().any(|g| nah(wort, g, grenze))
    }

    fn worte(text: &str) -> Vec<Vec<char>> {
        grob(text).iter().map(|w| w.chars().collect()).collect()
    }

    /// Stehen alle Wörter in dem Text?
    fn alle(&self, text: &str) -> bool {
        let gelesen = Self::worte(text);
        self.0.iter().all(|w| Self::trifft(w, &gelesen))
    }

    /// Steht eines davon in der Zeile?
    pub(super) fn eines(&self, zeile: &str) -> bool {
        let gelesen = Self::worte(zeile);
        self.0.iter().any(|w| Self::trifft(w, &gelesen))
    }
}

/// Familien, deren gelesener Text die Anfrage bis auf Lesefehler enthält.
/// `nur`: allein diese Datei. Zugriff prüft wie immer die Dateisuche danach.
pub(super) async fn finden(pool: &PgPool, anfrage: &str, nur: Option<Uuid>) -> HashSet<Uuid> {
    let Some(gesucht) = Gesucht::neu(anfrage) else {
        return HashSet::new();
    };
    let lang: Vec<String> = gesucht
        .0
        .iter()
        .filter(|w| w.len() >= AB_ZEICHEN)
        .map(|w| w.iter().collect())
        .collect();
    let zeilen: Result<Vec<(Uuid, String)>, sqlx::Error> = sqlx::query_as(
        "select wurzel_id, text
           from (select s.wurzel_id, s.text,
                        (select min(strict_word_similarity(
                                  w, translate(lower(s.text), 'äöüß', 'aous')))
                           from unnest($1::text[]) w) as wert
                   from inhalt_stuecke s
                   join inhalt_auftraege j on j.wurzel_id = s.wurzel_id and j.stufe = s.stufe
                  where s.text <> ''
                    and (s.stufe = 'bild' or (s.stufe = 'text' and j.gelesen))
                    and ($2::uuid is null or s.wurzel_id = $2)) x
          where wert >= 0.25
          order by wert desc
          limit $3",
    )
    .bind(&lang)
    .bind(nur)
    .bind(HOECHSTENS)
    .fetch_all(pool)
    .await;
    match zeilen {
        Ok(zeilen) => zeilen
            .into_iter()
            .filter(|(_, text)| gesucht.alle(text))
            .map(|(w, _)| w)
            .collect(),
        Err(fehler) => {
            tracing::debug!(%fehler, "Inhaltssuche: ohne Nachsicht bei Lesefehlern");
            HashSet::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Gesucht;

    fn findet(anfrage: &str, gelesen: &str) -> bool {
        Gesucht::neu(anfrage).is_some_and(|g| g.alle(gelesen))
    }

    #[test]
    fn lesefehler_werden_verziehen() {
        assert!(findet("Düsseldorf", "(1) Dusseldorf urarnalihey"));
        assert!(findet("düsseldorf", "(1) Dussedof Lmumalhuy"));
        assert!(findet("Übernachtung", "Disakdorf Übernachlung"));
        assert!(findet("Düsseldorf Übernachtung", "Disseldorf ubernachlung"));
    }

    #[test]
    fn anderes_bleibt_anderes() {
        assert!(!findet("Düsseldorf", "Oberndorf"));
        assert!(!findet("Düsseldorf", "Dasnldonf"));
        assert!(!findet("Wasser", "Messer"));
        assert!(!findet("Düsseldorf Hotel", "Dusseldorf Hof"));
        // Kurzes nur genau: dafür ist die gewöhnliche Suche da.
        assert!(!findet("Hut", "Hut"));
    }
}
