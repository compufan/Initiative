//! Stufe 3: Gesprochenes in Audiodateien, Sprachnachrichten und Videos.
//!
//! Der Dienst holt sich den Ton wie bei Videos selbst ([`Zugang`]) und gibt
//! Mitschrift-Stücke mit Zeiten zurück; Stille überspringt er. Erfasst wird
//! in Abschnitten von [`ABSCHNITT_MS`]: Stücke und `stand_ms` kommen in einer
//! Transaktion in die Datenbank, nach einem Neustart geht es dort weiter.
//! Nach [`JE_RUNDE`] Abschnitten kommt erst wieder anderes an die Reihe –
//! eine lange Aufnahme hält frische Uploads nicht auf.
//!
//! Von jeder Aufnahme werden die ersten [`HOECHSTENS_MS`] mitgeschrieben;
//! was gekürzt ist, zählt die Verwaltung (`gekuerzt`).

use serde::Deserialize;
use uuid::Uuid;

use super::bild::Zugang;
use super::{
    ampel, antwort, einbetten, ist_nacht, lease, noch_erlaubt, vektoren, Datei, DienstFehler,
    Ergebnis, HTTP, STUFE_TEXT, STUFE_TON,
};
use crate::error::AppError;
use crate::state::AppState;

/// Ein Abschnitt je Anfrage: auf einem langsamen Kern noch unter dem
/// Zeitlimit von [`HTTP`], auch in einer Sprache für Whisper.
const ABSCHNITT_MS: i64 = 120_000;
/// So viele Abschnitte am Stück.
const JE_RUNDE: usize = 5;
/// So viel je Aufnahme: rund 40 Minuten Rechenzeit.
pub const HOECHSTENS_MS: i64 = 3 * 60 * 60 * 1000;
/// Kürzere Stücke („Ja, genau.“) bekommen keinen Vektor – nur Volltext.
const WORTE_FUER_BEDEUTUNG: usize = 4;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Abschnitt {
    modell: String,
    stuecke: Vec<Satz>,
    /// Leer: noch nichts gesagt.
    #[serde(default)]
    sprache: String,
    /// Bis hierher ist erfasst (geschnitten an einer leisen Stelle).
    bis_ms: i64,
    /// Die Aufnahme ist zu Ende.
    ende: bool,
}

#[derive(Deserialize)]
struct Satz {
    von: i64,
    bis: i64,
    text: String,
}

fn anders(fehler: impl Into<AppError>) -> DienstFehler {
    DienstFehler::Anders(fehler.into().to_string())
}

fn ms(wert: i64) -> i32 {
    wert.clamp(0, i64::from(i32::MAX)) as i32
}

pub(super) async fn erfassen(
    state: &AppState,
    wurzel: Uuid,
    datei: &Datei,
    kalt: bool,
) -> Result<Ergebnis, DienstFehler> {
    let pool = &state.pool;
    let url = state.config.inhalt_url.as_str();
    let mime = datei.mime.split(';').next().unwrap_or("").trim();
    let zugang = Zugang::oeffnen(state, datei, kalt).await?;
    let quelle = format!(
        "port={}&pfad={}&mime={}",
        zugang.port,
        zugang.pfad,
        urlencoding::encode(mime)
    );
    let (stand, sprache): (i32, Option<String>) = sqlx::query_as(
        "select stand_ms, sprache from inhalt_auftraege where wurzel_id = $1 and stufe = 'ton'",
    )
    .bind(wurzel)
    .fetch_one(pool)
    .await
    .map_err(anders)?;
    let mut von = i64::from(stand);
    // Von vorn (auch nach „ausgenommen“): Die alte Sprache gilt nicht mehr.
    let mut sprache = sprache.filter(|_| von > 0).unwrap_or_default();
    let nachts = || ist_nacht(state.config.inhalt_nacht, chrono::Utc::now());
    let begann_nachts = nachts();
    for _ in 0..JE_RUNDE {
        // In der Nacht begonnen und nicht fertig geworden: morgen weiter.
        if kalt && begann_nachts && !nachts() {
            return Ok(Ergebnis::Spaeter);
        }
        let bis = (von + ABSCHNITT_MS).min(HOECHSTENS_MS);
        if von >= bis {
            // Neustart genau nach dem letzten Abschnitt.
            return Ok(Ergebnis::Fertig { modell: None });
        }
        lease(pool, wurzel, STUFE_TON).await;
        let (teil, vektoren) = {
            let _platz = ampel(state.config.inhalt_parallel).acquire().await;
            let mut teil: Abschnitt = antwort(HTTP.post(format!(
                "{url}/ton?{quelle}&von={von}&bis={bis}&sprache={}",
                urlencoding::encode(&sprache)
            )))
            .await?;
            teil.stuecke.retain(|s| !s.text.trim().is_empty());
            if !teil.ende && teil.bis_ms <= von {
                return Err(DienstFehler::Anders("Ton kommt nicht voran".into()));
            }
            let texte: Vec<String> = teil
                .stuecke
                .iter()
                .filter(|s| bedeutsam(&s.text))
                .map(|s| s.text.clone())
                .collect();
            let vektoren = if texte.is_empty() {
                None
            } else {
                Some(einbetten(url, STUFE_TEXT, &texte).await?)
            };
            (teil, vektoren)
        };
        let bis = if teil.ende { bis } else { teil.bis_ms.min(bis) };
        // Geschnitten wird bis zu 10 s vor dem Ende des Abschnitts.
        let gekuerzt = !teil.ende && bis + 15_000 >= HOECHSTENS_MS;

        let mut tx = pool.begin().await.map_err(anders)?;
        if !noch_erlaubt(&mut tx, wurzel, STUFE_TON)
            .await
            .map_err(anders)?
        {
            return Ok(Ergebnis::Ueberholt);
        }
        if von == 0 {
            sqlx::query("delete from inhalt_stuecke where wurzel_id = $1 and stufe = 'ton'")
                .bind(wurzel)
                .execute(&mut *tx)
                .await
                .map_err(anders)?;
        }
        let modell = vektoren.as_ref().map(|e| e.modell.clone());
        let mut werte = vektoren.into_iter().flat_map(|e| e.vektoren);
        for s in &teil.stuecke {
            let vektor = if bedeutsam(&s.text) {
                werte.next().map(|v| vektoren::als_i8_bytes(&v))
            } else {
                None
            };
            sqlx::query(
                "insert into inhalt_stuecke (wurzel_id, stufe, stueck, von, bis, text, vektor, modell)
                 values ($1, 'ton', $2, $2, $3, $4, $5, $6)
                 on conflict (wurzel_id, stufe, stueck) do nothing",
            )
            .bind(wurzel)
            .bind(ms(s.von))
            .bind(ms(s.bis))
            .bind(s.text.trim())
            .bind(vektor)
            .bind(modell.as_deref())
            .execute(&mut *tx)
            .await
            .map_err(anders)?;
        }
        sqlx::query(
            "update inhalt_auftraege
                set stand_ms = $2, modell = $3, sprache = nullif($4, ''), gekuerzt = $5,
                    dauer_ms = case when $6 then null else dauer_ms end, fortschritt_at = now()
              where wurzel_id = $1 and stufe = 'ton'",
        )
        .bind(wurzel)
        .bind(ms(bis))
        .bind(&teil.modell)
        .bind(&teil.sprache)
        .bind(gekuerzt)
        .bind(von == 0)
        .execute(&mut *tx)
        .await
        .map_err(anders)?;
        tx.commit().await.map_err(anders)?;
        if teil.ende || gekuerzt {
            return Ok(Ergebnis::Fertig {
                modell: Some(teil.modell),
            });
        }
        sprache = teil.sprache;
        von = bis;
    }
    Ok(Ergebnis::Weiter)
}

