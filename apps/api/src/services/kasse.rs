//! Mitgliedsbeiträge und Kasse – je Gruppenchat.
//!
//! # Die Regeln
//!
//! * **Verwalten** (Regeln, Ausnahmen, Zahlungen erfassen und bestätigen,
//!   Kassenbuch, Einstellungen): Admins des Chats und die Kassenwarte – wer
//!   ein Amt mit dem Bündel „kasse“ hat (`services::aemter`).
//!   **Kassenwarte ernennen**: nur Admins.
//! * **Sehen**: Jedes Mitglied sieht sein eigenes Konto. Fremde Konten, die
//!   Übersicht und die Summen je Zeitraum nur, wer verwaltet – oder alle, wenn
//!   der Chat „Mitglieder sehen, wer bezahlt hat“ eingeschaltet hat. Das wird
//!   hier auf dem Server entschieden ([`Zugang::sieht_alle`]), nicht in der
//!   Oberfläche.
//! * **Melden**: „Ich habe bezahlt“ darf jedes Mitglied für sich selbst; es
//!   zählt erst, wenn ein Kassenwart bestätigt.
//!
//! # Soll und Ist werden gerechnet, nicht gespeichert
//!
//! Gespeichert sind nur Regel, Ausnahmen und Zahlungen. Welche Zeiträume
//! jemand schuldet und was eine Zahlung abdeckt, rechnet [`konto`] beim Lesen:
//!
//! 1. Zahlungen mit genanntem Zeitraum („Jan–Mär“) füllen zuerst genau diese
//!    Zeiträume.
//! 2. Was übrig bleibt, und Zahlungen ohne Zeitraum, füllen die ältesten
//!    offenen Zeiträume – auch künftige (Vorauszahlung). Was über das Ende der
//!    Regel hinausgeht, steht als Guthaben da.
//!
//! Teilzahlungen sind damit einfach ein teilweise gefüllter Zeitraum.
//!
//! # Zeiträume
//!
//! Monat, Quartal, Jahr – jeweils ab dem Monat des Regel-Beginns (ein
//! Vereinsjahr ab April ist also April bis März). Fällig am n-ten Tag des
//! ersten Monats; gibt es den Tag nicht (31. im Februar), am letzten.
//! Gerechnet wird in Kalendertagen der deutschen Zeit (`Europe/Berlin`).

use std::collections::HashMap;
use std::time::Duration;

use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde::Serialize;
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::constants::truncate;
use crate::dto::PushPayload;
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::expenses::{format_betrag, format_summen, summen_je_waehrung};
use crate::state::AppState;

pub const NAME_MAX: usize = 120;
pub const NOTIZ_MAX: usize = 1000;
pub const BETRAG_MAX: i64 = 1_000_000_000_000;
/// Mehr Zeiträume rechnet ein Konto nicht (100 Jahre monatlich).
const ZEITRAEUME_MAX: u32 = 1200;
/// Zweite Erinnerung so viele Tage nach der ersten.
pub const ZWEITE_STUFE_TAGE: i64 = 14;
/// Erinnert wird nur, was höchstens so lange fällig ist – wer die Erinnerung
/// spät einschaltet, bekommt keine Flut alter Meldungen.
const ERINNERN_FENSTER_TAGE: i64 = 60;
const TAKT: Duration = Duration::from_secs(600);
const ERSTER_DURCHGANG: Duration = Duration::from_secs(90);

pub const METHODEN: &[&str] = &["bar", "ueberweisung", "paypal", "sonstiges"];
pub const KATEGORIEN: &[&str] = &["beitrag", "spende", "einnahme", "ausgabe"];

/* ---------- Zeiträume (rein) ---------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Periode {
    Monat,
    Quartal,
    Jahr,
    Einmalig,
}

impl Periode {
    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "monat" => Self::Monat,
            "quartal" => Self::Quartal,
            "jahr" => Self::Jahr,
            "einmalig" => Self::Einmalig,
            _ => return None,
        })
    }
    fn monate(self) -> u32 {
        match self {
            Self::Monat => 1,
            Self::Quartal => 3,
            Self::Jahr => 12,
            Self::Einmalig => 0,
        }
    }
}

/// Die Tage eines Monats – mit Schaltjahr.
pub fn tage_im_monat(jahr: i32, monat: u32) -> u32 {
    let (j, m) = if monat == 12 {
        (jahr + 1, 1)
    } else {
        (jahr, monat + 1)
    };
    NaiveDate::from_ymd_opt(j, m, 1)
        .and_then(|erster| erster.pred_opt())
        .map(|letzter| letzter.day())
        .unwrap_or(28)
}

/// Der Erste des Monats `n` Monate nach dem Monat von `datum`.
pub fn monatsanfang_plus(datum: NaiveDate, n: u32) -> NaiveDate {
    let gesamt = datum.year() * 12 + datum.month0() as i32 + n as i32;
    NaiveDate::from_ymd_opt(gesamt.div_euclid(12), gesamt.rem_euclid(12) as u32 + 1, 1)
        .unwrap_or(datum)
}

/// Monate von `a` bis `b` (nur Jahr/Monat zählen).
fn monate_zwischen(a: NaiveDate, b: NaiveDate) -> i32 {
    (b.year() - a.year()) * 12 + b.month0() as i32 - a.month0() as i32
}

/// Der Fälligkeitstag im Monat von `monat` – der 31. ist im Februar der 28./29.
pub fn faelligkeit(monat: NaiveDate, tag: u32) -> NaiveDate {
    let tag = tag.clamp(1, tage_im_monat(monat.year(), monat.month()));
    NaiveDate::from_ymd_opt(monat.year(), monat.month(), tag).unwrap_or(monat)
}

#[derive(Debug, Clone)]
pub struct Regel {
    pub id: Uuid,
    pub name: String,
    pub periode: Periode,
    pub beginn: NaiveDate,
    pub ende: Option<NaiveDate>,
    pub faellig_tag: u32,
    pub betrag: i64,
    pub currency: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Zeitraum {
    pub beginn: NaiveDate,
    /// Letzter Tag (einschliesslich).
    pub ende: NaiveDate,
    pub faellig: NaiveDate,
}

impl Regel {
    /// Zeitraum Nummer `k` (ab 0) – bei „einmalig“ gibt es nur einen.
    pub fn zeitraum(&self, k: u32) -> Option<Zeitraum> {
        if self.periode == Periode::Einmalig {
            return (k == 0).then_some(Zeitraum {
                beginn: self.beginn,
                ende: self.beginn,
                faellig: self.beginn,
            });
        }
        let n = self.periode.monate();
        let beginn = monatsanfang_plus(self.beginn, k * n);
        if self.ende.is_some_and(|e| beginn > e) {
            return None;
        }
        let ende = monatsanfang_plus(beginn, n).pred_opt()?;
        Some(Zeitraum {
            beginn,
            ende,
            faellig: faelligkeit(beginn, self.faellig_tag),
        })
    }

    /// Die Nummer des Zeitraums, in dem `datum` liegt (0, falls davor).
    pub fn nummer(&self, datum: NaiveDate) -> u32 {
        if self.periode == Periode::Einmalig || datum <= self.beginn {
            return 0;
        }
        let monate = monate_zwischen(monatsanfang_plus(self.beginn, 0), datum).max(0) as u32;
        monate / self.periode.monate()
    }

    /// „Jan 2027“, „Jan–Mär 2027“, „2027“, „Apr 2027–Mär 2028“.
    pub fn bezeichnung(&self, z: &Zeitraum) -> String {
        const M: [&str; 12] = [
            "Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez",
        ];
        let m = |d: NaiveDate| M[d.month0() as usize];
        match self.periode {
            Periode::Einmalig => z.faellig.format("%d.%m.%Y").to_string(),
            Periode::Monat => format!("{} {}", m(z.beginn), z.beginn.year()),
            Periode::Jahr if z.beginn.month() == 1 => z.beginn.year().to_string(),
            _ if z.beginn.year() == z.ende.year() => {
                format!("{}–{} {}", m(z.beginn), m(z.ende), z.beginn.year())
            }
            _ => format!(
                "{} {}–{} {}",
                m(z.beginn),
                z.beginn.year(),
                m(z.ende),
                z.ende.year()
            ),
        }
    }
}

/// Was für ein Mitglied an einer Regel gilt.
#[derive(Debug, Clone, Default)]
pub struct Ausnahme {
    /// normal, ermaessigt, befreit
    pub art: String,
    pub betrag: Option<i64>,
    pub ab: Option<NaiveDate>,
    pub bis: Option<NaiveDate>,
}

/// Eine bestätigte Zahlung, wie sie in die Rechnung eingeht (in der
/// Reihenfolge, in der sie gezahlt wurde).
#[derive(Debug, Clone)]
pub struct Eingang {
    pub betrag: i64,
    pub von: Option<NaiveDate>,
    pub bis: Option<NaiveDate>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZeitraumStand {
    #[serde(flatten)]
    pub zeitraum: Zeitraum,
    pub bezeichnung: String,
    pub soll_cents: i64,
    pub ist_cents: i64,
    /// bezahlt, teilweise, offen, kommend
    pub status: &'static str,
    /// Fällig und nicht (ganz) bezahlt, Fälligkeit vor heute.
    pub ueberfaellig: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Konto {
    /// normal, ermaessigt, befreit
    pub art: String,
    /// Der Betrag je Zeitraum, der für diese Person gilt.
    pub betrag_cents: i64,
    pub soll_faellig_cents: i64,
    pub bezahlt_cents: i64,
    pub offen_cents: i64,
    pub guthaben_cents: i64,
    /// Letzter Tag des letzten lückenlos bezahlten Zeitraums.
    pub bezahlt_bis: Option<NaiveDate>,
    /// Fälligkeit des ältesten offenen Zeitraums.
    pub offen_seit: Option<NaiveDate>,
    pub naechste_faelligkeit: Option<NaiveDate>,
    pub zeitraeume: Vec<ZeitraumStand>,
}

/// Das Konto einer Person an einer Regel.
///
/// `beitritt`: nur für wen NACH dem Anlegen der Regel in den Chat kam. Dann
/// beginnt das Soll mit dem Zeitraum des Beitritts – wer im März dazukommt,
/// schuldet den Januar nicht. Wer schon da war, als die Regel angelegt wurde,
/// schuldet ab ihrem Beginn, auch rückwirkend: Den hat der Kassenwart bewusst
/// gesetzt, und wann jemand dem Chat beigetreten ist, sagt nichts darüber,
/// seit wann er im Verein ist. Eine Ausnahme mit `ab` geht beidem vor.
pub fn konto(
    regel: &Regel,
    ausnahme: Option<&Ausnahme>,
    beitritt: Option<NaiveDate>,
    eingaenge: &[Eingang],
    heute: NaiveDate,
) -> Konto {
    let art = ausnahme
        .map(|a| a.art.clone())
        .unwrap_or_else(|| "normal".into());
    let betrag = match ausnahme {
        Some(a) if a.art == "ermaessigt" => a.betrag.unwrap_or(regel.betrag),
        Some(a) if a.art == "befreit" => 0,
        _ => regel.betrag,
    };
    let bezahlt: i64 = eingaenge.iter().map(|e| e.betrag).sum();
    let mut konto = Konto {
        art,
        betrag_cents: betrag,
        bezahlt_cents: bezahlt,
        ..Default::default()
    };
    if betrag == 0 {
        konto.guthaben_cents = bezahlt;
        return konto;
    }

    // Das Fenster der Person.
    let start = ausnahme
        .and_then(|a| a.ab)
        .unwrap_or_else(|| beitritt.map_or(regel.beginn, |b| b.max(regel.beginn)));
    let schluss = match (regel.ende, ausnahme.and_then(|a| a.bis)) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    };
    // Einmalig: fällig mit Beginn der Regel bzw. beim Beitritt.
    let regel = if regel.periode == Periode::Einmalig {
        Regel {
            beginn: start.max(regel.beginn),
            ..regel.clone()
        }
    } else {
        regel.clone()
    };
    let erste = regel.nummer(start);
    let erzeugen = |k: u32| -> Option<Zeitraum> {
        if k >= erste + ZEITRAEUME_MAX {
            return None;
        }
        let z = regel.zeitraum(k)?;
        if schluss.is_some_and(|s| z.beginn > s) {
            return None;
        }
        Some(z)
    };

    // (Zeitraum, ist) – nach Bedarf verlängert.
    let mut liste: Vec<(Zeitraum, i64)> = Vec::new();
    let sichern = |liste: &mut Vec<(Zeitraum, i64)>, bis: usize| -> bool {
        while liste.len() <= bis {
            match erzeugen(erste + liste.len() as u32) {
                Some(z) => liste.push((z, 0)),
                None => return false,
            }
        }
        true
    };
    // Mindestens alles bis heute (und den nächsten).
    let mut i = 0;
    while sichern(&mut liste, i) && liste[i].0.beginn <= heute {
        i += 1;
    }

    // 1. Genannte Zeiträume.
    let mut vorrat: i64 = 0;
    for e in eingaenge {
        let mut rest = e.betrag;
        if let Some(von) = e.von {
            let bis = e.bis.unwrap_or(von);
            let mut i = 0;
            while rest > 0 && sichern(&mut liste, i) {
                let (z, ist) = &mut liste[i];
                if z.beginn > bis {
                    break;
                }
                if z.ende >= von {
                    let nehmen = rest.min(betrag - *ist);
                    *ist += nehmen;
                    rest -= nehmen;
                }
                i += 1;
            }
        }
        vorrat += rest;
    }
    // 2. Der Rest: älteste offene zuerst, dann voraus.
    let mut i = 0;
    while vorrat > 0 && sichern(&mut liste, i) {
        let ist = &mut liste[i].1;
        let nehmen = vorrat.min(betrag - *ist);
        *ist += nehmen;
        vorrat -= nehmen;
        i += 1;
    }
    konto.guthaben_cents = vorrat;

    // Auswerten.
    let mut lueckenlos = true;
    for (z, ist) in &liste {
        let faellig = z.faellig <= heute;
        if faellig {
            konto.soll_faellig_cents += betrag;
            konto.offen_cents += betrag - ist;
            if *ist < betrag && konto.offen_seit.is_none() {
                konto.offen_seit = Some(z.faellig);
            }
        } else if konto.naechste_faelligkeit.is_none() {
            konto.naechste_faelligkeit = Some(z.faellig);
        }
        if lueckenlos && *ist >= betrag {
            konto.bezahlt_bis = Some(z.ende);
        } else {
            lueckenlos = false;
        }
    }
    // Angezeigt: bis heute, alles mit Geld darauf, und der nächste.
    let letzter_mit_geld = liste.iter().rposition(|(_, ist)| *ist > 0).unwrap_or(0);
    let letzter_faelliger = liste
        .iter()
        .rposition(|(z, _)| z.beginn <= heute)
        .unwrap_or(0);
    let zeigen = (letzter_mit_geld.max(letzter_faelliger) + 1).min(liste.len());
    konto.zeitraeume = liste[..zeigen]
        .iter()
        .map(|(z, ist)| ZeitraumStand {
            zeitraum: *z,
            bezeichnung: regel.bezeichnung(z),
            soll_cents: betrag,
            ist_cents: *ist,
            status: if *ist >= betrag {
                "bezahlt"
            } else if *ist > 0 {
                "teilweise"
            } else if z.faellig <= heute {
                "offen"
            } else {
                "kommend"
            },
            ueberfaellig: *ist < betrag && z.faellig < heute,
        })
        .collect();
    konto
}

/* ---------- Laden ---------------------------------------------------------- */

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Einstellungen {
    pub mitglieder_sehen_status: bool,
    pub kassenbuch_fuer_mitglieder: bool,
    pub erinnern_tage: Option<i32>,
    pub erinnern_mail: bool,
    pub wochenbericht: bool,
}