fn bedeutsam(text: &str) -> bool {
    text.split_whitespace().count() >= WORTE_FUER_BEDEUTUNG
        // Chinesisch, Japanisch: ohne Leerzeichen.
        || text.chars().filter(|z| *z as u32 > 0x2E80).count() >= 2 * WORTE_FUER_BEDEUTUNG
}

/// Um den Treffer herum: so viele Wörter davor und danach.
const DAVOR: usize = 5;
const DANACH: usize = 12;

/// Aus einem Stück mit Marken um die Treffer (`\u{2}` … `\u{3}`) der
/// Ausschnitt zum Anzeigen und die Stelle in Millisekunden: Wo im Stück ein
/// Wort fällt, ergibt sich gut genug aus seiner Lage im Text; eine Sekunde
/// früher, damit man es nicht verpasst.
pub fn ausschnitt(markiert: &str, von: i32, bis: i32) -> (i32, String) {
    let worte: Vec<&str> = markiert.split_whitespace().collect();
    let hier = worte.iter().position(|w| w.contains('\u{2}'));
    let ohne = |w: &str| w.replace(['\u{2}', '\u{3}'], "");
    let zeichen = |w: &[&str]| -> i64 {
        w.iter()
            .map(|w| ohne(w).chars().count() as i64 + 1)
            .sum::<i64>()
    };
    let alle = zeichen(&worte).max(1);
    let vorher = zeichen(&worte[..hier.unwrap_or(0)]);
    let laenge = i64::from(bis.saturating_sub(von).max(0));
    let stelle = (i64::from(von) + laenge * vorher / alle - 1000).max(i64::from(von));
    let a = hier.unwrap_or(0).saturating_sub(DAVOR);
    let b = (hier.unwrap_or(0) + DANACH + 1).min(worte.len());
    let mut text = worte[a..b]
        .iter()
        .map(|w| ohne(w))
        .collect::<Vec<_>>()
        .join(" ");
    // Sprachen ohne Leerzeichen: nicht das ganze Stück.
    if text.chars().count() > 220 {
        text = text.chars().take(200).collect::<String>() + " …";
    } else if b < worte.len() {
        text.push_str(" …");
    }
    if a > 0 {
        text.insert_str(0, "… ");
    }
    (ms(stelle), text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn die_stelle_folgt_dem_wort_im_stueck() {
        let worte: Vec<String> = (0..40).map(|i| format!("wort{i:02}")).collect();
        let mut mit = worte.clone();
        mit[20] = "\u{2}wort20\u{3},".into();
        let (ms, text) = ausschnitt(&mit.join(" "), 10_000, 50_000);
        assert!((28_000..=30_500).contains(&ms), "{ms}");
        assert!(text.starts_with("… wort15 ") && text.ends_with(" wort32 …"));
        assert!(text.contains(" wort20, ") && !text.contains('\u{2}'));
        // Ohne Marke (Treffer nach Bedeutung): der Anfang.
        let (ms, text) = ausschnitt("Hallo zusammen.", 7000, 9000);
        assert_eq!((ms, text.as_str()), (7000, "Hallo zusammen."));
        assert_eq!(ausschnitt("", 5, 5), (5, String::new()));
    }

    #[test]
    fn kurze_zurufe_bekommen_keine_bedeutung() {
        assert!(!bedeutsam("Ja, genau."));
        assert!(bedeutsam("Wir treffen uns am Samstag."));
        assert!(bedeutsam("明天下午三点在车站见"));
    }
}