impl Default for Einstellungen {
    fn default() -> Self {
        Self {
            mitglieder_sehen_status: false,
            kassenbuch_fuer_mitglieder: true,
            erinnern_tage: None,
            erinnern_mail: false,
            wochenbericht: false,
        }
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct RegelRow {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub name: String,
    pub betrag_cents: i64,
    pub currency: String,
    pub periode: String,
    pub beginn: NaiveDate,
    pub ende: Option<NaiveDate>,
    pub faellig_tag: i16,
    pub created_at: DateTime<Utc>,
    pub archiviert_at: Option<DateTime<Utc>>,
}

impl RegelRow {
    pub fn regel(&self) -> Regel {
        Regel {
            id: self.id,
            name: self.name.clone(),
            periode: Periode::parse(&self.periode).unwrap_or(Periode::Monat),
            beginn: self.beginn,
            ende: self.ende,
            faellig_tag: self.faellig_tag.clamp(1, 31) as u32,
            betrag: self.betrag_cents,
            currency: self.currency.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct AusnahmeRow {
    pub regel_id: Uuid,
    pub user_id: Uuid,
    pub art: String,
    pub betrag_cents: Option<i64>,
    pub ab: Option<NaiveDate>,
    pub bis: Option<NaiveDate>,
    pub notiz: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ZahlungRow {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub regel_id: Uuid,
    pub user_id: Option<Uuid>,
    pub betrag_cents: i64,
    pub bezahlt_am: NaiveDate,
    pub methode: String,
    pub notiz: Option<String>,
    pub von_periode: Option<NaiveDate>,
    pub bis_periode: Option<NaiveDate>,
    pub status: String,
    pub erfasst_von: Option<Uuid>,
    pub bestaetigt_von: Option<Uuid>,
    pub bestaetigt_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

/// Alles, was die Rechnung für einen Chat braucht.
pub struct Daten {
    pub einstellungen: Einstellungen,
    pub regeln: Vec<RegelRow>,
    pub ausnahmen: Vec<AusnahmeRow>,
    /// (Person, Beitritt als Datum, Beitritt als Zeitpunkt)
    pub mitglieder: Vec<(Uuid, NaiveDate, DateTime<Utc>)>,
    pub zahlungen: Vec<ZahlungRow>,
}

pub async fn heute(conn: &mut PgConnection) -> AppResult<NaiveDate> {
    Ok(
        sqlx::query_scalar("select (now() at time zone 'Europe/Berlin')::date")
            .fetch_one(&mut *conn)
            .await?,
    )
}

pub async fn einstellungen(conn: &mut PgConnection, chat: Uuid) -> AppResult<Einstellungen> {
    Ok(sqlx::query_as::<_, Einstellungen>(
        "select mitglieder_sehen_status, kassenbuch_fuer_mitglieder, erinnern_tage,
                erinnern_mail, wochenbericht
           from kasse_einstellungen where conversation_id = $1",
    )
    .bind(chat)
    .fetch_optional(&mut *conn)
    .await?
    .unwrap_or_default())
}

pub async fn laden(conn: &mut PgConnection, chat: Uuid) -> AppResult<Daten> {
    let einstellungen = einstellungen(conn, chat).await?;
    let regeln = sqlx::query_as::<_, RegelRow>(
        "select id, conversation_id, name, betrag_cents, currency, periode, beginn, ende,
                faellig_tag, created_at, archiviert_at
           from beitragsregeln
          where conversation_id = $1 and archiviert_at is null
          order by created_at",
    )
    .bind(chat)
    .fetch_all(&mut *conn)
    .await?;
    let ausnahmen = sqlx::query_as::<_, AusnahmeRow>(
        "select m.regel_id, m.user_id, m.art, m.betrag_cents, m.ab, m.bis, m.notiz
           from beitrag_mitglieder m join beitragsregeln r on r.id = m.regel_id
          where r.conversation_id = $1 and r.archiviert_at is null",
    )
    .bind(chat)
    .fetch_all(&mut *conn)
    .await?;
    let mitglieder: Vec<(Uuid, NaiveDate, DateTime<Utc>)> = sqlx::query_as(
        "select user_id, (joined_at at time zone 'Europe/Berlin')::date, joined_at
           from conversation_members where conversation_id = $1
          order by joined_at, user_id",
    )
    .bind(chat)
    .fetch_all(&mut *conn)
    .await?;
    let zahlungen = sqlx::query_as::<_, ZahlungRow>(
        "select * from beitrag_zahlungen where conversation_id = $1
          order by bezahlt_am, created_at, id",
    )
    .bind(chat)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Daten {
        einstellungen,
        regeln,
        ausnahmen,
        mitglieder,
        zahlungen,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Betrag {
    pub currency: String,
    pub cents: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegelKonto {
    pub regel_id: Uuid,
    pub currency: String,
    #[serde(flatten)]
    pub konto: Konto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MitgliedKonto {
    pub user_id: Uuid,
    /// Offen je Währung (nur Beträge > 0).
    pub offen: Vec<Betrag>,
    pub guthaben: Vec<Betrag>,
    pub ueberfaellig: bool,
    pub regeln: Vec<RegelKonto>,
}

fn je_waehrung(posten: impl Iterator<Item = (String, i64)>) -> Vec<Betrag> {
    let paare: Vec<(String, i64)> = posten.filter(|(_, c)| *c != 0).collect();
    summen_je_waehrung(paare.iter().map(|(c, n)| (c.as_str(), *n)))
        .into_iter()
        .filter(|(_, c)| *c != 0)
        .map(|(currency, cents)| Betrag { currency, cents })
        .collect()
}

impl Daten {
    /// Die Konten der heutigen Mitglieder; `nur` schränkt auf eine Person ein.
    pub fn konten(&self, heute: NaiveDate, nur: Option<Uuid>) -> Vec<MitgliedKonto> {
        let mut aus = Vec::new();
        for (person, beitritt, beigetreten) in &self.mitglieder {
            if nur.is_some_and(|n| n != *person) {
                continue;
            }
            let mut regeln = Vec::new();
            for r in &self.regeln {
                let ausnahme = self
                    .ausnahmen
                    .iter()
                    .find(|a| a.regel_id == r.id && a.user_id == *person)
                    .map(|a| Ausnahme {
                        art: a.art.clone(),
                        betrag: a.betrag_cents,
                        ab: a.ab,
                        bis: a.bis,
                    });
                let eingaenge: Vec<Eingang> = self
                    .zahlungen
                    .iter()
                    .filter(|z| {
                        z.regel_id == r.id && z.user_id == Some(*person) && z.status == "bestaetigt"
                    })
                    .map(|z| Eingang {
                        betrag: z.betrag_cents,
                        von: z.von_periode,
                        bis: z.bis_periode,
                    })
                    .collect();
                regeln.push(RegelKonto {
                    regel_id: r.id,
                    currency: r.currency.clone(),
                    konto: konto(
                        &r.regel(),
                        ausnahme.as_ref(),
                        (*beigetreten > r.created_at).then_some(*beitritt),
                        &eingaenge,
                        heute,
                    ),
                });
            }
            let offen = je_waehrung(
                regeln
                    .iter()
                    .map(|r| (r.currency.clone(), r.konto.offen_cents)),
            );
            let guthaben = je_waehrung(
                regeln
                    .iter()
                    .map(|r| (r.currency.clone(), r.konto.guthaben_cents)),
            );
            let ueberfaellig = regeln
                .iter()
                .any(|r| r.konto.zeitraeume.iter().any(|z| z.ueberfaellig));
            aus.push(MitgliedKonto {
                user_id: *person,
                offen,
                guthaben,
                ueberfaellig,
                regeln,
            });
        }
        aus
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZeitraumSumme {
    pub regel_id: Uuid,
    pub currency: String,
    #[serde(flatten)]
    pub zeitraum: Zeitraum,
    pub bezeichnung: String,
    pub soll_cents: i64,
    pub ist_cents: i64,
    pub bezahlt: usize,
    pub offen: usize,
}

/// Summen je Regel und Zeitraum über alle Konten.
pub fn summen(daten: &Daten, konten: &[MitgliedKonto]) -> Vec<ZeitraumSumme> {
    let mut aus: Vec<ZeitraumSumme> = Vec::new();
    for k in konten {
        for r in &k.regeln {
            for z in &r.konto.zeitraeume {
                match aus
                    .iter_mut()
                    .find(|s| s.regel_id == r.regel_id && s.zeitraum.beginn == z.zeitraum.beginn)
                {
                    Some(s) => {
                        s.soll_cents += z.soll_cents;
                        s.ist_cents += z.ist_cents;
                        if z.status == "bezahlt" {
                            s.bezahlt += 1;
                        } else {
                            s.offen += 1;
                        }
                    }
                    None => aus.push(ZeitraumSumme {
                        regel_id: r.regel_id,
                        currency: r.currency.clone(),
                        zeitraum: z.zeitraum,
                        bezeichnung: z.bezeichnung.clone(),
                        soll_cents: z.soll_cents,
                        ist_cents: z.ist_cents,
                        bezahlt: usize::from(z.status == "bezahlt"),
                        offen: usize::from(z.status != "bezahlt"),
                    }),
                }
            }
        }
    }
    let reihenfolge: HashMap<Uuid, usize> = daten
        .regeln
        .iter()
        .enumerate()
        .map(|(i, r)| (r.id, i))
        .collect();
    aus.sort_by(|a, b| {
        reihenfolge
            .get(&a.regel_id)
            .cmp(&reihenfolge.get(&b.regel_id))
            .then(b.zeitraum.beginn.cmp(&a.zeitraum.beginn))
    });
    aus
}

/* ---------- Zugang --------------------------------------------------------- */

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Zugang {
    /// Admin oder Besitzer des Chats.
    pub admin: bool,
    pub kassenwart: bool,
    pub verwalten: bool,
    pub sieht_alle: bool,
    pub sieht_kassenbuch: bool,
}

pub fn zugang_aus(rolle: &str, kassenwart: bool, e: &Einstellungen) -> Zugang {
    let admin = rolle != "member";
    let verwalten = admin || kassenwart;
    Zugang {
        admin,
        kassenwart,
        verwalten,
        sieht_alle: verwalten || e.mitglieder_sehen_status,
        sieht_kassenbuch: verwalten || e.kassenbuch_fuer_mitglieder,
    }
}

/// Mitglied eines Gruppenchats – sonst 403 bzw. 400.
pub async fn zugang(conn: &mut PgConnection, chat: Uuid, person: Uuid) -> AppResult<Zugang> {
    let zeile: Option<(String, String, bool)> = sqlx::query_as(
        // Kassenwart ist, wer ein Amt mit dem Bündel „kasse“ hat
        // (`services::aemter`, Migration 0108).
        "select c.type, cm.role, hat_amtsrecht(c.id, cm.user_id, 'kasse')
           from conversations c
           join conversation_members cm on cm.conversation_id = c.id and cm.user_id = $2
          where c.id = $1",
    )
    .bind(chat)
    .bind(person)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((art, rolle, kassenwart)) = zeile else {
        return Err(AppError::forbidden("Du bist kein Mitglied dieses Chats"));
    };
    if art != "group" {
        return Err(AppError::bad_request(
            "Eine Kasse gibt es nur in Gruppenchats",
        ));
    }
    let e = einstellungen(conn, chat).await?;
    Ok(zugang_aus(&rolle, kassenwart, &e))
}

/// Wer die Kasse führt: wer gerade ein Amt mit dem Bündel „kasse“ hat
/// (Kassenwart oder ein eigenes Amt), sonst die Admins des Chats. Meldungen
/// und Wochenbericht gehen damit ans Amt, nicht an eine feste Person.
pub async fn verwalter(conn: &mut PgConnection, chat: Uuid) -> AppResult<Vec<Uuid>> {
    let warte = crate::services::aemter::inhaber_mit_recht(
        &mut *conn,
        chat,
        crate::services::aemter::Recht::Kasse,
    )
    .await?;
    if !warte.is_empty() {
        return Ok(warte);
    }
    Ok(sqlx::query_scalar(
        "select user_id from conversation_members
          where conversation_id = $1 and role <> 'member'",
    )
    .bind(chat)
    .fetch_all(&mut *conn)
    .await?)
}

/* ---------- Melden --------------------------------------------------------- */

/// „Die Kasse hat sich geändert“ – an alle Mitglieder; jede Oberfläche lädt
/// ihre eigene Sicht nach (was sie sehen darf, entscheidet der Server).
pub async fn geaendert(state: &AppState, chat: Uuid) {
    if let Ok(mitglieder) = crate::services::conversations::member_ids(&state.pool, chat).await {
        state
            .hub
            .publish(
                mitglieder,
                Event::new("kasse.updated", json!({ "conversationId": chat })),
            )
            .await;
    }
}

pub fn pfad(chat: Uuid) -> String {
    format!("/ausgaben?kasse={chat}")
}

#[derive(sqlx::FromRow)]
struct PushZiel {
    id: Uuid,
    settings: serde_json::Value,
    muted_until: Option<DateTime<Utc>>,
}

/// Eine Mitteilung je Person – mit ihren Einstellungen (Push aus, ohne
/// Vorschau) und der Stummschaltung des Chats. Nur an heutige Mitglieder:
/// Wer den Chat verlassen hat, erfährt nichts mehr über seine Kasse.
pub async fn mitteilen(
    state: &AppState,
    chat: Uuid,
    personen: &[(Uuid, String)],
    ohne_vorschau: &str,
    tag: &str,
) -> usize {
    if !state.push.enabled() || personen.is_empty() {
        return 0;
    }
    let ids: Vec<Uuid> = personen.iter().map(|(p, _)| *p).collect();
    let Ok(zeilen) = sqlx::query_as::<_, PushZiel>(
        "select u.id, u.settings, cm.muted_until
           from users u
           join conversation_members cm on cm.user_id = u.id and cm.conversation_id = $2
          where u.id = any($1)",
    )
    .bind(&ids)
    .bind(chat)
    .fetch_all(&state.pool)
    .await
    else {
        return 0;
    };
    let jetzt = Utc::now();
    let mut ziele = Vec::new();
    for z in zeilen {
        if z.muted_until.is_some_and(|bis| bis > jetzt) {
            continue;
        }
        let einstellungen = crate::services::users::merge_settings(&z.settings);
        let schalter = |name: &str| {
            einstellungen
                .get("notifications")
                .and_then(|n| n.get(name))
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(true)
        };
        if !schalter("push") {
            continue;
        }
        let Some((_, text)) = personen.iter().find(|(p, _)| *p == z.id) else {
            continue;
        };
        let text = if schalter("previews") {
            text.as_str()
        } else {
            ohne_vorschau
        };
        ziele.push((
            vec![z.id],
            PushPayload {
                title: crate::push::APP_TITEL.into(),
                body: truncate(text, 160),
                tag: Some(format!("{tag}:{chat}")),
                url: pfad(chat),
                conversation_id: Some(chat),
                message_id: None,
                kind: "system".into(),
            },
        ));
    }
    let n = ziele.len();
    if n > 0 {
        state.push.im_hintergrund(state.pool.clone(), ziele);
    }
    n
}

pub async fn chat_titel(conn: &mut PgConnection, chat: Uuid) -> String {
    sqlx::query_scalar::<_, String>("select coalesce(title, '') from conversations where id = $1")
        .bind(chat)
        .fetch_optional(&mut *conn)
        .await
        .ok()
        .flatten()
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "Gruppe".into())
}

pub async fn anzeigename(conn: &mut PgConnection, chat: Uuid, person: Uuid) -> String {
    sqlx::query_scalar::<_, String>(
        "select coalesce(nullif(cm.nickname, ''), u.display_name) from users u
           left join conversation_members cm on cm.user_id = u.id and cm.conversation_id = $2
          where u.id = $1",
    )
    .bind(person)
    .bind(chat)
    .fetch_optional(&mut *conn)
    .await
    .ok()
    .flatten()
    .unwrap_or_else(|| "Jemand".into())
}

/* ---------- Bots ----------------------------------------------------------- */

/// `{offene_beitraege}`: Wer hat offene Beiträge? Ohne Regel `None`.
///
/// Der Text landet im Chat, also bei allen Mitgliedern. Namen stehen darin
/// nur, wenn der Chat „Mitglieder sehen, wer bezahlt hat“ eingeschaltet hat;
/// sonst nur, wie viele es sind und wie viel zusammen offen ist.
pub async fn offene_beitraege_text(
    conn: &mut PgConnection,
    chat: Uuid,
) -> AppResult<Option<String>> {
    let hat: bool = sqlx::query_scalar(
        "select exists (select 1 from beitragsregeln
                         where conversation_id = $1 and archiviert_at is null)",
    )
    .bind(chat)
    .fetch_one(&mut *conn)
    .await?;
    if !hat {
        return Ok(None);
    }
    let heute = heute(conn).await?;
    let daten = laden(conn, chat).await?;
    let konten = daten.konten(heute, None);
    let offen: Vec<&MitgliedKonto> = konten.iter().filter(|k| !k.offen.is_empty()).collect();
    if offen.is_empty() {
        return Ok(Some("Alle Beiträge sind bezahlt.".into()));
    }
    let gesamt = summen_je_waehrung(
        offen
            .iter()
            .flat_map(|k| k.offen.iter().map(|b| (b.currency.as_str(), b.cents))),
    );
    if !daten.einstellungen.mitglieder_sehen_status {
        return Ok(Some(format!(
            "{} {} offene Beiträge, zusammen {}.",
            offen.len(),
            if offen.len() == 1 {
                "Mitglied hat"
            } else {
                "Mitglieder haben"
            },
            format_summen(&gesamt)
        )));
    }
    let mut zeilen = Vec::new();
    for k in offen {
        let name = anzeigename(conn, chat, k.user_id).await;
        let summen: Vec<(String, i64)> = k
            .offen
            .iter()
            .map(|b| (b.currency.clone(), b.cents))
            .collect();
        zeilen.push(format!("• {name}: {}", format_summen(&summen)));
    }
    Ok(Some(zeilen.join("\n")))
}

/// Funde für die Bot-Auslöser „Beitrag fällig“ und „Beitrag überfällig“: je
/// Regel und Zeitraum einmal, am Tag der Fälligkeit bzw. `erinnern_tage`
/// (mindestens einen) Tag danach – überfällig nur, wenn jemand noch offen ist.
pub async fn bot_funde(
    pool: &PgPool,
    chat: Uuid,
    bot: Uuid,
    seit: DateTime<Utc>,
    ueberfaellig: bool,
) -> AppResult<Vec<(String, HashMap<String, String>)>> {
    let mut conn = pool.acquire().await?;
    let hat: bool = sqlx::query_scalar(
        "select exists (select 1 from beitragsregeln
                         where conversation_id = $1 and archiviert_at is null)",
    )
    .bind(chat)
    .fetch_one(&mut *conn)
    .await?;
    if !hat {
        return Ok(Vec::new());
    }
    let heute = heute(&mut conn).await?;
    let seit_tag: NaiveDate = sqlx::query_scalar("select ($1 at time zone 'Europe/Berlin')::date")
        .bind(seit)
        .fetch_one(&mut *conn)
        .await?;
    let daten = laden(&mut conn, chat).await?;
    let versatz = i64::from(daten.einstellungen.erinnern_tage.unwrap_or(1).max(1));
    let konten = if ueberfaellig {
        daten.konten(heute, None)
    } else {
        Vec::new()
    };
    let mut kandidaten = Vec::new();
    for r in &daten.regeln {
        let regel = r.regel();
        let von = regel.nummer(heute - chrono::Duration::days(versatz + 1));
        for k in von..=regel.nummer(heute) + 1 {
            let Some(z) = regel.zeitraum(k) else { continue };
            let tag = if ueberfaellig {
                z.faellig + chrono::Duration::days(versatz)
            } else {
                z.faellig
            };
            // Heute oder gestern (falls der Takt den Tag verpasst hat), und
            // nicht vor dem Bot.
            if tag > heute || tag < heute - chrono::Duration::days(1) || tag < seit_tag {
                continue;
            }
            let offene: Vec<&MitgliedKonto> = konten
                .iter()
                .filter(|m| {
                    m.regeln.iter().any(|rk| {
                        rk.regel_id == r.id
                            && rk.konto.zeitraeume.iter().any(|s| {
                                s.zeitraum.beginn == z.beginn && s.ist_cents < s.soll_cents
                            })
                    })
                })
                .collect();
            if ueberfaellig && offene.is_empty() {
                continue;
            }
            let art = if ueberfaellig {
                "beitrag_ueberfaellig"
            } else {
                "beitrag_faellig"
            };
            let schluessel = format!("{art}:{}:{}", r.id, z.beginn);
            let mut d = HashMap::new();
            d.insert("beitrag.name".into(), r.name.clone());
            d.insert("beitrag.zeitraum".into(), regel.bezeichnung(&z));
            d.insert(
                "beitrag.betrag".into(),
                format_betrag(r.betrag_cents, &r.currency),
            );
            d.insert(
                "beitrag.faellig".into(),
                z.faellig.format("%d.%m.%Y").to_string(),
            );
            if ueberfaellig {
                d.insert("beitrag.offen_anzahl".into(), offene.len().to_string());
            }
            kandidaten.push((schluessel, d));
        }
    }
    if kandidaten.is_empty() {
        return Ok(kandidaten);
    }
    let schluessel: Vec<String> = kandidaten.iter().map(|(s, _)| s.clone()).collect();
    let erledigt: Vec<String> = sqlx::query_scalar(
        "select schluessel from bot_erledigt where bot_id = $1 and schluessel = any($2)",
    )
    .bind(bot)
    .bind(&schluessel)
    .fetch_all(&mut *conn)
    .await?;
    Ok(kandidaten
        .into_iter()
        .filter(|(s, _)| !erledigt.contains(s))
        .collect())
}

/* ---------- Der Takt: Erinnern und Wochenbericht --------------------------- */

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Bilanz {
    /// Personen, die erinnert wurden.
    pub erinnert: usize,
    pub berichte: usize,
}

/// Die Stufen einer Erinnerung: (Stufe, Tag).
pub fn erinnerungsstufen(faellig: NaiveDate, tage: i32) -> [(i16, NaiveDate); 2] {
    let erste = faellig + chrono::Duration::days(i64::from(tage.max(0)));
    [
        (1, erste),
        (2, erste + chrono::Duration::days(ZWEITE_STUFE_TAGE)),
    ]
}

pub async fn durchgang(state: &AppState, heute: NaiveDate) -> AppResult<Bilanz> {
    let mut bilanz = Bilanz::default();
    let chats: Vec<(Uuid, i32, bool)> = sqlx::query_as(
        "select e.conversation_id, e.erinnern_tage, e.erinnern_mail
           from kasse_einstellungen e
          where e.erinnern_tage is not null
            and exists (select 1 from beitragsregeln r
                         where r.conversation_id = e.conversation_id and r.archiviert_at is null)",
    )
    .fetch_all(&state.pool)
    .await?;
    for (chat, tage, mail) in chats {
        match erinnern(state, chat, tage, mail, heute).await {
            Ok(n) => bilanz.erinnert += n,
            Err(fehler) => tracing::warn!(%fehler, %chat, "Kasse: Erinnern gescheitert"),
        }
    }

    // Wochenbericht: beansprucht in einer Anweisung (mehrere Instanzen).
    let berichte: Vec<(Uuid, bool)> = sqlx::query_as(
        "update kasse_einstellungen set wochenbericht_ab = now() + interval '7 days'
          where wochenbericht and (wochenbericht_ab is null or wochenbericht_ab <= now())
          returning conversation_id, erinnern_mail",
    )
    .fetch_all(&state.pool)
    .await?;
    for (chat, mail) in berichte {
        match wochenbericht(state, chat, mail, heute).await {
            Ok(()) => bilanz.berichte += 1,
            Err(fehler) => tracing::warn!(%fehler, %chat, "Kasse: Wochenbericht gescheitert"),
        }
    }
    Ok(bilanz)
}

async fn erinnern(
    state: &AppState,
    chat: Uuid,
    tage: i32,
    mail: bool,
    heute: NaiveDate,
) -> AppResult<usize> {
    let mut conn = state.pool.acquire().await?;
    let daten = laden(&mut conn, chat).await?;
    let konten = daten.konten(heute, None);
    let fenster = heute - chrono::Duration::days(ERINNERN_FENSTER_TAGE);
    let mut regeln_ids = Vec::new();
    let mut personen = Vec::new();
    let mut perioden = Vec::new();
    let mut stufen = Vec::new();
    for k in &konten {
        for r in &k.regeln {
            for z in &r.konto.zeitraeume {
                if z.ist_cents >= z.soll_cents {
                    continue;
                }
                for (stufe, tag) in erinnerungsstufen(z.zeitraum.faellig, tage) {
                    if tag <= heute && tag >= fenster {
                        regeln_ids.push(r.regel_id);
                        personen.push(k.user_id);
                        perioden.push(z.zeitraum.beginn);
                        stufen.push(stufe);
                    }
                }
            }
        }
    }
    if personen.is_empty() {
        return Ok(0);
    }
    // Beanspruchen: Was schon eingetragen ist, kommt nicht zurück.
    let neu: Vec<Uuid> = sqlx::query_scalar(
        "insert into beitrag_erinnert (regel_id, user_id, periode, stufe)
         select * from unnest($1::uuid[], $2::uuid[], $3::date[], $4::smallint[])
         on conflict do nothing
         returning user_id",
    )
    .bind(&regeln_ids)
    .bind(&personen)
    .bind(&perioden)
    .bind(&stufen)
    .fetch_all(&mut *conn)
    .await?;
    let mut an: Vec<Uuid> = neu;
    an.sort();
    an.dedup();
    if an.is_empty() {
        return Ok(0);
    }
    let titel = chat_titel(&mut conn, chat).await;
    let mut texte = Vec::new();
    for person in &an {
        let Some(k) = konten.iter().find(|k| k.user_id == *person) else {
            continue;
        };
        let summen: Vec<(String, i64)> = k
            .offen
            .iter()
            .map(|b| (b.currency.clone(), b.cents))
            .collect();
        texte.push((
            *person,
            format!(
                "Kasse „{titel}“: Dein Beitrag ist offen – {}",
                format_summen(&summen)
            ),
        ));
        if mail {
            // Die Erinnerungen sind schon beansprucht (oben): Scheitert die
            // Mail an EINE Person, dürfen die übrigen Mails und alle
            // Mitteilungen nicht mit ausfallen – sie kämen nie wieder.
            let zeilen = offene_zeilen(&daten, k);
            let ergebnis: AppResult<()> = async {
                let mut tx = state.pool.begin().await?;
                crate::mail::arten::an_konto(
                    &mut tx,
                    &state.config.mail,
                    *person,
                    "beitrag_offen",
                    json!({
                        "chat": titel,
                        "summe": format_summen(&summen),
                        "zeilen": zeilen,
                        "pfad": pfad(chat),
                    }),
                    Some("beitraege"),
                )
                .await?;
                tx.commit().await?;
                Ok(())
            }
            .await;
            if let Err(fehler) = ergebnis {
                tracing::warn!(%fehler, %chat, %person, "Kasse: Erinnerungsmail gescheitert");
            }
        }
    }
    mitteilen(
        state,
        chat,
        &texte,
        "Ein Mitgliedsbeitrag ist offen",
        "kasse-offen",
    )
    .await;
    Ok(an.len())
}

/// „Mitgliedsbeitrag Jan 2027: 10,00 € offen“ je offenem Zeitraum.
fn offene_zeilen(daten: &Daten, k: &MitgliedKonto) -> Vec<String> {
    let mut zeilen = Vec::new();
    for r in &k.regeln {
        let Some(regel) = daten.regeln.iter().find(|x| x.id == r.regel_id) else {
            continue;
        };
        for z in r.konto.zeitraeume.iter().filter(|z| z.ueberfaellig) {
            zeilen.push(format!(
                "{} {}: {} offen",
                regel.name,
                z.bezeichnung,
                format_betrag(z.soll_cents - z.ist_cents, &r.currency)
            ));
        }
    }
    zeilen
}

async fn wochenbericht(
    state: &AppState,
    chat: Uuid,
    mail: bool,
    heute: NaiveDate,
) -> AppResult<()> {
    let mut conn = state.pool.acquire().await?;
    let daten = laden(&mut conn, chat).await?;
    let konten = daten.konten(heute, None);
    let offen: Vec<&MitgliedKonto> = konten.iter().filter(|k| !k.offen.is_empty()).collect();
    let gesamt = summen_je_waehrung(
        offen
            .iter()
            .flat_map(|k| k.offen.iter().map(|b| (b.currency.as_str(), b.cents))),
    );
    let meldungen = daten
        .zahlungen
        .iter()
        .filter(|z| z.status == "gemeldet")
        .count();
    let titel = chat_titel(&mut conn, chat).await;
    let text = format!(
        "Kasse „{titel}“: {} mit offenen Beiträgen{}{}",
        offen.len(),
        if gesamt.is_empty() {
            String::new()
        } else {
            format!(" ({})", format_summen(&gesamt))
        },
        if meldungen > 0 {
            format!(", {meldungen} Meldung(en) warten auf Bestätigung")
        } else {
            String::new()
        }
    );
    let an = verwalter(&mut conn, chat).await?;
    if mail {
        let mut zeilen = Vec::new();
        for k in &offen {
            let name = anzeigename(&mut conn, chat, k.user_id).await;
            let summen: Vec<(String, i64)> = k
                .offen
                .iter()
                .map(|b| (b.currency.clone(), b.cents))
                .collect();
            zeilen.push(format!("{name}: {}", format_summen(&summen)));
        }
        let mut tx = state.pool.begin().await?;
        for person in &an {
            crate::mail::arten::an_konto(
                &mut tx,
                &state.config.mail,
                *person,
                "kasse_wochenbericht",
                json!({
                    "chat": titel,
                    "anzahl": offen.len().to_string(),
                    "summe": format_summen(&gesamt),
                    "meldungen": meldungen.to_string(),
                    "zeilen": zeilen,
                    "pfad": pfad(chat),
                }),
                Some("beitraege"),
            )
            .await?;
        }
        tx.commit().await?;
    }
    let texte: Vec<(Uuid, String)> = an.iter().map(|p| (*p, text.clone())).collect();
    mitteilen(
        state,
        chat,
        &texte,
        "Wochenbericht der Kasse",
        "kasse-woche",
    )
    .await;
    Ok(())
}

pub fn starten(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        tokio::time::sleep(ERSTER_DURCHGANG).await;
        loop {
            // Instanz angehalten oder gelöscht (`instanzen::Instanzen::anhalten`).
            if state.pool.is_closed() {
                break;
            }
            let fuer = state.clone();
            let lauf = tokio::spawn(async move {
                let mut conn = fuer.pool.acquire().await?;
                let heute = heute(&mut conn).await?;
                drop(conn);
                durchgang(&fuer, heute).await
            });
            match lauf.await {
                Ok(Ok(b)) if b == Bilanz::default() => {}
                Ok(Ok(b)) => tracing::info!(?b, "Kasse: Durchgang"),
                Ok(Err(fehler)) => tracing::warn!(%fehler, "Kasse: Durchgang gescheitert"),
                Err(fehler) => tracing::error!(%fehler, "Kasse: Durchgang abgebrochen"),
            }
            tokio::time::sleep(TAKT).await;
        }
    })
}

/* ---------- CSV ------------------------------------------------------------ */

/// Ein Feld für CSV (Semikolon, wie es deutsches Excel erwartet). Beginnt ein
/// Wert mit `=`, `+`, `-` oder `@`, bekommt er ein Hochkomma davor – sonst
/// läse eine Tabellenkalkulation ihn als Formel.
pub fn csv_feld(wert: &str) -> String {
    let wert = if wert.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{wert}")
    } else {
        wert.to_string()
    };
    if wert.contains([';', '"', '\n', '\r']) {
        format!("\"{}\"", wert.replace('"', "\"\""))
    } else {
        wert
    }
}

/// 1234 → „12,34“ (ohne Währungszeichen, für Tabellen).
pub fn csv_betrag(cents: i64) -> String {
    let vorzeichen = if cents < 0 { "-" } else { "" };
    let c = cents.unsigned_abs();
    format!("{vorzeichen}{},{:02}", c / 100, c % 100)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(j: i32, m: u32, t: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(j, m, t).unwrap()
    }

    fn regel(periode: Periode, beginn: NaiveDate, tag: u32, betrag: i64) -> Regel {
        Regel {
            id: Uuid::nil(),
            name: "Beitrag".into(),
            periode,
            beginn,
            ende: None,
            faellig_tag: tag,
            betrag,
            currency: "EUR".into(),
        }
    }

    fn ein(betrag: i64) -> Eingang {
        Eingang {
            betrag,
            von: None,
            bis: None,
        }
    }

    #[test]
    fn monatsenden_und_schaltjahre() {
        assert_eq!(tage_im_monat(2024, 2), 29);
        assert_eq!(tage_im_monat(2027, 2), 28);
        assert_eq!(tage_im_monat(2100, 2), 28);
        assert_eq!(tage_im_monat(2000, 2), 29);
        assert_eq!(tage_im_monat(2027, 12), 31);
        let r = regel(Periode::Monat, d(2027, 1, 15), 31, 1000);
        let faellig: Vec<NaiveDate> = (0..4).map(|k| r.zeitraum(k).unwrap().faellig).collect();
        assert_eq!(
            faellig,
            vec![
                d(2027, 1, 31),
                d(2027, 2, 28),
                d(2027, 3, 31),
                d(2027, 4, 30)
            ]
        );
        let r = regel(Periode::Monat, d(2028, 2, 1), 30, 1000);
        assert_eq!(r.zeitraum(0).unwrap().faellig, d(2028, 2, 29));
        assert_eq!(r.zeitraum(0).unwrap().ende, d(2028, 2, 29));
        // Jahreswechsel und Monatsanfang über viele Monate.
        assert_eq!(monatsanfang_plus(d(2027, 11, 20), 3), d(2028, 2, 1));
        assert_eq!(monatsanfang_plus(d(2027, 1, 31), 25), d(2029, 2, 1));
    }

    #[test]
    fn quartal_und_vereinsjahr() {
        let q = regel(Periode::Quartal, d(2027, 1, 1), 15, 3000);
        let z = q.zeitraum(1).unwrap();
        assert_eq!(
            (z.beginn, z.ende, z.faellig),
            (d(2027, 4, 1), d(2027, 6, 30), d(2027, 4, 15))
        );
        assert_eq!(q.bezeichnung(&q.zeitraum(0).unwrap()), "Jan–Mär 2027");
        assert_eq!(q.nummer(d(2027, 6, 30)), 1);
        assert_eq!(q.nummer(d(2027, 7, 1)), 2);
        let j = regel(Periode::Jahr, d(2027, 4, 10), 1, 12000);
        let z = j.zeitraum(0).unwrap();
        assert_eq!((z.beginn, z.ende), (d(2027, 4, 1), d(2028, 3, 31)));
        assert_eq!(j.bezeichnung(&z), "Apr 2027–Mär 2028");
        let j = regel(Periode::Jahr, d(2027, 1, 1), 1, 12000);
        assert_eq!(j.bezeichnung(&j.zeitraum(1).unwrap()), "2028");
        // Ende der Regel begrenzt.
        let mut m = regel(Periode::Monat, d(2027, 1, 1), 1, 1000);
        m.ende = Some(d(2027, 3, 15));
        assert!(m.zeitraum(2).is_some());
        assert!(m.zeitraum(3).is_none());
    }

    #[test]
    fn teilzahlung_und_vorauszahlung() {
        let r = regel(Periode::Monat, d(2027, 1, 1), 1, 1000);
        let heute = d(2027, 3, 10);
        // Nichts bezahlt: drei Monate fällig.
        let k = konto(&r, None, Some(d(2026, 6, 1)), &[], heute);
        assert_eq!(k.soll_faellig_cents, 3000);
        assert_eq!(k.offen_cents, 3000);
        assert_eq!(k.offen_seit, Some(d(2027, 1, 1)));
        assert_eq!(k.bezahlt_bis, None);
        assert_eq!(k.naechste_faelligkeit, Some(d(2027, 4, 1)));
        // Teilzahlung: Januar ganz, Februar halb.
        let k = konto(&r, None, Some(d(2026, 6, 1)), &[ein(1500)], heute);
        assert_eq!(k.offen_cents, 1500);
        assert_eq!(k.bezahlt_bis, Some(d(2027, 1, 31)));
        assert_eq!(k.zeitraeume[1].status, "teilweise");
        assert_eq!(k.offen_seit, Some(d(2027, 2, 1)));
        // Vorauszahlung für ein halbes Jahr.
        let k = konto(&r, None, Some(d(2026, 6, 1)), &[ein(6000), ein(500)], heute);
        assert_eq!(k.offen_cents, 0);
        assert_eq!(k.bezahlt_bis, Some(d(2027, 6, 30)));
        assert_eq!(k.zeitraeume.len(), 7);
        assert_eq!(k.zeitraeume[6].ist_cents, 500);
        assert_eq!(k.guthaben_cents, 0);
        // Über das Ende hinaus: Guthaben.
        let mut kurz = r.clone();
        kurz.ende = Some(d(2027, 2, 28));
        let k = konto(&kurz, None, Some(d(2026, 6, 1)), &[ein(2500)], heute);
        assert_eq!(k.guthaben_cents, 500);
        assert_eq!(k.offen_cents, 0);
    }

    #[test]
    fn genannte_zeitraeume_zuerst() {
        let r = regel(Periode::Monat, d(2027, 1, 1), 1, 1000);
        let heute = d(2027, 3, 10);
        // Für Feb–Mär bezahlt: Januar bleibt offen.
        let k = konto(
            &r,
            None,
            None,
            &[Eingang {
                betrag: 2000,
                von: Some(d(2027, 2, 1)),
                bis: Some(d(2027, 3, 1)),
            }],
            heute,
        );
        assert_eq!(k.offen_cents, 1000);
        assert_eq!(k.offen_seit, Some(d(2027, 1, 1)));
        assert_eq!(k.bezahlt_bis, None);
        assert_eq!(k.zeitraeume[2].status, "bezahlt");
        // Zu viel für den genannten Zeitraum: Rest füllt den ältesten offenen.
        let k = konto(
            &r,
            None,
            None,
            &[Eingang {
                betrag: 1500,
                von: Some(d(2027, 3, 1)),
                bis: None,
            }],
            heute,
        );
        assert_eq!(k.zeitraeume[0].ist_cents, 500);
        assert_eq!(k.zeitraeume[2].ist_cents, 1000);
    }

    #[test]
    fn ausnahmen_und_beitritt() {
        let r = regel(Periode::Monat, d(2027, 1, 1), 1, 1000);
        let heute = d(2027, 3, 10);
        let erm = Ausnahme {
            art: "ermaessigt".into(),
            betrag: Some(500),
            ..Default::default()
        };
        let k = konto(&r, Some(&erm), Some(d(2026, 1, 1)), &[], heute);
        assert_eq!(k.offen_cents, 1500);
        let frei = Ausnahme {
            art: "befreit".into(),
            ..Default::default()
        };
        let k = konto(&r, Some(&frei), Some(d(2026, 1, 1)), &[], heute);
        assert_eq!(k.offen_cents, 0);
        assert!(k.zeitraeume.is_empty());
        // Beitritt im Februar: Januar schuldet man nicht.
        let k = konto(&r, None, Some(d(2027, 2, 14)), &[], heute);
        assert_eq!(k.offen_cents, 2000);
        // Ausnahme „ab“ geht vor dem Beitritt.
        let ab = Ausnahme {
            art: "normal".into(),
            ab: Some(d(2027, 3, 1)),
            ..Default::default()
        };
        let k = konto(&r, Some(&ab), Some(d(2026, 1, 1)), &[], heute);
        assert_eq!(k.offen_cents, 1000);
        // Einmalig: fällig ab Beitritt.
        let e = regel(Periode::Einmalig, d(2027, 1, 1), 1, 5000);
        let k = konto(&e, None, Some(d(2027, 2, 20)), &[], heute);
        assert_eq!(k.offen_seit, Some(d(2027, 2, 20)));
        assert_eq!(k.offen_cents, 5000);
        let k = konto(&e, None, Some(d(2027, 2, 20)), &[ein(5000)], heute);
        assert_eq!(k.bezahlt_bis, Some(d(2027, 2, 20)));
        assert_eq!(k.naechste_faelligkeit, None);
    }

    #[test]
    fn stufen_und_csv() {
        let s = erinnerungsstufen(d(2027, 1, 1), 7);
        assert_eq!(s, [(1, d(2027, 1, 8)), (2, d(2027, 1, 22))]);
        assert_eq!(csv_feld("=SUMME(A1)"), "'=SUMME(A1)");
        assert_eq!(csv_feld("a;b"), "\"a;b\"");
        assert_eq!(csv_betrag(-1205), "-12,05");
    }
}
